(function (global) {
  "use strict";

  function escapeHtml(val) {
    if (val === null || val === undefined) return "";
    return String(val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isFiniteNum(v) {
    return typeof v === "number" && Number.isFinite(v);
  }

  function formatNum(v) {
    if (!isFiniteNum(v)) return "—";
    return v.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  }

  function formatPct(v) {
    if (!isFiniteNum(v)) return "—";
    return (v * 100).toFixed(1).replace(/\.0$/, "") + "%";
  }

  function shortTick(m) {
    return "第" + m.month_index + "月";
  }

  function periodLabel(m) {
    return shortTick(m) + (m.date ? " · " + m.date : "");
  }

  // Build non-gapped contiguous segments so missing month_index values never draw connecting lines
  function buildSegments(seriesItems) {
    const segments = [];
    let current = [];
    for (let i = 0; i < seriesItems.length; i++) {
      const item = seriesItems[i];
      if (!isFiniteNum(item.value)) {
        if (current.length > 0) {
          segments.push(current);
          current = [];
        }
        continue;
      }
      if (current.length > 0) {
        const prev = current[current.length - 1];
        const diff = item.monthIndex - prev.monthIndex;
        if (diff !== 1) {
          segments.push(current);
          current = [];
        }
      }
      current.push(item);
    }
    if (current.length > 0) {
      segments.push(current);
    }
    return segments;
  }

  function renderFlatFacet(title, items) {
    if (items.length < 2 || !isFiniteNum(items[0].value)) return "";
    const first = items[0];
    const flat = items.every((item, index) =>
      item.monthIndex === first.monthIndex + index && item.value === first.value);
    if (!flat) return "";
    return `<div class="rf-flat">第${first.monthIndex}–${items.at(-1).monthIndex}月 · ${escapeHtml(title)}维持在 <b>${escapeHtml(formatNum(first.value))}</b></div>`;
  }

  function renderMetricFacet(opts) {
    const title = opts.title;
    const unitHint = opts.unitHint;
    const toneClass = opts.toneClass;
    const items = opts.items;

    const flat = renderFlatFacet(title, items);
    if (flat) return flat;

    const validVals = items.map(function (d) { return d.value; }).filter(isFiniteNum);
    if (validVals.length === 0) {
      return (
        '<div class="crf-facet ' + toneClass + '">' +
          '<div class="crf-facet-head">' +
            '<span class="crf-facet-title">' + escapeHtml(title) + "</span>" +
            '<span class="crf-facet-scale">' + escapeHtml(unitHint) + "</span>" +
          '</div>' +
          '<div class="crf-empty-box" role="status">暂无有效观测数据</div>' +
        "</div>"
      );
    }

    let minVal = Math.min.apply(null, validVals);
    let maxVal = Math.max.apply(null, validVals);
    if (minVal === maxVal) {
      const pad = Math.abs(maxVal) * 0.15 || 1;
      minVal = minVal >= 0 ? Math.max(0, minVal - pad) : minVal - pad;
      maxVal = maxVal + pad;
    } else if (minVal > 0 && minVal / maxVal > 0.5) {
      minVal = minVal * 0.85;
    } else if (minVal > 0) {
      minVal = 0;
    }

    const span = maxVal - minVal || 1;
    const svgW = 296;
    const svgH = 82;
    const padL = 19;
    const padR = 19;
    const padT = 12;
    const padB = 18;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const n = items.length;

    function xPos(idx) {
      if (n <= 1) return padL + plotW / 2;
      const first = items[0].monthIndex;
      return padL + (items[idx].monthIndex - first) / (items[n - 1].monthIndex - first) * plotW;
    }

    function yPos(val) {
      const ratio = (val - minVal) / span;
      return padT + (1 - ratio) * plotH;
    }

    const segments = buildSegments(items.map(function (d, i) {
      return {
        index: i,
        monthIndex: d.monthIndex,
        value: d.value,
        x: xPos(i),
        y: yPos(d.value)
      };
    }));

    const lineSvg = segments
      .filter(function (seg) { return seg.length >= 2; })
      .map(function (seg) {
        const pts = seg.map(function (p) { return p.x.toFixed(1) + "," + p.y.toFixed(1); }).join(" ");
        return '<polyline class="crf-line" points="' + pts + '" fill="none" />';
      })
      .join("");

    const xTicks = items
      .map(function (d, i) {
        const x = xPos(i);
        return (
          '<text class="crf-axis-x" x="' + x.toFixed(1) + '" y="' + (svgH - 3) + '" text-anchor="middle">' +
            escapeHtml(shortTick(d.raw)) +
          "</text>"
        );
      })
      .join("");

    const pointsHtml = items
      .map(function (d, i) {
        const x = xPos(i);
        const y = isFiniteNum(d.value) ? yPos(d.value) : padT + plotH;
        const valText = isFiniteNum(d.value) ? formatNum(d.value) : "缺测";
        const label = periodLabel(d.raw) + " · " + title + "：" + valText;
        if (!isFiniteNum(d.value)) {
          return (
            '<button type="button" class="crf-pt crf-pt--missing" ' +
              'style="left:' + ((x / svgW) * 100).toFixed(2) + "%;top:" + ((y / svgH) * 100).toFixed(2) + '%;" ' +
              'aria-label="' + escapeHtml(label) + '" title="' + escapeHtml(label) + '">' +
              '<span class="crf-pt-mark">×</span>' +
            "</button>"
          );
        }
        return (
          '<button type="button" class="crf-pt" ' +
            'style="left:' + ((x / svgW) * 100).toFixed(2) + "%;top:" + ((y / svgH) * 100).toFixed(2) + '%;" ' +
            'aria-label="' + escapeHtml(label) + '" title="' + escapeHtml(label) + '">' +
            '<span class="crf-pt-dot"></span>' +
            '<span class="crf-pt-tip">' + escapeHtml(shortTick(d.raw) + " " + valText) + "</span>" +
          "</button>"
        );
      })
      .join("");

    const latestValid = items[items.length - 1].value;

    return (
      '<div class="crf-facet ' + toneClass + '">' +
        '<div class="crf-facet-head">' +
          '<span class="crf-facet-title">' + escapeHtml(title) + "</span>" +
          '<span class="crf-facet-val">最新 ' + escapeHtml(formatNum(latestValid)) + "</span>" +
        '</div>' +
        '<div class="crf-facet-sub">' +
          '<span class="crf-scale-bound">轴 ' + escapeHtml(formatNum(minVal)) + "–" + escapeHtml(formatNum(maxVal)) + "</span>" +
          '<span class="crf-scale-note">' + escapeHtml(unitHint) + "</span>" +
        '</div>' +
        '<div class="crf-plot-wrap">' +
          '<svg class="crf-svg" viewBox="0 0 ' + svgW + " " + svgH + '" role="img" aria-label="' + escapeHtml(title + "走势图，区间" + formatNum(minVal) + "至" + formatNum(maxVal)) + '">' +
            '<line class="crf-gridline" x1="' + padL + '" y1="' + padT + '" x2="' + (svgW - padR) + '" y2="' + padT + '" />' +
            '<line class="crf-gridline" x1="' + padL + '" y1="' + (padT + plotH) + '" x2="' + (svgW - padR) + '" y2="' + (padT + plotH) + '" />' +
            lineSvg +
            xTicks +
          "</svg>" +
          '<div class="crf-pts-layer">' + pointsHtml + "</div>" +
        "</div>" +
      "</div>"
    );
  }

  function renderMonths(months, selectedMonth) {
    const rawList = Array.isArray(months) ? months.slice() : [];
    const hasSelected = selectedMonth !== null && selectedMonth !== undefined && isFiniteNum(Number(selectedMonth));
    const cutoff = hasSelected ? Number(selectedMonth) : null;

    const filtered = rawList
      .filter(function (m) {
        if (!m || !Number.isInteger(m.month_index) || m.month_index < 1) return false;
        if (cutoff !== null && Number(m.month_index) > cutoff) return false;
        return true;
      })
      .sort(function (a, b) {
        return Number(a.month_index) - Number(b.month_index);
      });

    const recent = filtered.slice(-6);
    const scopeText = cutoff !== null ? "截至第" + cutoff + "月" : "最近月结";

    if (recent.length === 0) {
      return (
        '<section class="crf-panel crf-panel--months" aria-label="跨月工业与税收走势">' +
          '<header class="crf-head">' +
            '<span class="crf-kicker">月结档案</span>' +
            '<span class="crf-meta">' + escapeHtml(scopeText) + "</span>" +
          "</header>" +
          '<div class="crf-empty-box" role="status">第 30 个游戏日产生首份月报。</div>' +
        "</section>"
      );
    }

    const indItems = recent.map(function (m) {
      const val = m.metrics && isFiniteNum(m.metrics.monthly_industrial)
        ? Number(m.metrics.monthly_industrial)
        : NaN;
      return { monthIndex: Number(m.month_index), value: val, raw: m };
    });

    const taxItems = recent.map(function (m) {
      const val = m.metrics && isFiniteNum(m.metrics.tax_collected)
        ? Number(m.metrics.tax_collected)
        : NaN;
      return { monthIndex: Number(m.month_index), value: val, raw: m };
    });

    const singleNote = recent.length === 1
      ? '<div class="crf-notice" role="status">首份月报（' + escapeHtml(periodLabel(recent[0])) + "）</div>"
      : "";

    const tableRows = recent
      .slice()
      .reverse()
      .map(function (m) {
        const mx = m.metrics || {};
        return (
          "<tr>" +
            "<td>" + escapeHtml(periodLabel(m)) + "</td>" +
            "<td>" + escapeHtml(formatNum(mx.monthly_industrial)) + "</td>" +
            "<td>" + escapeHtml(formatNum(mx.tax_collected)) + "</td>" +
            "<td>" + escapeHtml(formatNum(mx.monthly_gdp)) + "</td>" +
            "<td>" + escapeHtml(formatNum(mx.wages_paid)) + "</td>" +
            "<td>" + escapeHtml(formatNum(mx.treasury_balance)) + "</td>" +
          "</tr>"
        );
      })
      .join("");

    return (
      '<section class="crf-panel crf-panel--months" aria-label="跨月工业与税收走势">' +
        '<header class="crf-head">' +
          '<span class="crf-kicker">工业与税收</span>' +
          '<span class="crf-meta">' + escapeHtml(scopeText) + "</span>" +
        "</header>" +
        singleNote +
        '<div class="crf-facets">' +
          renderMetricFacet({
            title: "工业产量",
            unitHint: "产量",
            toneClass: "crf-facet--ind",
            items: indItems
          }) +
          renderMetricFacet({
            title: "税收收入",
            unitHint: "金额",
            toneClass: "crf-facet--tax",
            items: taxItems
          }) +
        "</div>" +
        '<details class="crf-details">' +
          '<summary class="crf-summary">月度原表</summary>' +
          '<div class="crf-table-scroll">' +
            '<table class="crf-table">' +
              "<thead>" +
                "<tr>" +
                  "<th>期别</th>" +
                  "<th>工业</th>" +
                  "<th>税收</th>" +
                  "<th>GDP</th>" +
                  "<th>单位发薪*</th>" +
                  "<th>国库余量</th>" +
                "</tr>" +
              "</thead>" +
              "<tbody>" + tableRows + "</tbody>" +
            "</table>" +
          "</div>" +
          '<p class="crf-footnote">*注：工资实际为单位发薪，非国库支出。</p>' +
        "</details>" +
      "</section>"
    );
  }

  function validateRegionsSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") {
      return { ok: false, reason: "快照对象缺失" };
    }
    if (!Array.isArray(snapshot.regions) || snapshot.regions.length !== 3) {
      return { ok: false, reason: "三区数据不完整（需三区齐全）" };
    }

    let totalPop = 0;
    let totalProd = 0;
    const parsed = [];

    for (let i = 0; i < snapshot.regions.length; i++) {
      const r = snapshot.regions[i];
      if (!r || typeof r !== "object") {
        return { ok: false, reason: "第" + (i + 1) + "区记录缺失" };
      }
      if (r.name === undefined || r.name === null || String(r.name).trim() === "") {
        return { ok: false, reason: "存在未命名区域" };
      }
      const pop = r.population;
      const prod = r.inventory && r.inventory.production_goods;
      if (!isFiniteNum(pop) || pop < 0 || !isFiniteNum(prod) || prod < 0) {
        return { ok: false, reason: String(r.name) + "的读数不完整" };
      }
      totalPop += pop;
      totalProd += prod;
      parsed.push({
        id: r.id != null ? String(r.id) : "r-" + i,
        name: String(r.name).trim(),
        population: pop,
        productionGoods: prod,
        satisfaction: isFiniteNum(r.satisfaction) ? r.satisfaction : null
      });
    }

    if (totalPop <= 0 || totalProd <= 0) {
      return { ok: false, reason: "三区人口或生产资料合计为零，无法计算份额" };
    }

    return {
      ok: true,
      date: snapshot.date != null && String(snapshot.date).trim() !== "" ? String(snapshot.date).trim() : "当前快照",
      totalPop: totalPop,
      totalProd: totalProd,
      regions: parsed.map(function (item) {
        return {
          id: item.id,
          name: item.name,
          population: item.population,
          productionGoods: item.productionGoods,
          popShare: item.population / totalPop,
          prodShare: item.productionGoods / totalProd,
          satisfaction: item.satisfaction
        };
      })
    };
  }

  function renderRegions(snapshot) {
    const check = validateRegionsSnapshot(snapshot);
    const snapDate = snapshot && snapshot.date != null && String(snapshot.date).trim() !== ""
      ? String(snapshot.date).trim()
      : "当前快照";

    if (!check.ok) {
      return (
        '<section class="crf-panel crf-panel--regions" aria-label="三区人口与生产资料份额">' +
          '<header class="crf-head">' +
            '<span class="crf-kicker">占全国的比重</span>' +
            '<span class="crf-meta">' + escapeHtml(snapDate) + "</span>" +
          "</header>" +
          '<div class="crf-error-box" role="alert">' + escapeHtml(check.reason) + "</div>" +
        "</section>"
      );
    }

    const rowsHtml = check.regions
      .map(function (r) {
        const popPctStr = formatPct(r.popShare);
        const prodPctStr = formatPct(r.prodShare);
        const popLeft = Math.max(0, Math.min(100, r.popShare * 100));
        const prodLeft = Math.max(0, Math.min(100, r.prodShare * 100));
        const spanLeft = Math.min(popLeft, prodLeft);
        const spanWidth = Math.abs(prodLeft - popLeft);
        const label = r.name + "：人口份额" + popPctStr + "，生产资料份额" + prodPctStr;

        return (
          '<div class="crf-reg-row" tabindex="0" aria-label="' + escapeHtml(label) + '">' +
            '<div class="crf-reg-top">' +
              '<span class="crf-reg-name">' + escapeHtml(r.name) + "</span>" +
              '<span class="crf-reg-nums">' +
                '<span class="crf-chip crf-chip--pop">人口 ' + escapeHtml(popPctStr) + "</span>" +
                '<span class="crf-chip crf-chip--prod">物资 ' + escapeHtml(prodPctStr) + "</span>" +
              "</span>" +
            "</div>" +
            '<div class="crf-ruler" role="presentation">' +
              '<span class="crf-ruler-tick" style="left:25%"></span>' +
              '<span class="crf-ruler-tick" style="left:50%"></span>' +
              '<span class="crf-ruler-tick" style="left:75%"></span>' +
              '<span class="crf-ruler-bridge" style="left:' + spanLeft.toFixed(1) + "%;width:" + spanWidth.toFixed(1) + '%"></span>' +
              '<span class="crf-mark crf-mark--pop" style="left:' + popLeft.toFixed(1) + '%" title="人口份额 ' + escapeHtml(popPctStr) + '"></span>' +
              '<span class="crf-mark crf-mark--prod" style="left:' + prodLeft.toFixed(1) + '%" title="生产资料份额 ' + escapeHtml(prodPctStr) + '"></span>' +
            "</div>" +
          "</div>"
        );
      })
      .join("");

    const detailRows = check.regions
      .map(function (r) {
        const satText = r.satisfaction !== null ? formatNum(r.satisfaction) : "未附";
        return (
          "<tr>" +
            "<td>" + escapeHtml(r.name) + "</td>" +
            "<td>" + escapeHtml(formatNum(r.population)) + " (" + escapeHtml(formatPct(r.popShare)) + ")</td>" +
            "<td>" + escapeHtml(formatNum(r.productionGoods)) + " (" + escapeHtml(formatPct(r.prodShare)) + ")</td>" +
            "<td>" + escapeHtml(satText) + "</td>" +
          "</tr>"
        );
      })
      .join("");

    return (
      '<section class="crf-panel crf-panel--regions" aria-label="三区人口与生产资料份额">' +
        '<header class="crf-head">' +
          '<span class="crf-kicker">占全国的比重</span>' +
          '<span class="crf-meta">' + escapeHtml(check.date) + "</span>" +
        "</header>" +
        '<div class="crf-legend" aria-hidden="true">' +
          '<span class="crf-leg-item"><i class="crf-dot crf-dot--pop"></i>人口份额</span>' +
          '<span class="crf-leg-item"><i class="crf-dot crf-dot--prod"></i>生产资料份额</span>' +
          '<span class="crf-leg-scale">0% · 50% · 100%</span>' +
        "</div>" +
        '<div class="crf-reg-list">' + rowsHtml + "</div>" +
        '<details class="crf-details">' +
          '<summary class="crf-summary">地区原表</summary>' +
          '<div class="crf-table-scroll">' +
            '<table class="crf-table">' +
              "<thead>" +
                "<tr>" +
                  "<th>区域</th>" +
                  "<th>人口</th>" +
                  "<th>生产资料</th>" +
                  "<th>满意度</th>" +
                "</tr>" +
              "</thead>" +
              "<tbody>" + detailRows + "</tbody>" +
            "</table>" +
          "</div>" +
          '<p class="crf-footnote">分母为当期三区合计（人口' + escapeHtml(formatNum(check.totalPop)) + "，生产资料" + escapeHtml(formatNum(check.totalProd)) + "）。</p>" +
        "</details>" +
      "</section>"
    );
  }

  global.CivicReportFigures = {
    months: renderMonths,
    regions: renderRegions
  };
})(typeof window !== "undefined" ? window : globalThis);
