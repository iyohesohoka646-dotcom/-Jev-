(function (global) {
  "use strict";

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function hasNum(v) {
    return typeof v === "number" && Number.isFinite(v);
  }

  function fmtNum(v) {
    if (!hasNum(v)) return "缺测";
    return v.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  }

  function fmtSigned(v) {
    if (!hasNum(v)) return "缺测";
    var r = Number(v.toFixed(2));
    return (r > 0 ? "+" : "") + fmtNum(r || 0);
  }

  function normDays(days) {
    if (!Array.isArray(days)) return [];
    return days
      .filter(function (d) { return d && typeof d === "object"; })
      .slice()
      .sort(function (a, b) {
        var ta = hasNum(a.tick) ? a.tick : 0;
        var tb = hasNum(b.tick) ? b.tick : 0;
        return ta - tb;
      });
  }

  function normMonths(months) {
    if (!Array.isArray(months)) return [];
    return months
      .filter(function (m) { return m && typeof m === "object"; })
      .slice()
      .sort(function (a, b) {
        var ma = hasNum(a.month_index) ? a.month_index : 0;
        var mb = hasNum(b.month_index) ? b.month_index : 0;
        return ma - mb;
      });
  }

  function findDayByTick(days, targetTick) {
    for (var i = 0; i < days.length; i++) {
      if (days[i].tick === targetTick) return days[i];
    }
    return null;
  }

  function fiscalTiming(days, asOf) {
    if (!Number.isInteger(asOf) || asOf < 0) return "最近变动缺测 · 月结日期缺测";
    const cap = asOf;
    const list = Array.isArray(days)
      ? days
          .filter((d) => d && Number.isInteger(d.tick) && d.tick <= cap && d.tick >= 0)
          .map((d) => ({
            tick: d.tick,
            date: typeof d.date === "string" && d.date.trim() ? d.date.trim() : "",
            cents: hasNum(d.treasury_balance) ? Math.round(d.treasury_balance * 100) : null
          }))
          .sort((a, b) => a.tick - b.tick)
      : [];

    const dedup = [];
    for (const item of list) {
      if (dedup.length && dedup[dedup.length - 1].tick === item.tick) {
        dedup[dedup.length - 1] = item;
      } else {
        dedup.push(item);
      }
    }

    const nextSettlementDays = 30 - cap % 30;

    let lastChgText = "";
    for (let i = dedup.length - 1; i >= 1; i--) {
      const prev = dedup[i - 1];
      const curr = dedup[i];
      if (curr.tick - prev.tick === 1 && prev.cents !== null && curr.cents !== null) {
        const diff = curr.cents - prev.cents;
        if (diff !== 0) {
          const datePart = curr.date || `第${curr.tick}日`;
          lastChgText = `最近可核实变动　${datePart}　${fmtSigned(diff / 100)}`;
          break;
        }
      }
    }

    if (!lastChgText) {
      let contiguousFull = cap >= 0 && dedup.length === cap + 1;
      if (contiguousFull) {
        for (let i = 0; i < dedup.length; i++) {
          if (dedup[i].tick !== i || dedup[i].cents === null) {
            contiguousFull = false;
            break;
          }
        }
      }
      if (contiguousFull && cap > 0) {
        lastChgText = "开局以来未变";
      } else if (contiguousFull && cap === 0) {
        lastChgText = "开局首日，尚无前日观测";
      } else {
        lastChgText = "现有日记录中暂无可核实变动";
      }
    }

    return `${lastChgText}　·　距下次月结 ${nextSettlementDays} 日`;
  }

  function renderCompositionBar(avail, locked) {
    if (!hasNum(avail) || !hasNum(locked) || avail < 0 || locked < 0) return "";
    var a = hasNum(avail) && avail > 0 ? avail : 0;
    var l = hasNum(locked) && locked > 0 ? locked : 0;
    var total = a + l;
    var aPct = total > 0 ? Math.max(0, Math.min(100, (a / total) * 100)) : 0;
    var lPct = total > 0 ? Math.max(0, Math.min(100, (l / total) * 100)) : 0;
    return (
      '<div class="fr-bar-wrap" aria-hidden="true">' +
      '<span class="fr-bar-avail" style="width:' + aPct.toFixed(1) + '%"></span>' +
      '<span class="fr-bar-locked" style="width:' + lPct.toFixed(1) + '%"></span>' +
      "</div>"
    );
  }

  function renderLedger(sliceDays) {
    if (!sliceDays.length) {
      return '<details class="fr-details"><summary class="fr-summary">逐日流水（无记录）</summary><div class="fr-empty">暂无日观测记录</div></details>';
    }
    var rows = sliceDays.slice(-60).map(function (d) {
      var dayLabel = esc(d.date || ("第" + (hasNum(d.tick) ? d.tick : "缺测") + "日"));
      return (
        "<tr>" +
        "<td>" + dayLabel + "</td>" +
        '<td class="fr-num">' + esc(fmtNum(d.treasury_balance)) + "</td>" +
        '<td class="fr-num">' + esc(fmtNum(d.treasury_available)) + "</td>" +
        '<td class="fr-num">' + esc(fmtNum(d.treasury_locked)) + "</td>" +
        "</tr>"
      );
    }).join("");
    return (
      '<details class="fr-details">' +
      '<summary class="fr-summary">逐日流水（最近' + Math.min(sliceDays.length, 60) + "日）</summary>" +
      '<div class="fr-table-scroll"><table class="fr-table"><thead><tr>' +
      '<th>日期</th><th class="fr-num">余额</th><th class="fr-num">可用</th><th class="fr-num">预留</th>' +
      "</tr></thead><tbody>" + rows + "</tbody></table></div></details>"
    );
  }

  function selectFiscalMonth(samples, selectedMonth, asOfTick) {
    if (!Array.isArray(samples) || !Number.isInteger(asOfTick) || asOfTick <= 0) return null;
    const m = selectedMonth ?? Math.ceil(asOfTick / 30);
    if (!Number.isInteger(m) || m < 1 || m > 120) return null;
    const minFrom = (m - 1) * 30 + 1;
    const expectedTo = Math.min(asOfTick, m * 30);
    return (
      samples.find(
        (s) =>
          s &&
          typeof s === "object" &&
          s.period_index === m &&
          Number.isInteger(s.from_tick) &&
          Number.isInteger(s.to_tick) &&
          s.from_tick >= minFrom &&
          s.from_tick <= s.to_tick &&
          s.to_tick === expectedTo
      ) ?? null
    );
  }

  function renderFiscalMonth(sample, asOfTick) {
    if (!sample) {
      const message = asOfTick === 0 ? '首日结算后开始记录月内收支。'
        : asOfTick > 3600 ? '月度观测保留开局前十年。' : '本期暂无月度财政观测。';
      return `<section class="fr-month-attribution"><p class="fr-attr-muted">${message}</p></section>`;
    }

    const periodNum = sample.period_index;
    const rangeText = `第 ${esc(sample.from_tick)}–${esc(sample.to_tick)} 日`;
    const daysText = Number.isInteger(sample.sample_count) ? `${esc(sample.sample_count)} 天` : '天数缺测';
    const settleText = sample.complete ? '已结算' : '本月累计';

    const inflow = sample.sums?.treasury_inflow;
    const outflow = sample.sums?.treasury_outflow;
    const scaleMax = Math.max(hasNum(inflow) ? inflow : 0, hasNum(outflow) ? outflow : 0);
    const percent = value => hasNum(value) && value > 0 && scaleMax > 0 ? 100 * value / scaleMax : 0;
    const means = sample.means ?? {};
    const balanceText = fmtNum(means.treasury_balance);
    const availableText = fmtNum(means.treasury_available);
    const empText = hasNum(means.employment_rate) ? `${esc(fmtNum(means.employment_rate * 100))}%` : '—';
    const priceText = fmtNum(means.price_index);
    const netText = hasNum(inflow) && hasNum(outflow) ? fmtSigned(inflow - outflow) : '缺测';

    return `
  <section class="fr-month-attribution">
    <div class="rf-bridge">
      <div class="rf-bridge-hd">
        <span>第 ${esc(periodNum)} 月 · ${rangeText}（${daysText}）· ${esc(settleText)}</span>
        <span>净额 ${netText}</span>
      </div>
      <div class="rf-bridge-row">
        <span class="rf-bridge-lbl">国库流入</span>
        <div class="rf-bridge-track" aria-hidden="true">
          <div class="rf-bridge-bar is-pos" style="width:${percent(inflow).toFixed(2)}%"></div>
        </div>
        <span class="rf-bridge-val">${fmtNum(inflow)}</span>
      </div>
      <div class="rf-bridge-row">
        <span class="rf-bridge-lbl">国库流出</span>
        <div class="rf-bridge-track" aria-hidden="true">
          <div class="rf-bridge-bar is-neg" style="width:${percent(outflow).toFixed(2)}%"></div>
        </div>
        <span class="rf-bridge-val">${fmtNum(outflow)}</span>
      </div>
    </div>
    <div class="fr-attr-grid">
      <div><span class="fr-attr-muted">日均国库余额</span><strong>${balanceText}</strong></div>
      <div><span class="fr-attr-muted">日均可用额</span><strong>${availableText}</strong></div>
      <div><span class="fr-attr-muted">日均就业率</span><strong>${empText}</strong></div>
      <div><span class="fr-attr-muted">日均物价指数</span><strong>${priceText}</strong></div>
    </div>
  </section>`.trim();
  }

  function summary(days, months, selectedMonth, observedMonths) {
    var allDays = normDays(days);
    var allMonths = normMonths(months);
    var isHist = hasNum(selectedMonth);
    var targetMonth = null;
    if (isHist) {
      for (var i = 0; i < allMonths.length; i++) {
        if (allMonths[i].month_index === selectedMonth) {
          targetMonth = allMonths[i];
          break;
        }
      }
    }

    if (isHist && !targetMonth) return '<p class="fr-empty">所选月份还没有月结档案。</p>';
    var cutTick = targetMonth && hasNum(targetMonth.tick) ? targetMonth.tick : null;
    var scopedDays = cutTick !== null
      ? allDays.filter(function (d) { return hasNum(d.tick) && d.tick <= cutTick; })
      : allDays;

    var latestDay = isHist ? findDayByTick(scopedDays, cutTick) : scopedDays.at(-1);
    var prevDay = latestDay && findDayByTick(scopedDays, latestDay.tick - 1);

    var bal = latestDay && hasNum(latestDay.treasury_balance)
      ? latestDay.treasury_balance
      : (targetMonth && targetMonth.metrics && hasNum(targetMonth.metrics.treasury_balance)
          ? targetMonth.metrics.treasury_balance
          : null);
    var avail = latestDay && hasNum(latestDay.treasury_available) ? latestDay.treasury_available : null;
    var locked = latestDay && hasNum(latestDay.treasury_locked) ? latestDay.treasury_locked : null;

    var delta = (hasNum(bal) && prevDay && hasNum(prevDay.treasury_balance))
      ? (bal - prevDay.treasury_balance)
      : null;

    var curTick = latestDay && hasNum(latestDay.tick)
      ? latestDay.tick
      : (targetMonth && hasNum(targetMonth.tick) ? targetMonth.tick : null);

    var settledMatch = null;
    for (var j = 0; j < allMonths.length; j++) {
      var m = allMonths[j];
      if (isHist && m.month_index > selectedMonth) continue;
      if (hasNum(curTick) && hasNum(m.tick) && m.tick === curTick) {
        settledMatch = m;
      } else if (!settledMatch && hasNum(curTick) && curTick > 0 && curTick % 30 === 0 && hasNum(m.month_index) && m.month_index * 30 === curTick) {
        settledMatch = m;
      }
    }

    var settledBadge = settledMatch
      ? '<span class="fr-tag">第' + esc(settledMatch.month_index) + "月已结算</span>"
      : (isHist && targetMonth ? '<span class="fr-tag">第' + esc(targetMonth.month_index) + "月月末</span>" : "");

    var dateStr = latestDay && latestDay.date
      ? latestDay.date
      : (targetMonth && targetMonth.date ? targetMonth.date : (hasNum(curTick) ? ("第" + curTick + "日") : "缺测"));

    var noteClass = hasNum(delta) && delta !== 0 ? 'fr-chg-note' : 'fr-flat-note';
    var statusLine = '<div class="' + noteClass + '">' + esc(fiscalTiming(scopedDays, curTick)) + '</div>';
    const sample = selectFiscalMonth(observedMonths, selectedMonth, curTick);

    return (
      '<section class="fr-root fr-summary-card">' +
      '<div class="fr-head">' +
      '<span class="fr-date">' + esc(dateStr) + "</span>" +
      settledBadge +
      "</div>" +
      '<div class="fr-kpis">' +
      '<div class="fr-kpi"><span class="fr-k">可用额</span><strong class="fr-v">' + esc(fmtNum(avail)) + "</strong></div>" +
      '<div class="fr-kpi"><span class="fr-k">预留额</span><strong class="fr-v">' + esc(fmtNum(locked)) + "</strong></div>" +
      '<div class="fr-kpi"><span class="fr-k">余额较前日</span><strong class="fr-v">' + esc(fmtSigned(delta)) + "</strong></div>" +
      '<div class="fr-kpi"><span class="fr-k">国库余额</span><strong class="fr-v">' + esc(fmtNum(bal)) + "</strong></div>" +
      "</div>" +
      renderCompositionBar(avail, locked) +
      statusLine +
      renderFiscalMonth(sample, curTick) +
      renderLedger(scopedDays) +
      "</section>"
    );
  }

  function comparison(months, selectedMonth) {
    var allMonths = normMonths(months).filter(function (m) {
      if (!hasNum(selectedMonth)) return true;
      return hasNum(m.month_index) && m.month_index <= selectedMonth;
    });

    var recent = allMonths.slice(-6);
    if (!recent.length) {
      return '<section class="fr-root fr-comp-card"><div class="fr-empty">暂无已结月份对比数据</div></section>';
    }

    var maxAbs = 1;
    var items = recent.map(function (m, idx) {
      var met = m.metrics || {};
      var bal = hasNum(met.treasury_balance) ? met.treasury_balance : null;
      var prevM = allMonths.find(function (p) { return p.month_index === m.month_index - 1; });
      var prevBal = prevM && prevM.metrics && hasNum(prevM.metrics.treasury_balance)
        ? prevM.metrics.treasury_balance
        : null;
      var diff = (hasNum(bal) && hasNum(prevBal)) ? (bal - prevBal) : null;
      if (hasNum(diff) && Math.abs(diff) > maxAbs) maxAbs = Math.abs(diff);
      return {
        m: m,
        met: met,
        bal: bal,
        diff: diff
      };
    });

    var rowsHtml = items.map(function (it) {
      var mIdx = hasNum(it.m.month_index) ? ("第" + it.m.month_index + "月") : "缺测";
      var dt = it.m.date || (hasNum(it.m.tick) ? ("第" + it.m.tick + "日") : "缺测");
      var pct = hasNum(it.diff) ? Math.min(100, (Math.abs(it.diff) / maxAbs) * 100) : 0;
      var dirClass = !hasNum(it.diff) || it.diff === 0
        ? "fr-bar-flat"
        : (it.diff > 0 ? "fr-bar-pos" : "fr-bar-neg");

      return (
        '<div class="fr-comp-row">' +
        '<div class="fr-comp-meta">' +
        '<span class="fr-m-name">' + esc(mIdx) + "</span>" +
        '<span class="fr-m-date">' + esc(dt) + "</span>" +
        '<span class="fr-m-bal">余额 ' + esc(fmtNum(it.bal)) + "</span>" +
        '<span class="fr-m-diff">' + esc(fmtSigned(it.diff)) + "</span>" +
        "</div>" +
        '<div class="fr-track"><span class="fr-fill ' + dirClass + '" style="width:' + pct.toFixed(1) + '%"></span></div>' +
        '<div class="fr-m-sub">' +
        "<span>税收 " + esc(fmtNum(it.met.tax_collected)) + "</span>" +
        "<span>单位发薪 " + esc(fmtNum(it.met.wages_paid)) + "</span>" +
        "<span>工业产出 " + esc(fmtNum(it.met.monthly_industrial)) + "</span>" +
        "<span>国内生产总值 " + esc(fmtNum(it.met.monthly_gdp)) + "</span>" +
        "</div>" +
        "</div>"
      );
    }).join("");

    return (
      '<section class="fr-root fr-comp-card">' +
      '<div class="fr-comp-head"><span>最近' + recent.length + "期月结</span><span>相对上期余额变化</span></div>" +
      '<div class="fr-comp-list">' + rowsHtml + "</div>" +
      "</section>"
    );
  }

  global.FiscalReview = {
    summary: summary,
    comparison: comparison
  };
})(typeof window !== "undefined" ? window : this);
