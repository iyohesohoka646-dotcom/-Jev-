(() => {
  'use strict';

  const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const number = value => Number.isFinite(value) ? format.format(value) : '—';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => (
    {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]
  ));
  const finance = document.getElementById('finance-page');
  const regions = document.getElementById('regions-page');
  const fields = ['treasury_balance', 'treasury_available', 'treasury_locked'];
  const labels = ['账面', '可用', '预留'];
  let sessionId;
  let channel;
  let model;
  let pending;
  let sampledKey;
  let rows = [];
  let problem = '';
  let lastRegionHTML;

  function valueRange(values) {
    const low = Math.min(...values);
    const high = Math.max(...values);
    // Even an unchanged balance gets a labeled interval around it.
    const spread = high - low || Math.max(2, Math.abs(high) * 0.05);
    const step = 10 ** Math.floor(Math.log10(spread / 3));
    return [
      Math.floor((low - spread * 0.08) / step) * step,
      Math.ceil((high + spread * 0.08) / step) * step
    ];
  }

  function plot(days) {
    const values = days.flatMap(day => fields.slice(0, 2).map(key => day[key])).filter(Number.isFinite);
    if (!values.length) return '<p class="monitor-empty">这段时间没有财政读数</p>';
    const first = days[0].tick;
    const last = days.at(-1).tick;
    const [low, high] = valueRange(values);
    const x = tick => last === first ? 50 : 1 + (tick - first) / (last - first) * 98;
    const y = value => 97 - (value - low) / (high - low) * 94;
    const lines = fields.slice(0, 2).map((key, idx) => {
      const path = [];
      const points = [];
      let previousTick;
      for (const day of days) {
        if (!Number.isFinite(day[key])) continue;
        const px = x(day.tick).toFixed(2), py = y(day[key]).toFixed(2);
        const continuous = previousTick !== undefined && day.tick === previousTick + 1;
        path.push((continuous ? 'L' : 'M') + px + ',' + py);
        if (!continuous || day.tick === last) {
          points.push('<path d="M' + px + ',' + py + 'h0" class="monitor-dot"/>');
        }
        previousTick = day.tick;
      }
      return '<g class="monitor-line series-' + idx + '"><path d="' + path.join(' ') + '"/>' + points.join('') + '</g>';
    }).join('');
    const dayLabels = '<span>第 ' + first + ' 日</span>' +
      (last !== first ? '<span>第 ' + last + ' 日</span>' : '<span>首笔日记录</span>');
    return '<div class="monitor-plot"><div class="plot-scale"><span>' + number(high) + '</span><span>' + number(low) +
      '</span></div><div class="plot-grid"><svg data-chart="treasury" role="img" aria-label="第 ' + first + ' 日至第 ' + last +
      ' 日的国库账面与可用资金走势" viewBox="0 0 100 100" preserveAspectRatio="none">' + lines +
      '</svg></div><div class="plot-dates">' + dayLabels + '</div></div>';
  }

  function financeObservation(days) {
    if (!days.length) return '尚无可比较的日账。';
    if (days.length === 1) return '当前只有一笔日账，尚无前一笔可比。';
    const inspect = (key, label) => {
      const values = days.map(d => d[key]).filter(Number.isFinite);
      if (!values.length) return label + '缺测';
      if (values.length === 1) return label + '仅有一次读数 ' + number(values[0]);
      const first = values[0], last = values.at(-1), low = Math.min(...values), high = Math.max(...values);
      const missing = days.length - values.length;
      let summary;
      if (low === high) summary = label + '维持在 ' + number(first);
      else if (first === last) summary = label + '在 ' + number(low) + ' 至 ' + number(high) + ' 之间波动，期末回到 ' + number(last);
      else summary = label + '从 ' + number(first) + ' 变为 ' + number(last);
      return summary + (missing ? '（缺 ' + missing + ' 笔）' : '');
    };
    const sameBalances = days.every(d => Number.isFinite(d.treasury_balance) && d.treasury_balance === d.treasury_available);
    const text = sameBalances ? inspect('treasury_available', '账面和可用余额均') :
      [inspect('treasury_available', '可用余额'), inspect('treasury_balance', '账面余额')].join('，');
    return '第 ' + days[0].tick + ' 至 ' + days.at(-1).tick + ' 日的记录中，' + text + '。';
  }

  function drawFinance() {
    const latest = rows.at(-1);
    if (!finance.querySelector('.monitor-sheet')) {
      finance.innerHTML = '<div class="monitor-sheet" hidden><div class="monitor-ledger"></div><div class="monitor-observation"></div><div class="monitor-trace"></div>' +
        '<div class="monitor-caption"><span class="monitor-period"></span><button type="button" data-go="reports">查月结账目 ›</button></div></div>' +
        '<div class="monitor-notice" hidden><span></span><button type="button">重试</button></div>';
      finance.querySelector('.monitor-notice button').addEventListener('click', () => { sampledKey = undefined; load(); });
    }
    finance.querySelector('.monitor-sheet').hidden = !latest;
    if (latest) {
      const readouts = fields.map((key, i) => '<span class="monitor-reading series-' + i + '"><span class="meter-key">' +
        labels[i] + '</span> <b data-field="' + key + '">' + number(latest[key]) + '</b></span>').join('');
      finance.querySelector('.monitor-ledger').innerHTML = readouts;
      finance.querySelector('.monitor-observation').textContent = financeObservation(rows);
      finance.querySelector('.monitor-trace').innerHTML = plot(rows);
      finance.querySelector('.monitor-period').textContent = '国库日账 · 最近 ' + rows.length + ' 个观测日';
    }
    const line = finance.querySelector('.monitor-notice');
    line.hidden = !problem && !!latest;
    line.querySelector('button').hidden = !problem;
    line.querySelector('span').textContent = problem || (sampledKey === undefined ? '正在读取国库日账…' : '尚无财政日记录');
  }

  function drawRegions() {
    const entries = model.regions ?? [];
    const bars = entries.map(region => {
      const value = region.satisfaction;
      const width = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
      return '<button type="button" class="monitor-region" data-region="' + escape(region.id) + '" data-region-row="' +
        escape(region.id) + '" aria-label="查看' + escape(region.name) + '详情，满意度 ' + number(value) + ' 分"><span class="district-name">' +
        escape(region.name) + '</span><span class="district-meter"><span style="width:' + width + '%"></span></span>' +
        '<strong data-field="satisfaction">' + number(value) + '</strong><span class="district-extra" data-field="population">' +
        number(region.population) + '</span><span class="district-extra" data-field="production_goods">' +
        number(region.inventory?.production_goods) + '</span></button>';
    }).join('');
    const html = entries.length ? '<div class="monitor-regions" data-chart="satisfaction"><div class="district-head">' +
      '<span>地区</span><span>满意度</span><span>分</span><span class="district-extra">人口</span>' +
      '<span class="district-extra">生产资料</span></div>' + bars +
      '<div class="monitor-caption"><span>满意度满分 100</span><span>点地区查阅 ›</span></div></div>'
      : '<p class="monitor-empty">尚无地区读数</p>';
    if (html === lastRegionHTML) return;
    // Keep keyboard users on their district as the next game day changes its score.
    const focused = regions.contains(document.activeElement) && document.activeElement.dataset.region;
    regions.innerHTML = html;
    lastRegionHTML = html;
    if (focused) [...regions.querySelectorAll('[data-region]')].find(el => el.dataset.region === focused)?.focus({preventScroll:true});
  }

  function sampleKey() {
    // A can revise today's balances without advancing its clock.
    const readings = model.metrics.filter(metric => fields.includes(metric.key)).map(metric => metric.value);
    return JSON.stringify([model.day, ...readings]);
  }
  async function load() {
    if (channel !== 'finance' || !model?.ready || !sessionId || pending) return;
    const key = sampleKey();
    if (key === sampledKey) return;
    const controller = new AbortController();
    pending = controller;
    const expected = sessionId;
    problem = '';
    if (!rows.length) drawFinance();
    try {
      const reply = await fetch('/api/reports', {cache:'no-store', signal:controller.signal});
      if (!reply.ok) throw Error();
      const report = await reply.json();
      if (controller !== pending) return;
      if (report.session_id !== expected || !Array.isArray(report.days)) throw Error();
      rows = report.days.filter(d => Number.isInteger(d?.tick) && d.tick <= model.day).slice(-30);
    } catch (error) {
      if (controller !== pending) return;
      problem = rows.length ? '日账更新未完成' : '国库日账暂不可读';
    } finally {
      if (controller === pending) {
        pending = null;
        sampledKey = key;
        drawFinance();
        if (sampleKey() !== key) load();
      }
    }
  }

  function update(page, vm) {
    model = vm;
    channel = page;
    if (sessionId !== vm?.sessionId || page !== 'finance') {
      if (pending) pending.abort();
      pending = null;
      if (sessionId !== vm?.sessionId) {
        sessionId = vm?.sessionId;
        rows = [];
        sampledKey = undefined;
        lastRegionHTML = undefined;
        problem = '';
        finance.replaceChildren();
        regions.replaceChildren();
      }
    }
    if (page === 'regions' && vm?.ready) drawRegions();
    if (page === 'finance') load();
  }
  window.StudioCharts = {update};
})();
