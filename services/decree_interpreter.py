"""Limited Chinese decree templates, with explicit diagnostics and no model calls.

This module proposes an editable draft. It never confirms a decree, loads Lua or
changes a world. Unrecognized or unsafe clauses are not converted into actions.
Only IDs and rule kinds present in the supplied A dictionary may be emitted.
"""
from __future__ import annotations

import math
import re
import unicodedata

from pydantic import TypeAdapter

from contract.common import JsonObject
from contract.native import draft_from_lua, lua_array

INTERPRETER = "rules-v1"
MAX_TEXT_LENGTH = 8000
_JSON = TypeAdapter(JsonObject)
_NUM = r"(?:[0-9]+(?:\.[0-9]+)?|[零〇一二两三四五六七八九十百千点]+)"
_END = r"(?=$|[\s，,、；;。.!！?？:：]|并且|同时|以及|而且|并|且|和|与)"
_SENTENCES = re.compile(r"[^。；;\n！？!?]+")
_START = r"(?:未来|今后|接下来|为期|有效期|期限|财政支出|财政预算|总预算|粮食预算|粮食专项预算|税率|优先|保障|确保|禁止|不得|不许|发展|提高|促进|稳定|维护)"
_CONDITION = re.compile(r"如果|假如|倘若|若|一旦|只要|除非|否则|(?:当|在)[^，,。；;\n]{1,30}(?<!同)时(?=候|[，,：:；;。\s]|就|则|才|优先|禁止|保障|$)|(?:满足|达到)[^。；;\n]{0,20}条件")
_PRIORITY_DEFAULT = 0.8


def _number(text: str) -> float:
    if re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", text):
        value = float(text)
    else:
        digits = {c: i for i, c in enumerate("零一二三四五六七八九")}
        digits.update({"〇": 0, "两": 2})
        integer, *fraction = text.split("点")
        if len(fraction) > 1 or not integer:
            raise ValueError("invalid Chinese number")
        if not any(c in "十百千" for c in integer):
            value = float("".join(str(digits[c]) for c in integer))
        else:
            total, pending, last_unit = 0, None, 10000
            for char in integer:
                if char in digits:
                    if pending not in (None, 0):
                        raise ValueError("ambiguous Chinese number")
                    pending = digits[char]
                else:
                    unit = {"十": 10, "百": 100, "千": 1000}[char]
                    if unit >= last_unit:
                        raise ValueError("invalid Chinese number order")
                    total += (1 if pending is None else pending) * unit
                    pending, last_unit = None, unit
            if pending and last_unit >= 100:
                tail = re.split(r"[十百千]", integer)[-1]
                if "零" not in tail and "〇" not in tail:
                    raise ValueError("abbreviated Chinese number needs an explicit zero or unit")
            value = float(total + (pending or 0))
        if fraction:
            if not fraction[0]:
                raise ValueError("missing fractional digits")
            value += float("0." + "".join(str(digits[c]) for c in fraction[0]))
    if not math.isfinite(value) or value > 1_000_000_000_000:
        raise ValueError("number out of range")
    return value


def _blank(text, spans):
    chars = list(text)
    for start, end in spans:
        chars[start:end] = " " * (end - start)
    return "".join(chars)


def _diagnostic(items, code, level, message, fragment=None, field="text", *, rule_type=None, action_type=None):
    item = {"code": code, "level": level, "message": message, "field": field}
    if fragment:
        item["fragment"] = fragment.strip()[:500]
    if rule_type:
        item["rule_type"] = rule_type
    if action_type:
        item["action_type"] = action_type
    if item not in items:
        items.append(item)


def _entries(dictionary, key):
    entries = lua_array(dictionary.get(key), field=key)
    result = []
    for row in entries:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str):
            raise ValueError(f"dictionary {key} must contain registered ID objects")
        result.append(row)
    return result


def _registered(dictionary, key):
    values = lua_array(dictionary.get(key), field=key)
    if not all(isinstance(value, str) for value in values):
        raise ValueError(f"dictionary {key} must contain strings")
    return set(values)


def _scope(text, dictionary, diagnostics):
    terms = {}
    for category in ("agents", "regions"):
        for row in _entries(dictionary, category):
            for term in (row["id"], row.get("name")):
                if isinstance(term, str) and term.strip():
                    terms.setdefault(term, set()).add((category, row["id"]))
    spans, mentions = [], []
    occupied = set()
    scope = {"agents": [], "regions": []}
    for term in sorted(terms, key=len, reverse=True):
        pattern = re.escape(term)
        if re.fullmatch(r"[A-Za-z0-9_.:-]+", term):
            pattern = r"(?<![A-Za-z0-9_.:-])" + pattern + r"(?![A-Za-z0-9_.:-])"
        for match in re.finditer(pattern, text):
            if any(i in occupied for i in range(*match.span())):
                continue
            occupied.update(range(*match.span()))
            spans.append(match.span())
            targets = terms[term]
            if len(targets) != 1:
                _diagnostic(diagnostics, "ambiguous_scope", "error", "这个名称对应多个登记实体，请选择准确范围。", term, "scope")
                continue
            category, entity_id = next(iter(targets))
            if entity_id not in scope[category]:
                scope[category].append(entity_id)
            mentions.append((match.start(), match.end(), category, entity_id))
    global_spans = [m.span() for m in re.finditer(r"全国(?:范围(?:内)?)?|所有地区|全体地区|所有部门|全体部门|全局", text)]
    if global_spans and mentions:
        _diagnostic(diagnostics, "ambiguous_scope", "error", "同时出现全国和特定主体/地区，请明确这份政令采用哪个范围。", text, "scope")
    spans.extend(global_spans)
    remaining = _blank(text, spans)
    for match in re.finditer(r"(?:某些?|部分|有关|相关|上述|这些|那些|当地|各个)(?:地区|区域|部门|单位|部委)|各地|地方政府", remaining):
        _diagnostic(diagnostics, "unknown_scope", "error", "范围不明确，必须选择词典中的具体地区或部门。", match.group(), "scope")
    # Explicit scope prefixes end at a known policy verb or punctuation. Known
    # entities have already been masked, so anything substantive left is unknown.
    prefix_pattern = re.compile(r"(?:针对|面向|仅对|只对|限于|在|对)\s*([^，,：:；;。\n]*?)\s*(?=" + _START + r"|[，,：:；;。\n]|$)")
    for match in prefix_pattern.finditer(remaining):
        fragment = re.sub(r"范围内|范围|之内|内|以及|和|与|、|\s", "", match.group(1))
        if fragment:
            _diagnostic(diagnostics, "unknown_scope", "error", "未在登记词典中找到这个范围；不会把它默认为全国。", fragment, "scope")
    # Bare unregistered geographic/organizational names before an action also
    # need correction; they must not turn a regional prohibition into a global one.
    for match in re.finditer(r"[\u4e00-\u9fffA-Za-z0-9_]{1,24}(?:地区|区域|省|市|县|部门|委员会|部委|银行|企业|厅|局|部)", remaining):
        fragment = match.group()
        _diagnostic(diagnostics, "unknown_scope", "error", "检测到未登记或不完整的范围名称，请手工选择范围。", fragment, "scope")
    for match in re.finditer(r"(?:^|[，,；;。\n])\s*([^，,；;。\n]*?)\s*(?=" + _START + r")", remaining):
        fragment = re.sub(r"(?:请|现决定|现|决定|要求|立即|统一|针对|面向|仅对|只对|在|对|范围内|范围|内|全国|同时|并且|以及|而且|并|且|和|与|[：:、\s])", "", match.group(1))
        if fragment and not re.fullmatch(r"[0-9零〇一二两三四五六七八九十百千天日内]+", fragment):
            # A duration prefix is parsed separately, not treated as an entity.
            if not re.search(r"未来|今后|接下来|为期|期限|有效期|如果|假如|若|不|没|未|无需|无须|解除|撤销|取消", fragment):
                _diagnostic(diagnostics, "ambiguous_scope", "error", "动作前的范围或修饰语未识别，请明确范围，避免扩大适用对象。", fragment, "scope")
    # One decree has one common scope; per-clause different scopes cannot be
    # flattened into their union without changing which constraints apply.
    clause_scopes = []
    for clause in re.finditer(r"[^，,；;。\n]+", text):
        selected = frozenset((kind, key) for start, end, kind, key in mentions
                             if clause.start() <= start and end <= clause.end())
        if selected and re.search(_START, clause.group()):
            clause_scopes.append(selected)
    if len(set(clause_scopes)) > 1:
        _diagnostic(diagnostics, "multiple_scopes", "error", "不同语句指定不同范围，请拆分政令或手工确定统一范围。", text, "scope")
    return scope, spans


def _unsupported_negation(sentence):
    # The only supported negative forms are upper/lower bounds and the exact
    # registered prohibition templates. Removing those makes double negatives
    # remain visible instead of accidentally matching their positive substrings.
    safe = re.sub(r"(?:不超过|不得超过|不能超过|不高于|不得高于|不少于|不得少于|不低于|不得低于)", "", sentence)
    safe = re.sub(r"(?:不得|不许)(?=(?:新增贷款|新发放贷款|发放贷款|申请贷款|贷款|借款|借贷|还款|还贷|偿还贷款|新建|扩建|新建和扩建|新建、扩建))", "", safe)
    safe = safe.replace("未来", "")
    return bool(re.search(r"不|没|未|无需|无须|勿|别|取消禁止|解除禁止|撤销禁止|取消禁令|解除禁令|并非|不是", safe))


def interpret_decree(native: dict, dictionary: dict, *, run_id: str,
                     draft_revision: int = 1) -> dict:
    """Return editable draft + native interpretation + field-addressed diagnostics."""
    native = _JSON.validate_python(native)
    dictionary = _JSON.validate_python(dictionary)
    original = native.get("decree", native)
    if not isinstance(original, dict) or not isinstance(original.get("raw_text"), str):
        raise ValueError("native decree with original raw_text is required")
    raw_text = original["raw_text"]
    if not raw_text.strip() or len(raw_text) > MAX_TEXT_LENGTH:
        raise ValueError("decree text must contain 1 to 8000 characters")
    text = unicodedata.normalize("NFKC", raw_text)
    diagnostics = []
    scope, scope_spans = _scope(text, dictionary, diagnostics)
    output = {"goals": [], "scope": scope, "hard_constraints": [], "soft_priorities": {}}
    allowed_goals = _registered(dictionary, "goal_types")
    allowed_hard = _registered(dictionary, "hard_constraint_types")
    allowed_priorities = _registered(dictionary, "soft_priority_types")
    allowed_actions = _registered(dictionary, "action_types")
    covered = list(scope_spans)
    duration_values = []
    priority_defaults = False

    def add_goal(goal, fragment):
        if goal not in allowed_goals:
            _diagnostic(diagnostics, "unregistered_goal", "error", "该目标不在本局登记词典中。", fragment, "goals")
        elif goal not in output["goals"]:
            output["goals"].append(goal)

    def add_constraint(kind, value, fragment):
        if kind not in allowed_hard:
            _diagnostic(diagnostics, "unregistered_constraint", "error", "该约束不在本局登记词典中。", fragment, "hard_constraints",
                        rule_type=kind, action_type=value.get("action_type"))
            return
        rule = {"type": kind, **value}
        if rule not in output["hard_constraints"]:
            output["hard_constraints"].append(rule)

    duration = re.compile(r"(?:(?:未来|今后|接下来|为期|持续|有效期(?:为)?|期限(?:为)?)\s*(" + _NUM + r")\s*[天日](?:内)?(?!后)|(" + _NUM + r")\s*[天日]内)" + _END)
    bounds = [
        (re.compile(r"(?:财政支出|财政预算(?:支出)?|总预算|预算支出)\s*(?:不超过|不得超过|不能超过|不高于|不得高于|至多|最多|上限(?:为|是)?)\s*(" + _NUM + r")\s*(?:个?预算单位)?" + _END), "max_fiscal_spend"),
        (re.compile(r"(?:粮食预算|粮食专项预算)\s*(?:至少|不少于|不得少于|不低于|不得低于|下限(?:为|是)?)\s*(" + _NUM + r")\s*(?:个?预算单位)?" + _END), "min_food_budget"),
    ]
    tax = re.compile(r"税率\s*(?:不超过|不得超过|不能超过|不高于|不得高于|至多|最多|上限(?:为|是)?)\s*(?:百分之\s*(" + _NUM + r")|(" + _NUM + r")\s*%)" + _END)
    prohibitions = [
        (r"(?:禁止|不得|不许)(?:新增|新发放|发放|申请)?(?:贷款|借款|借贷)", ["loan"]),
        (r"(?:禁止|不得|不许)(?:还款|还贷|偿还贷款)", ["loan_repayment"]),
        (r"(?:禁止|不得|不许)(?:新建(?:和|与|及|、|或|/)扩建|新建|扩建)(?:项目)?", ["produce_invest"]),
    ]
    goals = [
        (r"(?:优先(?:发展|保障|支持|推进)?工业(?:发展|投资|生产|建设)?|优先工业)", "boost_industrial_output", "industrial_priority"),
        (r"优先(?:保障|发展|支持)?(?:粮食(?:供应|安全|生产)?|农业(?:发展|生产)?)", "ensure_food_supply", "food_security_priority"),
        (r"优先(?:保障|维护|保持)?财政(?:稳定|纪律|可持续)?", "stabilize_finance", "fiscal_discipline"),
        (r"优先(?:保障|维护|保持)?社会稳定", None, "social_stability"),
        (r"(?:保障|促进|提高|稳定|增加)就业|稳就业", "raise_employment", None),
        (r"(?:保障|确保)粮食(?:供应|安全|生产)?", "ensure_food_supply", None),
        (r"(?:发展|提高|促进)工业(?:产出|生产|发展)?", "boost_industrial_output", None),
        (r"(?:稳定财政|保障财政稳定|维护财政可持续)", "stabilize_finance", None),
    ]

    has_condition = bool(_CONDITION.search(text))
    if has_condition:
        _diagnostic(diagnostics, "unsupported_condition", "warning", "当前只支持无条件政令；整条条件指令未转为执行规则，避免将条件后件误作无条件命令，请拆分或手工改写。", text)
    shared_budget_unit = re.search(r"(?:单位(?:为|是)?|以|按)(?:人民币)?(?:万|亿)?元", text)
    if shared_budget_unit:
        _diagnostic(diagnostics, "unsupported_unit", "warning", "声明了不支持的真实货币单位；所有预算数值均未自动换算或生成约束。", shared_budget_unit.group(), "hard_constraints")
    for sentence_match in _SENTENCES.finditer(text):
        sentence = sentence_match.group()
        offset = sentence_match.start()
        if has_condition:
            covered.append(sentence_match.span())
            continue
        if _unsupported_negation(sentence):
            _diagnostic(diagnostics, "unsupported_negation", "warning", "否定、双重否定或解除禁令表达未自动解释，此句未生成操作。", sentence)
            covered.append(sentence_match.span())
            continue
        for match in duration.finditer(sentence):
            covered.append((offset + match.start(), offset + match.end()))
            try:
                value = _number(match.group(1) or match.group(2))
                if value < 1 or not value.is_integer():
                    raise ValueError("duration must be positive whole days")
                duration_values.append(int(value))
            except (ValueError, KeyError):
                _diagnostic(diagnostics, "invalid_duration", "error", "期限必须是明确的正整数游戏日。", match.group(), "duration_ticks")
        for pattern, kind in bounds:
            for match in pattern.finditer(sentence):
                covered.append((offset + match.start(), offset + match.end()))
                if shared_budget_unit:
                    continue
                try:
                    value = _number(match.group(1))
                    if abs(value * 100 - round(value * 100)) > 1e-6:
                        raise ValueError("only two decimal budget places")
                    add_constraint(kind, {"limit": int(value) if value.is_integer() else value}, match.group())
                except (ValueError, KeyError):
                    _diagnostic(diagnostics, "invalid_budget", "error", "预算必须是非负、至多两位小数的游戏预算单位。", match.group(), "hard_constraints", rule_type=kind)
        for match in tax.finditer(sentence):
            covered.append((offset + match.start(), offset + match.end()))
            try:
                value = _number(match.group(1) or match.group(2))
                if not 0 <= value <= 100:
                    raise ValueError("tax outside range")
                add_constraint("max_tax_rate", {"limit": value / 100}, match.group())
                if "max_tax_rate" in allowed_hard:
                    _diagnostic(diagnostics, "tax_ceiling_only", "info", "税率上限只约束后续税率调整，不会自动修改当前税率。", match.group(), "hard_constraints", rule_type="max_tax_rate")
            except (ValueError, KeyError):
                _diagnostic(diagnostics, "invalid_tax", "error", "税率上限必须在 0% 至 100% 之间。", match.group(), "hard_constraints", rule_type="max_tax_rate")
        for pattern, actions in prohibitions:
            for match in re.finditer(pattern + _END, sentence):
                covered.append((offset + match.start(), offset + match.end()))
                for action in actions:
                    if action not in allowed_actions:
                        _diagnostic(diagnostics, "unregistered_action", "error", "该禁止动作不在本局登记词典中。", match.group(), "hard_constraints", rule_type="forbid_action", action_type=action)
                    else:
                        add_constraint("forbid_action", {"action_type": action}, match.group())
                        if action == "produce_invest" and "forbid_action" in allowed_hard:
                            _diagnostic(diagnostics, "combined_investment_action", "warning", "游戏目前将新建和扩建归为同一投资动作，本约束将禁止这类投资，请核对。", match.group(), "hard_constraints", rule_type="forbid_action", action_type="produce_invest")
        used_goal_spans = []
        for pattern, goal, priority in goals:
            for match in re.finditer(r"(?:" + pattern + r")" + _END, sentence):
                if any(start <= match.start() < end for start, end in used_goal_spans):
                    continue
                used_goal_spans.append(match.span())
                covered.append((offset + match.start(), offset + match.end()))
                if goal:
                    add_goal(goal, match.group())
                if priority:
                    if priority not in allowed_priorities:
                        _diagnostic(diagnostics, "unregistered_priority", "error", "该优先级不在本局登记词典中。", match.group(), "soft_priorities")
                    else:
                        output["soft_priorities"][priority] = _PRIORITY_DEFAULT
                        priority_defaults = True

    if duration_values:
        if len(set(duration_values)) == 1:
            output["duration_ticks"] = duration_values[0]
        else:
            _diagnostic(diagnostics, "conflicting_duration", "error", "出现多个不同期限，请为这份草案选择一个期限。", text, "duration_ticks")
    if priority_defaults:
        _diagnostic(diagnostics, "default_priority_weight", "info", "“优先”暂建议为 0.8 权重；这是可修改的规则默认值，不是模型推断的精确程度。", field="soft_priorities")
    remaining = _blank(text, covered)
    for fragment in re.split(r"[，,；;。\n！？!?]", remaining):
        fragment = re.sub(r"(?:并且|同时|以及|而且|请|现决定|现|决定|要求|立即|统一|针对|面向|仅对|只对|在|对|范围内|范围|内|并|且|和|与|、|：|:|\s)", "", fragment)
        if not fragment:
            continue
        field = "text"
        if re.search(r"万元|亿元|万亿|人民币|美元|欧元|[0-9]万|[0-9]亿|元|吨|公斤|千克|个百分点", fragment):
            field = "hard_constraints" if re.search(r"预算|支出|税率", fragment) else "text"
            _diagnostic(diagnostics, "unsupported_unit", "warning", "这段包含未支持的单位，未自动换算或生成约束；预算请用游戏预算单位，税率请用百分数。", fragment, field)
        elif re.search(r"税率", fragment):
            _diagnostic(diagnostics, "unparsed_tax", "warning", "税率请使用如“税率不超过20%”的完整表达；此片段未生成约束。", fragment, "hard_constraints")
        elif re.search(r"未来|今后|有效期|期限|个月|年|天后|日后", fragment):
            _diagnostic(diagnostics, "unparsed_duration", "warning", "当前只支持明确的游戏日期限，例如“未来90天”；未自动解释日期、月份或生效条件。", fragment, "duration_ticks")
        else:
            _diagnostic(diagnostics, "unrecognized_fragment", "warning", "此片段未被限定规则理解，也未转为游戏操作；请核对或手工补充。", fragment, field)
    grouped = {}
    for constraint in output["hard_constraints"]:
        if "limit" in constraint:
            grouped.setdefault(constraint["type"], set()).add(constraint["limit"])
    for kind, values in grouped.items():
        if len(values) > 1:
            _diagnostic(diagnostics, "conflicting_constraint_values", "error", "同类约束出现多个不同数值，请明确采用哪个值。", field="hard_constraints", rule_type=kind)
    if not (output["goals"] or output["hard_constraints"] or output["soft_priorities"]):
        _diagnostic(diagnostics, "no_executable_content", "error", "未识别到可执行目标、约束或优先级，请手工补充后再确认。", field="interpretation")
    draft = draft_from_lua(native, run_id=run_id, draft_revision=draft_revision, interpretation=output)
    if any(item["level"] == "error" for item in diagnostics):
        draft = draft.model_copy(update={"interpretation_status": "pending"})
    return {"draft": draft.model_dump(mode="json"), "interpretation": output,
            "diagnostics": diagnostics, "interpreter": INTERPRETER}
