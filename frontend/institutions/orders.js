(function () {
  const ALLOWED_RETURN_KEYS = ['from', 'region', 'topic', 'channel', 'origin'];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isSafeParamVal = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 200 && !/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/.test(v.trim());

  function buildSourceQuery(vm, actor, row, returnQuery) {
    const out = new URLSearchParams();
    if (returnQuery instanceof URLSearchParams) {
      for (const k of ALLOWED_RETURN_KEYS) {
        const val = returnQuery.get(k);
        if (isSafeParamVal(val)) out.set(k, val.trim());
      }
    }
    if (isSafeParamVal(vm?.sessionId)) out.set('session', vm.sessionId.trim());
    if (isSafeParamVal(actor?.id)) out.set('actor', actor.id.trim());
    out.set('call', '1');
    if (row && isSafeParamVal(String(row.id ?? ''))) out.set('event', String(row.id).trim());
    return out.toString();
  }

  function formatStatusLines(briefing, caseId) {
    if (!caseId) return [];
    const lines = [];
    const queued = briefing.queued_cases?.includes(caseId);
    const receipt = briefing.receipts?.find(x => x.case_id === caseId);
    if (queued) lines.push('批示已排队，恢复运行后办理。');
    if (receipt) {
      const status = receipt.status === 'applied' ? '批示已执行' : '批示未执行';
      const reason = receipt.reason && receipt.reason !== 'ok' ? ' · ' + window.GameText.narrative(receipt.reason) : '';
      lines.push(status + (Number.isInteger(receipt.tick) ? ' · 第 ' + receipt.tick + ' 日' : '') + reason);
    }
    return lines;
  }

  window.ReportOrders = {
    mount(host) {
      if (!host) return { update() {} };
      host.innerHTML = `<div class="ro-wrap"><div class="ro-directive"><strong class="ro-title">本案批示</strong><div class="ro-status" role="status"></div><div class="ro-choices"></div><div class="ro-confirm" hidden></div><div class="ro-feedback" role="status"></div></div><div class="ro-decree"><a class="sb-btn ro-decree-link"></a></div></div>`;
      const statusEl = host.querySelector('.ro-status'), choicesEl = host.querySelector('.ro-choices');
      const confirmEl = host.querySelector('.ro-confirm'), feedbackEl = host.querySelector('.ro-feedback');
      const decreeLink = host.querySelector('.ro-decree-link');
      let ctxKey = '', seq = 0, submitting = false, picked = null, feedback = '', lastChoicesSig = '', lastStatusHtml = '', confirmSig = '', currentSid = '';

      function renderConfirm(row) {
        const sig = JSON.stringify([picked?.choice_id, row?.id, row?.title, submitting]);
        if (sig === confirmSig) return;
        confirmSig = sig;
        choicesEl.hidden = !!picked;
        if (!picked || !row) { confirmEl.hidden = true; confirmEl.innerHTML = ''; return; }
        confirmEl.hidden = false;
        confirmEl.innerHTML = `<div>待批示事件：<strong>${esc(row.title || '当前事件')}</strong></div><div>所选方案：<strong>${esc(picked.label)}</strong></div><div class="ro-confirm-actions"><button type="button" class="sb-btn ro-submit" ${submitting ? 'disabled' : ''}>确认批示</button><button type="button" class="sb-btn ro-cancel" ${submitting ? 'disabled' : ''}>返回重选</button></div>`;
        confirmEl.querySelector('.ro-cancel')?.addEventListener('click', () => { if (!submitting) { const id=picked.choice_id; picked=null; feedback=''; renderConfirm(row); renderFeedback(); choicesEl.querySelector('[data-choice-id="'+CSS.escape(id)+'"]')?.focus(); } });
        confirmEl.querySelector('.ro-submit')?.addEventListener('click', async () => {
          if (submitting || !picked || !row?.incident_id) return;
          const sid = currentSid, mySeq = seq, myCtx = ctxKey, caseId = row.incident_id, choiceId = picked.choice_id;
          if (!sid || typeof window.GameUI?.decideEvent !== 'function') { feedback = '当前会话或批示接口不可用，请稍后重试'; renderFeedback(); return; }
          submitting = true; feedback = ''; renderConfirm(row); renderFeedback();
          try {
            const res = await window.GameUI.decideEvent(caseId, choiceId, sid);
            if (mySeq !== seq || myCtx !== ctxKey) return;
            submitting = false;
            if (!res || res.ok !== true) { feedback = res?.reason ? '未能办理：' + window.GameText.narrative(res.reason) : '批示未通过，请重新选择'; }
            else { picked = null; feedback = statusEl.textContent ? '' : res.queued ? '批示已排队' : '批示已执行'; }
          } catch (err) {
            if (mySeq !== seq || myCtx !== ctxKey) return;
            submitting = false;
            feedback = '提交失败：' + (err?.message ? window.GameText.narrative(err.message) : '请核对最新选项后重试');
          }
          renderConfirm(row); renderFeedback();
        });
      }

      function renderFeedback() {
        const next = feedback ? esc(feedback) : '';
        if (feedbackEl.innerHTML !== next) feedbackEl.innerHTML = next;
      }

      return {
        update(vm, actor, row, returnQuery) {
          currentSid = vm.sessionId;
          const nextCtx = `${vm?.sessionId ?? ''}::${actor?.id ?? ''}::${row?.id ?? ''}::${row?.incident_id ?? ''}`;
          if (nextCtx !== ctxKey) { ctxKey = nextCtx; seq += 1; submitting = false; picked = null; feedback = ''; lastChoicesSig = ''; }
          const briefing = vm?.nationalBriefing || {}, caseId = row && row.incident_id != null && String(row.incident_id) !== '' ? row.incident_id : null;
          const statusHtml = formatStatusLines(briefing, caseId).map((l) => `<div class="ro-badge">${esc(l)}</div>`).join('');
          if (statusHtml !== lastStatusHtml) { lastStatusHtml = statusHtml; statusEl.innerHTML = statusHtml; }
          const matchedItem = caseId ? (briefing.action_items || []).find((it) => it && it.case_id === caseId) : null;
          const queued = caseId && briefing.queued_cases?.includes(caseId);
          const choices = !queued && Array.isArray(matchedItem?.choices) ? matchedItem.choices : [];
          host.querySelector('.ro-directive').hidden = !statusHtml && !choices.length && !feedback;
          if (statusHtml && !submitting) feedback = '';
          const choicesSig = `${caseId || ''}::${choices.map((c) => `${c.choice_id}:${c.label}`).join('|')}`;
          if (choicesSig !== lastChoicesSig) {
            lastChoicesSig = choicesSig; choicesEl.innerHTML = '';
            for (const ch of choices) {
              if (!ch.choice_id || !ch.label) continue;
              const btn = document.createElement('button');
              btn.type = 'button'; btn.className = 'sb-btn ro-choice'; btn.dataset.choiceId = ch.choice_id; btn.textContent = String(ch.label);
              btn.addEventListener('click', () => { if (submitting) return; picked = { choice_id: ch.choice_id, label: String(ch.label) }; feedback = ''; renderConfirm(row); renderFeedback(); confirmEl.querySelector('.ro-submit')?.focus(); });
              choicesEl.appendChild(btn);
            }
          }
          if (picked && !choices.some((c) => c.choice_id === picked.choice_id)) picked = null;
          renderConfirm(row); renderFeedback();
          const nextHref = `/studio/index.html?desk=report&source=${encodeURIComponent(buildSourceQuery(vm, actor, row, returnQuery))}`;
          const nextText = row ? '据此拟令' : '按机构拟令';
          if (decreeLink.getAttribute('href') !== nextHref) decreeLink.setAttribute('href', nextHref);
          if (decreeLink.textContent !== nextText) decreeLink.textContent = nextText;
        }
      };
    }
  };
})();

