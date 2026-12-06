import asyncio
import json
import os
from services.decree_office import _post

import re

SYSTEM_PROMPT = (
    "你是机构主动呈报助手。仅依据可见材料与已注册行动，输出严格JSON对象"
    "{'variant_id','evidence_ids','question'}。严禁编造事实、预算、已生效/已拨款/实发数额、"
    "因果关系或额外执行动作，建议可改可驳。若为notice，question必为空字符串''；"
    "若为draft，结合机构角色与已证事实亲自起草一句自然中文问句（勿套用模板），"
    "请示领导考虑将政策送入草案复核。case 仅可请示所选 action_label 对应的现有案件办理。"
    "优先选择有明确待办的方案。evidence_ids 只选本包凭据编号。请示语不抄编号、不重复数字和事实陈述。"
)

def question_ok(text: str, variant: str) -> bool:
    t = (text or "").strip()
    if variant == "notice":
        return t == ""
    if not t or len(t) > 120 or re.search(r"[a-zA-Z0-9_]{5,}|`", t):
        return False
    if sum(t.count(ch) for ch in "？?") != 1 or not (t.endswith("？") or t.endswith("?")):
        return False
    bad = ("已完成", "已生效", "已拨款", "已发放", "实发", "万元", "亿元", "自动执行")
    return not any(w in t for w in bad)


def _fallback(variants: list[dict], ev_order: list[str]) -> dict:
    vid = variants[0]["id"] if variants else ""
    eids = [ev_order[0]] if ev_order else []
    return {"variant_id": vid, "evidence_ids": eids, "source": "local_rules"}


async def write_report(packet: dict, timeout_s: float) -> dict:
    variants = [v for v in (packet.get("variants") or []) if isinstance(v, dict) and isinstance(v.get("id"), str) and v["id"]]
    evidence = [e for e in (packet.get("evidence") or []) if isinstance(e, dict) and isinstance(e.get("id"), str) and e["id"]]
    ev_order = list(dict.fromkeys(e["id"] for e in evidence))
    valid_vids = {v["id"] for v in variants}
    valid_eids = set(ev_order)
    if not variants or not ev_order:
        return _fallback(variants, ev_order)
    key = os.getenv("OPENAI_NEXT_API_KEY", "").strip()
    if not key or timeout_s <= 0:
        return _fallback(variants, ev_order)
    body = {
        "agency_name": packet.get("agency_name", ""),
        "action_label": packet.get("action_label", ""),
        "evidence": [{"id": e["id"], "label": e.get("label", ""), "tick": e.get("tick")} for e in evidence],
        "variants": variants,
    }
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": json.dumps(body, ensure_ascii=False)},
    ]
    try:
        data = await asyncio.wait_for(asyncio.to_thread(_post, key, messages, timeout_s), timeout=timeout_s)
    except Exception:
        return _fallback(variants, ev_order)
    if not isinstance(data, dict) or set(data) != {"variant_id","evidence_ids","question"}:
        return _fallback(variants, ev_order)
    vid = data.get("variant_id")
    raw_eids = data.get("evidence_ids")
    if not isinstance(vid, str) or vid not in valid_vids or not isinstance(raw_eids, list):
        return _fallback(variants, ev_order)
    if not raw_eids or len(raw_eids)>len(valid_eids) or any(not isinstance(x,str) or x not in valid_eids for x in raw_eids) or len(set(raw_eids))!=len(raw_eids):
        return _fallback(variants, ev_order)
    variant = next(v for v in variants if v["id"]==vid)
    if not isinstance(data["question"],str) or not question_ok(data["question"],variant["action_kind"]):
        return _fallback(variants, ev_order)
    return {"variant_id": vid, "evidence_ids": raw_eids, "question":data["question"].strip(),"source": "openai-next/gemini-4-carbon"}
