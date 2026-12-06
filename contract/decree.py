"""可供玩家确认的一份政令解释。草案本身不表示政令已经生效。"""

from __future__ import annotations

from typing import Literal

from pydantic import Field, model_validator

from .common import Envelope, Identifier, JsonObject, NonNegativeInt, PositiveInt, Text, VersionRef


class DecreeDraft(Envelope):
    run_id: Identifier
    draft_id: Identifier
    draft_revision: PositiveInt
    issuer_id: Identifier
    original_text: Text
    summary: Text
    # Empty targets mean a global scope; an uninterpreted native draft has no goals yet.
    target_ids: list[Identifier] = Field(default_factory=list)
    goals: list[Text] = Field(default_factory=list)
    priorities: list[Text] = Field(default_factory=list)
    hard_constraints: JsonObject = Field(default_factory=dict)
    parameters: JsonObject = Field(default_factory=dict)
    revises: VersionRef | None = None
    native_version: NonNegativeInt = 0
    interpretation_status: Literal["pending", "ready"] = "ready"
    scope: JsonObject = Field(default_factory=dict)
    soft_priorities: JsonObject = Field(default_factory=dict)

    @model_validator(mode="after")
    def check_draft(self) -> DecreeDraft:
        if len(self.target_ids) != len(set(self.target_ids)):
            raise ValueError("draft target IDs must be unique")
        if self.revises is not None and self.revises.kind != "decree":
            raise ValueError("revises must refer to a decree")
        return self
