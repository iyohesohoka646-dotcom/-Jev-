import asyncio
import json
import unittest

from examples.live_finance import BALANCED, prepare_finance, submit_directive
from jev.openrouter import QUESTION, JevFiscalClient, UpstreamError
from lua.live_bridge import LiveLuaBridge
from scheduler.decision_runner import DecisionRunner
from test_support import HAS_LUA, close_bridge, make_bridge

PRIORITY = "cand_alloc_60_40"


@unittest.skipUnless(HAS_LUA, "Install Lupa or a Lua 5.4 interpreter for real-kernel tests")
class JevFiscalTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.bridge = make_bridge()
        self.packet = await prepare_finance(self.bridge)

    def tearDown(self):
        close_bridge(self.bridge)

    def locked(self):
        return self.bridge.snapshot()["macro"]["treasury_locked"]

    @staticmethod
    def answer(candidate=BALANCED, probabilities=None):
        data = {"type": "choice", "choice": candidate, "confidence": 0.6}
        if probabilities is not None:
            data["probabilities"] = probabilities
        return {"model": "typesafe/jev-1.14-20261014", "answers": {QUESTION: data}}

    async def run_with(self, transport, timeout_ms=1000):
        runner = DecisionRunner(JevFiscalClient(transport), self.bridge)
        return await runner.run(self.packet, request_id="jev-fiscal-test", timeout_ms=timeout_ms)

    async def test_real_lua_uses_provider_choice_and_preserves_policy_context(self):
        for selected, amount in ((BALANCED, 50), (PRIORITY, 60)):
            self.bridge.reset()
            self.packet = await prepare_finance(self.bridge)

            async def post(payload, timeout):
                self.assertEqual(timeout, 1)
                self.assertEqual(payload["state"]["visible_observation"]["visible_state"]["macro"]["treasury_available"], 100)
                self.assertIn("boost_industrial_output", payload["state"]["policy"]["goals"])
                self.assertTrue(payload["state"]["agent"]["profile"]["responsibilities"])
                options = payload["questions"][QUESTION]["criteria"]
                self.assertEqual(set(options), {BALANCED, PRIORITY})
                self.assertEqual(options[selected]["parameters"]["allocations"]["ministry_industry"], amount)
                self.assertIn("goal", options[selected]["context"])
                for key in ("run_id", "candidate_set_id", "version_guard"):
                    self.assertNotIn(key, payload["state"])
                return self.answer(selected, {BALANCED: 0.5, PRIORITY: 0.5})

            done = await self.run_with(post)
            self.assertEqual(done.result.candidate_id, selected)
            self.assertEqual(done.receipt.status, "committed")
            self.assertTrue(done.receipt.ledger_id)
            self.assertEqual(self.locked(), 100)

    async def test_refusal_invalid_choice_and_distribution_do_not_reach_lua(self):
        for response, code in (
            ({"answers": {QUESTION: {"type": "refusal"}}}, "jev_refusal"),
            (self.answer("unknown_id"), "invalid_jev_response"),
            (self.answer(BALANCED, {BALANCED: 1}), "invalid_jev_response"),
            (self.answer(BALANCED, {BALANCED: 0.8, PRIORITY: 0.8}), "invalid_jev_response"),
            ({"answers": {}}, "invalid_jev_response"),
        ):
            async def post(payload, timeout):
                return response

            done = await self.run_with(post)
            self.assertEqual(done.result.error.code, code)
            self.assertIsNone(done.receipt)
            self.assertEqual(self.locked(), 0)

    async def test_provider_timeout_never_submits(self):
        async def post(payload, timeout):
            await asyncio.sleep(10)

        done = await self.run_with(post, timeout_ms=20)
        self.assertEqual(done.result.status, "timeout")
        self.assertIsNone(done.receipt)
        self.assertEqual(self.locked(), 0)

    async def test_http_failure_never_submits(self):
        async def post(payload, timeout):
            raise UpstreamError("openrouter_http_429", "OpenRouter returned HTTP 429.", retryable=True)

        done = await self.run_with(post)
        self.assertEqual(done.result.error.code, "openrouter_http_429")
        self.assertTrue(done.result.error.retryable)
        self.assertIsNone(done.receipt)
        self.assertEqual(self.locked(), 0)

    async def test_a_real_guard_still_overrides_valid_model_answer(self):
        self.bridge.set_paused(True)

        async def post(payload, timeout):
            return self.answer()

        done = await self.run_with(post)
        self.assertEqual(done.result.status, "ok")
        self.assertEqual(done.receipt.status, "queued")
        submit_directive(self.bridge, "修订模拟政令；继续保障粮食。")
        receipt, = self.bridge.set_paused(False).decisions
        self.assertEqual(receipt.status, "rejected")
        self.assertTrue(receipt.reason.startswith("stale_decree_version"))
        self.assertEqual(self.locked(), 0)
