(function (global) {
  "use strict";

  const TYPE_LABELS = {
    monthly_report: "月度财报",
    annual_budget: "年度预算",
    decree_activated: "政令生效",
    decree_expired: "政令失效",
    food_shortage: "生活物资短缺",
    produce_invest: "生产投入",
    resource_transfer: "资源调拨",
    market_trade: "市集交易"
  };

  const HIGHLIGHT_TYPES = new Set([
    "monthly_report",
    "annual_budget",
    "decree_activated",
    "decree_expired",
    "food_shortage"
  ]);

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function resolveLabel(tools, key, fallback) {
    const fb = fallback || TYPE_LABELS[key] || key || "其他事项";
    if (tools && typeof tools.label === "function") {
      const out = tools.label(key);
      if (out) return esc(out);
    }
    return esc(TYPE_LABELS[key] || fb);
  }

  function resolveNarrative(tools, text) {
    if (tools && typeof tools.narrative === "function") {
      return esc(tools.narrative(text || ""));
    }
    return esc(text || "");
  }

  function isShortage(type) {
    return type === "food_shortage" || String(type || "").endsWith("_shortage");
  }

  function isDecree(type) {
    return type === "decree_activated" || type === "decree_expired" || String(type || "").startsWith("decree_");
  }
  function eventText(ev, tools) {
    if (isDecree(ev?.type)) return String(ev.summary || '');
    return tools?.narrative ? tools.narrative(ev?.summary || '') : String(ev?.summary || '');
  }

  function isEligibleHighlight(type) {
    return HIGHLIGHT_TYPES.has(type) || isShortage(type) || isDecree(type);
  }

  function periodRange(items) {
    const nums = items
      .map((x) => Number(x && x.tick))
      .filter((n) => Number.isFinite(n));
    if (!nums.length) return "近期";
    const min = Math.min.apply(null, nums);
    const max = Math.max.apply(null, nums);
    return min === max ? `第${min}日` : `第${min}–${max}日`;
  }

  function buildReportHtml(tools, ev) {
    const idx = ev && ev.month_index != null ? ev.month_index : "";
    const linkHtml =
      tools && typeof tools.reportLink === "function" && idx !== ""
        ? tools.reportLink(idx)
        : "";
    const text = esc(eventText(ev, tools));
    return `<div>${text}${linkHtml ? ` ${linkHtml}` : ""}</div>`;
  }

  function events(rawEvents, tools) {
    const list = Array.isArray(rawEvents) ? rawEvents.slice(-200).filter(Boolean) : [];
    const notableGroups = new Map();
    const routineItems = [];

    for (const ev of list) {
      if (!ev || typeof ev !== "object") continue;
      const t = String(ev.type || "unknown");
      if (isEligibleHighlight(t)) {
        const gKey = t;
        if (!notableGroups.has(gKey)) notableGroups.set(gKey, []);
        notableGroups.get(gKey).push(ev);
      } else {
        routineItems.push(ev);
      }
    }

    const frontItems = [];
    const byRecency = [...notableGroups].sort((a,b) => b[1].at(-1).tick - a[1].at(-1).tick);
    for (const [gKey, grp] of byRecency) {
      if (frontItems.length >= 3) break;
      const latest = grp[grp.length - 1];
      const lbl = resolveLabel(tools, latest.type, "重点变化");
      const range = periodRange(grp);
      let lead = "";
      if (isShortage(latest.type)) {
        lead = `<strong>${lbl}</strong>（${grp.length}次，${range}）：${resolveNarrative(tools, latest.summary)}`;
      } else if (isDecree(latest.type)) {
        lead = `<strong>${lbl}</strong>（共${grp.length}次，${range}）：${esc(eventText(latest, tools))}`;
      } else {
        lead = `<strong>${lbl}</strong>（${range}）：${buildReportHtml(tools, latest)}`;
      }
      const moreHtml =
        grp.length > 1
          ? `<details data-gd-key="${esc(`ev-more:${gKey}`)}"><summary>查看同类详情（${grp.length}条）</summary><ul>${grp
              .map((it) => `<li>${esc(periodRange([it]))} ·${buildReportHtml(tools, it)}</li>`)
              .join("")}</ul></details>`
          : "";
      frontItems.push(`<div data-gd-key="${esc(`ev-front:${gKey}`)}">${lead}${moreHtml}</div>`);
    }

    const archiveRows = list.slice().reverse()
      .map((ev) => {
        const lbl = resolveLabel(tools, ev.type, "政务记录");
        return `<li>${esc(periodRange([ev]))} · <strong>${lbl}</strong>：${buildReportHtml(tools, ev)}</li>`;
      })
      .join("");

    const routineTypes = new Map();
    for (const ev of routineItems) {
      if (!routineTypes.has(ev.type)) routineTypes.set(ev.type, []);
      routineTypes.get(ev.type).push(ev);
    }
    const routineGroups = [...routineTypes].map(([type, group]) => {
      const rows = group.slice().reverse().map(ev => `<li>${esc(periodRange([ev]))} · ${resolveNarrative(tools,ev.summary)}</li>`).join("");
      return `<details data-gd-key="ev-type:${esc(type)}"><summary>${resolveLabel(tools,type,"常规活动")} · ${group.length} 条 · ${esc(periodRange(group))}</summary><ul>${rows}</ul></details>`;
    }).join("");
    const routineHtml = routineItems.length
      ? `<details data-gd-key="ev-routine"><summary>例行记录 共 ${routineItems.length} 条</summary>${routineGroups}</details>` : "";

    const archiveHtml = `<details data-gd-key="ev-archive"><summary>全部动态归档（${list.length}条）</summary><ul>${archiveRows}</ul></details>`;
    const frontHtml = frontItems.length ? frontItems.join("") : "<p>近期暂无值得关注的政务变化。</p>";
    return `<section data-gd-scope="events">${frontHtml}${routineHtml}${archiveHtml}</section>`;
  }

  function highlight(rawEvents, tools) {
    const list = Array.isArray(rawEvents) ? rawEvents.slice(-200) : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const ev = list[i];
      if (!ev || !isEligibleHighlight(ev.type)) continue;
      const lbl = resolveLabel(tools, ev.type, "重点动态");
      const sum = eventText(ev, tools).trim();
      return sum ? `${lbl}：${sum}` : lbl;
    }
    return "";
  }

  function ledger(rawRecords, renderEntry) {
    const records = Array.isArray(rawRecords) ? rawRecords : [];
    const groups = new Map();
    const gt = global.GameText && typeof global.GameText.label === "function" ? global.GameText.label : null;

    for (const rec of records) {
      if (!rec || typeof rec !== "object") continue;
      const t = String(rec.type || "other");
      if (!groups.has(t)) groups.set(t, []);
      groups.get(t).push(rec);
    }

    const parts = [];
    for (const [t, items] of groups.entries()) {
      const title = esc(gt ? gt(t, "其他账目") : TYPE_LABELS[t] || "其他账目");
      const rows = items
        .map((rec, idx) => {
          const rid = rec.ledger_id || rec.id || "";
          const reference = id => global.GameText?.reference(id) || "";
          const named = (key, fallback) => key ? (gt ? gt(key, fallback) : fallback) : "";
          const status = esc(named(rec.status, "已记录"));
          const actor = esc(named(rec.actor, "经办方"));
          const target = esc(named(rec.target, "往来方"));
          const ref = esc(named(rec.authority_ref, "已登记依据"));
          const sum = esc(global.GameText?.narrative(rec.summary) || "");
          const customHtml = typeof renderEntry === "function" ? renderEntry(rec) : "";
          const party = actor || target ? `${actor}${actor && target ? " → " : ""}${target} · ` : "";
          const refText = ref ? `（凭据：${ref}）` : "";
          const inner = customHtml || `<details data-gd-key="${esc(`ldg-item:${t}:${rid}:${idx}`)}"><summary>${party}${status}${refText}${rid ? ' · ' + esc(reference(rid)) : ''}</summary><div>${sum}</div></details>`;
          return `<li>${inner}</li>`;
        })
        .join("");
      parts.push(`<details data-gd-key="${esc(`ldg-grp:${t}`)}"><summary>${title}（${items.length}条）</summary><ul>${rows}</ul></details>`);
    }

    return `<section data-gd-scope="ledger">${parts.join("")}</section>`;
  }

  global.CivicDigest = { events, highlight, ledger };
})(typeof window !== "undefined" ? window : globalThis);
