"""Pure mappings from A's native JSON. These functions never create or change a world.

Native hard-constraint arrays are carried as {"rules": [...]} in the existing
object field. Native decree version (including 0) is independent of the host's
positive confirmation draft_revision. Scope and weighted soft priorities remain
explicit, and each original directive is retained rather than flattened away.
"""
from __future__ import annotations

import hashlib
import json

from pydantic import TypeAdapter

from .common import ContractMismatchError, JsonObject
from .decision import DecisionPacket
from .decree import DecreeDraft
from .event import WorldEvent

DAY_MS = 86_400_000
_JSON_OBJECT = TypeAdapter(JsonObject)


def _copy(value: dict) -> dict:
    checked = _JSON_OBJECT.validate_python(value)
    return json.loads(json.dumps(checked, ensure_ascii=False, allow_nan=False))


def lua_array(value, *, field: str = "sequence") -> list:
    if value == {} or value is None:
        return []
    if not isinstance(value, list):
        raise ContractMismatchError(f"{field} must be a Lua sequence")
    return value


def _object(value, field):
    if not isinstance(value, dict):
        raise ContractMismatchError(f"{field} must be an object")
    return value


def _texts(value) -> list[str]:
    return [v for v in lua_array(value) if isinstance(v, str) and v.strip()]


def _normalize_decree(native: dict) -> dict:
    decree = _copy(native)
    decree["goals"] = lua_array(decree.get("goals"), field="goals")
    decree["hard_constraints"] = lua_array(decree.get("hard_constraints"), field="hard_constraints")
    decree["soft_priorities"] = _object(decree.get("soft_priorities", {}), "soft_priorities")
    scope = _object(decree.get("scope", {}), "scope")
    decree["scope"] = {**scope, "agents": lua_array(scope.get("agents")),
                       "regions": lua_array(scope.get("regions"))}
    return decree


def packet_from_lua_source(source: dict, *, run_id: str,
                           trigger_type: str = "manual") -> DecisionPacket:
    """Convert one generate_candidates response; retain the native guard on the host."""
    source = _copy(source)
    if source.get("ok") is not True:
        raise ContractMismatchError(source.get("reason", "Lua rejected candidate generation"))
    agent_id = source["agent_id"]
    view = _object(source["view"], "view")
    if view.get("agent_id") != agent_id:
        raise ContractMismatchError("Lua returned another agent's view")
    guard = _object(source["version_guard"], "version_guard")
    candidates = lua_array(source["candidates"], field="candidates")
    if not candidates:
        raise ContractMismatchError("Lua returned no legal candidates")
    visible = _object(view.get("visible_state", {}), "visible_state")
    profile = _object(view.get("context", {}), "context")
    directives = [_normalize_decree(d) for d in lua_array(visible.get("active_decrees"))]
    relevant = guard.get("relevant_decrees")
    if isinstance(relevant, dict):
        # A computes applicability from candidate actor/targets and decree scope.
        # The complete visible list remains in observation for contextual evidence.
        directives = [decree for decree in directives if decree.get("id") in relevant]
    goals, rules, priorities, weights, originals = [], [], [], {}, []
    for decree in directives:
        goals.extend(_texts(decree["goals"]))
        rules.extend({"decree_id": decree.get("id"), "rule": rule,
                      "scope": decree["scope"]} for rule in decree["hard_constraints"])
        # All weights and scopes remain in directives. This summary uses the
        # strongest visible weight, so a later weaker preference does not erase it.
        for name, weight in decree["soft_priorities"].items():
            if type(weight) not in (int, float):
                raise ContractMismatchError("soft-priority weights must be numeric")
            weights[name] = max(weights.get(name, 0), weight)
            priorities.append(name)
        if isinstance(decree.get("raw_text"), str) and decree["raw_text"].strip():
            originals.append(decree["raw_text"])
    goals = list(dict.fromkeys(goals or _texts(profile.get("objectives"))
                               or _texts(profile.get("responsibilities"))
                               or ["履行主体职责并维护可见资源与正在执行的计划。"]))
    dependencies = []
    if isinstance(relevant, dict):
        dependencies = [{"kind": "decree", "entity_id": key, "revision": revision}
                        for key, revision in sorted(relevant.items())]
    elif "decree_version" in guard:
        # Compatibility for older A snapshots that did not emit local dependencies.
        dependencies = [{"kind": "decree", "entity_id": "world",
                         "revision": guard["decree_version"]}]
    mapped = []
    for item in candidates:
        mapped.append({
            "id": item["candidate_id"], "description": item["label"],
            "action": item["action_type"], "params": item["params"],
            "known_effects": item.get("known_effects", {}),
            "forecast": item.get("forecast"),
            "context": {key: value for key, value in item.items()
                        if key not in {"candidate_id", "label", "action_type", "params",
                                       "known_effects", "forecast"}},
        })
    return DecisionPacket.model_validate({
        "meta": {"run_id": run_id, "agent_id": agent_id,
                 "candidate_set_id": f"lua-{guard['candidate_batch_id']}",
                 "snapshot_sim_time_ms": view["tick"] * DAY_MS,
                 "dependencies": dependencies},
        "state": {
            "agent": {"name": view["agent_name"],
                      "role": "；".join(_texts(profile.get("responsibilities"))) or agent_id,
                      "preferences": profile.get("personality", {}), "profile": profile},
            "decision": {"kind": "select_candidate", "trigger_type": trigger_type,
                         "description": "根据当前职责、可见事实、政策范围与权重选择一个原始候选。"},
            "policy": {"goals": goals, "priorities": list(dict.fromkeys(priorities)),
                       "hard_constraints": {"rules": rules}, "soft_priorities": weights,
                       "directives": directives,
                       "original_text": "\n".join(originals) or None},
            "observation": view,
            "execution_context": {"activation": source.get("activation", {})},
        }, "candidates": mapped,
    })


def draft_from_lua(native: dict, *, run_id: str, draft_revision: int,
                   interpretation: dict | None = None) -> DecreeDraft:
    """Map a raw native draft plus optional reviewed interpretation, without activation."""
    native = _copy(native)
    original = _object(native.get("decree", native), "decree")
    combined = {**original, **(_copy(interpretation) if interpretation is not None else {})}
    decree = _normalize_decree(combined)
    return DecreeDraft(
        run_id=run_id, draft_id=original["id"], draft_revision=draft_revision,
        issuer_id=original.get("issuer", "player_leader"), original_text=original["raw_text"],
        summary=original["raw_text"], target_ids=decree["scope"]["agents"],
        goals=decree["goals"], priorities=list(decree["soft_priorities"]),
        hard_constraints={"rules": decree["hard_constraints"]}, scope=decree["scope"],
        soft_priorities=decree["soft_priorities"], native_version=original.get("version", 0),
        interpretation_status="ready" if interpretation is not None else "pending",
        parameters={key: value for key, value in decree.items()
                    if key not in {"id", "raw_text", "issuer", "scope", "goals",
                                   "hard_constraints", "soft_priorities"}},
    )


def world_event_from_lua(native: dict, *, run_id: str,
                         event_id: str | None = None) -> WorldEvent:
    """Map trusted Lua facts; callers should supply a cursor ID if A has no event ID."""
    native = _copy(native)
    if native.get("source") not in (None, "lua"):
        raise ContractMismatchError("a runtime event is not a Lua world fact")
    tick = native.get("tick", 0)
    if type(tick) is not int or tick < 0:
        raise ContractMismatchError("event tick must be a nonnegative game day")
    fingerprint = hashlib.sha256(json.dumps(native, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:24]
    return WorldEvent(
        run_id=run_id, event_id=event_id or native.get("id") or f"lua-{fingerprint}",
        event_type=native.get("type", native.get("event_type")), sim_time_ms=tick * DAY_MS,
        actor_id=native.get("actor_id") or native.get("actor") or None,
        request_id=native.get("request_id") or None,
        parent_event_id=native.get("parent_event_id") or None,
        payload=native,
    )
