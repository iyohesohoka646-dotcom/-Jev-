"""JSONL decision process: python -m services.decision_worker.

stdin: decide {run_id, request_id, timeout_ms, trigger_type, source, mode}
       interpret_decree {run_id, request_id, timeout_ms, draft_revision, native, dictionary}
       cancel_run {run_id}
stdout: ready / decision / decree_interpretation / run_cancelled / protocol_error objects.
Only A's candidate IDs are returned. This worker never loads Lua or applies an
action. Local rules are the default. Jev requires mode=jev and configured keys.
"""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
import hashlib
import inspect
import json
import os
import sys
import time
from typing import Literal

from pydantic import ValidationError

from contract.common import ContractMismatchError, ContractModel, Identifier, JsonObject, PositiveInt
from contract.decision import DecisionSuccess, make_request, validate_result_against_request
from contract.native import packet_from_lua_source
from jev.local import LOCAL_MODEL
from jev.openrouter import MODEL
from jev.router import choose
from .decree_interpreter import INTERPRETER, interpret_decree
from .decree_office import advise
from .agency_report import write_report

MAX_LINE_CHARS = 8 * 1024 * 1024
MAX_COMPLETED = 512


class Decide(ContractModel):
    type: Literal["decide"]
    run_id: Identifier
    request_id: Identifier
    timeout_ms: PositiveInt = 3000
    trigger_type: Identifier = "event"
    source: JsonObject
    mode: Literal["local", "jev"] = "local"


class CancelRun(ContractModel):
    type: Literal["cancel_run"]
    run_id: Identifier


class InterpretDecree(ContractModel):
    type: Literal["interpret_decree"]
    run_id: Identifier
    request_id: Identifier
    timeout_ms: PositiveInt = 3000
    draft_revision: PositiveInt = 1
    office: bool = False
    basis: JsonObject | None = None
    native: JsonObject
    dictionary: JsonObject


class AgencyReport(ContractModel):
    type: Literal["agency_report"]
    run_id: Identifier
    request_id: Identifier
    timeout_ms: PositiveInt
    packet: JsonObject


@dataclass
class Job:
    fingerprint: str
    task: asyncio.Task | None = None
    response: dict | None = None


class DecisionWorker:
    def __init__(self, emit, *, chooser=choose, interpreter=interpret_decree):
        self.emit = emit
        self.chooser = chooser
        self.interpreter = interpreter
        self.jobs: OrderedDict[tuple[str, str], Job] = OrderedDict()
        self.active: dict[tuple[str, str], tuple[str, str]] = {}
        self.cancelled_runs: set[str] = set()

    @staticmethod
    def identity(message: Decide, packet=None):
        source = message.source
        guard = source.get("version_guard", {})
        batch = guard.get("candidate_batch_id", "unavailable") if isinstance(guard, dict) else "unavailable"
        return {"type": "decision", "run_id": message.run_id, "request_id": message.request_id,
                "agent_id": packet.meta.agent_id if packet else source.get("agent_id", "unknown"),
                "candidate_set_id": packet.meta.candidate_set_id if packet else f"lua-{batch}",
                "model": LOCAL_MODEL if message.mode == "local" else
                         ("jev-latest" if os.environ.get("JEV_PROVIDER") == "openai-next" else MODEL),
                "decision_source": "local_rules" if message.mode == "local" else "jev"}

    def error(self, message, code, text, *, retryable=False, packet=None, status="error"):
        return {**self.identity(message, packet), "status": status, "reason": text,
                "error": {"code": code, "message": text, "retryable": retryable}}

    async def handle(self, raw):
        if not isinstance(raw, dict):
            self.emit({"type": "protocol_error", "error": "Expected a JSON object."})
            return
        if raw.get("type") == "cancel_run":
            try:
                command = CancelRun.model_validate(raw)
            except ValidationError:
                self.emit({"type": "protocol_error", "error": "Invalid cancel_run message."})
                return
            await self.cancel_run(command.run_id)
            self.emit({"type": "run_cancelled", "run_id": command.run_id})
            return
        if raw.get("type") == "interpret_decree":
            await self._handle_interpretation(raw)
            return
        if raw.get("type") == "agency_report":
            try:
                msg = AgencyReport.model_validate(raw)
            except ValidationError:
                self.emit({"type":"protocol_error","request_id":raw.get("request_id"),"error":"Invalid report request"})
                return
            key=(msg.run_id,msg.request_id)
            if msg.run_id in self.cancelled_runs:
                return
            if key in self.jobs:
                if self.jobs[key].response: self.emit(self.jobs[key].response)
                return
            job=Job("report")
            self.jobs[key]=job
            job.task=asyncio.create_task(self._report(msg,job))
            return
        try:
            message = Decide.model_validate(raw)
        except ValidationError:
            # Return the request identity when it is usable, so a host can stop
            # waiting instead of leaking an in-flight slot on a malformed request.
            identity = {key: raw[key] for key in ("run_id", "request_id") if isinstance(raw.get(key), str)}
            self.emit({"type": "protocol_error", **identity, "error": "Invalid decide message."})
            return
        if message.run_id in self.cancelled_runs:
            self.emit(self.error(message, "run_cancelled", "该对局已取消。"))
            return
        fingerprint = hashlib.sha256(json.dumps(message.model_dump(mode="json"), sort_keys=True,
                                               ensure_ascii=False).encode()).hexdigest()
        key = (message.run_id, message.request_id)
        prior = self.jobs.get(key)
        if prior:
            if prior.fingerprint != fingerprint:
                self.emit(self.error(message, "request_id_conflict", "同一请求 ID 不能用于不同内容。"))
            elif prior.response is not None:
                self.emit(dict(prior.response))
            # A duplicate in flight shares the original response and model call.
            return
        try:
            packet = packet_from_lua_source(message.source, run_id=message.run_id,
                                            trigger_type=message.trigger_type)
            request = make_request(packet, request_id=message.request_id,
                                   created_at_unix_ms=time.time_ns() // 1_000_000,
                                   timeout_ms=message.timeout_ms)
        except (ValidationError, ContractMismatchError, KeyError, TypeError, ValueError):
            self.emit(self.error(message, "invalid_native_packet", "A 的候选包无法通过协议校验。"))
            return
        agent_key = (message.run_id, packet.meta.agent_id)
        if agent_key in self.active:
            self.emit(self.error(message, "agent_busy", "该主体已有进行中的决策；完成后可重新取快照重试。",
                                 retryable=True, packet=packet))
            return
        job = Job(fingerprint)
        self.jobs[key] = job
        self.active[agent_key] = key
        job.task = asyncio.create_task(self._execute(message, request, job))

    @staticmethod
    def _interpretation_error(message, code, text, *, status="error", retryable=False):
        return {"type": "decree_interpretation", "run_id": message.run_id,
                "request_id": message.request_id, "status": status, "interpreter": INTERPRETER,
                "diagnostics": [{"code": code, "level": "error", "field": "interpretation", "message": text}],
                "error": {"code": code, "message": text, "retryable": retryable}}

    async def _handle_interpretation(self, raw):
        try:
            message = InterpretDecree.model_validate(raw)
        except ValidationError:
            identity = {key: raw[key] for key in ("run_id", "request_id") if isinstance(raw.get(key), str)}
            self.emit({"type": "protocol_error", **identity, "error": "Invalid interpret_decree message."})
            return
        if message.run_id in self.cancelled_runs:
            self.emit(self._interpretation_error(message, "run_cancelled", "该对局已取消。"))
            return
        fingerprint = hashlib.sha256(json.dumps(message.model_dump(mode="json"), sort_keys=True,
                                               ensure_ascii=False).encode()).hexdigest()
        key = (message.run_id, message.request_id)
        prior = self.jobs.get(key)
        if prior:
            if prior.fingerprint != fingerprint:
                self.emit(self._interpretation_error(message, "request_id_conflict", "同一请求 ID 不能用于不同内容。"))
            elif prior.response is not None:
                self.emit(dict(prior.response))
            return
        job = Job(fingerprint)
        self.jobs[key] = job
        job.task = asyncio.create_task(self._execute_interpretation(message, job))

    async def _execute_interpretation(self, message, job):
        response = None
        try:
            async with asyncio.timeout(message.timeout_ms / 1000):
                kwargs = {"run_id": message.run_id, "draft_revision": message.draft_revision}
                if inspect.iscoroutinefunction(self.interpreter):
                    result = await self.interpreter(message.native, message.dictionary, **kwargs)
                else:
                    result = await asyncio.to_thread(self.interpreter, message.native, message.dictionary, **kwargs)
                    if inspect.isawaitable(result):
                        result = await result
            if message.office:
                fallback = {"status": "unavailable", "source": INTERPRETER, "opinion": "模型拟办暂不可用，已保留规则解释。",
                            "questions": [], "alternatives": []}
                remaining = max(0.1, message.timeout_ms / 1000 - 2)
                try:
                    async with asyncio.timeout(remaining):
                        advice = await advise(result["draft"]["original_text"], message.dictionary, result, timeout_s=remaining, basis=message.basis)
                    result["office_advice"] = advice
                except Exception:
                    result["office_advice"] = fallback
            response = {**result, "type": "decree_interpretation", "run_id": message.run_id,
                        "request_id": message.request_id, "status": "ok", "interpreter": INTERPRETER}
        except TimeoutError:
            response = self._interpretation_error(message, "interpretation_timeout", "规则解释超过现实时间限制。",
                                                   status="timeout", retryable=True)
        except asyncio.CancelledError:
            return
        except (ValidationError, ContractMismatchError, ValueError, KeyError, TypeError):
            response = self._interpretation_error(message, "invalid_decree_input", "原始草案或注册词典无法通过校验。")
        except Exception as exc:
            print(f"decree_interpreter failure: {type(exc).__name__}", file=sys.stderr, flush=True)
            response = self._interpretation_error(message, "interpretation_error", "规则解释服务执行失败；可重试。",
                                                   retryable=True)
        finally:
            if response is not None and message.run_id not in self.cancelled_runs:
                job.response = response
                self.emit(response)
            self._trim()

    async def _report(self, message, job):
        outcome = await write_report(message.packet, min(30, message.timeout_ms/1000))
        if message.run_id not in self.cancelled_runs:
            job.response = {**outcome,"type":"agency_report_result","run_id":message.run_id,"request_id":message.request_id}
            self.emit(job.response)
        self._trim()

    async def _execute(self, message, request, job):
        key = (message.run_id, message.request_id)
        agent_key = (message.run_id, request.packet.meta.agent_id)
        response = None
        try:
            async with asyncio.timeout(request.timeout_ms / 1000):
                selection = await self.chooser(request, mode=message.mode)
            result = selection.result
            validate_result_against_request(request, result)
            response = {**self.identity(message, request.packet),
                        "status": result.status, "decision_source": selection.decision_source,
                        "reason": selection.reason, "scores": selection.scores}
            if isinstance(result, DecisionSuccess):
                response.update(candidate_id=result.candidate_id, model=result.model)
                if result.probabilities is not None:
                    response["probabilities"] = result.probabilities
            else:
                response["error"] = result.error.model_dump(mode="json")
                # The public protocol only has ok/error/timeout; cancellation is
                # represented by an explicit code, and reset suppresses old output.
                if response["status"] == "cancelled":
                    response["status"] = "error"
        except TimeoutError:
            response = self.error(message, "provider_timeout", "决策超过现实时间限制。",
                                  retryable=True, packet=request.packet, status="timeout")
        except asyncio.CancelledError:
            return
        except (ValidationError, ContractMismatchError):
            response = self.error(message, "invalid_decision", "模型结果未通过候选关联校验。",
                                  packet=request.packet)
        except Exception as exc:
            print(f"decision_worker request failure: {type(exc).__name__}", file=sys.stderr, flush=True)
            response = self.error(message, "decision_error", "决策服务执行失败；可重试。",
                                  retryable=True, packet=request.packet)
        finally:
            if self.active.get(agent_key) == key:
                self.active.pop(agent_key, None)
            if response is not None and message.run_id not in self.cancelled_runs:
                job.response = response
                self.emit(response)
            self._trim()

    def _trim(self):
        completed = [key for key, job in self.jobs.items() if job.response is not None]
        for key in completed[:-MAX_COMPLETED]:
            self.jobs.pop(key, None)

    async def cancel_run(self, run_id):
        self.cancelled_runs.add(run_id)
        tasks = [job.task for (run, _), job in self.jobs.items()
                 if run == run_id and job.task is not None and not job.task.done()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        for key in list(self.jobs):
            if key[0] == run_id:
                self.jobs.pop(key, None)
        for key in list(self.active):
            if key[0] == run_id:
                self.active.pop(key, None)

    async def drain(self):
        tasks = [job.task for job in self.jobs.values() if job.task is not None and not job.task.done()]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)


def emit_json(value):
    print(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")), flush=True)


async def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
        sys.stdin.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    worker = DecisionWorker(emit_json)
    emit_json({"type": "ready", "protocol_version": "1", "modes": ["local", "jev"],
               "default_mode": "local", "capabilities": ["decide", "interpret_decree", "cancel_run"]})
    while True:
        line = await asyncio.to_thread(sys.stdin.readline, MAX_LINE_CHARS + 1)
        if not line:
            break
        if len(line) > MAX_LINE_CHARS:
            # Drain the rejected line to keep the next JSONL boundary intact.
            while line and not line.endswith("\n"):
                line = await asyncio.to_thread(sys.stdin.readline, MAX_LINE_CHARS + 1)
            emit_json({"type": "protocol_error", "error": "JSONL message exceeded size limit."})
            continue
        try:
            raw = json.loads(line)
        except (ValueError, RecursionError):
            emit_json({"type": "protocol_error", "error": "Invalid JSON."})
            continue
        await worker.handle(raw)
    await worker.drain()


if __name__ == "__main__":
    asyncio.run(main())
