import asyncio
import copy
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

from services.decision_worker import DecisionWorker
from services.decree_interpreter import interpret_decree
from services.decree_office import advise, clean_advice, effect_summary, office_prompt


def dictionary():
    return {
        "regions": [{"id": "industrial", "name": "工业地区"},
                    {"id": "agricultural", "name": "农业地区"}],
        "agents": [{"id": "ministry_finance", "name": "财政部"},
                   {"id": "ministry_industry", "name": "工业和信息化部"}],
        "goal_types": ["boost_industrial_output", "ensure_food_supply", "stabilize_finance", "raise_employment"],
        "hard_constraint_types": ["max_fiscal_spend", "min_food_budget", "max_tax_rate", "forbid_action"],
        "soft_priority_types": ["industrial_priority", "food_security_priority", "fiscal_discipline", "social_stability"],
        "action_types": ["loan", "loan_repayment", "produce_invest"],
    }


def native(text):
    return {"status": "pending_interpretation", "decree": {
        "id": "decree_001", "version": 0, "raw_text": text, "issuer": "player_leader",
        "status": "PENDING_CONFIRM", "scope": {"agents": {}, "regions": {}},
        "goals": {}, "hard_constraints": {}, "soft_priorities": {}, "effective_tick": 0,
    }}


class OfficeAdviceTests(unittest.TestCase):
    def test_effect_scope_is_global_regional_or_explicitly_unresolved(self):
        policy = {"goals": ["raise_employment"], "scope": {"regions": ["industrial"], "agents": ["ministry_finance"]},
                  "hard_constraints": [{"type": "max_tax_rate", "limit": .15}]}
        summary = effect_summary(policy, dictionary())
        self.assertIn("范围：涉及工业地区，或点名财政部", summary)
        self.assertIn("税率上限 15%", summary)
        unresolved = effect_summary(policy, dictionary(), [{"field": "scope", "level": "error"}])
        self.assertIn("范围：待核对", unresolved)

    def test_unimplemented_alternative_is_filtered_before_the_player_sees_it(self):
        rules = interpret_decree(native("让大家容易找到活干"), dictionary(), run_id="test1")
        output = {"opinion": "可以改拟就业目标。", "questions": [], "alternatives": [
            {"label": "以工代赈并立即拨付", "text": "未来60天，促进就业。"},
            {"label": "虚构能力", "text": "瞬间变出宝石"},
            {"label": "混合未登记动作", "text": "促进就业，同时立即给每户发钱。"},
            {"label": "缺数值", "text": "未来N天，促进就业。"}]}
        with patch.dict("os.environ", {"OPENAI_NEXT_API_KEY": "testing"}), patch("services.decree_office._post", return_value=output):
            result = asyncio.run(advise("让大家容易找到活干", dictionary(), rules, timeout_s=1))
        self.assertEqual([item["text"] for item in result["alternatives"]], ["未来60天，促进就业。"])
        self.assertEqual(result["alternatives"][0]["effect_summary"], "目标：促进就业；范围：全国；期限：60 个游戏日")
        self.assertNotIn("拨付", result["alternatives"][0]["label"])
        self.assertEqual(rules["interpretation"]["goals"], [])

    def test_office_can_only_offer_text_and_request_unresolved_fields(self):
        rules = {"diagnostics": [{"field": "scope", "level": "error"}, {"field": "duration_ticks", "level": "info"}]}
        opinion = {"opinion": "本局未登记直接再分配动作，可保留原案再议。",
                   "questions": [{"field": "scope", "prompt": "原文的当地指哪个地区？"},
                                 {"field": "duration_ticks", "prompt": "定几天？"}],
                   "alternatives": [{"label": "调整政策目标", "text": "促进就业"}]}
        result = clean_advice(opinion, rules)
        self.assertEqual([q["field"] for q in result["questions"]], ["scope"])
        self.assertEqual(result["alternatives"][0]["text"], "促进就业")
        self.assertNotIn("interpretation", result)
        with self.assertRaises(ValueError):
            clean_advice({**opinion, "confirm": True}, rules)
        with self.assertRaises(ValueError):
            clean_advice({**opinion, "alternatives": [{"label": "执行", "text": "促进就业", "goals": []}]}, rules)
        request = json.loads(office_prompt("缩小贫富差距", dictionary(), rules)[1]["content"])
        self.assertEqual(request["player_text"], "缩小贫富差距")
        self.assertIn("raise_employment", request["allowed_dict"]["goal_types"])
        self.assertNotIn("confirmed_deltas", str(request))


def parse(text, **kwargs):
    return interpret_decree(native(text), kwargs.pop("dictionary", dictionary()),
                            run_id="run-1", draft_revision=kwargs.pop("draft_revision", 1), **kwargs)


def message(text="未来90天，优先发展工业", request_id="interpret-1", run_id="run-1", **kwargs):
    return {"type": "interpret_decree", "run_id": run_id, "request_id": request_id,
            "native": native(text), "dictionary": dictionary(), "draft_revision": 1,
            "timeout_ms": 3000, **kwargs}


class DecreeInterpreterTests(unittest.TestCase):
    def test_core_example_preserves_original_and_draft_revision(self):
        text = "未来90天，财政支出不超过80，粮食预算至少35，税率不超过20%，优先发展工业，保障就业"
        result = parse(text, draft_revision=4)
        value = result["interpretation"]
        self.assertEqual(value["duration_ticks"], 90)
        self.assertEqual(value["hard_constraints"], [
            {"type": "max_fiscal_spend", "limit": 80},
            {"type": "min_food_budget", "limit": 35},
            {"type": "max_tax_rate", "limit": 0.2}])
        self.assertEqual(value["soft_priorities"], {"industrial_priority": 0.8})
        self.assertEqual(set(value["goals"]), {"boost_industrial_output", "raise_employment"})
        self.assertEqual(result["draft"]["original_text"], text)
        self.assertEqual((result["draft"]["native_version"], result["draft"]["draft_revision"]), (0, 4))
        self.assertTrue(all(d["level"] == "info" for d in result["diagnostics"]))
        self.assertTrue(any(d["code"] == "tax_ceiling_only" for d in result["diagnostics"]))

    def test_chinese_numbers_and_registered_scope(self):
        result = parse("仅对工业地区，未来九十天，财政支出不超过八十，粮食预算至少三十五，税率不超过百分之二十")
        self.assertEqual(result["interpretation"]["scope"], {"agents": [], "regions": ["industrial"]})
        self.assertEqual(result["interpretation"]["duration_ticks"], 90)
        self.assertEqual([x["limit"] for x in result["interpretation"]["hard_constraints"]], [80, 35, 0.2])
        self.assertFalse(any(d["level"] in ("warning", "error") for d in result["diagnostics"]))
        result = parse("对ministry_finance，未来９０天，禁止新增贷款")
        self.assertEqual(result["interpretation"]["scope"]["agents"], ["ministry_finance"])
        self.assertEqual(result["interpretation"]["duration_ticks"], 90)

    def test_loan_repayment_and_investment_prohibitions_are_distinct(self):
        result = parse("财政部：禁止新增贷款，禁止还款，禁止新建/扩建")
        actions = {c["action_type"] for c in result["interpretation"]["hard_constraints"]}
        self.assertEqual(actions, {"loan", "loan_repayment", "produce_invest"})
        self.assertTrue(any(d["code"] == "combined_investment_action" and d["level"] == "warning"
                            and d.get("action_type") == "produce_invest" for d in result["diagnostics"]))
        self.assertEqual(result["interpretation"]["scope"]["agents"], ["ministry_finance"])
        only_loan = parse("禁止新增贷款，并允许还款")
        self.assertEqual(only_loan["interpretation"]["hard_constraints"], [{"type": "forbid_action", "action_type": "loan"}])
        self.assertTrue(any(d["code"] == "unrecognized_fragment" for d in only_loan["diagnostics"]))

    def test_known_priorities_and_employment_without_invented_goals(self):
        result = parse("全国，优先发展工业，优先保障粮食，优先财政纪律，优先社会稳定，保障就业")
        self.assertEqual(result["interpretation"]["scope"], {"agents": [], "regions": []})
        self.assertEqual(set(result["interpretation"]["soft_priorities"]), set(dictionary()["soft_priority_types"]))
        self.assertEqual(set(result["interpretation"]["goals"]), set(dictionary()["goal_types"]))
        self.assertFalse(any(d["level"] in ("warning", "error") for d in result["diagnostics"]))

    def test_unknown_ambiguous_and_conflicting_scopes_block_global_default(self):
        for text in ("在火星地区，禁止新增贷款", "仅对相关部门，保障就业", "对industrial_north禁止还款",
                     "全国和工业地区，禁止扩建", "对工业地区禁止新建，对农业地区保障粮食"):
            with self.subTest(text=text):
                result = parse(text)
                self.assertTrue(any(d["field"] == "scope" and d["level"] == "error" for d in result["diagnostics"]))
                self.assertEqual(result["draft"]["interpretation_status"], "pending")
        registry = dictionary()
        registry["regions"].append({"id": "another", "name": "工业地区"})
        result = parse("工业地区禁止新建", dictionary=registry)
        self.assertTrue(any(d["code"] == "ambiguous_scope" for d in result["diagnostics"]))

    def test_no_hidden_operations_from_negation_or_conditions(self):
        for text in ("不禁止新增贷款", "不要优先发展工业", "并非禁止还款", "解除禁止新建",
                     "如果粮食不足，就粮食预算至少35", "若缺粮；粮食预算至少35", "当缺粮时，优先保障粮食"):
            with self.subTest(text=text):
                result = parse(text)
                self.assertFalse(result["interpretation"]["goals"])
                self.assertFalse(result["interpretation"]["hard_constraints"])
                self.assertFalse(result["interpretation"]["soft_priorities"])
                self.assertTrue(any(d["code"] == "no_executable_content" for d in result["diagnostics"]))
        result = parse("在工业地区，未来90天，同时优先发展工业")
        self.assertEqual(result["interpretation"]["soft_priorities"], {"industrial_priority": 0.8})
        self.assertFalse(any(d["code"] == "unsupported_condition" for d in result["diagnostics"]))

    def test_unsupported_units_and_unknown_text_are_not_silently_executed(self):
        for text in ("财政支出不超过80万元", "粮食预算至少35吨", "税率不超过0.2", "财政支出不超过80，单位万元",
                     "禁止贷款还款", "请让整个国家幸福起来"):
            with self.subTest(text=text):
                result = parse(text)
                self.assertFalse(result["interpretation"]["hard_constraints"])
                self.assertTrue(any(d["code"] == "no_executable_content" for d in result["diagnostics"]))
                self.assertEqual(result["draft"]["original_text"], text)

    def test_registry_is_authoritative_for_all_emitted_types(self):
        registry = dictionary()
        registry["goal_types"] = []
        registry["soft_priority_types"] = []
        registry["action_types"] = ["loan"]
        result = parse("优先发展工业，禁止还款", dictionary=registry)
        self.assertFalse(result["interpretation"]["goals"])
        self.assertFalse(result["interpretation"]["soft_priorities"])
        self.assertFalse(result["interpretation"]["hard_constraints"])
        errors = [d for d in result["diagnostics"] if d["level"] == "error"]
        self.assertTrue(any(d.get("rule_type") == "forbid_action" and d.get("action_type") == "loan_repayment" for d in errors))

    def test_diagnostics_name_the_constraint_and_scope_checks_stay_in_lua(self):
        result = parse("税率不超过120%，财政支出不超过1.234，粮食预算至少35，粮食预算至少40")
        errors = {(d["code"], d.get("rule_type")) for d in result["diagnostics"] if d["level"] == "error"}
        self.assertIn(("invalid_tax", "max_tax_rate"), errors)
        self.assertIn(("invalid_budget", "max_fiscal_spend"), errors)
        self.assertIn(("conflicting_constraint_values", "min_food_budget"), errors)
        local_scope = parse("对工业地区，财政支出不超过20，粮食预算至少35")
        self.assertFalse(any(d["code"] == "inconsistent_budget" for d in local_scope["diagnostics"]))

    def test_inputs_are_not_mutated_and_ambiguous_duration_is_not_guessed(self):
        original, registry = native("未来90天；未来九十天，保障就业"), dictionary()
        before = copy.deepcopy((original, registry))
        result = interpret_decree(original, registry, run_id="run-1", draft_revision=1)
        self.assertEqual((original, registry), before)
        self.assertEqual(result["interpretation"]["duration_ticks"], 90)
        for text in ("未来0天，保障就业", "未来一百二天，保障就业", "未来90天；未来30天，保障就业"):
            result = parse(text)
            self.assertNotIn("duration_ticks", result["interpretation"])
            self.assertTrue(any(d["field"] == "duration_ticks" and d["level"] == "error" for d in result["diagnostics"]))


class InterpretationWorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_reply_and_duplicate_requests_share_one_interpretation(self):
        output, calls = [], []
        gate = asyncio.Event()
        async def interpreter(native_value, registry, **kwargs):
            calls.append(native_value["decree"]["raw_text"])
            await gate.wait()
            return interpret_decree(native_value, registry, **kwargs)
        worker = DecisionWorker(output.append, interpreter=interpreter)
        await worker.handle(message())
        await worker.handle(message())
        gate.set()
        await worker.drain()
        self.assertEqual(len(calls), 1)
        self.assertEqual(output[0]["type"], "decree_interpretation")
        self.assertEqual(output[0]["status"], "ok")
        self.assertEqual(output[0]["interpreter"], "rules-v1")
        await worker.handle(message())
        self.assertEqual(output[1], output[0])
        await worker.handle(message("保障就业"))
        self.assertEqual(output[-1]["error"]["code"], "request_id_conflict")

    async def test_cancel_run_suppresses_interpretation_and_clears_jobs(self):
        output, started, release = [], asyncio.Event(), asyncio.Event()
        async def interpreter(native_value, registry, **kwargs):
            started.set()
            await release.wait()
            return interpret_decree(native_value, registry, **kwargs)
        worker = DecisionWorker(output.append, interpreter=interpreter)
        await worker.handle(message())
        await started.wait()
        await worker.handle({"type": "cancel_run", "run_id": "run-1"})
        release.set()
        await worker.drain()
        self.assertEqual(output, [{"type": "run_cancelled", "run_id": "run-1"}])
        self.assertFalse(worker.jobs)
        await worker.handle(message(run_id="new-run"))
        await worker.drain()
        self.assertEqual(output[-1]["status"], "ok")

    async def test_timeout_and_invalid_input_are_typed_errors(self):
        output = []
        async def slow(*args, **kwargs):
            await asyncio.sleep(10)
        worker = DecisionWorker(output.append, interpreter=slow)
        await worker.handle(message(timeout_ms=10))
        await worker.drain()
        self.assertEqual(output[0]["status"], "timeout")
        self.assertEqual(output[0]["error"]["code"], "interpretation_timeout")
        worker = DecisionWorker(output.append)
        raw = message(request_id="bad")
        raw["native"] = {"decree": {"id": "decree_1"}}
        await worker.handle(raw)
        await worker.drain()
        self.assertEqual(output[-1]["error"]["code"], "invalid_decree_input")


class InterpretationProcessTests(unittest.TestCase):
    def test_jsonl_entrypoint_interprets_without_a_model_or_lua_world(self):
        result = subprocess.run([sys.executable, "-B", "-m", "services.decision_worker"],
                                input=json.dumps(message("未来九十天，禁止新增贷款"), ensure_ascii=False) + "\n",
                                text=True, encoding="utf-8", capture_output=True,
                                cwd=Path(__file__).resolve().parents[1], timeout=5, check=True)
        rows = [json.loads(line) for line in result.stdout.splitlines()]
        self.assertIn("interpret_decree", rows[0]["capabilities"])
        self.assertEqual(rows[1]["type"], "decree_interpretation")
        self.assertEqual(rows[1]["interpretation"]["duration_ticks"], 90)
        self.assertEqual(rows[1]["interpretation"]["hard_constraints"], [{"type": "forbid_action", "action_type": "loan"}])
        self.assertFalse(result.stderr)
