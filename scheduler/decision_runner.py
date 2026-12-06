"""Wall-clock scheduling, per-agent coalescing and authoritative Lua application."""
import asyncio
import inspect
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from uuid import uuid4

from pydantic import ValidationError

from contract.common import ContractMismatchError, ErrorInfo
from contract.decision import (DecisionFailure, DecisionPacket, DecisionRequest,
                              DecisionResult, DecisionSuccess, make_request,
                              resolve_candidate, validate_result_against_request)
from contract.event import RuntimeEvent
from jev.client import DecisionClient
from lua.bridge import DecisionReceipt, LuaBridge

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class DecisionOutcome:
    result: DecisionResult
    receipt: DecisionReceipt | None = None


class DecisionRunner:
    """One active request per agent; duplicate IDs share a task, busy requests may retry.

    Cancelling a caller does not cancel a shared request. Use cancel_run() for an
    explicit game reset/shutdown; lifecycle cleanup always runs in finally.
    """
    def __init__(self, client: DecisionClient, bridge: LuaBridge,
                 on_event: Callable[[RuntimeEvent], None] | None = None):
        self.client, self.bridge, self.on_event = client, bridge, on_event
        self._running: dict[tuple[str, str], tuple[DecisionRequest, asyncio.Task]] = {}
        self._active: dict[tuple[str, str], asyncio.Task] = {}
        self._cancelled_runs: set[str] = set()
        self.event_failures = 0

    async def run(self, packet: DecisionPacket, *, request_id: str,
                  timeout_ms: int = 3000) -> DecisionOutcome:
        key = (packet.meta.run_id, request_id)
        existing = self._running.get(key)
        if existing:
            request, task = existing
            if request.packet != packet or request.timeout_ms != timeout_ms:
                raise ContractMismatchError("request ID reused for different content")
            return await asyncio.shield(task)
        request = make_request(packet, request_id=request_id,
                               created_at_unix_ms=time.time_ns() // 1_000_000,
                               timeout_ms=timeout_ms)
        if packet.meta.run_id in self._cancelled_runs:
            return self._terminal(request, "run_cancelled", "Game run was cancelled", status="cancelled")
        agent_key = (packet.meta.run_id, packet.meta.agent_id)
        active = self._active.get(agent_key)
        if active is not None and not active.done():
            return self._terminal(request, "agent_busy", "Agent already has a pending decision; retry after completion",
                                  retryable=True)
        task = asyncio.create_task(self._run(request))
        self._running[key] = (request, task)
        self._active[agent_key] = task
        task.add_done_callback(lambda completed: self._finished(agent_key, completed))
        return await asyncio.shield(task)

    def _finished(self, agent_key, task):
        if self._active.get(agent_key) is task:
            self._active.pop(agent_key, None)
        finished = [key for key, (_, item) in self._running.items() if item.done()]
        for key in finished[:-512]:
            self._running.pop(key, None)

    async def cancel_run(self, run_id: str):
        self._cancelled_runs.add(run_id)
        tasks = [task for (run, _), (_, task) in self._running.items()
                 if run == run_id and not task.done()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    def _emit(self, request: DecisionRequest, kind: str, **payload: str) -> None:
        if self.on_event:
            try:
                self.on_event(RuntimeEvent(
                    run_id=request.packet.meta.run_id, event_id=uuid4().hex,
                    event_type=kind, sim_time_ms=self.bridge.sim_time_ms(),
                    actor_id=request.packet.meta.agent_id, request_id=request.request_id,
                    parent_event_id=request.packet.state.decision.trigger_event_id, payload=payload))
            except Exception as exc:
                self.event_failures += 1
                log.warning("decision observer failed (%s); execution continues", type(exc).__name__)

    def _terminal(self, request, code, message, *, status="error", retryable=False):
        self._emit(request, "decision_failed", code=code)
        meta = request.packet.meta
        return DecisionOutcome(DecisionFailure(
            run_id=meta.run_id, request_id=request.request_id, agent_id=meta.agent_id,
            candidate_set_id=meta.candidate_set_id, status=status,
            error=ErrorInfo(code=code, message=message, retryable=retryable)))

    async def _lifecycle(self, name, request):
        method = getattr(self.bridge, name, None)
        if method is not None:
            result = method(request)
            if inspect.isawaitable(result):
                await result

    async def _run(self, request: DecisionRequest) -> DecisionOutcome:
        started = False
        try:
            # Keep the old-run receipt behavior of bridges that implement it;
            # do not register an obsolete request inside a replacement world.
            same_run = getattr(self.bridge, "run_id", request.packet.meta.run_id) == request.packet.meta.run_id
            if same_run:
                await self._lifecycle("begin_decision", request)
                started = True
            self._emit(request, "decision_started")
            async with asyncio.timeout(request.timeout_ms / 1000):
                result = await self.client.decide(request)
            validate_result_against_request(request, result)
            if not isinstance(result, DecisionSuccess):
                self._emit(request, "decision_failed", code=result.error.code)
                return DecisionOutcome(result)
            candidate = resolve_candidate(request, result)
            self._emit(request, "decision_received", candidate_id=candidate.id)
            receipt = await self.bridge.submit_choice(request, candidate.id)
            if (receipt.run_id, receipt.request_id) != (result.run_id, result.request_id):
                raise ContractMismatchError("Lua receipt does not match the request")
            if receipt.status == "queued":
                self._emit(request, "decision_queued", candidate_id=candidate.id)
            return DecisionOutcome(result, receipt)
        except TimeoutError:
            return self._terminal(request, "provider_timeout", "Decision provider timed out",
                                  status="timeout", retryable=True)
        except asyncio.CancelledError:
            return self._terminal(request, "run_cancelled", "Decision explicitly cancelled", status="cancelled")
        except (ContractMismatchError, ValidationError):
            return self._terminal(request, "invalid_decision", "Decision or Lua receipt does not match the request")
        except Exception as exc:
            log.warning("decision failed (%s)", type(exc).__name__)
            return self._terminal(request, "decision_error", "Decision service failed", retryable=True)
        finally:
            if started:
                try:
                    await self._lifecycle("end_decision", request)
                except Exception as exc:
                    log.warning("decision lifecycle cleanup failed (%s)", type(exc).__name__)
