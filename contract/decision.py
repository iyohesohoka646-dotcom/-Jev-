"""Lua 决策包、B 请求、标准化模型结果及纯关联校验。"""

from __future__ import annotations

import math
from typing import Annotated, Literal

from pydantic import Field, TypeAdapter, model_validator

from .common import (
    ContractMismatchError, ContractModel, Envelope, ErrorInfo, Identifier,
    JsonObject, NonNegativeFloat, NonNegativeInt, PositiveInt, Probability,
    Text, VersionRef,
)


class AgentContext(ContractModel):
    name: Text
    role: Text
    preferences: JsonObject = Field(default_factory=dict)
    profile: JsonObject = Field(default_factory=dict)


class DecisionTask(ContractModel):
    kind: Identifier
    trigger_type: Identifier
    description: Text
    trigger_event_id: Identifier | None = None


class PolicyContext(ContractModel):
    goals: list[Text] = Field(min_length=1)
    priorities: list[Text] = Field(default_factory=list)
    hard_constraints: JsonObject = Field(default_factory=dict)
    original_text: Text | None = None
    soft_priorities: JsonObject = Field(default_factory=dict)
    directives: list[JsonObject] = Field(default_factory=list)


class DecisionState(ContractModel):
    """observation 只能含该主体可见的信息，由 Lua 负责过滤。"""

    agent: AgentContext
    decision: DecisionTask
    policy: PolicyContext
    observation: JsonObject
    execution_context: JsonObject = Field(default_factory=dict)


class Forecast(ContractModel):
    """可选估算，明确方法和游戏时间范围；不能当成已发生事实。"""

    method: Text
    horizon_sim_ms: PositiveInt
    estimates: JsonObject


class Candidate(ContractModel):
    id: Identifier
    description: Text
    action: Identifier
    params: JsonObject
    known_effects: JsonObject = Field(default_factory=dict)
    forecast: Forecast | None = None
    context: JsonObject = Field(default_factory=dict)


class DecisionMeta(ContractModel):
    run_id: Identifier
    agent_id: Identifier
    candidate_set_id: Identifier
    snapshot_sim_time_ms: NonNegativeInt
    dependencies: list[VersionRef] = Field(default_factory=list)
    valid_until_sim_time_ms: NonNegativeInt | None = None

    @model_validator(mode="after")
    def check_meta(self) -> DecisionMeta:
        refs = [(r.kind, r.entity_id) for r in self.dependencies]
        if len(refs) != len(set(refs)):
            raise ValueError("dependencies must not repeat the same entity")
        if (self.valid_until_sim_time_ms is not None
                and self.valid_until_sim_time_ms <= self.snapshot_sim_time_ms):
            raise ValueError("valid_until_sim_time_ms must be after the snapshot")
        return self


class DecisionPacket(Envelope):
    """Lua -> B。所有候选和观察必须来自同一快照。"""

    meta: DecisionMeta
    state: DecisionState
    candidates: list[Candidate] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_candidates(self) -> DecisionPacket:
        ids = [candidate.id for candidate in self.candidates]
        if len(ids) != len(set(ids)):
            raise ValueError("candidate IDs must be unique within a candidate set")
        return self


class DecisionRequest(Envelope):
    """B 的请求记录。timeout_ms 是现实耗时，与暂停的游戏时钟无关。"""

    request_id: Identifier
    created_at_unix_ms: NonNegativeInt
    timeout_ms: PositiveInt
    packet: DecisionPacket


class _ResultBase(Envelope):
    # 这些关联字段由 B 从请求记录复制，不让 Jev 生成。
    run_id: Identifier
    request_id: Identifier
    agent_id: Identifier
    candidate_set_id: Identifier
    elapsed_ms: NonNegativeFloat | None = None


class DecisionSuccess(_ResultBase):
    """仅表示已选出候选，不表示 Lua 已批准、扣款或执行。"""

    status: Literal["ok"] = "ok"
    candidate_id: Identifier
    model: Text
    probabilities: dict[Identifier, Probability] | None = None
    confidence: Probability | None = None

    @model_validator(mode="after")
    def check_distribution(self) -> DecisionSuccess:
        if self.probabilities is not None:
            if not self.probabilities:
                raise ValueError("probabilities must be omitted or non-empty")
            if self.candidate_id not in self.probabilities:
                raise ValueError("probabilities must include the selected candidate")
            if not math.isclose(sum(self.probabilities.values()), 1.0,
                                rel_tol=0.0, abs_tol=1e-6):
                raise ValueError("probabilities must sum to 1 within 1e-6")
        return self


class DecisionFailure(_ResultBase):
    status: Literal["error", "timeout", "cancelled"]
    error: ErrorInfo


DecisionResult = Annotated[
    DecisionSuccess | DecisionFailure,
    Field(discriminator="status"),
]
DECISION_RESULT_ADAPTER = TypeAdapter(DecisionResult)


def parse_decision_result(data: dict | str | bytes) -> DecisionResult:
    """DecisionResult 是判别联合，使用此函数读取字典或 JSON。"""
    if isinstance(data, (str, bytes)):
        return DECISION_RESULT_ADAPTER.validate_json(data)
    return DECISION_RESULT_ADAPTER.validate_python(data)


def make_request(
    packet: DecisionPacket,
    *,
    request_id: str,
    created_at_unix_ms: int,
    timeout_ms: int,
) -> DecisionRequest:
    """建立独立快照。ID 和时钟由调用方提供，协议层不读取当前时间。"""
    checked = DecisionPacket.model_validate(packet)
    detached = DecisionPacket.model_validate_json(checked.model_dump_json())
    return DecisionRequest(
        request_id=request_id,
        created_at_unix_ms=created_at_unix_ms,
        timeout_ms=timeout_ms,
        packet=detached,
    )


def validate_result_against_request(
    request: DecisionRequest, result: DecisionResult,
) -> None:
    """只检查关联关系。权限、当前资源、过期与重复提交仍由调度器/Lua检查。"""
    request = DecisionRequest.model_validate(request)
    result = DECISION_RESULT_ADAPTER.validate_python(result)
    expected = {
        "run_id": request.packet.meta.run_id,
        "request_id": request.request_id,
        "agent_id": request.packet.meta.agent_id,
        "candidate_set_id": request.packet.meta.candidate_set_id,
    }
    for field, value in expected.items():
        if getattr(result, field) != value:
            raise ContractMismatchError(f"result {field} does not match the request")
    if isinstance(result, DecisionSuccess):
        candidate_ids = {c.id for c in request.packet.candidates}
        if result.candidate_id not in candidate_ids:
            raise ContractMismatchError("selected candidate was not in this request")
        if (result.probabilities is not None
                and set(result.probabilities) != candidate_ids):
            raise ContractMismatchError("probability keys must match this candidate set")


def resolve_candidate(request: DecisionRequest, result: DecisionResult) -> Candidate:
    """取回 Lua 原候选的一份副本；这里不执行动作。"""
    validate_result_against_request(request, result)
    if not isinstance(result, DecisionSuccess):
        raise ContractMismatchError("a failed or cancelled result has no candidate")
    for candidate in request.packet.candidates:
        if candidate.id == result.candidate_id:
            return Candidate.model_validate_json(candidate.model_dump_json())
    raise ContractMismatchError("candidate not found")  # 防御性分支。
