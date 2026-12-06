"""Offline demonstration only: this Python fixture is not the Lua engine."""
import asyncio
from pathlib import Path

from contract.decision import DecisionPacket, DecisionRequest, DecisionResult
from jev.client import FixedDecisionClient
from lua.bridge import DecisionReceipt
from scheduler.decision_runner import DecisionRunner

PROJECTS = {"industrial_007", "agricultural_004"}


def finance_packet(revision: int = 1, now: int = 0) -> DecisionPacket:
    packet = DecisionPacket.model_validate_json(
        Path(__file__).with_name("finance_packet.json").read_bytes()
    ).model_dump()
    packet["meta"].update(
        candidate_set_id=f"finance-v{revision}", snapshot_sim_time_ms=now,
        valid_until_sim_time_ms=now + 60000,
    )
    packet["meta"]["dependencies"][0]["revision"] = revision
    if revision >= 2:
        packet["candidates"] = [c for c in packet["candidates"] if c["id"] == "balanced"]
    return DecisionPacket.model_validate(packet)


class FakeTreasury:
    """Single-loop stub: no network, disk, Lua code or real settlements."""

    def __init__(self) -> None:
        self.run_id = "game-01"
        self.now = 0
        self.paused = False
        self.decree_revision = 1
        self.balance = 100
        self.accounts = dict.fromkeys(PROJECTS, 0)
        self._receipts: dict[tuple[str, str], DecisionReceipt] = {}
        self._queued: dict[tuple[str, str], tuple[DecisionRequest, str]] = {}
        self._reserved: dict[tuple[str, str], dict[str, int]] = {}

    def sim_time_ms(self) -> int:
        return self.now

    def advance(self, elapsed_sim_ms: int) -> None:
        if not self.paused:
            self.now += elapsed_sim_ms

    @property
    def reserved(self) -> int:
        return sum(sum(items.values()) for items in self._reserved.values())

    async def submit_choice(self, request: DecisionRequest, candidate_id: str) -> DecisionReceipt:
        key = (request.packet.meta.run_id, request.request_id)
        if key not in self._receipts:
            if key[0] != self.run_id:
                self._receipts[key] = DecisionReceipt(*key, "rejected", "wrong_run")
            elif self.paused:
                self._queued[key] = (request, candidate_id)
                self._receipts[key] = DecisionReceipt(*key, "queued")
            else:
                self._receipts[key] = self._apply(request, candidate_id)
        return self._receipts[key]

    def _apply(self, request: DecisionRequest, candidate_id: str) -> DecisionReceipt:
        meta = request.packet.meta
        key = (meta.run_id, request.request_id)
        if meta.run_id != self.run_id:
            return DecisionReceipt(*key, "rejected", "wrong_run")
        if meta.valid_until_sim_time_ms is not None and self.now >= meta.valid_until_sim_time_ms:
            return DecisionReceipt(*key, "rejected", "simulation_expiry")
        refs = {(r.kind, r.entity_id): r.revision for r in meta.dependencies}
        if refs != {("decree", "budget"): self.decree_revision}:
            return DecisionReceipt(*key, "rejected", "stale_decree")

        candidate = next((c for c in request.packet.candidates if c.id == candidate_id), None)
        if not candidate or meta.agent_id != "finance" or candidate.action != "reserve_budget_batch":
            return DecisionReceipt(*key, "rejected", "invalid_action")
        amounts = candidate.params.get("allocations")
        if (not isinstance(amounts, dict) or set(amounts) != PROJECTS
                or any(type(n) is not int or n <= 0 for n in amounts.values())):
            return DecisionReceipt(*key, "rejected", "invalid_allocations")
        if amounts["agricultural_004"] < (50 if self.decree_revision >= 2 else 40):
            return DecisionReceipt(*key, "rejected", "agriculture_floor")
        if sum(amounts.values()) > self.balance - self.reserved:
            return DecisionReceipt(*key, "rejected", "insufficient_budget")
        self._reserved[key] = dict(amounts)
        return DecisionReceipt(*key, "committed")

    def resume(self, *, confirmed_revision: int | None = None) -> list[DecisionReceipt]:
        # A confirmed player revision takes priority over queued AI submissions.
        if confirmed_revision is not None:
            self.decree_revision = confirmed_revision
        self.paused = False
        receipts = []
        for key, (request, candidate_id) in self._queued.items():
            receipt = self._apply(request, candidate_id)
            self._receipts[key] = receipt
            receipts.append(receipt)
        self._queued.clear()
        return receipts

    def settle(self, request_id: str) -> bool:
        if self.paused:
            return False
        amounts = self._reserved.pop((self.run_id, request_id), None)
        if amounts is None:
            return False
        self.balance -= sum(amounts.values())
        for project, amount in amounts.items():
            self.accounts[project] += amount
        return True


class GatedDecisionClient(FixedDecisionClient):
    def __init__(self) -> None:
        super().__init__("balanced")
        self.started = asyncio.Event()
        self.release = asyncio.Event()

    async def decide(self, request: DecisionRequest) -> DecisionResult:
        self.started.set()
        await self.release.wait()
        return await super().decide(request)


async def demo() -> None:
    treasury = FakeTreasury()
    client = GatedDecisionClient()
    runner = DecisionRunner(client, treasury, lambda e: print(e.model_dump_json()))
    pending = asyncio.create_task(runner.run(finance_packet(), request_id="old"))
    await client.started.wait()
    treasury.advance(120)
    treasury.paused = True
    client.release.set()
    queued = await pending
    print("paused ->", queued.receipt, "balance:", treasury.balance)
    print("resume with revised decree ->", treasury.resume(confirmed_revision=2))
    outcome = await runner.run(finance_packet(2, treasury.now), request_id="fresh")
    print("new decision ->", outcome.receipt, "reserved:", treasury.reserved)
    print("settlement:", treasury.settle("fresh"), "repeat:", treasury.settle("fresh"))
    print("treasury:", treasury.balance, "accounts:", treasury.accounts)


if __name__ == "__main__":
    asyncio.run(demo())
