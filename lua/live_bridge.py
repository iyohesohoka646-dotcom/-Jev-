"""Adapter from the existing B decision contract to the local A Lua kernel.

One owner per world. Call on the B server's event-loop thread, never concurrently
from worker threads. Keep the Lua runtime private; load only trusted project code.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from contract.common import ContractMismatchError
from contract.decision import DecisionPacket, DecisionRequest
from contract.native import packet_from_lua_source
from lua.bridge import DecisionReceipt


DAY_MS = 86_400_000


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


def _array(value):
    # A's encoder represents an empty Lua sequence as {} at some known paths.
    if value == {}:
        return []
    if not isinstance(value, list):
        raise ContractMismatchError("expected a Lua sequence")
    return value


@dataclass(frozen=True)
class LuaDecisionResult(DecisionReceipt):
    ledger_id: str | None = None
    reservation_ids: tuple[str, ...] = ()
    agent_id: str | None = None
    candidate_id: str | None = None
    proposal_id: str | None = None


@dataclass(frozen=True)
class ResumeResult:
    player_results: tuple[dict, ...]
    decisions: tuple[LuaDecisionResult, ...]


@dataclass(frozen=True)
class _Batch:
    packet_json: str
    guard_json: str
    candidate_ids: frozenset[str]


class LiveLuaBridge:
    """Demo-lifetime batch and receipt registry; reset clears both."""
    def __init__(self, *, seed: int = 20261205):
        from lupa.lua54 import LuaRuntime

        root = Path(__file__).resolve().parents[1] / "lua_kernel"
        self._lua = LuaRuntime(register_eval=False, register_builtins=False)
        self._lua.globals().package.path = f"{root.as_posix()}/?.lua;{root.as_posix()}/?/init.lua"
        self._lua.globals().package.cpath = ""
        self._kernel = self._lua.execute(
            'return assert(loadfile(..., "t"))()', (root / "main.lua").as_posix()
        )
        self.reset(seed)

    def _call(self, name, *args):
        data = json.loads(self._kernel[name](*args))
        if not isinstance(data, dict):
            raise ContractMismatchError(f"Lua {name} did not return an object")
        return data

    def reset(self, seed: int = 20261205) -> dict:
        data = self._call("reset", seed)
        if data.get("ok") is not True:
            raise ContractMismatchError("Lua reset failed")
        self.run_id = uuid4().hex
        self._tick = data["snapshot"]["tick"]
        self._batches: dict[tuple[str, str], _Batch] = {}
        self._submitted: dict[str, tuple[str, str, str]] = {}
        self._submitted_packets: dict[str, str] = {}
        self._receipts: dict[str, LuaDecisionResult] = {}
        self._pending: list[str] = []
        self._active_requests: dict[str, str] = {}
        return data["snapshot"]

    def snapshot(self) -> dict:
        return self._call("get_snapshot")

    def sim_time_ms(self) -> int:
        return self._tick * DAY_MS

    def step_tick(self) -> dict:
        result = self._call("step_tick")
        self._tick = result["snapshot"]["tick"]
        for key in ("events", "woken_agents"):
            result[key] = _array(result[key])
        return result

    def submit_decree(self, text: str) -> dict:
        return self._call("submit_decree", text)

    def confirm_decree(self, decree_id: str, interpretation: dict) -> dict:
        return self._call("confirm_decree", decree_id, _json(interpretation))

    def make_packet(self, agent_id: str, *, trigger_type: str = "manual") -> DecisionPacket:
        if agent_id in self._active_requests.values():
            raise ContractMismatchError("agent_decision_in_flight: finish the current decision before generating another batch")
        source = self._call("generate_candidates", agent_id)
        if source.get("ok") is not True:
            raise ContractMismatchError(source.get("reason", "Lua rejected candidate generation"))
        if source["agent_id"] != agent_id:
            raise ContractMismatchError("Lua returned another agent's view")
        packet = packet_from_lua_source(source, run_id=self.run_id, trigger_type=trigger_type)
        guard, batch_id = source["version_guard"], packet.meta.candidate_set_id
        self._batches[(agent_id, batch_id)] = _Batch(
            packet.model_dump_json(), _json(guard), frozenset(c.id for c in packet.candidates)
        )
        agent_batches = [key for key in self._batches if key[0] == agent_id]
        for key in agent_batches[:-8]:
            self._batches.pop(key, None)
        return packet

    def begin_decision(self, request: DecisionRequest) -> None:
        if request.packet.meta.run_id != self.run_id:
            raise ContractMismatchError("wrong_run")
        agent_id = request.packet.meta.agent_id
        if agent_id in self._active_requests.values():
            raise ContractMismatchError("agent_decision_in_flight")
        result = self._call("begin_decision", request.request_id, agent_id)
        if result.get("ok") is not True:
            raise ContractMismatchError(result.get("reason", "begin_decision_failed"))
        self._active_requests[request.request_id] = agent_id

    def end_decision(self, request: DecisionRequest) -> None:
        if request.packet.meta.run_id != self.run_id:
            return
        try:
            result = self._call("end_decision", request.request_id)
            if result.get("ok") is not True:
                raise ContractMismatchError(result.get("reason", "end_decision_failed"))
        finally:
            self._active_requests.pop(request.request_id, None)

    def receipt(self, request_id: str) -> LuaDecisionResult | None:
        return self._receipts.get(request_id)

    def _result(self, request_id: str, data: dict, *, agent_id: str | None = None,
                candidate_id: str | None = None) -> LuaDecisionResult:
        if data.get("queued") is True and data.get("ok") is True:
            return LuaDecisionResult(self.run_id, request_id, "queued", data.get("reason"))
        if data.get("ok") is not True:
            return LuaDecisionResult(self.run_id, request_id, "rejected",
                                     data.get("reason", "lua_rejected"))
        entry = data.get("ledger_entry")
        correlated = (data.get("applied") is True and data.get("request_id") == request_id
                      and agent_id is not None and candidate_id is not None
                      and data.get("agent_id") == agent_id and data.get("candidate_id") == candidate_id)
        legacy = ("applied" not in data and isinstance(entry, dict)
                  and entry.get("request_id") == request_id and bool(entry.get("id")))
        if not correlated and not legacy:
            raise ContractMismatchError("Lua did not confirm the requested ledger entry")
        ledger_id = data.get("ledger_id") or (entry.get("id") if isinstance(entry, dict) else None)
        return LuaDecisionResult(self.run_id, request_id, "committed", ledger_id=ledger_id,
                                 reservation_ids=tuple(_array(data.get("reservation_ids", []))),
                                 agent_id=agent_id, candidate_id=candidate_id,
                                 proposal_id=data.get("proposal_id"))

    async def submit_choice(self, request: DecisionRequest, candidate_id: str) -> LuaDecisionResult:
        meta, req_id = request.packet.meta, request.request_id
        if meta.run_id != self.run_id:
            return LuaDecisionResult(meta.run_id, req_id, "rejected", "wrong_run")
        key = (meta.agent_id, meta.candidate_set_id)
        packet_json = request.packet.model_dump_json()
        fingerprint = (*key, candidate_id)
        if req_id in self._submitted:
            if (self._submitted[req_id] != fingerprint
                    or self._submitted_packets[req_id] != packet_json):
                raise ContractMismatchError("request ID reused for a different Lua choice or packet")
            return self._receipts[req_id]
        batch = self._batches.get(key)
        if batch is None or batch.packet_json != packet_json:
            raise ContractMismatchError("request does not match an issued Lua candidate batch")
        if candidate_id not in batch.candidate_ids:
            raise ContractMismatchError("candidate was not issued in this Lua batch")
        receipt = self._result(req_id, self._call(
            "apply_decision", req_id, meta.agent_id, candidate_id, batch.guard_json
        ), agent_id=meta.agent_id, candidate_id=candidate_id)
        self._submitted[req_id] = fingerprint
        self._submitted_packets[req_id] = packet_json
        self._receipts[req_id] = receipt
        if receipt.status == "queued":
            self._pending.append(req_id)
        return receipt

    def set_paused(self, paused: bool) -> ResumeResult:
        raw = self._call("set_paused", paused)
        if raw.get("ok") is not True or raw.get("paused") is not paused:
            raise ContractMismatchError("Lua pause state did not match the request")
        self._tick = raw["tick"]
        drained = raw["drained"]
        player = tuple(_array(drained["player_results"]))
        ai = _array(drained["ai_results"])
        if paused:
            if ai:
                raise ContractMismatchError("Lua drained AI while paused")
            return ResumeResult(player, ())
        indexed = {}
        if "decision_receipts" in drained:
            for link in _array(drained["decision_receipts"]):
                req_id, index = link.get("request_id"), link.get("ai_result_index")
                if req_id not in self._pending:
                    continue
                if req_id in indexed or type(index) is not int or not 1 <= index <= len(ai):
                    raise ContractMismatchError("invalid or duplicate Lua decision receipt index")
                agent_id, _, candidate_id = self._submitted[req_id]
                if (link.get("agent_id"), link.get("candidate_id")) != (agent_id, candidate_id):
                    raise ContractMismatchError("Lua decision receipt identity does not match")
                indexed[req_id] = ai[index - 1]
        else:
            if len(ai) != len(self._pending):
                raise ContractMismatchError("Lua resume result count does not match the AI queue")
            indexed = dict(zip(self._pending, ai, strict=True))
        if set(indexed) != set(self._pending):
            raise ContractMismatchError("Lua resume is missing a pending decision receipt")
        receipts = tuple(self._result(req_id, indexed[req_id],
                                      agent_id=self._submitted[req_id][0],
                                      candidate_id=self._submitted[req_id][2])
                         for req_id in self._pending)
        if any(result.status == "queued" for result in receipts):
            raise ContractMismatchError("Lua left an item queued after resume")
        self._receipts.update((result.request_id, result) for result in receipts)
        self._pending.clear()
        return ResumeResult(player, receipts)
