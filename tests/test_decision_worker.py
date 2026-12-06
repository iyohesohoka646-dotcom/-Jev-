import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

from jev.local import select_local
from jev.router import Selection
from services.decision_worker import DecisionWorker
from test_support import native_source


def message(agent="ministry_finance", request_id="req-1", run_id="run-1", **kwargs):
    return {"type": "decide", "run_id": run_id, "request_id": request_id,
            "source": native_source(agent), **kwargs}


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_concurrent_agents_duplicate_and_retryable_busy(self):
        entered, release, calls, output = asyncio.Event(), asyncio.Event(), [], []
        async def chooser(request, mode):
            calls.append(request.packet.meta.agent_id)
            if len(calls) == 2:
                entered.set()
            await release.wait()
            picked = select_local(request)
            return Selection(picked.result, "local_rules", picked.reason, picked.scores)
        worker = DecisionWorker(output.append, chooser=chooser)
        await worker.handle(message())
        await worker.handle(message())
        await worker.handle(message(request_id="req-busy"))
        await worker.handle(message(agent="ministry_industry", request_id="req-other"))
        await asyncio.wait_for(entered.wait(), 1)
        self.assertEqual(len(calls), 2)
        self.assertEqual(output[0]["error"]["code"], "agent_busy")
        self.assertTrue(output[0]["error"]["retryable"])
        release.set()
        await worker.drain()
        await worker.handle(message(request_id="req-busy"))
        await worker.drain()
        self.assertEqual(len(calls), 3)
        self.assertEqual(len(worker.active), 0)
        self.assertEqual([x["status"] for x in output].count("ok"), 3)

    async def test_cancel_run_suppresses_late_results_and_cleans_slots(self):
        entered, release, output = asyncio.Event(), asyncio.Event(), []
        async def chooser(request, mode):
            entered.set()
            await release.wait()
            picked = select_local(request)
            return Selection(picked.result, "local_rules", picked.reason, picked.scores)
        worker = DecisionWorker(output.append, chooser=chooser)
        await worker.handle(message())
        await entered.wait()
        await worker.handle({"type": "cancel_run", "run_id": "run-1"})
        release.set()
        await worker.drain()
        self.assertEqual(output, [{"type": "run_cancelled", "run_id": "run-1"}])
        self.assertFalse(worker.active)
        self.assertFalse(worker.jobs)
        await worker.handle(message(run_id="new-run"))
        await worker.drain()
        self.assertEqual(output[-1]["status"], "ok")

    async def test_explicit_jev_without_key_reports_error_not_local_success(self):
        output = []
        worker = DecisionWorker(output.append)
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": ""}):
            await worker.handle(message(mode="jev"))
            await worker.drain()
        self.assertEqual(output[0]["error"]["code"], "jev_not_configured")
        self.assertEqual(output[0]["decision_source"], "jev")
        self.assertNotIn("candidate_id", output[0])

    async def test_timeout_and_request_id_conflict_release_agent(self):
        output = []
        async def slow(request, mode):
            await asyncio.sleep(10)
        worker = DecisionWorker(output.append, chooser=slow)
        await worker.handle(message(timeout_ms=10))
        await worker.drain()
        self.assertEqual(output[0]["status"], "timeout")
        self.assertFalse(worker.active)
        changed = message(timeout_ms=10)
        changed["source"]["view"]["tick"] = 9
        await worker.handle(changed)
        self.assertEqual(output[-1]["error"]["code"], "request_id_conflict")


class WorkerProcessTests(unittest.TestCase):
    def test_entrypoint_emits_only_jsonl_and_never_creates_lua(self):
        root = Path(__file__).resolve().parents[1]
        result = subprocess.run([sys.executable, "-B", "-m", "services.decision_worker"],
                                input=json.dumps(message()) + "\n", text=True, encoding="utf-8",
                                cwd=root, capture_output=True, timeout=5, check=True)
        rows = [json.loads(line) for line in result.stdout.splitlines()]
        self.assertEqual(rows[0]["type"], "ready")
        self.assertEqual(rows[1]["status"], "ok")
        self.assertEqual(rows[1]["candidate_set_id"], "lua-1")
        self.assertEqual(rows[1]["decision_source"], "local_rules")
        self.assertFalse(result.stderr)
