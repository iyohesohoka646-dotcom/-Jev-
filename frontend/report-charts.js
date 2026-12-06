(function (global) {
  "use strict";
  const INK = "var(--detail-ink,#2c241b)", MUTED = "var(--detail-muted,#6e5f4f)", PAPER = "transparent", ACCENT = "var(--detail-accent,#8b3a2b)", AVAIL = "var(--civic-teal,var(--detail-ink,#2f6645))";
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const fmtDash = (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : "—");
  const sgn = (n) => (n > 0 ? `+${n}` : `${n}`);
  const wrap = (body) => `<div style="color:${INK};background:${PAPER}">${body}</div>`;

  function treasury(days) {
    const list = Array.isArray(days) ? days : [];
    if (!list.length) return wrap(`<p class="mu">暂无资金观察数据</p>`);
    const W = 520, H = 148, pad = { l: 54, r: 14, t: 14, b: 24 }, pw = W - pad.l - pad.r, ph = H - pad.t - pad.b;
    const vals = list.flatMap((d) => [d.treasury_balance, d.treasury_available].filter((v) => typeof v === "number" && Number.isFinite(v)));
    const maxV = vals.length ? Math.max(1, ...vals) : 1, minV = vals.length ? Math.min(0, ...vals) : 0, span = Math.max(1, maxV - minV);
    const xAt = (i) => pad.l + (list.length === 1 ? pw / 2 : (i / (list.length - 1)) * pw);
    const yAt = (v) => pad.t + ph - ((v - minV) / span) * ph;
    const pathOf = (pick) => list.map((d, i) => `${i ? "L" : "M"}${xAt(i).toFixed(1)},${yAt(num(d[pick])).toFixed(1)}`).join(" ");
    const pts = list.map((d, i) => {
      const b = fmtDash(d.treasury_balance), a = fmtDash(d.treasury_available), lk = fmtDash(d.treasury_locked);
      const tip = `${d.date ?? "第" + fmtDash(d.tick) + "日"} 账面:${b} 可用:${a} 预留:${lk}`;
      return `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(num(d.treasury_balance)).toFixed(1)}" r="2.5" fill="${ACCENT}"><title>${esc(tip)}</title></circle>` +
        `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(num(d.treasury_available)).toFixed(1)}" r="2.5" fill="${AVAIL}"><title>${esc(tip)}</title></circle>`;
    }).join("");
    const last = list[list.length - 1];
    const lb = fmtDash(last.treasury_balance), la = fmtDash(last.treasury_available), llk = fmtDash(last.treasury_locked);
    const svg = `<svg role="img" aria-label="最近${list.length}个观测日的财政账面和可用余额变化" viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px;height:auto;display:block">` +
      `<line x1="${pad.l}" y1="${pad.t + ph}" x2="${W - pad.r}" y2="${pad.t + ph}" stroke="${MUTED}" stroke-width="1"/>` +
      `<line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${pad.t + ph}" stroke="${MUTED}" stroke-width="1"/>` +
      `<text x="${pad.l - 4}" y="${pad.t + 8}" text-anchor="end" font-size="10" fill="${MUTED}">${esc(maxV)}</text>` +
      `<text x="${pad.l - 4}" y="${pad.t + ph}" text-anchor="end" font-size="10" fill="${MUTED}">${esc(minV)}</text>` +
      `<path d="${pathOf("treasury_balance")}" fill="none" stroke="${ACCENT}" stroke-width="1.8"/>` +
      `<path d="${pathOf("treasury_available")}" fill="none" stroke="${AVAIL}" stroke-width="1.8" stroke-dasharray="4 2"/>` +
      `${pts}<text x="${pad.l}" y="${H - 5}" font-size="10" fill="${MUTED}">${esc(list[0].date ?? "")}</text>` +
      `<text x="${W - pad.r}" y="${H - 5}" text-anchor="end" font-size="10" fill="${MUTED}">${esc(last.date ?? "")}</text></svg>`;
    const endBox = `<div class="mu" style="margin-top:6px">截至${esc(last.date ?? "期末")}，账面 <b>${esc(lb)}</b> · 可用 <b>${esc(la)}</b> · 预留 <b>${esc(llk)}</b></div>`;
    const legend = `<div class="mu"><span style="color:${ACCENT}">— 账面</span> <span style="color:${AVAIL}">-- 可用</span> · 悬停节点可读预留</div>`;
    return wrap(legend + svg + endBox);
  }

  function months(list) {
    const arr = Array.isArray(list) ? list : [];
    if (!arr.length) return wrap(`<p class="mu">第 30 个游戏日生成首份月报。</p>`);
    const rows = arr.map((m, i) => {
      const idx = typeof m.month_index === "number" && Number.isFinite(m.month_index) ? m.month_index : (i + 1);
      const met = m && typeof m.metrics === "object" && m.metrics ? m.metrics : {};
      const ind = fmtDash(met.monthly_industrial);
      const tax = fmtDash(met.tax_collected);
      const bal = fmtDash(met.treasury_balance);
      return `<tr><td>第${esc(idx)}月</td><td>${esc(ind)}</td><td>${esc(tax)}</td><td>${esc(bal)}</td></tr>`;
    }).join("");
    return wrap(`<table class="tb"><thead><tr><th>月份</th><th>月度工业</th><th>税收收入</th><th>财政账面</th></tr></thead><tbody>${rows}</tbody></table>`);
  }

  function regions(snapshot) {
    const snap = snapshot && typeof snapshot === "object" ? snapshot : {};
    const dt = snap.date ?? snap.current_date ?? "";
    const list = Array.isArray(snap.regions) ? snap.regions.slice(0, 3) : [];
    if (!list.length) return wrap(`<p class="mu">暂无三区快照${dt ? `（${esc(dt)}）` : ""}</p>`);
    const rows = list.map((r) => {
      const name = typeof r.name === "string" && r.name.trim() !== "" ? r.name : "—";
      const pop = fmtDash(r.population);
      const pg = fmtDash(r.inventory && r.inventory.production_goods);
      const sat = fmtDash(r.satisfaction);
      return `<tr><td>${esc(name)}</td><td>${esc(pop)}</td><td>${esc(pg)}</td><td>${esc(sat)}</td></tr>`;
    }).join("");
    return wrap(`<div class="mu">分区对照 · 日期：<b>${esc(dt || "—")}</b></div>` +
      `<table class="tb"><thead><tr><th>区域</th><th>人口</th><th>生产资料</th><th>满意度</th></tr></thead><tbody>${rows}</tbody></table>`);
  }

  function evidence(receipt) {
    const r = receipt && typeof receipt === "object" ? receipt : {};
    if (r.available === false) return wrap(`<p class="mu">该期尚未完成取证，暂无可核对账目（与无入账记录不同）</p>`);
    const items = Array.isArray(r.records) ? r.records : Array.isArray(r.entries) ? r.entries : Array.isArray(r.items) ? r.items : [];
    if (!items.length) return wrap(`<p class="mu">该期暂无已入账记录</p>`);
    const ID_KEYS = ["ledger_id", "proposal_id", "reservation_id", "approval_ledger_id", "plan_id", "decree_id"];
    const html = global.CivicDigest.ledger(items, rec => {
      const name = (v) => global.GameText?.label(v) || '相关项目';
      const sumText = rec && typeof rec.summary === "string" && rec.summary.trim() !== "" ? (global.GameText?.narrative(rec.summary) || rec.summary.trim()) : '已入账单据';
      const ids = ID_KEYS
        .filter((k) => rec && typeof rec[k] === "string" && rec[k].trim() !== "")
        .map((k) => `<li data-source-id="${esc(rec[k])}">${k === 'approval_ledger_id' ? '核定依据 · ' : ''}${esc(global.GameText.reference(rec[k]))}</li>`);
      const delta = rec && rec.resource_delta && typeof rec.resource_delta === "object" ? rec.resource_delta : null;
      const acctLines = [];
      if (delta) {
        for (const [acct, resMap] of Object.entries(delta)) {
          if (!resMap || typeof resMap !== "object") continue;
          for (const [resId, amt] of Object.entries(resMap)) {
            if (typeof amt === "number" && Number.isFinite(amt)) {
              acctLines.push(`<li>${esc(name(acct))} · ${esc(name(resId))}：<b>${esc(sgn(amt))}</b></li>`);
            }
          }
        }
      }
      const idBlock = ids.length ? `<ul style="margin:4px 0;padding-left:18px">${ids.join("")}</ul>` : `<div class="mu">暂无编号</div>`;
      const acctBlock = acctLines.length ? `<ul style="margin:4px 0;padding-left:18px">${acctLines.join("")}</ul>` : `<div class="mu">暂无金额明细</div>`;
      return `<details style="margin:4px 0"><summary style="cursor:pointer">${esc(sumText)}</summary>${idBlock}${acctBlock}</details>`;
    });
    return wrap(`<div>${html}</div>`);
  }

  global.ReportCharts = { treasury, months, regions, evidence };
})(window);
