"""B阶段第一步：共享数据协议。公开入口集中在这里。"""

from .common import ContractMismatchError, ErrorInfo, VersionRef
from .decision import (
    AgentContext, Candidate, DecisionFailure, DecisionMeta, DecisionPacket,
    DecisionRequest, DecisionResult, DecisionState, DecisionSuccess, DecisionTask,
    Forecast, PolicyContext, make_request, parse_decision_result,
    resolve_candidate, validate_result_against_request,
)
from .message import AgentMessage
from .decree import DecreeDraft
from .command import (
    ConfirmDecree, PauseGame, PlayerAction, PlayerCommand, ResetGame,
    ResumeGame, RevokeDecree, SubmitDecreeText,
)
from .event import GameEvent, RuntimeEvent, WorldEvent, parse_game_event
from .native import packet_from_lua_source, draft_from_lua, world_event_from_lua

__all__ = [
    "ContractMismatchError", "ErrorInfo", "VersionRef", "AgentContext",
    "Candidate", "DecisionFailure", "DecisionMeta", "DecisionPacket",
    "DecisionRequest", "DecisionResult", "DecisionState", "DecisionSuccess",
    "DecisionTask", "Forecast", "PolicyContext", "make_request",
    "parse_decision_result", "resolve_candidate", "validate_result_against_request",
    "AgentMessage", "DecreeDraft", "ConfirmDecree", "PauseGame", "PlayerAction",
    "PlayerCommand", "ResetGame", "ResumeGame", "RevokeDecree", "SubmitDecreeText",
    "GameEvent", "RuntimeEvent", "WorldEvent", "parse_game_event",
    "packet_from_lua_source", "draft_from_lua", "world_event_from_lua",
]
