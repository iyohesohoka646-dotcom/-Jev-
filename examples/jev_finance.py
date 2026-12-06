"""Opt-in: perform one paid OpenRouter request using a fictional fixture."""
import argparse
import asyncio
import getpass
import json
import os
import sys

from contract.decision import DecisionFailure
from examples.live_finance import prepare_finance
from jev.openrouter import JevFiscalClient, OpenRouterTransport
from lua.live_bridge import LiveLuaBridge
from scheduler.decision_runner import DecisionRunner


async def run_once(transport: OpenRouterTransport) -> int:
    bridge = LiveLuaBridge()
    packet = await prepare_finance(bridge)
    runner = DecisionRunner(JevFiscalClient(transport), bridge)
    outcome = await runner.run(packet, request_id="fiscal-jev-demo", timeout_ms=12000)
    if isinstance(outcome.result, DecisionFailure):
        print(json.dumps({"decision": outcome.result.model_dump(mode="json"), "lua": "not_submitted"}))
        return 2
    receipt = bridge.receipt("fiscal-jev-demo")
    if receipt is None:
        raise RuntimeError("Decision returned without a Lua receipt")
    print(json.dumps({
        "decision": outcome.result.model_dump(mode="json"),
        "lua": {"status": receipt.status, "reason": receipt.reason,
                "ledger_id": receipt.ledger_id, "reservation_ids": receipt.reservation_ids},
        "treasury_locked": bridge.snapshot()["macro"]["treasury_locked"],
    }, indent=2))
    return 0 if receipt.status == "committed" else 3


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Send one paid request to OpenRouter.")
    args = parser.parse_args()
    if not args.live:
        parser.print_help()
        return 0

    key = os.environ.get("OPENROUTER_API_KEY")
    if not key:
        if not sys.stdin.isatty():
            parser.error("Provide OPENROUTER_API_KEY in this process or use an interactive terminal.")
        key = getpass.getpass("OpenRouter API key (hidden): ")
    try:
        transport = OpenRouterTransport(key)
    except ValueError as exc:
        parser.error(str(exc))
    return asyncio.run(run_once(transport))


if __name__ == "__main__":
    raise SystemExit(main())
