(() => {
'use strict';
function createMailPanel(host, decide, openDraft, reference) {
  const ref = typeof reference === 'function' ? reference : (id) => String(id ?? '');
  let mailbox;
  const state = {
    session: null,
    items: [],
    error: '',
    selectedId: null,
    agencyFilter: 'ALL',
    showProcessed: false,
    limit: 12,
    pendingAction: null, // { id, revision, kind, text, draftText, busy, err }
    expandedEvidence: new Set(),
    lastFrameKey: ''
  };

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function statusLabel(st) {
    return ({
      pending: '待办',
      approved: '已批准',
      modified: '已修改',
      rejected: '已驳回',
      acknowledged: '已阅知'
    })[st] || String(st || '');
  }

  function decisionLabel(dc) {
    return ({
      approve: '批准移交拟办',
      modify: '修改后移交拟办',
      reject: '驳回',
      acknowledge: '阅知'
    })[dc] || String(dc || '');
  }

  function getAgencies(items) {
    const map = new Map();
    for (const it of items) {
      if (!it || !it.agency_id) continue;
      if (!map.has(it.agency_id)) map.set(it.agency_id, it.agency_name || ref(it.agency_id));
    }
    return [...map.entries()];
  }

  function syncSelection(filtered) {
    if (!filtered.length) {
      state.selectedId = null;
      state.pendingAction = null;
      return;
    }
    if (!filtered.some((x) => x.id === state.selectedId)) {
      state.selectedId = filtered[0].id;
      state.pendingAction = null;
    }
  }

  function beginAction(item, kind) {
    const baseText = item.action && item.action.text != null ? String(item.action.text) : '';
    state.pendingAction = {
      id: item.id,
      revision: item.revision,
      kind,
      text: baseText,
      draftText: baseText,
      busy: false,
      err: ''
    };
    renderDom();
  }

  async function confirmAction(item) {
    const pa = state.pendingAction;
    if (!pa || pa.id !== item.id || pa.busy) return;
    const reqId = item.id;
    const reqRev = item.revision;
    const reqSess = state.session;
    const reqKind = pa.kind;

    let payloadText;
    if (reqKind === 'modify' && item.action.kind === 'draft') {
      const nextText = String(pa.text ?? '').trim();
      if (!nextText) {
        pa.err = '修改后拟文不能为空。';
        renderDom();
        return;
      }
      if (nextText === String(pa.draftText ?? '').trim()) {
        pa.err = '修改后拟文须较原拟文有所变化。';
        renderDom();
        return;
      }
      payloadText = nextText;
    }

    pa.busy = true;
    pa.err = '';
    renderDom();

    try {
      const res = await decide({
        id: reqId,
        revision: reqRev,
        decision: reqKind,
        ...(payloadText !== undefined ? { text: payloadText } : {}),
        ...(reqKind==='modify'&&item.action.kind==='case'?{choice_id:pa.choice}:{}),
        session: reqSess
      });
      const current = state.items.find((x) => x.id === reqId);
      if (!current || current.id !== state.selectedId || state.session !== reqSess) {
        return;
      }
      if (res && res.report && current.revision <= res.report.revision) {
        Object.assign(current, res.report);
        if (res.receipt) current.receipt = res.receipt;
      } else if (current.revision === reqRev && res && res.receipt) {
        current.receipt = res.receipt;
      }

      state.pendingAction = null;
      state.showProcessed=true; state.selectedId=reqId;
      state.error = '';
    } catch (e) {
      if (state.pendingAction && state.pendingAction.id === reqId && state.pendingAction.revision === reqRev) {
        state.pendingAction.busy = false;
        state.pendingAction.err = (e && e.message) ? String(e.message) : '提交失败，请重新选择操作。';
      }
    }
    renderDom();
  }

  function renderReceipt(box, item) {
    const r = item.receipt || (item.report && item.report.receipt);
    if (!r) return;
    const sec = el('div', 'mi-receipt');
    sec.appendChild(el('div', 'mi-sec-title', '服务回执'));
    const rows = [
      ['办理结果', statusLabel(item.status)],
      ['办理日期', r.tick != null ? `第 ${r.tick} 日` : ''],
      ['去向', r.draft_id ? '转入政令拟办' : ({applied:'本案批示已执行',queued:'本案批示已排队',rejected:'本案批示未获执行'})[r.native_status] || (r.decision==='reject'?'驳回本份呈报':'已阅归档')],
      ['草案状态', ({draft:'待核对签发',active:'已生效',queued:'已排队'})[r.draft_status] || ''],
      ['核定批示',item.action?.choices?.find(option=>option.choice_id===r.choice_id)?.label || ''],
      ['回执摘要', r.text ? String(r.text) : '']
    ];
    for (const [k, v] of rows) {
      if (!v) continue;
      const row = el('div', 'mi-kv');
      row.appendChild(el('span', 'mi-k', k));
      row.appendChild(el('span', 'mi-v', v));
      sec.appendChild(row);
    }
    if (r.draft_id && typeof openDraft === 'function') {
      const btn = el('button', 'mi-btn mi-btn-link', `打开草案：${ref(r.draft_id)}`);
      btn.type = 'button';
      btn.addEventListener('click', () => openDraft(r.draft_id,item.id));
      sec.appendChild(btn);
    }
    box.appendChild(sec);
  }

  function renderDetail(pane, item) {
    clear(pane);
    if (!item) {
      return;
    }
    pane.appendChild(el('div', 'mi-title', item.title || '未命名呈报'));
    const meta = el('div', 'mi-meta');
    meta.appendChild(el('span', 'mi-tag', item.agency_name || ref(item.agency_id)));
    meta.appendChild(el('span', 'mi-tag', `第 ${item.tick} 日`));
    meta.appendChild(el('span', 'mi-tag', statusLabel(item.status)));
    pane.appendChild(meta);

    if (item.question) pane.appendChild(el('p','mi-question',item.question));
    if (item.summary) {
      const sBox = el('div', 'mi-sec');
      sBox.appendChild(el('div', 'mi-sec-title', '呈报事项'));
      sBox.appendChild(el('p', 'mi-text', item.summary));
      pane.appendChild(sBox);
    }

    if (item.action && item.action.text != null) {
      const dBox = el('div', 'mi-sec');
      dBox.appendChild(el('div', 'mi-sec-title', item.action.kind === 'draft' ? '原拟文' : item.action.kind === 'case' ? '所请批示' : '阅知内容'));
      dBox.appendChild(el('pre', 'mi-pre', String(item.action.text)));
      pane.appendChild(dBox);
    }

    const evList = Array.isArray(item.evidence) ? item.evidence : [];
    const evBox = el('div', 'mi-sec');
    const evToggle = el('button', 'mi-btn mi-btn-ghost',
      `${state.expandedEvidence.has(item.id) ? '收起' : '查看'}佐证材料（${evList.length}）`);
    evToggle.type = 'button';
    evToggle.addEventListener('click', () => {
      if (state.expandedEvidence.has(item.id)) state.expandedEvidence.delete(item.id);
      else state.expandedEvidence.add(item.id);
      renderDom();
    });
    evBox.appendChild(evToggle);
    if (state.expandedEvidence.has(item.id)) {
      const ul = el('ul', 'mi-ev-list');
      if (!evList.length) ul.appendChild(el('li', 'mi-ev-item', '无附带佐证'));
      for (const ev of evList) {
        const li = el('li', 'mi-ev-item');
        li.appendChild(el('span', 'mi-ev-name', ev.label || ref(ev.id)));
        li.appendChild(el('span', 'mi-ev-sub', ` · ${ref(ev.id)} · 第 ${ev.tick} 日`));
        ul.appendChild(li);
      }
      evBox.appendChild(ul);
    }
    pane.appendChild(evBox);

    const isPending = item.status === 'pending';
    const pa = state.pendingAction && state.pendingAction.id === item.id && state.pendingAction.revision === item.revision
      ? state.pendingAction : null;

    if (isPending && item.action && !pa) {
      const actBar = el('div', 'mi-actions');
      if (['draft','case'].includes(item.action.kind)) {
        const bApp = el('button', 'mi-btn mi-btn-primary', item.action.kind==='case'?'同意所请批示':'批准转拟');
        bApp.type = 'button';
        bApp.addEventListener('click', () => beginAction(item, 'approve'));
        const bMod = el('button', 'mi-btn', item.action.kind==='case'?'改选批示':'修改拟文');
        bMod.type = 'button';
        bMod.addEventListener('click', () => beginAction(item, 'modify'));
        const bRej = el('button', 'mi-btn mi-btn-warn', '驳回');
        bRej.type = 'button';
        bRej.addEventListener('click', () => beginAction(item, 'reject'));
        actBar.append(bApp);
        if (item.action.kind==='draft' || item.action.choices?.some(c=>c.choice_id!==item.action.choice_id)) actBar.append(bMod);
        actBar.append(bRej);
      } else {
        const bAck = el('button', 'mi-btn mi-btn-primary', item.action.label || '阅知');
        bAck.type = 'button';
        bAck.addEventListener('click', () => beginAction(item, 'acknowledge'));
        actBar.appendChild(bAck);
      }
      if (item.action.description || item.action.kind==='draft') actBar.appendChild(el('div','mi-note',item.action.description || '批准后送交核稿，须签发政令才能生效。'));
      pane.appendChild(actBar);
    }

    if (pa) {
      const box = el('div', 'mi-confirm');
      box.appendChild(el('div', 'mi-confirm-title', `核对办理意见`));
      box.appendChild(el('div', 'mi-confirm-sub',
        pa.kind === 'reject' ? (item.action.kind==='case'?'驳回这份请示，原事件仍按原流程进行。':'驳回这份呈报，保留原文及回执。')
          : pa.kind === 'acknowledge' ? '确认已阅知该行政报告。'
          : item.action.kind==='case' ? (pa.kind==='approve' ? '拟批示：'+(item.action.choices.find(x=>x.choice_id===item.action.choice_id)?.label || item.action.label) : '选择同一案件允许的另一项批示。') : '确认后送交政令拟办，签发前仍可核对。'));

      if (pa.kind === 'modify' && item.action.kind==='case') {
        const options=item.action.choices.filter(c=>c.choice_id!==item.action.choice_id);
        const select=el('select','mi-select');
        select.setAttribute('aria-label','修改批示');
        for(const c of options) {const opt=el('option','',c.label);opt.value=c.choice_id;select.appendChild(opt);}
        pa.choice=options.some(c=>c.choice_id===pa.choice)?pa.choice:options[0]?.choice_id;
        select.value=pa.choice;select.disabled=pa.busy;select.onchange=()=>{pa.choice=select.value;};box.appendChild(select);
      } else if (pa.kind === 'modify') {
        box.appendChild(el('div', 'mi-sec-title', '保留原拟文'));
        box.appendChild(el('pre', 'mi-pre mi-pre-ref', pa.draftText));
        box.appendChild(el('label', 'mi-sec-title', '修改后拟文（须编辑且非空）'));
        const ta = el('textarea', 'mi-textarea');
        ta.rows = 4;ta.setAttribute('aria-label','修改后拟文');
        ta.value = pa.text;
        ta.disabled = pa.busy;
        ta.addEventListener('input', () => {
          pa.text = ta.value;
          pa.err = '';
        });
        box.appendChild(ta);
      }
      if (pa.err) box.appendChild(el('div', 'mi-err', pa.err));

      const row = el('div', 'mi-confirm-btns');
      const ok = el('button', 'mi-btn mi-btn-primary', pa.busy ? '提交中…' : '确认提交');
      ok.type = 'button';
      ok.disabled = pa.busy;
      ok.addEventListener('click', () => confirmAction(item));

      const cancel = el('button', 'mi-btn', '取消');
      cancel.type = 'button';
      cancel.disabled = pa.busy;
      cancel.addEventListener('click', () => {
        state.pendingAction = null;
        renderDom();
      });
      row.append(ok, cancel);
      box.appendChild(row);
      pane.appendChild(box);
    }

    if (!isPending) renderReceipt(pane, item);
  }

  function renderDom() {
    if (!host) return;
    const agencies = getAgencies(state.items);
    const filtered = state.items.filter((it) => {
      if (!it) return false;
      if (!state.showProcessed && it.status !== 'pending') return false;
      if (agencies.length > 1 && state.agencyFilter !== 'ALL' && it.agency_id !== state.agencyFilter) return false;
      return true;
    });
    syncSelection(filtered);

    if (state.pendingAction) {
      const cur = state.items.find((x) => x.id === state.pendingAction.id);
      if (!cur || cur.revision !== state.pendingAction.revision || cur.status !== 'pending') {
        state.pendingAction = null;
      }
    }

    if (window.BureauMail) {
      if (!mailbox) {
        mailbox = window.BureauMail.create(host, {
          onSelect(key) {
            if (state.selectedId !== key) state.pendingAction = null;
            state.selectedId = key;
            renderDom();
          },
          onFilter(key) {
            state.agencyFilter = key || 'ALL';
            state.limit = 12;
            renderDom();
          },
          onShowFiled(show) {
            state.showProcessed = Boolean(show);
            state.limit = 12;
            renderDom();
          },
          renderDetail(target, key) {
            target.classList.add('mi-detail');
            renderDetail(target, state.items.find(report => report.id === key));
            if (state.error) target.prepend(el('p','mi-err',state.error));
          }
        });
      }
      mailbox.update({
        rows: filtered.slice(0, state.limit).map(report => ({
          key: report.id, title: report.title, agency: report.agency_name || ref(report.agency_id),
          day: report.tick, status: report.status
        })),
        selectedKey: state.selectedId, showFiled: state.showProcessed, agencyKey: state.agencyFilter,
        agencies: agencies.map(([key,label]) => ({key,label})), total: filtered.length,
        onMore() { state.limit += 12; renderDom(); }
      });
      return;
    }

    const activeEl = document.activeElement;
    const keepTextarea = activeEl && host.contains(activeEl) && activeEl.tagName === 'TEXTAREA';

    clear(host);
    const root = el('div', 'mi-panel');

    root.appendChild(el('h3','mi-heading','机构呈报'));
    if (state.error) {
      root.appendChild(el('div', 'mi-err mi-err-bar', state.error));
    }

    const bar = el('div', 'mi-toolbar');
    const toggleProc = el('button', 'mi-btn', state.showProcessed ? '仅看待办' : '显示已处理');
    toggleProc.type = 'button';
    toggleProc.addEventListener('click', () => {
      state.showProcessed = !state.showProcessed;
      state.limit = 12;
      renderDom();
    });
    bar.appendChild(toggleProc);

    if (agencies.length > 1) {
      const sel = el('select', 'mi-select');
      const optAll = document.createElement('option');
      optAll.value = 'ALL';
      optAll.textContent = '全部机构';
      sel.appendChild(optAll);
      for (const [id, name] of agencies) {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = name;
        sel.appendChild(opt);
      }
      sel.value = state.agencyFilter;
      sel.addEventListener('change', () => {
        state.agencyFilter = sel.value;
        state.limit = 12;
        renderDom();
      });
      bar.appendChild(sel);
    }
    root.appendChild(bar);

    const body = el('div', 'mi-body');
    const listPane = el('div', 'mi-list');
    const visible = filtered.slice(0, state.limit);

    if (!visible.length) {
      listPane.appendChild(el('div', 'mi-empty', state.showProcessed ? '暂无呈报记录。' : '当前无待办呈报。'));
    } else {
      for (const it of visible) {
        const row = el('button', `mi-row${it.id === state.selectedId ? ' is-selected' : ''}`);
        row.type = 'button';
        row.appendChild(el('span', 'mi-row-title', it.title || '未命名呈报'));
        row.appendChild(el('span', 'mi-row-meta',
          `${it.agency_name || ref(it.agency_id)} · 第 ${it.tick} 日 · ${statusLabel(it.status)}`));
        row.addEventListener('click', () => {
          if (state.selectedId !== it.id) {
            state.selectedId = it.id;
            state.pendingAction = null;
            renderDom();
          }
        });
        listPane.appendChild(row);
      }
      if (filtered.length > visible.length) {
        const more = el('button', 'mi-btn mi-btn-more', `更多（${filtered.length - visible.length}）`);
        more.type = 'button';
        more.addEventListener('click', () => {
          state.limit += 12;
          renderDom();
        });
        listPane.appendChild(more);
      }
    }

    const detailPane = el('div', 'mi-detail');
    const selectedItem = filtered.find((x) => x.id === state.selectedId) || null;
    renderDetail(detailPane, selectedItem);

    body.append(listPane, detailPane);
    root.appendChild(body);
    host.appendChild(root);

    if (keepTextarea) {
      const ta = host.querySelector('textarea');
      if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    }
  }

  function render(next = {}) {
    const prevSession = state.session;
    const prevItems = state.items;
    const nextSession = next.session !== undefined ? next.session : prevSession;
    const nextItems = Array.isArray(next.items) ? next.items : [];
    const nextError = next.error ? String(next.error) : '';

    const frameSig = JSON.stringify({
      s: nextSession,
      e: nextError,
      items: nextItems.map((x) => [x.id, x.revision, x.status, x.tick, x.receipt, x.action?.choices])
    });

    const sessionChanged = prevSession !== nextSession && prevSession !== null;
    if (sessionChanged) {
      state.selectedId=null;state.showProcessed=false;state.expandedEvidence.clear();
      state.pendingAction = null;
      state.agencyFilter = 'ALL';
      state.limit = 12;
    } else if (state.pendingAction) {
      const prevMatch = prevItems.find((x) => x.id === state.pendingAction.id);
      const nextMatch = nextItems.find((x) => x.id === state.pendingAction.id);
      if (state.pendingAction.busy && nextMatch && nextMatch.status !== 'pending') {
        state.showProcessed = true;
        state.selectedId = nextMatch.id;
      }
      if (!prevMatch || !nextMatch || prevMatch.agency_id !== nextMatch.agency_id || prevMatch.revision !== nextMatch.revision) {
        state.pendingAction = null;
      }
    }

    state.session = nextSession;
    state.items = nextItems.map(x=>({...x}));
    state.error = nextError;

    if (frameSig === state.lastFrameKey && host.firstChild) return;
    state.lastFrameKey = frameSig;
    renderDom();
  }

  return { render };
}

function create({host,agencyId}) {
  let vm, token, lastRequest='';
  const panel=createMailPanel(host,async payload=>{
    if (!vm?.ready || payload.session!==vm.sessionId) throw Error('对局已更换');
    const {id,session,...fields}=payload;
    const signature=JSON.stringify([id,session,fields]);
    if(signature!==lastRequest){token=crypto.randomUUID();lastRequest=signature;}
    const response=await fetch('/api/agency-reports/'+encodeURIComponent(id)+'/decide',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...fields,session_id:session,command_id:token})});
    const data=await response.json();
    if(!response.ok || data.ok===false){window.dispatchEvent(new CustomEvent('game-refresh'));throw Error(data.error?.message || data.error || '办理失败，请重新核对来件。');}
    if(data.session_id!==session || vm.sessionId!==session || data.report?.id!==id)throw Error('对局或呈报已变更。');
    lastRequest='';window.dispatchEvent(new CustomEvent('game-refresh'));return data;
  },(draftId,reportId)=>{
    // The receipt already identified the draft. Stay in this screen so the
    // return action can restore the open letter and its keyboard position.
    if(location.pathname.startsWith('/studio') && window.StudioDecree?.open(document.activeElement,draftId)) return;
    const query=new URLSearchParams({desk:'filing',report:reportId,draft:draftId,session:vm.sessionId});
    const from=new URLSearchParams(location.search);
    if(location.pathname.startsWith('/institutions')) {
      query.set('source',from.toString());query.set('from','institution');
    } else {
      query.set('channel','events');
      for(const key of ['region','topic','origin','event']) if(from.get(key))query.set(key,from.get(key));
    }
    location.assign('/studio/?'+query);
  },id=>window.GameText?.reference?.(id)||'已登记凭据');
  return {update(next,selectedAgency=agencyId) {
    vm=next;
    if (!vm?.ready) return;
    const feed=vm.agencyReports;
    const items=Array.isArray(feed)?feed.filter(row=>!selectedAgency || row.agency_id===selectedAgency):[];
    panel.render({session:vm.sessionId,items,error:Array.isArray(feed)?'':'当前对局暂未提供机构呈报。'});
  }};
}
window.MinistryInbox={create};

})();
