(() => {
  const FONT = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif';
  const state = {
    sessionId: null, lastTick: null, lastRevision: null, reportRevision: null, days: [], months: [], observedMonths: [], snapshot: null,
    selectedMonth: null, evidenceOpen: false, evidenceCache: {}, renderedEvidenceKey: null, renderedEvidenceRec: null,
    statusText: '', isError: false, loading: false, lastTrigger: null
  };
  let seq = 0, inflight = null, refreshTimer = null, chartsReady = null, refreshPending = false;
  const evidenceRequests = new Map();

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hasCharts = () => !!(window.ReportCharts && ['treasury', 'months', 'regions', 'evidence'].every((k) => typeof window.ReportCharts[k] === 'function'));

  function ensureCharts() {
    if (hasCharts()) return Promise.resolve(true);
    if (chartsReady) return chartsReady;
    chartsReady = new Promise((resolve) => {
      const existing = [...document.scripts].find((s) => (s.src || '').includes('/report-charts.js'));
      const done = () => resolve(hasCharts());
      if (existing) {
        existing.addEventListener('load', done, { once: true });
        existing.addEventListener('error', done, { once: true });
        if (window.ReportCharts) done();
        return;
      }
      const el = document.createElement('script');
      el.src = '/report-charts.js';
      el.async = true;
      el.onload = done;
      el.onerror = done;
      document.head.appendChild(el);
    }).finally(() => { if (!hasCharts()) chartsReady = null; });
    return chartsReady;
  }

  const style = document.createElement('style');
  style.textContent = `
    dialog.rep-dlg{box-sizing:border-box;width:min(820px,calc(100vw - 24px));max-height:calc(100dvh - 24px);margin:auto;padding:0;border:1px solid rgba(92,64,36,.28);border-radius:10px;background:var(--paper,#f6efe0);color:#2b2015;font-family:${FONT};box-shadow:0 16px 40px rgba(34,22,10,.28)}
    dialog.rep-dlg::backdrop{background:rgba(31,21,11,.48)}
    .rep-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid rgba(92,64,36,.18);background:var(--paper,#f6efe0)}
    .rep-title{margin:0;font-size:15px;font-weight:700;color:var(--red,#9b2226)}
    .rep-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .rep-controls select,.rep-btn{padding:5px 10px;border:1px solid rgba(92,64,36,.32);border-radius:6px;background:#fffaf0;color:#2b2015;font:inherit;font-size:13px;cursor:pointer}
    .rep-btn.primary{border-color:var(--red,#9b2226);background:var(--red,#9b2226);color:#fffaf0}
    .rep-body{padding:12px 14px;overflow:auto;max-height:calc(100dvh - 86px);display:grid;gap:12px}
    .rep-status{font-size:12px;padding:6px 10px;border-radius:6px;background:rgba(155,34,38,.08);color:#5c4024}
    .rep-status.err{background:rgba(155,34,38,.16);color:var(--red,#9b2226);font-weight:600}
    .rep-grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
    .rep-sec{padding:10px;border:1px solid rgba(92,64,36,.16);border-radius:8px;background:#fcf8ef}
    .rep-sec h3{margin:0 0 8px;font-size:13px;color:#5c4024}
    @media (max-width:640px){.rep-dlg{width:calc(100vw - 12px);max-height:calc(100dvh - 12px)}.rep-grid2{grid-template-columns:1fr}.rep-hd{padding:8px 10px}.rep-body{padding:10px}}
  `;
  document.head.appendChild(style);
  const fiscalStyle = document.createElement('link');
  fiscalStyle.rel = 'stylesheet';
  fiscalStyle.href = '/fiscal-review.css';
  document.head.append(fiscalStyle);

  const dlg = document.createElement('dialog');
  dlg.className = 'rep-dlg panel';
  dlg.setAttribute('aria-labelledby', 'rep-title');
  dlg.innerHTML = `
    <div class="rep-hd tb">
      <h2 class="rep-title" id="rep-title">财政月报</h2>
      <div class="rep-controls">
        <select id="rep-month" aria-label="选择期数"></select>
        <button type="button" id="rep-audit" class="rep-btn primary">核对月结账目</button>
        <button type="button" id="rep-close" class="rep-btn" aria-label="关闭">关闭</button>
      </div>
    </div>
    <div class="rep-body">
      <div id="rep-status" class="rep-status" role="status"></div>
      <div id="rep-treasury" class="rep-sec"></div>
      <details id="rep-macro" class="rep-sec"><summary>国家指标与财政预留</summary><div></div></details>
      <div class="rep-grid2">
        <div id="rep-months" class="rep-sec"></div>
        <div id="rep-regions" class="rep-sec"></div>
      </div>
      <div id="rep-evidence" class="rep-sec" hidden></div>
    </div>
  `;
  document.body.appendChild(dlg);

  const monthSel = dlg.querySelector('#rep-month');
  const auditBtn = dlg.querySelector('#rep-audit');
  const closeBtn = dlg.querySelector('#rep-close');
  const statusEl = dlg.querySelector('#rep-status');
  const treasuryEl = dlg.querySelector('#rep-treasury');
  const monthsEl = dlg.querySelector('#rep-months');
  const regionsEl = dlg.querySelector('#rep-regions');
  const evidenceEl = dlg.querySelector('#rep-evidence');
  const figuresRendered = new Map();

  function paintFigure(section, period, html) {
    const previous = figuresRendered.get(section);
    if (previous?.period === period && previous.html === html) return;
    const preserve = previous?.period === period;
    const expanded = preserve && section.querySelector('details')?.open;
    const active = section.contains(document.activeElement) ? document.activeElement : null;
    const description = active?.getAttribute('aria-label');
    section.innerHTML = html;
    const details = section.querySelector('details');
    if (expanded && details) details.open = true;
    if (preserve && active) {
      const target = description
        ? [...section.querySelectorAll('[aria-label]')].find(el => el.getAttribute('aria-label') === description)
        : active.tagName === 'SUMMARY' && details?.querySelector('summary');
      if (target) target.focus({preventScroll:true});
    }
    figuresRendered.set(section, {period, html});
  }

  function applySession(newSid) {
    if (!newSid) return;
    if (state.sessionId && state.sessionId !== newSid) {
      state.days = [];
      state.months = [];
      state.observedMonths = [];
      state.selectedMonth = null;
      state.evidenceOpen = false;
      state.evidenceCache = {};
      state.renderedEvidenceKey = null;
      state.renderedEvidenceRec = null;
      state.snapshot = null;
      state.lastTick = null;
      state.lastRevision = null;
      state.reportRevision = null;
      evidenceEl.hidden = true;
    }
    state.sessionId = newSid;
  }

  async function fetchJson(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status === 404 || res.status === 501 ? '当前暂未提供该期档案，请稍后再试' : '暂时无法读取财政档案');
    return res.json();
  }

  async function loadReports({ force = false } = {}) {
    if (!force && state.selectedMonth !== null) return;
    if (inflight && !force) {
      refreshPending = true;
      return inflight;
    }
    refreshPending = false;
    const mySeq = ++seq;
    state.loading = true;
    renderStatus();
    inflight = (async () => {
      try {
        await ensureCharts();
        const data = await fetchJson('/api/reports');
        if (mySeq !== seq) return;
        if (data?.session_id && state.sessionId && data.session_id !== state.sessionId) return;
        if (!state.sessionId && data?.session_id) state.sessionId = data.session_id;
        state.reportRevision = data.revision ?? null;
        state.days = Array.isArray(data.days) ? [...data.days].sort((a, b) => (Number(a.tick) || 0) - (Number(b.tick) || 0)) : [];
        state.months = Array.isArray(data.months) ? [...data.months].sort((a, b) => (Number(a.month_index) || 0) - (Number(b.month_index) || 0)) : [];
        state.observedMonths = Array.isArray(data.historical_samples?.months) ? data.historical_samples.months : [];
        state.isError = false;
        state.statusText = state.days.length ? '' : '当前暂无日度记录，仅显示可用档案状态。';
      } catch (err) {
        if (mySeq !== seq) return;
        state.isError = true;
        state.statusText = err?.message || '网络异常，无法读取财政档案。';
      } finally {
        if (mySeq === seq) {
          state.loading = false;
          inflight = null;
          render();
          // The clock may have advanced and then paused while this response was in flight.
          const needsLatestDay = refreshPending && dlg.open && state.selectedMonth === null &&
            !state.isError && (state.lastTick > (state.days.at(-1)?.tick ?? -1) ||
              (state.lastRevision !== null && state.lastRevision > (state.reportRevision ?? -1)));
          refreshPending = false;
          if (needsLatestDay) loadReports();
        }
      }
    })();
    return inflight;
  }

  function targetEvidenceMonth() {
    if (state.selectedMonth !== null) return state.selectedMonth;
    const last = state.months[state.months.length - 1];
    return last ? Number(last.month_index) : 1;
  }

  function shouldRetryFiscalEvidence(record, monthIndex) {
    if (!record || typeof record !== "object" || record.available !== true) return true;
    if (monthIndex <= 120 && (!record.observation || typeof record.observation !== "object")) return true;
    return false;
  }

  async function loadEvidence(mIdx, retry = false) {
    const activeSid = state.sessionId || '';
    const key = `${activeSid}:${mIdx}`;
    if (retry && shouldRetryFiscalEvidence(state.evidenceCache[key],mIdx)) delete state.evidenceCache[key];
    if (state.evidenceCache[key]) { renderEvidence(state.evidenceCache[key], key); return; }
    if (evidenceRequests.has(key)) return evidenceRequests.get(key);
    evidenceEl.hidden = false;
    state.renderedEvidenceKey = null;
    state.renderedEvidenceRec = null;
    evidenceEl.innerHTML = '<h3>财政部月结账目核对</h3><p>正在读取月结当日的可见账目…</p>';
    const task = (async () => {
      const period = encodeURIComponent(mIdx);
      const [ledger, trace] = await Promise.allSettled([
        fetchJson(`/api/reports/${period}/evidence`),
        fetchJson(`/api/reports/observations/month/${period}`)
      ]);
      if (state.sessionId !== activeSid) return;
      const receipt = ledger.status === 'fulfilled' && ledger.value?.session_id === activeSid
        ? ledger.value : {available:false, _err:ledger.reason?.message};
      const verified = trace.status === 'fulfilled' && trace.value?.session_id === activeSid
        ? trace.value.observations : [];
      const expectedSource = state.observedMonths.find(row => row.period_index === mIdx)?.source_id;
      const observation = Array.isArray(verified) && verified.find(row =>
        expectedSource && row?.period_index === mIdx && row.complete && row.source_id === expectedSource);
      state.evidenceCache[key] = {...receipt, observation};
      if ((state.sessionId || '') === activeSid && targetEvidenceMonth() === mIdx && state.evidenceOpen) renderEvidence(state.evidenceCache[key], key);
    })();
    evidenceRequests.set(key, task);
    try { await task; } finally { evidenceRequests.delete(key); }
  }

  function syncMonthSelect() {
    const opts = ['<option value="">当期概览</option>'].concat(
      state.months.map((m) => `<option value="${esc(m.month_index)}">已结第 ${esc(m.month_index)} 月（${esc(m.date || `第${m.tick}日`)}）</option>`)
    );
    const nextHtml = opts.join('');
    if (monthSel.innerHTML !== nextHtml) monthSel.innerHTML = nextHtml;
    const want = state.selectedMonth === null ? '' : String(state.selectedMonth);
    if (monthSel.value !== want) monthSel.value = want;
  }

  function renderStatus() {
    const msgs = [];
    if (state.loading) msgs.push('正在同步档案…');
    if (state.statusText) msgs.push(state.statusText);
    statusEl.textContent = msgs.join(' · ') || (state.selectedMonth === null ? '当期最新概览（最近30日与已结月报）' : `已结第 ${state.selectedMonth} 月视图`);
    statusEl.classList.toggle('err', Boolean(state.isError));
  }

  function renderEvidence(rec, key = '') {
    if (!state.evidenceOpen) { evidenceEl.hidden = true; state.renderedEvidenceKey = null; state.renderedEvidenceRec = null; return; }
    evidenceEl.hidden = false;
    if (key && state.renderedEvidenceKey === key && state.renderedEvidenceRec === rec) return;
    const mIdx = targetEvidenceMonth();
    const scopeNote = rec?.possibly_truncated
      ? '<p>这里只列月结当日财政部最近可见的最多 200 笔记录，小计仅涵盖列出的账目。</p>'
      : '<p>这里列出月结当日财政部有权查看的已入账记录。</p>';
    const sample = rec?.observation;
    const retry = shouldRetryFiscalEvidence(rec, mIdx) ? '<button type="button" class="rep-btn" data-retry-evidence>重试读取</button>' : '';
    const source = sample
      ? `<p class="fr-attr-muted" data-source-id="${esc(sample.source_id)}">${esc(window.GameText.reference(sample.source_id))} · 第 ${esc(sample.from_tick)}–${esc(sample.to_tick)} 日，共 ${esc(sample.sample_count)} 天。</p>`
      : '<p class="fr-attr-muted">该期月度统计原档暂不可核对。</p>';
    if (!rec || rec.available === false) {
      evidenceEl.innerHTML = `<h3>第 ${esc(mIdx)} 月财政部账目核对</h3>${source}${scopeNote}<p>${esc(rec?._err || '该期凭据读取失败。')}</p>${retry}`;
      state.renderedEvidenceKey = key;
      state.renderedEvidenceRec = rec;
      return;
    }
    const html = hasCharts() ? window.ReportCharts.evidence(rec) : '<p>凭据展示暂未载入，请重新打开。</p>';
    evidenceEl.innerHTML = `<h3>第 ${esc(mIdx)} 月财政部账目核对</h3>${source}${scopeNote}${html}${retry}`;
    state.renderedEvidenceKey = key;
    state.renderedEvidenceRec = rec;
  }

  function render() {
    syncMonthSelect();
    const hasSettledMonth = state.months.length > 0;
    auditBtn.disabled = !hasSettledMonth;
    auditBtn.textContent = hasSettledMonth ? `核对第 ${targetEvidenceMonth()} 月账目` : '核对月结账目';
    if (!hasSettledMonth && state.evidenceOpen) {
      state.evidenceOpen = false;
      state.renderedEvidenceKey = null;
      state.renderedEvidenceRec = null;
    }
    renderStatus();
    const isHist = state.selectedMonth !== null;
    const mObj = isHist ? state.months.find((m) => Number(m.month_index) === Number(state.selectedMonth)) : null;
    const mTick = mObj != null ? Number(mObj.tick) : null;
    const snap = !isHist ? state.snapshot : (state.snapshot && mTick != null && Number(state.snapshot.tick) === mTick ? state.snapshot : null);
    const macro = dlg.querySelector('#rep-macro');
    macro.hidden = !snap?.macro || !window.GameText;
    if (!macro.hidden) {
      const rows = Object.entries(snap.macro).map(([key, val]) => {
        const asPercent = key === 'employment_rate' || key === 'tax_rate';
        const value = Number.isFinite(val) ? (asPercent ? val * 100 : val).toLocaleString('zh-CN', {maximumFractionDigits:2}) + (asPercent ? '%' : '') : '—';
        return `<tr><th scope="row">${esc(window.GameText.label(key))}</th><td>${esc(value)}</td></tr>`;
      });
      const lockedCount = snap.reservations_summary?.locked_count;
      if (Number.isInteger(lockedCount)) rows.push(`<tr><th scope="row">未核销预留单</th><td>${esc(lockedCount)} 笔</td></tr>`);
      macro.querySelector('div').innerHTML = `<table class="tb"><tbody>${rows.join('')}</tbody></table>`;
    }

    const summaryKey = state.sessionId + '/' + (state.selectedMonth ?? 'now');
    const prior = treasuryEl.querySelector('details');
    const preserve = treasuryEl.dataset.period === summaryKey;
    const expanded = preserve && prior?.open;
    const focused = preserve && prior?.querySelector('summary') === document.activeElement;
    treasuryEl.dataset.period = summaryKey;
    treasuryEl.innerHTML = '<h3>国库收支</h3>' + window.FiscalReview.summary(state.days, state.months, state.selectedMonth, state.observedMonths);
    const nextDetails = treasuryEl.querySelector('details');
    if (expanded && nextDetails) nextDetails.open = true;
    if (focused) nextDetails?.querySelector('summary')?.focus({preventScroll:true});
    const regionSnapshot = isHist && Array.isArray(mObj?.regions) ? mObj : snap;
    paintFigure(monthsEl, summaryKey, window.CivicReportFigures.months(state.months, state.selectedMonth));
    paintFigure(regionsEl, summaryKey, regionSnapshot?.regions
      ? window.CivicReportFigures.regions(regionSnapshot)
      : `<p>${isHist ? '该期未留存地区读数。' : '正在读取地区数据…'}</p>`);

    if (state.evidenceOpen) {
      const mIdx = targetEvidenceMonth();
      const key = `${state.sessionId || ''}:${mIdx}`;
      if (state.evidenceCache[key]) renderEvidence(state.evidenceCache[key], key);
      else loadEvidence(mIdx);
    } else {
      evidenceEl.hidden = true;
    }
  }

  function openDialog(monthVal) {
    const raw = (monthVal ?? '').toString().trim();
    const parsed = raw === '' ? null : Number.parseInt(raw, 10);
    state.selectedMonth = parsed !== null && Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
    state.evidenceOpen = false;
    render();
    if (!dlg.open) {
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    }
    loadReports({ force: true });
  }

  function closeDialog() {
    if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
    refreshPending = false;
    ++seq;
    inflight = null;
    state.loading = false;
    if (dlg.open) {
      if (typeof dlg.close === 'function') dlg.close();
      else dlg.removeAttribute('open');
    }
    const rawTrigger = state.lastTrigger;
    state.lastTrigger = null;
    const trigger = (rawTrigger && rawTrigger.isConnected) ? rawTrigger : document.querySelector('[data-open-report]');
    if (trigger && typeof trigger.focus === 'function') trigger.focus();
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-retry-evidence]')) {
      loadEvidence(targetEvidenceMonth(),true);
      return;
    }
    const btn = e.target.closest('[data-open-report]');
    if (!btn) return;
    state.lastTrigger = btn;
    openDialog(btn.getAttribute('data-open-report'));
  });

  monthSel.addEventListener('change', () => {
    state.selectedMonth = monthSel.value === '' ? null : Number.parseInt(monthSel.value, 10);
    render();
    if (state.selectedMonth === null) loadReports({ force: true });
  });

  auditBtn.addEventListener('click', () => {
    if (auditBtn.disabled || state.months.length === 0) return;
    state.evidenceOpen = !state.evidenceOpen;
    if (state.evidenceOpen) {
      loadEvidence(targetEvidenceMonth(),true);
    }
    else { state.renderedEvidenceKey = null; state.renderedEvidenceRec = null; evidenceEl.hidden = true; }
  });

  closeBtn.addEventListener('click', closeDialog);
  window.GameReports = {
    open(month, trigger) { state.lastTrigger = trigger; openDialog(month); },
    close: closeDialog
  };
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeDialog(); });
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeDialog(); } });

  window.addEventListener('game-state', (e) => {
    const raw = e?.detail || {};
    const detail = (raw.detail && typeof raw.detail === 'object') ? raw.detail : raw;
    const prevSid = state.sessionId;
    const nextSid = detail.session_id ?? detail.sessionId ?? null;
    const sidChanged = Boolean(nextSid && prevSid && prevSid !== nextSid);
    if (nextSid) applySession(nextSid);
    if (detail.snapshot) state.snapshot = detail.snapshot;
    const tickVal = typeof detail.tick === 'number' && Number.isFinite(detail.tick)
      ? detail.tick
      : (detail.snapshot && typeof detail.snapshot.tick === 'number' && Number.isFinite(detail.snapshot.tick) ? detail.snapshot.tick : null);
    const tickChanged = tickVal !== null && tickVal !== state.lastTick;
    const revision = detail.snapshot?.revision ?? null;
    const revisionChanged = revision !== null && revision !== state.lastRevision;
    state.lastRevision = revision;
    if (tickVal !== null) state.lastTick = tickVal;
    if (sidChanged && dlg.open) {
      if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
      render();
      loadReports({ force: true });
      return;
    }
    if (dlg.open && state.selectedMonth === null && (tickChanged || revisionChanged) && !refreshTimer) {
      refreshTimer = setTimeout(() => { refreshTimer = null; if (dlg.open) loadReports(); }, 120);
    }
  });
})();
