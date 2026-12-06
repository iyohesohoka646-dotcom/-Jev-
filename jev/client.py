"""Injectable decision adapter; the offline adapter never accesses the network."""
import asyncio
from typing import Protocol

from contract.decision import DecisionRequest, DecisionResult, DecisionSuccess


class DecisionClient(Protocol):
    async def decide(self, request: DecisionRequest) -> DecisionResult: ...


class FixedDecisionClient:
    def __init__(self, candidate_id: str, delay_s: float = 0):
        self.candidate_id = candidate_id
        self.delay_s = delay_s

    async def decide(self, request: DecisionRequest) -> DecisionResult:
        await asyncio.sleep(self.delay_s)
        return DecisionSuccess(
            run_id=request.packet.meta.run_id,
            request_id=request.request_id,
            agent_id=request.packet.meta.agent_id,
            candidate_set_id=request.packet.meta.candidate_set_id,
            candidate_id=self.candidate_id,
            model="offline-fixed",
        )
