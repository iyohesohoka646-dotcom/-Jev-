"""Explicit, reproducible local game rules. This module never claims to be Jev."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import math

from contract.decision import Candidate, DecisionRequest, DecisionSuccess

LOCAL_MODEL = "local-rules-v1"


@dataclass(frozen=True)
class LocalSelection:
    result: DecisionSuccess
    reason: str
    scores: dict[str, float]


def _number(value, default=0.0):
    return float(value) if type(value) in (int, float) and math.isfinite(value) else default


def _success(request, candidate):
    meta = request.packet.meta
    return DecisionSuccess(run_id=meta.run_id, request_id=request.request_id,
                           agent_id=meta.agent_id, candidate_set_id=meta.candidate_set_id,
                           candidate_id=candidate.id, model=LOCAL_MODEL)


def _review_choice(request: DecisionRequest) -> LocalSelection | None:
    candidates = request.packet.candidates
    reviews = [c for c in candidates if c.action == "plan_review" and (
        c.params.get("plan_status") in ("REVIEW_REQUIRED", "BLOCKED")
        or c.params.get("decision") == "resume"
        or c.params.get("decision") in ("continue", "stop")
    )]
    if not reviews:
        return None
    reviews.sort(key=lambda c: (c.params.get("plan_status") != "REVIEW_REQUIRED",
                                c.params.get("decision") not in ("continue", "stop")))
    # A issues one plan's review at a time; don't mix alternatives from other plans.
    first = reviews[0]
    reviews = [c for c in reviews if c.params.get("plan_id") == first.params.get("plan_id")]
    by_action = {c.params.get("decision"): c for c in reviews}
    hints = first.context.get("decision_hints", {})
    hints = hints if isinstance(hints, dict) else {}
    probability = min(1.0, max(0.0, _number(first.params.get("stop_probability",
                                          hints.get("stop_probability")), 0.5)))
    factors = first.params.get("influence_factors", hints.get("influence_factors", {}))
    scores = {c.id: 0.0 for c in candidates}
    if "continue" in by_action and "stop" in by_action:
        seed = "|".join(str(v) for v in (
            "local-plan-review-v1", request.packet.meta.run_id,
            request.packet.meta.agent_id, first.params.get("plan_id"),
            first.params.get("review_id"),
        ))
        draw = int.from_bytes(hashlib.sha256(seed.encode()).digest()[:8], "big") / 2**64
        chosen = by_action["stop" if draw < probability else "continue"]
        scores[by_action["stop"].id] = probability
        scores[by_action["continue"].id] = 1 - probability
        reason = (f"本地规则：已开工项目复核；停工概率 {probability:.3f}，"
                  f"稳定抽样 {draw:.3f}，选择 {chosen.params['decision']}。"
                  f"因子={json.dumps(factors, ensure_ascii=False, sort_keys=True)}")
        return LocalSelection(_success(request, chosen), reason, scores)
    # Cancellation is an explicit resource/blockage decision, never the random
    # third branch of the continue/stop policy review.
    resource_blocked = first.params.get("blocked_kind") == "resource"
    blocked_since = first.params.get("blocked_since_tick", first.params.get("blocked_since"))
    elapsed = max(0, _number(request.packet.state.observation.get("tick")) - _number(blocked_since)) if blocked_since is not None else 0
    blocked_ticks = _number(first.params.get("blocked_ticks"), elapsed)
    unrecoverable = first.params.get("unrecoverable") is True
    if resource_blocked and "cancel" in by_action and (blocked_ticks >= 3 or unrecoverable):
        chosen = by_action["cancel"]
        reason = f"本地规则：项目资源不足已持续 {blocked_ticks:g} 个游戏日或明确无法恢复，选择 A 的取消候选。"
    elif resource_blocked and "wait" in by_action:
        chosen = by_action["wait"]
        reason = f"本地规则：资源不足仅持续 {blocked_ticks:g} 个游戏日，等待供给恢复，保留项目及剩余预算。"
    elif "wait" in by_action and "resume" not in by_action:
        chosen = by_action["wait"]
        reason = "本地规则：当前恢复条件尚未满足，等待资源或政策条件变化，保留项目。"
    elif "resume" in by_action:
        chosen = by_action["resume"]
        reason = "本地规则：A 已提供当前政策允许的恢复方案，恢复已有项目。"
    elif "stop" in by_action:
        chosen = by_action["stop"]
        reason = "本地规则：暂停已有项目，保留后续复核机会。"
    elif "continue" in by_action:
        chosen = by_action["continue"]
        reason = "本地规则：选择已有项目的合法继续方案。"
    else:
        chosen = reviews[0]
        reason = "本地规则：选择 A 提供的明确项目处置方案。"
    scores[chosen.id] = 1.0
    return LocalSelection(_success(request, chosen), reason, scores)


def select_local(request: DecisionRequest) -> LocalSelection:
    packet = request.packet
    if len(packet.candidates) == 1:
        candidate = packet.candidates[0]
        return LocalSelection(_success(request, candidate),
                              "本地规则：仅有一个 A 提供的候选，无需调用模型；执行前仍由 Lua 复核。",
                              {candidate.id: 1.0})
    review = _review_choice(request)
    if review is not None:
        return review
    weights = packet.state.policy.soft_priorities
    goals = set(packet.state.policy.goals)
    industrial = _number(weights.get("industrial_priority"),
                         1.0 if "boost_industrial_output" in goals else 0.5)
    food = _number(weights.get("food_security_priority"),
                   1.0 if "ensure_food_supply" in goals else 0.5)
    discipline = _number(weights.get("fiscal_discipline"), 0.4)
    risk = _number(packet.state.agent.preferences.get("risk_aversion"), 0.5)
    scores = {}
    for candidate in packet.candidates:
        p, action = candidate.params, candidate.action
        score = 0.0
        if action == "budget_allocation":
            allocations = p.get("allocations", {})
            allocations = allocations if isinstance(allocations, dict) else {}
            industry_amount = _number(allocations.get("ministry_industry"))
            food_amount = _number(allocations.get("ministry_agriculture"))
            score = industrial * industry_amount + food * food_amount
            score -= discipline * _number(p.get("fiscal_spend")) * 0.05
            score += min(industry_amount, food_amount) * 0.05
        elif action == "contract_org":
            score = _number(p.get("amount")) * (1.0 - risk * 0.5)
        elif action == "produce_invest":
            score = 1.0 + _number(p.get("labor_effort"))
            if p.get("mode") in ("invest", "expand", "expansion"):
                score += 1.0 - risk
        elif action in ("loan", "loan_repayment"):
            # A supplies lawful credit terms and current balances; local rules
            # prefer repayment and smaller new debt when multiple terms exist.
            score = (2.0 if action == "loan_repayment" else 1.0)
            amount = _number(p.get("amount", p.get("repayment_amount", p.get("principal", p.get("credit_amount")))))
            score += amount * (0.01 if action == "loan_repayment" else -0.01 * (1 + risk))
        elif action == "info_report":
            score = 0.1
        hints = candidate.context.get("decision_hints", {})
        if isinstance(hints, dict):
            score += _number(hints.get("local_score"))
        scores[candidate.id] = round(score, 8)
    chosen = max(packet.candidates, key=lambda c: (scores[c.id], c.id))
    reason = ("本地规则：按政策权重、主体风险偏好及候选资源参数评分；"
              f"工业权重={industrial:g}，粮食权重={food:g}，财政纪律={discipline:g}，"
              f"风险厌恶={risk:g}；选择 {chosen.id}，得分={scores[chosen.id]:g}。")
    return LocalSelection(_success(request, chosen), reason, scores)


class LocalDecisionClient:
    async def decide(self, request: DecisionRequest) -> DecisionSuccess:
        return select_local(request).result
