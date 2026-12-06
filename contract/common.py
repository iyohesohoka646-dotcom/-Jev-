"""共享协议类型。这里只验证数据形状，不验证游戏中的权限和资源。"""

from __future__ import annotations

import math
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, JsonValue


def _not_blank(value: str) -> str:
    if not value.strip():
        raise ValueError("text must contain a non-whitespace character")
    return value  # 原文保留，不自动删除玩家输入的空格。


def _json_only(value: Any) -> Any:
    """拒绝 Python 对象、非字符串键、NaN/Infinity 和循环引用。"""
    active: set[int] = set()

    def visit(item: Any) -> None:
        if item is None or type(item) in (str, bool, int):
            return
        if type(item) is float:
            if not math.isfinite(item):
                raise ValueError("JSON numbers must be finite")
            return
        if type(item) not in (dict, list):
            raise ValueError("payload values must be JSON objects, arrays or scalars")
        identity = id(item)
        if identity in active:
            raise ValueError("JSON payload must not contain a cycle")
        active.add(identity)
        try:
            if isinstance(item, dict):
                for key, child in item.items():
                    if type(key) is not str:
                        raise ValueError("JSON object keys must be strings")
                    visit(child)
            else:
                for child in item:
                    visit(child)
        finally:
            active.remove(identity)

    visit(value)
    return value


Identifier = Annotated[
    str,
    Field(strict=True, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.:-]*$"),
]
Text = Annotated[str, Field(strict=True, min_length=1), AfterValidator(_not_blank)]
NonNegativeInt = Annotated[int, Field(strict=True, ge=0)]
PositiveInt = Annotated[int, Field(strict=True, gt=0)]
NonNegativeFloat = Annotated[float, Field(strict=True, ge=0, allow_inf_nan=False)]
Probability = Annotated[float, Field(strict=True, ge=0, le=1, allow_inf_nan=False)]
JsonObject = Annotated[dict[str, JsonValue], BeforeValidator(_json_only)]


class ContractModel(BaseModel):
    """禁止未知字段和隐式类型转换；frozen 不会深度冻结嵌套容器。"""

    model_config = ConfigDict(
        extra="forbid",
        strict=True,
        frozen=True,
        validate_default=True,
        revalidate_instances="always",
        allow_inf_nan=False,
    )


class Envelope(ContractModel):
    schema_version: Literal["1.0"] = "1.0"


class VersionRef(ContractModel):
    """相关实体版本。例如 kind='decree', entity_id='decree_003'。"""

    kind: Identifier
    entity_id: Identifier
    revision: NonNegativeInt


class ErrorInfo(ContractModel):
    code: Identifier
    message: Text
    retryable: bool = False


class ContractMismatchError(ValueError):
    """数据形状正确，但不能关联到指定请求。"""
