(() => {
  const TYPE_MAP = {
    decree: "政令",
    proposal: "提案",
    counter: "协商",
    arbitration: "仲裁",
    funding: "拨付",
    trade: "交易",
  };

  function defaultEscape(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function defaultLabel(id) {
    if (window.GameText && typeof window.GameText.label === "function") {
      return window.GameText.label(id, "相关方");
    }
    return String(id || "相关方");
  }

  function defaultNarrative(text) {
    if (window.GameText && typeof window.GameText.narrative === "function") {
      return window.GameText.narrative(text);
    }
    return String(text ?? "");
  }

  function renderGroups(links, opts = {}) {
    if (!Array.isArray(links) || !links.length) return "";
    const esc = typeof opts.escape === "function" ? opts.escape : defaultEscape;
    const lbl = typeof opts.label === "function" ? opts.label : defaultLabel;
    const nar = typeof opts.narrative === "function" ? opts.narrative : defaultNarrative;
    const act = typeof opts.action === "function"
      ? opts.action
      : (_kind, id, text) => `<button type="button" class="cr-agent-btn" data-open-agent="${esc(id)}">${esc(text || lbl(id))}</button>`;

    const byType = new Map();
    for (const item of links) {
      const lt = String(item && item.link_type ? item.link_type : "general");
      if (!byType.has(lt)) byType.set(lt, []);
      byType.get(lt).push(item);
    }

    const parts = [];
    for (const [lt, list] of byType.entries()) {
      const catName = TYPE_MAP[lt] || "一般往来";
      const groupKey = `gd-type-${lt}`;

      const pairMap = new Map();
      for (const lnk of list) {
        const from = String(lnk.from || "");
        const to = String(lnk.to || "");
        const key = `${from}::${to}::${lt}`;
        let p = pairMap.get(key);
        if (!p) {
          p = { from, to, lt, items: [] };
          pairMap.set(key, p);
        }
        p.items.push(lnk);
      }

      const aggHtml = Array.from(pairMap.values()).map((p) => {
        const fromText = lbl(p.from);
        const toText = lbl(p.to);
        const ticks = p.items
          .map((x) => x.tick)
          .filter((t) => t !== undefined && t !== null && t !== "");
        const tickSummary = ticks.length ? `最近第 ${ticks.at(-1)} 日` : "";
        const rawKey = `gd-raw-${lt}-${p.from}-${p.to}`;
        const rawRows = p.items.slice().reverse().map((raw) => {
          const rTick = Number.isFinite(raw.tick) ? `第 ${esc(raw.tick)} 日　` : "";
          const rLab = raw.label ? esc(nar(raw.label)) : "无附加说明";
          return `<li>${rTick}${esc(fromText)} → ${esc(toText)}：${rLab}</li>`;
        }).join("");

        return `<div class="gd-agg-item">
          <div class="gd-agg-top">
            <div class="cr-pair-actors">
              ${act("agent", p.from, fromText)}
              <span>→</span>
              ${act("agent", p.to, toText)}
              <span class="cr-badge">${esc(catName)}</span>
            </div>
            <span class="cr-meta">${p.items.length} 次 · ${esc(tickSummary)}</span>
          </div>
          <details class="gd-raw" data-gd-key="${esc(rawKey)}">
            <summary>展开原始明细 (${p.items.length})</summary>
            <ul class="gd-raw-list">${rawRows}</ul>
          </details>
        </div>`;
      }).join("");

      parts.push(`<details class="gd-group" data-gd-key="${esc(groupKey)}">
        <summary>
          <span>${esc(catName)}</span>
          <span class="cr-meta">${pairMap.size} 对 · ${list.length} 条</span>
        </summary>
        ${aggHtml}
      </details>`);
    }

    return parts.join("");
  }

  window.InstitutionLinks = { renderGroups };
})();
