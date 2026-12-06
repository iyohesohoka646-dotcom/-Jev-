"""主体之间的消息。发送者身份与通信权限由宿主验证。"""

from __future__ import annotations

from pydantic import Field, model_validator

from .common import Envelope, Identifier, JsonObject, NonNegativeInt, VersionRef


class AgentMessage(Envelope):
    run_id: Identifier
    message_id: Identifier
    sender_id: Identifier
    receiver_id: Identifier
    message_type: Identifier
    created_sim_time_ms: NonNegativeInt
    expires_at_sim_time_ms: NonNegativeInt | None = None
    proposal_id: Identifier | None = None
    decree: VersionRef | None = None
    parent_event_id: Identifier | None = None
    payload: JsonObject = Field(default_factory=dict)

    @model_validator(mode="after")
    def check_references(self) -> AgentMessage:
        if (self.expires_at_sim_time_ms is not None
                and self.expires_at_sim_time_ms <= self.created_sim_time_ms):
            raise ValueError("message expiry must be after creation")
        if self.decree is not None and self.decree.kind != "decree":
            raise ValueError("decree reference must have kind='decree'")
        return self
