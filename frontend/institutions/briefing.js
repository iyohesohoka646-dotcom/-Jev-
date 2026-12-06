(() => {
  'use strict';

  function eventCard(row, requested, regionName, esc) {
    const regions = Array.isArray(row.affected_regions) ? row.affected_regions.map(regionName).filter(Boolean) : [];
    const when = Number.isInteger(row.tick) ? `第 ${row.tick} 日` : row.date;
    const title = row.title || row.summary || '事件记录';
    // The kernel includes the player's original wording in decree lifecycle notices.
    const display = value => /^decree_/.test(row.type || row.kind || '') ? value : window.GameText.narrative(value);
    const summary = row.summary && row.summary !== title ? `<p>${esc(display(row.summary))}</p>` : '';
    const meta = [when, ...regions].filter(Boolean).join(' · ');
    return `<article class="ib-event" data-event-id="${esc(row.id)}" data-event-role="${requested ? 'requested' : 'recent'}">
      <div class="ib-kicker">${requested ? '你问的事件' : '最近收到的事件'}${meta ? ` · ${esc(meta)}` : ''}</div>
      <h3>${esc(display(title))}</h3>${summary}</article>`;
  }

  function receiptLine(row, esc, folded) {
    const label = window.GameText.label(row.type, '业务记账');
    const day = Number.isInteger(row.tick) ? `第 ${row.tick} 日 · ` : '';
    let text = row.redacted ? '已入账，部分明细不可见。' : row.summary || label;
    if (!row.redacted && /^[\x20-\x7e]+$/.test(text)) text = label;
    const title = '最近可见账目';
    const id = esc(row.ledger_id || row.id);
    const body = '<p>' + esc(day + window.GameText.narrative(text)) + '</p>';
    if (folded) return `<details class="ib-receipt" data-ledger-id="${id}"><summary class="ib-kicker">${title}</summary>${body}</details>`;
    return `<div class="ib-receipt" data-ledger-id="${id}"><div class="ib-kicker">${title}</div>${body}</div>`;
  }

  function render({ eventId, feed, account, regionName, esc }) {
    const fragments = [];
    let state = 'ready';
    if (feed.status === 'error') {
      state = 'error';
      fragments.push('<p class="ib-msg" data-source-error="events">事件记录读取失败。</p>');
    } else if (feed.status === 'loading') {
      state = 'loading';
      fragments.push('<p class="ib-msg">正在调取本机构的事件记录…</p>');
    } else if (eventId && !feed.data.requested_event) {
      state = 'not-visible';
      fragments.push('<p class="ib-msg">本机构没有该事件的可见记录。</p>');
    } else {
      const row = eventId ? feed.data.requested_event : feed.data.events.at(-1);
      if (row) fragments.push(eventCard(row, Boolean(eventId), regionName, esc));
    }

    if (account.status === 'error') {
      fragments.push('<p class="ib-msg" data-source-error="account">机构账目读取失败。</p>');
      if (state === 'ready') state = 'error';
    } else if (account.status === 'loading') {
      if (!fragments.length) {
        state = 'loading';
        fragments.push('<p class="ib-msg">正在调取本机构的账目…</p>');
      }
    } else {
      const last = account.data.confirmed_deltas.at(-1);
      if (last) fragments.push(receiptLine(last, esc, fragments.length > 0));
    }
    if (!fragments.length) {
      state = 'empty';
      fragments.push('<p class="ib-msg">本机构暂无可见事件或已确认账目。</p>');
    }
    return `<div data-report-state="${state}">${fragments.join('')}</div>`;
  }

  window.InstitutionBulletin = { render };
})();
