import copy
import unittest

from contract.common import ContractMismatchError
from contract.decision import make_request
from contract.native import DAY_MS, draft_from_lua, packet_from_lua_source, world_event_from_lua
from jev.local import select_local
from jev.openrouter import JevDecisionClient, MODEL, build_decision_payload
from jev.router import choose
from test_support import native_source


def request(source, *, run="test-run", request_id="request-1"):
    packet = packet_from_lua_source(source, run_id=run)
    return make_request(packet, request_id=request_id, created_at_unix_ms=0, timeout_ms=1000)


def plan_candidate(decision, *, status="REVIEW_REQUIRED", blocked_ticks=0):
    return {"candidate_id": "plan-" + decision, "label": decision,
            "action_type": "plan_review", "params": {
                "plan_id": "plan_1", "review_id": "review_1", "decision": decision,
                "plan_status": status, "blocked_kind": "resource" if status == "BLOCKED" else "policy_review",
                "blocked_ticks": blocked_ticks},
            "decision_hints": {"stop_probability": 0.6, "influence_factors": {"progress": 0.4, "compliance": 0.8}}}


class NativeMappingTests(unittest.TestCase):
    def test_policy_role_candidate_context_and_local_versions_survive(self):
        source = native_source()
        source["view"]["visible_state"]["active_decrees"].append({
            "id": "unrelated", "goals": ["stabilize_finance"],
            "soft_priorities": {"food_security_priority": 1}, "hard_constraints": [], "scope": {}})
        packet = packet_from_lua_source(source, run_id="run-1")
        self.assertEqual(packet.state.agent.role, "管理预算")
        self.assertEqual(packet.state.agent.preferences["risk_aversion"], 0.6)
        self.assertEqual(packet.state.policy.soft_priorities["food_security_priority"], 0.2)
        self.assertEqual(packet.state.policy.directives[0]["scope"]["regions"], ["industrial"])
        self.assertEqual(packet.state.policy.hard_constraints["rules"][0]["rule"]["limit"], 35)
        self.assertEqual([(r.entity_id, r.revision) for r in packet.meta.dependencies], [("decree_1", 2)])
        self.assertEqual(packet.candidates[0].context["evidence"]["available_money"], 100)
        source["candidates"][0]["params"]["fiscal_spend"] = 1
        self.assertEqual(packet.candidates[0].params["fiscal_spend"], 100)

    def test_an_intent_only_decree_reaches_jev_with_its_raw_text(self):
        source = native_source()
        source["view"]["visible_state"]["active_decrees"] = [{
            "id": "intent_1", "version": 1, "raw_text": "让城市夜晚更明亮，大家心情更好",
            "goals": [], "hard_constraints": [], "soft_priorities": {}, "scope": {}}]
        source["version_guard"]["relevant_decrees"] = {"intent_1": 1}
        packet = packet_from_lua_source(source, run_id="run-1")
        self.assertEqual(packet.state.policy.directives[0]["raw_text"], "让城市夜晚更明亮，大家心情更好")
        self.assertEqual(packet.state.policy.original_text, "让城市夜晚更明亮，大家心情更好")
        self.assertEqual(packet.state.policy.goals, ["管理预算"])

    def test_weights_change_both_payload_and_local_choice(self):
        first = native_source()
        second = copy.deepcopy(first)
        second["view"]["visible_state"]["active_decrees"][0]["soft_priorities"] = {
            "industrial_priority": 0.2, "food_security_priority": 0.9}
        a, b = request(first), request(second)
        self.assertNotEqual(build_decision_payload(a)["state"]["policy"], build_decision_payload(b)["state"]["policy"])
        self.assertEqual(select_local(a).result.candidate_id, "industrial")
        self.assertEqual(select_local(b).result.candidate_id, "food")

    def test_decree_zero_version_and_world_event_mapping(self):
        raw = {"id": "decree_1", "version": 0, "issuer": "player_leader",
               "raw_text": "优先工业", "status": "PENDING_CONFIRM", "goals": {},
               "scope": {"agents": {}, "regions": {}}, "hard_constraints": {}, "soft_priorities": {}}
        draft = draft_from_lua(raw, run_id="run-1", draft_revision=3)
        self.assertEqual((draft.native_version, draft.draft_revision, draft.interpretation_status), (0, 3, "pending"))
        reviewed = draft_from_lua(raw, run_id="run-1", draft_revision=4, interpretation={
            "goals": ["boost_industrial_output"], "scope": {"regions": ["industrial"], "agents": []},
            "hard_constraints": [{"type": "max_fiscal_spend", "limit": 20}],
            "soft_priorities": {"industrial_priority": 0.8}})
        self.assertEqual(reviewed.soft_priorities["industrial_priority"], 0.8)
        self.assertEqual(reviewed.hard_constraints["rules"][0]["limit"], 20)
        event = world_event_from_lua({"id": "event_1", "type": "budget_reserved", "tick": 2}, run_id="run-1")
        self.assertEqual((event.source, event.sim_time_ms), ("lua", 2 * DAY_MS))
        with self.assertRaises(ContractMismatchError):
            world_event_from_lua({"source": "backend", "type": "decision_received", "tick": 0}, run_id="run-1")

    def test_plan_review_is_stable_and_does_not_randomly_cancel(self):
        source = native_source("ministry_industry", actions=[plan_candidate(x) for x in ("continue", "stop")])
        first = select_local(request(source))
        second = select_local(request(source, request_id="retry-with-new-id"))
        self.assertEqual(first.result.candidate_id, second.result.candidate_id)
        self.assertIn(first.result.candidate_id, {"plan-continue", "plan-stop"})
        self.assertAlmostEqual(sum(first.scores.values()), 1)
        self.assertIn("本地规则", first.reason)
        self.assertIn("0.600", first.reason)

    def test_short_resource_block_waits_and_active_or_suspended_does_not_cancel(self):
        for days, expected in ((0, "plan-wait"), (3, "plan-cancel")):
            source = native_source(actions=[plan_candidate(x, status="BLOCKED", blocked_ticks=days)
                                            for x in ("wait", "cancel")])
            self.assertEqual(select_local(request(source)).result.candidate_id, expected)
        for status in ("ACTIVE", "SUSPENDED"):
            source = native_source(actions=[plan_candidate("cancel", status=status),
                {"candidate_id": "report", "label": "汇报并等待", "action_type": "info_report", "params": {}}])
            self.assertEqual(select_local(request(source)).result.candidate_id, "report")


class GenericRoutingTests(unittest.IsolatedAsyncioTestCase):
    async def test_single_candidate_is_local_even_in_jev_mode(self):
        async def forbidden(*args):
            self.fail("single-candidate selection must not call a paid provider")
        source = native_source("stats_bureau", actions=[{
            "candidate_id": "report", "label": "汇报", "action_type": "info_report", "params": {}}])
        selection = await choose(request(source), mode="jev", transport=forbidden)
        self.assertEqual((selection.result.candidate_id, selection.decision_source), ("report", "local_rules"))
        self.assertEqual(selection.result.model, "local-rules-v1")

    async def test_non_finance_credit_and_review_use_generic_jev_choice(self):
        for action in ("loan", "loan_repayment", "plan_review"):
            options = [{"candidate_id": name, "label": name, "action_type": action,
                        "params": {"credit_operation": "propose", "principal": amount}}
                       for name, amount in (("small", 5), ("large", 10))]
            source = native_source("private_enterprise", actions=options)
            async def post(payload, timeout):
                self.assertEqual(payload["questions"]["action_choice"]["criteria"]["large"]["action"], action)
                return {"model": MODEL, "answers": {"action_choice": {"type": "choice", "choice": "large"}}}
            result = await JevDecisionClient(post).decide(request(source))
            self.assertEqual(result.candidate_id, "large")
