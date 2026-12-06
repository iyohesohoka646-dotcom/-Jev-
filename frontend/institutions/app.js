(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const board = window.Switchboard;
  const workspace = document.querySelector('.workspace');
  const inspector = $('inspector');
  const roster = $('roster');
  const search = $('search');
  const entry = new URLSearchParams(location.search);
  const atlas = entry.get('from') === 'atlas';
  const back = new URLSearchParams();
  for (const key of ['region', 'topic']) if (entry.get(key)) back.set(key, entry.get(key));
  if (atlas && entry.get('origin') === 'regions') back.set('from', 'regions');
  if (!atlas && ['events','regions'].includes(entry.get('channel'))) back.set('channel', entry.get('channel'));
  if (!atlas && entry.get('origin') === 'atlas') back.set('origin', 'atlas');
  function updateBackLink(currentSession) {
    const params = new URLSearchParams(back);
    if (currentSession && entry.get('session') === currentSession && entry.get('event')) {
      params.set('event', entry.get('event'));
      params.set('session', currentSession);
    }
    $('back-link').href = (atlas ? '/atlas/' : '/studio/index.html') + (params.size ? '?' + params : '');
  }
  updateBackLink(null);
  $('back-link').textContent = atlas ? '‹ 返回地图' : back.get('channel') === 'events' ? '‹ 返回事件' : '‹ 返回政务厅';

  let model, sessionId, revision, frame, systemIds = new Map();
  let actorId = '', eventId = '', calling = false, directoryNote = '';
  let read = null, feed, account, lastRevision;
  let rosterMarkup, panelMarkup, reportMarkup, exchangeStamp;
  const orderHost = document.createElement('div');
  const orders = window.ReportOrders.mount(orderHost);

  function updateAddress() {
    const url = new URL(location.href);
    for (const key of ['actor', 'call', 'event', 'session']) url.searchParams.delete(key);
    if (actorId) {
      url.searchParams.set('actor', actorId);
      url.searchParams.set('session', sessionId);
      if (eventId) url.searchParams.set('event', eventId);
      if (calling) url.searchParams.set('call', '1');
    }
    window.history.replaceState(window.history.state, '', url);
  }

  function clearReport() {
    read?.abort();
    read = null;
    lastRevision = undefined;
    feed = { status: 'loading' };
    account = { status: 'loading' };
  }

  function render() {
    if (!model?.ready) return;
    const agents = model.agents.map(a => ({ ...a, systemId: systemIds.get(a.id) }));
    const actor = agents.find(a => a.id === actorId);
    const list = board.roster(agents, actorId, search.value);
    if (rosterMarkup !== list) {
      const selected = roster.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      roster.innerHTML = list;
      rosterMarkup = list;
      if (selected) roster.querySelector(`[data-id="${CSS.escape(selected)}"]`)?.focus({ preventScroll: true });
    }
    workspace.dataset.pane = actor ? 'dossier' : 'roster';
    $('directory-status').textContent = directoryNote;
    $('clock').textContent = model.dateLabel;

    const panel = board.dossier(actor, calling, agents);
    if (panelMarkup !== panel) {
      const focusAction = inspector.contains(document.activeElement) && document.activeElement.dataset.act;
      inspector.innerHTML = panel;
      panelMarkup = panel;
      reportMarkup = null;
      exchangeStamp = null;
      if (focusAction) inspector.querySelector(`[data-act="${CSS.escape(focusAction)}"]`)?.focus({ preventScroll: true });
    }
    if (!actor || !calling) {
      orders.update(model, null, null, entry);
      return;
    }
    if (!orderHost.isConnected) $('order-slot').appendChild(orderHost);
    const row = feed.status === 'ready' ? (eventId ? feed.data.requested_event : feed.data.events.at(-1)) : null;
    orders.update(model, actor, row, entry);
    const report = window.InstitutionBulletin.render({ eventId, feed, account, esc: board.esc,
      regionName: id => model.regions.find(r => r.id === id)?.name });
    if (report !== reportMarkup) {
      const openReceipt = $('briefing').querySelector('.ib-receipt[open]')?.dataset.ledgerId;
      $('briefing').innerHTML = report;
      const nextReceipt = $('briefing').querySelector('details.ib-receipt');
      if (nextReceipt && openReceipt && nextReceipt.dataset.ledgerId === openReceipt) nextReceipt.open = true;
      reportMarkup = report;
    }
    inspector.querySelector('[data-act="retry"]').hidden = feed.status !== 'error' && account.status !== 'error';
    if (frame?.session_id !== sessionId) return;
    const items = window.InstitutionActivity.project({
      actorId, events: frame.events, links: frame.snapshot.message_links,
      agentView: account.data, actorEvents: feed.data
    });
    const stamp = JSON.stringify(items);
    if (stamp !== exchangeStamp) {
      board.exchanges(items, agents);
      exchangeStamp = stamp;
    }
  }

  // A new call owns new requests even if it dials the same number in the same game tick.
  // Within one call, coalesce background revisions; never wait for the ledger to show an event.
  async function refresh(force = false) {
    if (!calling || read || (!force && lastRevision === revision)) return;
    const controller = new AbortController();
    read = controller;
    lastRevision = revision;
    const session = sessionId, actor = actorId, event = eventId;
    const path = '/api/agents/' + encodeURIComponent(actor);
    const params = new URLSearchParams({ session_id: session });
    const agentUrl = path + '?' + params;
    if (event) params.set('event', event);
    const timeout = setTimeout(() => controller.abort(), 12000);

    async function load(url, isFeed) {
      let result;
      try {
        const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (data.session_id !== session || data.agent_id !== actor) throw Error();
        if (isFeed) {
          if (!Array.isArray(data.events) || (event && data.requested_event !== null && data.requested_event?.id !== event)) throw Error();
        } else if (!Array.isArray(data.confirmed_deltas)) throw Error();
        result = { status: 'ready', data };
      } catch {
        result = { status: 'error' };
      }
      if (read !== controller) return;
      if (isFeed) feed = result;
      else account = result;
      render();
    }

    try {
      await Promise.all([load(path + '/events?' + params, true), load(agentUrl, false)]);
    } finally {
      clearTimeout(timeout);
      if (read === controller) {
        read = null;
        if (lastRevision !== revision) refresh();
      }
    }
  }

  function navigate(action, id) {
    if (!sessionId) return;
    let focus;
    switch (action) {
      case 'group':
        search.value = search.value === id ? '' : id;
        render();
        search.focus();
        return;
      case 'select':
        if (!model.agents.some(a => a.id === id)) return;
        if (actorId !== id) eventId = '';
        actorId = id;
        calling = false;
        focus = '[data-act="call"]';
        break;
      case 'call':
        if (!actorId) return;
        calling = true;
        focus = '[data-act="hang"]';
        break;
      case 'hang':
        calling = false;
        focus = '[data-act="call"]';
        break;
      case 'roster':
        focus = `[data-act="select"][data-id="${CSS.escape(actorId)}"]`;
        actorId = eventId = '';
        calling = false;
        break;
      case 'retry':
        clearReport();
        render();
        inspector.querySelector('[data-act="hang"]').focus();
        refresh(true);
        return;
      default: return;
    }
    directoryNote = '';
    clearReport();
    updateAddress();
    render();
    inspector.scrollTop = 0;
    (document.querySelector(focus) || search).focus({preventScroll:true});
    refresh();
  }

  search.addEventListener('input', render);
  workspace.addEventListener('click', e => {
    const button = e.target.closest('button[data-act]');
    if (button) navigate(button.dataset.act, button.dataset.id);
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.isComposing || document.querySelector('dialog[open]')) return;
    if (e.target === search || !actorId) return;
    e.preventDefault();
    navigate(calling ? 'hang' : 'roster');
  });

  // The shared world frame supplies only the public directory and a refresh clock.
  window.addEventListener('game-state', ({ detail }) => {
    frame = detail;
    revision = detail.snapshot.revision ?? detail.snapshot.tick;
    systemIds = new Map(detail.snapshot.agents_status.map(a => [a.id, a.system_group]));
  });
  window.GameUI.subscribe(next => {
    model = next;
    if (!model.ready) {
      $('directory-status').textContent = model.statusText || '正在连接本局通讯录…';
      return;
    }
    if (frame?.session_id !== model.sessionId) revision = model.day;
    let focusAfterOpen = false;
    if (sessionId !== model.sessionId) {
      const first = !sessionId;
      sessionId = model.sessionId;
      updateBackLink(sessionId);
      clearReport();
      actorId = eventId = '';
      calling = false;
      search.value = '';
      if (!first || (entry.has('session') && entry.get('session') !== sessionId)) {
        directoryNote = '对局已更换，请重新选择机构。';
      } else if (entry.get('actor')) {
        if (model.agents.some(a => a.id === entry.get('actor'))) {
          actorId = entry.get('actor');
          eventId = entry.get('event') || '';
          calling = entry.get('call') === '1';
          focusAfterOpen = true;
        } else directoryNote = '本局通讯录中没有所选机构。';
      }
      updateAddress();
    }
    render();
    if (focusAfterOpen) $('contact-name')?.focus({ preventScroll: true });
    refresh();
  });
})();
