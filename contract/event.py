"""Lua事实事件与B运行事件使用不同source；来源仍需由可信通道保证。"""

from typing import Annotated, Literal

from pydantic import Field, TypeAdapter

from .common import Envelope, Identifier, JsonObject, NonNegativeInt


class _EventBase(Envelope):
    run_id: Identifier
    event_id: Identifier
    event_type: Identifier
    sim_time_ms: NonNegativeInt
    parent_event_id: Identifier | None = None
    actor_id: Identifier | None = None
    request_id: Identifier | None = None
    command_id: Identifier | None = None
    payload: JsonObject = Field(default_factory=dict)


class WorldEvent(_EventBase):
    """由A经可信接口输出，如plan_committed或budget_reserved。"""

    source: Literal["lua"] = "lua"


class RuntimeEvent(_EventBase):
    """B的调用过程，如decision_started、decision_received或decision_queued。"""

    source: Literal["backend"] = "backend"


GameEvent = Annotated[WorldEvent | RuntimeEvent, Field(discriminator="source")]
GAME_EVENT_ADAPTER = TypeAdapter(GameEvent)


def parse_game_event(data: dict | str | bytes) -> GameEvent:
    if isinstance(data, (str, bytes)):
        return GAME_EVENT_ADAPTER.validate_json(data)
    return GAME_EVENT_ADAPTER.validate_python(data)
