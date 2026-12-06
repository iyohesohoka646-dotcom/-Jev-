import asyncio
import unittest

from contract.common import ContractMismatchError
from contract.decision import make_request
from examples.live_finance import BALANCED, prepare_finance
from jev.client import FixedDecisionClient
from scheduler.decision_runner import DecisionRunner
from test_support import HAS_LUA, close_bridge, make_bridge


class GateClient:
    def __init__(self, candidate):
        self.started, self.release = asyncio.Event(), asyncio.Event()
        self.fixed = FixedDecisionClient(candidate)

    async def decide(self, request):
        self.started.set()
        await self.release.wait()
        return await self.fixed.decide(request)


@unittest.skipUnless(HAS_LUA, "Install Lupa or a Lua 5.4 interpreter for real-kernel tests")
class BridgeLifecycleTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.bridge = make_bridge()

    def tearDown(self):
        close_bridge(self.bridge)

    async def test_mixed_credit_and_decision_queue_uses_receipt_ids(self):
        packet = await prepare_finance(self.bridge)
        self.bridge.set_paused(True)
        self.assertTrue(self.bridge._call("propose_credit", "credit-mixed", "private_enterprise", "credit_5")["queued"])
        outcome = await DecisionRunner(FixedDecisionClient(BALANCED), self.bridge).run(packet, request_id="finance-mixed")
        self.assertEqual(outcome.receipt.status, "queued")
        receipts = self.bridge.set_paused(False).decisions
        self.assertEqual([(r.request_id, r.status) for r in receipts], [("finance-mixed", "committed")])
        self.assertEqual(self.bridge.receipt("finance-mixed").status, "committed")
        self.assertEqual(self.bridge.snapshot()["macro"]["treasury_locked"], 100)
        self.assertEqual(self.bridge.set_paused(False).decisions, ())

    async def test_inflight_status_batch_protection_and_explicit_cancel_cleanup(self):
        packet = self.bridge.make_packet("ministry_industry")
        gate = GateClient(packet.candidates[0].id)
        runner = DecisionRunner(gate, self.bridge)
        task = asyncio.create_task(runner.run(packet, request_id="pending"))
        await gate.started.wait()
        state = next(r["state"] for r in self.bridge.snapshot()["agents_status"] if r["id"] == "ministry_industry")
        self.assertEqual(state, "DECIDING")
        with self.assertRaises(ContractMismatchError):
            self.bridge.make_packet("ministry_industry")
        busy = await runner.run(packet, request_id="other")
        self.assertEqual(busy.result.error.code, "agent_busy")
        self.assertTrue(busy.result.error.retryable)
        await runner.cancel_run(packet.meta.run_id)
        self.assertEqual((await task).result.status, "cancelled")
        state = next(r["state"] for r in self.bridge.snapshot()["agents_status"] if r["id"] == "ministry_industry")
        self.assertEqual(state, "IDLE")
        self.bridge.make_packet("ministry_industry")

    async def test_observer_failure_cannot_abort_application(self):
        packet = await prepare_finance(self.bridge)
        def disconnected(event):
            raise BrokenPipeError("frontend disconnected")
        runner = DecisionRunner(FixedDecisionClient(BALANCED), self.bridge, disconnected)
        with self.assertLogs("scheduler.decision_runner", level="WARNING"):
            result = await runner.run(packet, request_id="observer")
        self.assertEqual(result.receipt.status, "committed")
        self.assertGreater(runner.event_failures, 0)
        self.assertFalse(self.bridge._active_requests)

    async def test_committed_replay_survives_batch_eviction_but_rejects_mutation(self):
        packet = self.bridge.make_packet("stats_bureau")
        request = make_request(packet, request_id="replay", created_at_unix_ms=0, timeout_ms=1000)
        candidate = packet.candidates[0].id
        receipt = await self.bridge.submit_choice(request, candidate)
        for _ in range(9):
            self.bridge.make_packet("stats_bureau")
        self.assertEqual(await self.bridge.submit_choice(request, candidate), receipt)
        request.packet.state.observation["tick"] = 55
        with self.assertRaises(ContractMismatchError):
            await self.bridge.submit_choice(request, candidate)

    async def test_credit_proposal_receipt_is_correlated_without_fabricated_ledger(self):
        packet = self.bridge.make_packet("private_enterprise")
        options = [c for c in packet.candidates if c.action == "loan" and c.params.get("credit_operation") == "propose"]
        self.assertTrue(options)
        result = await DecisionRunner(FixedDecisionClient(options[0].id), self.bridge).run(packet, request_id="loan-proposal")
        self.assertEqual(result.receipt.status, "committed")
        self.assertTrue(result.receipt.proposal_id)
        self.assertIsNone(result.receipt.ledger_id)
        with self.assertRaises(ContractMismatchError):
            self.bridge._result("loan-proposal", {"ok": True}, agent_id="private_enterprise", candidate_id=options[0].id)
