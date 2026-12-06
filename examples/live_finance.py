"""Run one real Lua fiscal decision with a fixed, offline choice."""
import asyncio
import json

from jev.client import FixedDecisionClient
from lua.live_bridge import LiveLuaBridge
from scheduler.decision_runner import DecisionRunner

FINANCE = "ministry_finance"
BALANCED = "cand_alloc_50_50"
DIRECTIVE = {
    "goals": ["boost_industrial_output", "ensure_food_supply"],
    "hard_constraints": [
        {"type": "max_tax_rate", "limit": 0.15},
        {"type": "min_food_budget", "limit": 35},
    ],
    "duration_ticks": 90,
}


def submit_directive(bridge: LiveLuaBridge, text: str) -> dict:
    draft = bridge.submit_decree(text)
    if draft.get("status") != "pending_interpretation" or not draft.get("decree", {}).get("id"):
        raise RuntimeError(f"Lua could not create directive: {draft.get('reason', draft.get('status'))}")
    result = bridge.confirm_decree(draft["decree"]["id"], DIRECTIVE)
    if not result.get("ok"):
        raise RuntimeError(f"Lua could not confirm directive: {result}")
    return result


async def prepare_finance(bridge: LiveLuaBridge):
    submit_directive(bridge, "优先发展工业，不提高税率，同时保证粮食供应。")
    for sector in ("industry", "agriculture"):
        agent = f"ministry_{sector}"
        runner = DecisionRunner(FixedDecisionClient(f"cand_req_full_{agent}"), bridge)
        result = await runner.run(bridge.make_packet(agent), request_id=f"request-{sector}")
        if result.receipt is None or result.receipt.status != "committed":
            raise RuntimeError(f"Lua did not accept the {sector} budget request: {result.receipt}")
    return bridge.make_packet(FINANCE, trigger_type="budget_requests")


async def demo() -> None:
    bridge = LiveLuaBridge()
    packet = await prepare_finance(bridge)
    runner = DecisionRunner(FixedDecisionClient(BALANCED), bridge)
    before = bridge.snapshot()["macro"]
    bridge.set_paused(True)
    outcome = await runner.run(packet, request_id="finance-demo")
    if outcome.receipt is None or outcome.receipt.status != "queued":
        raise RuntimeError("The fiscal decision was not queued")
    resumed = bridge.set_paused(False)
    receipt, = resumed.decisions
    if receipt.status != "committed":
        raise RuntimeError(f"Lua rejected the fiscal decision: {receipt.reason}")
    after = bridge.snapshot()["macro"]
    next_day = bridge.step_tick()["snapshot"]["macro"]
    choice = next(c for c in packet.candidates if c.id == BALANCED)
    print(json.dumps({
        "candidate": choice.id,
        "allocations": choice.params["allocations"],
        "queued": outcome.receipt.status,
        "resumed": receipt.status,
        "ledger_id": receipt.ledger_id,
        "reservation_ids": receipt.reservation_ids,
        "treasury": {
            name: {key: values["treasury_" + key] for key in ("balance", "locked", "available")}
            for name, values in (("before", before), ("after_resume", after), ("after_one_day", next_day))
        },
    }, indent=2))


if __name__ == "__main__":
    asyncio.run(demo())
