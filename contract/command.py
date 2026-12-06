"""玩家操作。确认草案只引用ID和版本，不能重新上传任意生效参数。"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, model_validator

from .common import ContractModel, Envelope, Identifier, PositiveInt, Text, VersionRef


class SubmitDecreeText(ContractModel):
    type: Literal["submit_decree_text"] = "submit_decree_text"
    text: Text
    revises: VersionRef | None = None

    @model_validator(mode="after")
    def decree_reference(self) -> SubmitDecreeText:
        if self.revises is not None and self.revises.kind != "decree":
            raise ValueError("revises must refer to a decree")
        return self


class ConfirmDecree(ContractModel):
    type: Literal["confirm_decree"] = "confirm_decree"
    draft_id: Identifier
    draft_revision: PositiveInt


class RevokeDecree(ContractModel):
    type: Literal["revoke_decree"] = "revoke_decree"
    decree: VersionRef

    @model_validator(mode="after")
    def decree_reference(self) -> RevokeDecree:
        if self.decree.kind != "decree":
            raise ValueError("decree must have kind='decree'")
        return self


class PauseGame(ContractModel):
    type: Literal["pause"] = "pause"


class ResumeGame(ContractModel):
    type: Literal["resume"] = "resume"


class ResetGame(ContractModel):
    # 命令仍引用当前run_id；下一局run_id由A在重置成功时生成。
    type: Literal["reset"] = "reset"
    scenario_id: Identifier
    seed: int | None = None


PlayerAction = Annotated[
    SubmitDecreeText | ConfirmDecree | RevokeDecree | PauseGame | ResumeGame | ResetGame,
    Field(discriminator="type"),
]


class PlayerCommand(Envelope):
    run_id: Identifier
    command_id: Identifier
    player_id: Identifier
    action: PlayerAction
