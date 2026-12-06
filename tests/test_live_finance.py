import unittest

from contract.common import ContractMismatchError
from contract.decision import make_request
from examples.live_finance import BALANCED, prepare_finance, submit_directive
from jev.client import FixedDecisionClient
from lua.live_bridge import DAY_MS, LiveLuaBridge
from scheduler.decision_runner import DecisionRunner
from test_support import HAS_LUA, close_bridge, make_bridge


def request(packet, request_id="finance-test"):
    return make_request(packet, request_id=request_id, created_at_unix_ms=0, timeout_ms=1000)


@unittest.skipUnless(HAS_LUA, "Install Lupa or a Lua 5.4 interpreter for real-kernel tests")
class LiveFinanceTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.bridge = make_bridge()
        self.packet = await prepare_finance(self.bridge)
        self.req = request(self.packet)

    def tearDown(self):
        close_bridge(self.bridge)

    def treasury(self):
        macro = self.bridge.snapshot()["macro"]
        return tuple(macro[f"treasury_{key}"] for key in ("balance", "locked", "available"))

    async def test_real_candidate_mapping_and_fiscal_reservation(self):
        candidates = {c.id: c for c in self.packet.candidates}
        self.assertIn("cand_alloc_60_40", candidates)
        self.assertNotIn("cand_raise_tax_gap", candidates)
        self.assertEqual(self.packet.meta.snapshot_sim_time_ms, 0)
        self.assertEqual(candidates[BALANCED].params["allocations"], {
            "ministry_industry": 50, "ministry_agriculture": 50,
        })
        runner = DecisionRunner(FixedDecisionClient(BALANCED), self.bridge)
        done = await runner.run(self.packet, request_id=self.req.request_id)
        self.assertEqual(done.receipt.status, "committed")
        self.assertTrue(done.receipt.ledger_id)
        self.assertEqual(len(done.receipt.reservation_ids), 2)
        self.assertEqual(self.treasury(), (100, 100, 0))
        data = self.bridge.step_tick()
        self.assertEqual(self.bridge.sim_time_ms(), DAY_MS)
        self.assertTrue(data["snapshot"]["accounting"]["ok"])
        self.assertLess(self.treasury()[0], 100)

    async def test_paused_duplicate_queues_and_locks_only_once(self):
        self.bridge.set_paused(True)
        a = await self.bridge.submit_choice(self.req, BALANCED)
        b = await self.bridge.submit_choice(self.req, BALANCED)
        self.assertEqual(a, b)
        self.assertEqual(a.status, "queued")
        self.assertEqual(self.bridge.step_tick()["snapshot"]["tick"], 0)
        self.assertEqual(self.treasury(), (100, 0, 100))
        applied, = self.bridge.set_paused(False).decisions
        self.assertEqual(applied.status, "committed")
        self.assertTrue(applied.ledger_id)
        self.assertEqual(await self.bridge.submit_choice(self.req, BALANCED), applied)
        self.assertEqual(self.bridge.receipt(self.req.request_id), applied)
        self.assertEqual(self.treasury(), (100, 100, 0))
        self.assertEqual(self.bridge.set_paused(False).decisions, ())

    async def test_player_change_precedes_queued_ai(self):
        self.bridge.set_paused(True)
        self.assertEqual((await self.bridge.submit_choice(self.req, BALANCED)).status, "queued")
        self.assertTrue(submit_directive(self.bridge, "修订要求，继续保障粮食。")["queued"])
        report = self.bridge.set_paused(False)
        self.assertTrue(report.player_results[0]["ok"])
        old, = report.decisions
        self.assertEqual(old.request_id, self.req.request_id)
        self.assertEqual(old.status, "rejected")
        self.assertTrue(old.reason.startswith("stale_decree_version"))
        self.assertEqual(self.treasury(), (100, 0, 100))

    async def test_reset_cannot_apply_a_choice_to_reused_lua_batch(self):
        self.bridge.set_paused(True)
        self.assertEqual((await self.bridge.submit_choice(self.req, BALANCED)).status, "queued")
        self.bridge.reset()
        new_packet = await prepare_finance(self.bridge)
        self.assertEqual(new_packet.meta.candidate_set_id, self.packet.meta.candidate_set_id)
        self.assertNotEqual(new_packet.meta.run_id, self.packet.meta.run_id)
        self.assertEqual((await self.bridge.submit_choice(self.req, BALANCED)).reason, "wrong_run")
        self.assertEqual(self.bridge.set_paused(False).decisions, ())
        self.assertEqual(self.treasury(), (100, 0, 100))
        new_receipt = await self.bridge.submit_choice(request(new_packet), BALANCED)
        self.assertEqual(new_receipt.status, "committed")

    async def test_wrong_candidate_and_changed_payload_are_not_forwarded(self):
        with self.assertRaises(ContractMismatchError):
            await self.bridge.submit_choice(self.req, "cand_raise_tax_gap")
        clone = request(self.packet)
        clone.packet.candidates[-1].params["fiscal_spend"] = 1
        with self.assertRaises(ContractMismatchError):
            await self.bridge.submit_choice(clone, BALANCED)
        self.assertEqual(self.treasury(), (100, 0, 100))
        await self.bridge.submit_choice(self.req, BALANCED)
        with self.assertRaises(ContractMismatchError):
            await self.bridge.submit_choice(self.req, "cand_alloc_60_40")
        self.assertEqual(self.treasury(), (100, 100, 0))

    async def test_lua_rejects_an_expired_proposal(self):
        for _ in range(4):
            self.bridge.step_tick()
        before = self.treasury()
        denied = await self.bridge.submit_choice(self.req, BALANCED)
        self.assertEqual(denied.status, "rejected")
        self.assertTrue(denied.reason.startswith("expired_proposal:"))
        self.assertEqual(self.treasury(), before)
