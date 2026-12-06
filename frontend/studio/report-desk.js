(function () {
  'use strict';
  const sourceKeys = ['from', 'region', 'topic', 'channel', 'origin', 'session', 'actor', 'call', 'event'];

  function create(params) {
    const source = new URLSearchParams(params.get('source') || '');
    const backQuery = new URLSearchParams();
    for (const key of sourceKeys) if (source.get(key)) backQuery.set(key, source.get(key));
    const actorId = source.get('actor'), eventId = source.get('event'), session = source.get('session');
    let active = params.get('desk') === 'report' && source.get('call') === '1' && !!actorId && !!session;
    const box = document.getElementById('decree-context');
    const backButton = document.getElementById('decree-back');
    let opened = false, inFlight = null, caseId = null, briefing = null;
    function noteText() {
      return caseId && !briefing?.queued_cases?.includes(caseId) && briefing?.action_items?.some(item => item.case_id === caseId && item.choices?.length)
        ? '另拟政令只依据所写原文。本案另有可批事项，可返回汇报办理。'
        : '另拟政令只依据所写原文，原事件进展可返回汇报查看。';
    }

    function abandon() {
      if (!active) return;
      active = false;
      inFlight?.abort();
      box.replaceChildren();
      box.hidden = true;
      backButton.textContent = '返回';
      const url = new URL(location.href);
      url.searchParams.delete('desk');
      url.searchParams.delete('source');
      history.replaceState(history.state, '', url);
    }

    function renderContext(actor, title, detail) {
      const caption = document.createElement('summary');
      caption.textContent = '汇报参考 · ' + actor.name + (title ? ' · ' + title : '');
      const note = document.createElement('details');
      note.className = 'rd-context-box';
      note.append(caption);
      if (detail) {
        const text = document.createElement('p');
        text.textContent = detail;
        note.append(text);
      } else {
        // Without an event this is simply the verified name of the referring institution.
        box.textContent = caption.textContent;
        box.hidden = false;
        return;
      }
      const hint = document.createElement('span');
      hint.className = 'rd-policy-note';
      hint.textContent = noteText();
      box.replaceChildren(note, hint);
      box.hidden = false;
    }

    async function readEvent(actor) {
      inFlight = new AbortController();
      try {
        const query = new URLSearchParams({session_id:session, event:eventId});
        const response = await fetch('/api/agents/' + encodeURIComponent(actor.id) + '/events?' + query,
          {cache:'no-store', signal:inFlight.signal});
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!active) return;
        const row = data.requested_event;
        if (data.session_id !== session || data.agent_id !== actor.id || row?.id !== eventId) {
          renderContext(actor, '', '该机构当前没有此事件的可见记录。');
          return;
        }
        caseId = row.incident_id;
        const display = value => value && !/^decree_/.test(row.type || row.kind || '')
          ? (window.GameText?.narrative?.(value) || value) : value;
        const detail = display(row.summary);
        const title = display(row.title) || detail?.split(/[：；。]/,1)[0];
        renderContext(actor, title, detail === title ? '已核实该机构收到这份来报。' : detail);
      } catch {
        if (active) renderContext(actor, '', '事件背景读取失败。');
      }
    }

    return {
      update(vm, openDesk) {
        if (!active || !vm?.ready) return;
        const actor = vm.agents.find(a => a.id === actorId);
        if (vm.sessionId !== session || !actor) { abandon(); return; }
        briefing = vm.nationalBriefing;
        const hint = box.querySelector('.rd-policy-note');
        if (hint && hint.textContent !== noteText()) hint.textContent = noteText();
        if (opened || !openDesk()) return;
        opened = true;
        backButton.textContent = '返回机构汇报';
        renderContext(actor, '', eventId ? '正在读取该机构的事件记录…' : '');
        if (eventId) readEvent(actor);
      },
      back() {
        if (!active || !opened) return false;
        location.replace('/institutions/?' + backQuery);
        return true;
      },
      abandon
    };
  }
  window.ReportDesk = { create };
})();

