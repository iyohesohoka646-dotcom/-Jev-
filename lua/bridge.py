"""Transport-independent B -> Lua boundary. No simulation in this module."""
from dataclasses import dataclass
from typing import Literal, Protocol

from contract.decision import DecisionRequest


@dataclass(frozen=True)
class DecisionReceipt:
    run_id: str
    request_id: str
    status: Literal["queued", "committed", "rejected"]
    reason: str | None = None


class LuaBridge(Protocol):
    def sim_time_ms(self) -> int: ...

    async def submit_choice(self, request: DecisionRequest, candidate_id: str) -> DecisionReceipt:
        """Register (run_id, request_id) once; queue during pause.

        On application, resolve the original candidate and check the current run,
        dependencies, simulation expiry, permissions and spendable resources.
        Reusing the same key returns the existing receipt, not a second mutation.
        """
        ...
