import asyncio
import unittest

from contract.common import ContractMismatchError
from contract.decision import make_request
from examples.offline_finance import FakeTreasury, GatedDecisionClient, finance_packet
from jev.client import FixedDecisionClient
from scheduler.decision_runner import DecisionRunner


class FinanceTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_time_pause_revision_and_settlement(self):
        world = FakeTreasury()
        client = GatedDecisionClient()
        events = []
        runner = DecisionRunner(client, world, events.append)
        job = asyncio.create_task(runner.run(finance_packet(), request_id="old"))
        await client.started.wait()
        world.advance(120)
        self.assertEqual(world.now, 120)
        world.paused = True
        world.advance(120)
        client.release.set()
        old = await job
        self.assertEqual(old.receipt.status, "queued")
        self.assertEqual((world.now, world.balance, world.reserved), (120, 100, 0))
        self.assertEqual(world.resume(confirmed_revision=2)[0].reason, "stale_decree")
        self.assertEqual([e.event_type for e in events],
                         ["decision_started", "decision_received", "decision_queued"])
        fresh = await runner.run(finance_packet(2, world.now), request_id="fresh")
        self.assertEqual(fresh.receipt.status, "committed")
        self.assertEqual((world.balance, world.reserved), (100, 100))
        self.assertTrue(world.settle("fresh"))
        self.assertFalse(world.settle("fresh"))
        self.assertEqual((world.balance, world.reserved), (0, 0))
        self.assertEqual(world.accounts, {"industrial_007": 50, "agricultural_004": 50})

    async def test_duplicate_and_budget_competition(self):
        world = FakeTreasury()
        runner = DecisionRunner(FixedDecisionClient("balanced"), world)
        packet = finance_packet()
        first, retry = await asyncio.gather(
            runner.run(packet, request_id="same"), runner.run(packet, request_id="same")
        )
        self.assertIs(first, retry)
        self.assertEqual(world.reserved, 100)
        conflict = await runner.run(packet, request_id="other")
        self.assertEqual(conflict.receipt.reason, "insufficient_budget")
        with self.assertRaises(ContractMismatchError):
            await runner.run(finance_packet(2), request_id="same")
        direct = make_request(packet, request_id="same", created_at_unix_ms=0, timeout_ms=1000)
        self.assertEqual(await world.submit_choice(direct, "balanced"), first.receipt)
        self.assertEqual(world.reserved, 100)

    async def test_timeout_does_not_submit(self):
        world = FakeTreasury()
        runner = DecisionRunner(GatedDecisionClient(), world)
        result = await runner.run(finance_packet(), request_id="late", timeout_ms=20)
        self.assertEqual(result.result.status, "timeout")
        self.assertIsNone(result.receipt)
        self.assertEqual(world.reserved, 0)

    async def test_unknown_candidate_does_not_submit(self):
        world = FakeTreasury()
        result = await DecisionRunner(FixedDecisionClient("unknown"), world).run(
            finance_packet(), request_id="invalid"
        )
        self.assertEqual(result.result.error.code, "invalid_decision")
        self.assertIsNone(result.receipt)
        self.assertEqual(world.reserved, 0)

    async def test_old_run_and_simulation_expiry(self):
        world = FakeTreasury()
        world.run_id = "game-02"
        runner = DecisionRunner(FixedDecisionClient("balanced"), world)
        old = await runner.run(finance_packet(), request_id="old")
        self.assertEqual(old.receipt.reason, "wrong_run")
        world.run_id = "game-01"
        world.advance(60000)
        expired = await runner.run(finance_packet(), request_id="expired")
        self.assertEqual(expired.receipt.reason, "simulation_expiry")
        self.assertEqual(world.reserved, 0)
