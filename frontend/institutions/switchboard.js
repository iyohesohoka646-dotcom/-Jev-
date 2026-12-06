(() => {
  'use strict';

  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => entities[ch]);

  const GROUP_COLORS = {central_political: '#9e382b', administrative: '#2f5c85', supervision_stats: '#7d3350',
    local_gov: '#2b6e63', economic_org: '#9c6a1c', social_class: '#564d7a'};
  const BENIGN_STATES = new Set(['', '就绪', '运行中', '正常', '在线', '待命']);

  const KIND_META = {
    credit: { label: '信贷', order: 0 },
    proposal: { label: '议案', order: 1 },
    project: { label: '项目', order: 2 },
    decree: { label: '政令', order: 3 },
    routine: { label: '例行业务', order: 4 },
    other: { label: '其它', order: 5 }
  };

  function buildGroupColorMap(agents) {
    return new Map(agents.map(a => [a.group, GROUP_COLORS[a.systemId] || '#565f55']));
  }

  function attentionLabel(stateLabel) {
    const text = String(stateLabel ?? '').trim();
    if (!text || BENIGN_STATES.has(text)) return '';
    return text;
  }

  function renderIcon(agent) {
    return '<span class="sb-icon" aria-hidden="true">' + window.InstitutionIcon.render(agent) + '</span>';
  }

  function roster(agents, selected, search) {
    const list = Array.isArray(agents) ? agents : [];
    const query = String(search ?? '').trim().toLowerCase();
    const colorMap = buildGroupColorMap(list);
    const groups = new Map();

    for (const agent of list) {
      if (!agent) continue;
      const matches = [agent.name, agent.group, agent.id].some(
        value => String(value ?? '').toLowerCase().includes(query)
      );
      if (!matches) continue;
      const group = String(agent.group || '其他机构');
      if (!groups.has(group)) {
        groups.set(group, []);
      }
      groups.get(group).push(agent);
    }

    const sections = [];
    for (const [group, members] of groups) {
      const color = colorMap.get(group) || '#565f55';
      const cards = members.map(agent => {
        const isSelected = Boolean(selected && agent.id === selected);
        const attn = attentionLabel(agent.stateLabel);
        const attnHtml = attn ? `<small class="sb-attn${agent.active === false ? ' is-inactive' : ''}">${esc(attn)}</small>` : '';
        return `<button type="button" class="sb-card" data-act="select" data-id="${esc(agent.id)}" aria-pressed="${isSelected}" style="--sb-group-color:${color}">${renderIcon(agent)}<span class="sb-card-body"><strong>${esc(agent.name)}</strong>${attnHtml}</span></button>`;
      });

      sections.push(
        `<section class="sb-group" data-group="${esc(group)}" style="--sb-group-color:${color}">` +
          `<button type="button" class="sb-group-head" data-act="group" data-id="${esc(group)}">` +
            `<span class="sb-group-title">${esc(group)}</span>` +
            `<span class="sb-group-count">${members.length}</span>` +
          `</button>` +
          `<div class="sb-group-grid">${cards.join('')}</div>` +
        `</section>`
      );
    }

    return sections.join('') || '<p class="sb-empty">没有匹配的机构。</p>';
  }

  function renderStandbyOverview(agents) {
    if (!Array.isArray(agents) || agents.length === 0) {
      return '<p class="sb-standby-hint">从通讯录选择机构，接通后查看文字汇报。</p>';
    }

    const colorMap = buildGroupColorMap(agents);
    const groups = new Map();
    for (const agent of agents) {
      if (!agent) continue;
      const group = String(agent.group || '其他机构');
      if (!groups.has(group)) {
        groups.set(group, []);
      }
      groups.get(group).push(agent);
    }

    const entries = Array.from(groups.entries()).slice(0, 6);
    if (entries.length === 0) {
      return '<p class="sb-standby-hint">从通讯录选择机构，接通后查看文字汇报。</p>';
    }

    const itemsHtml = entries.map(([group, members]) => {
      const firstAgent = members[0];
      const color = colorMap.get(group) || '#565f55';
      return `<button type="button" class="sb-dir-item" data-act="group" data-id="${esc(group)}" style="--sb-group-color:${color}">` +
        `${renderIcon(firstAgent)}` +
        `<span class="sb-dir-meta"><strong>${esc(group)}</strong><span>${members.length}</span></span>` +
      `</button>`;
    });

    return `<div class="sb-dir-wrap"><div class="sb-dir-caption">按系统选台</div><div class="sb-dir-grid">${itemsHtml.join('')}</div></div>`;
  }

  function dossier(actor, calling, agents) {
    if (!actor) {
      return `<section class="sb-idle" data-call-state="idle">` +
        `<div class="sb-idle-top"><h2>联络屏待机</h2><span>等待选台</span></div>` +
        `${renderStandbyOverview(agents)}` +
      `</section>`;
    }

    const state = calling ? 'connected' : 'standby';
    const colorMap = buildGroupColorMap(Array.isArray(agents) ? agents : [actor]);
    const actorGroup = String(actor.group || '其他机构');
    const groupColor = colorMap.get(actorGroup) || '#565f55';
    const attn = attentionLabel(actor.stateLabel);
    const attnHtml = attn ? `<p class="sb-attn${actor.active === false ? ' is-inactive' : ''}">${esc(attn)}</p>` : '';

    const controls = calling
      ? '<button type="button" class="sb-btn is-danger" data-act="hang">挂断</button>'
      : '<button type="button" class="sb-btn is-primary" data-act="call">听取汇报</button>';

    const liveChannels = calling
      ? `<div id="briefing" class="ib-scr" role="status" aria-live="polite" aria-atomic="true"></div>` +
        `<div id="order-slot"></div><section class="sb-exchange-section"><h3>近期机构往来</h3><div id="exchanges" class="sb-exchanges" aria-label="机构往来"><p class="sb-empty">正在读取往来记录…</p></div></section>`
      : '';

    return `<section class="sb-panel" data-call-state="${state}" data-actor-id="${esc(actor.id)}">` +
      `<div class="sb-monitor">` +
        `<div class="sb-call-tag">${calling ? '已接通 · 文字汇报' : '待接通 · 文字频道'}</div>` +
        `<div class="sb-speaker" style="--sb-group-color:${groupColor}">` +
          `${renderIcon(actor)}` +
          `<div class="sb-speaker-meta">` +
            `<p class="sb-speaker-group">${esc(actorGroup)}</p>` +
            `<h2 id="contact-name" tabindex="-1">${esc(actor.name)}</h2>` +
            `${attnHtml}` +
          `</div>` +
        `</div>` +
        `${liveChannels}` +
      `</div>` +
      `<div class="sb-actions">` +
        `${controls}` +
        `<button type="button" class="sb-btn" data-act="roster">换号</button>` +
        `${calling ? '<button type="button" class="sb-btn" data-act="retry" hidden>重新读取</button>' : ''}` +
      `</div>` +
    `</section>`;
  }

  function normalizeKind(rawKind) {
    const k = String(rawKind ?? '').trim().toLowerCase();
    if (!k || k === 'incident') return null;
    if (Object.prototype.hasOwnProperty.call(KIND_META, k)) return k;
    return 'other';
  }

  function renderStep(step, lookup) {
    const name = id => lookup.get(id) || (id && window.GameText.label(id, '相关主体'));
    const from = name(step.from);
    const receivers = (step.receivers?.length ? step.receivers : [step.to]).map(name).filter(Boolean).join('、');
    const direction = from && receivers ? from + ' → ' + receivers : from || receivers;
    const label = /^decree_/.test(step.type || '') ? step.label : window.GameText.narrative(step.label);
    const facts = [Number.isInteger(step.tick) ? '第 ' + step.tick + ' 日' : '', label, direction];
    if (step.sourceId && step.sourceId !== step.ledgerId) facts.push(window.GameText.reference(step.sourceId));
    if (step.ledgerId) facts.push(window.GameText.reference(step.ledgerId));
    return '<li class="sb-step" data-source-id="' + esc(step.sourceId) + '" data-ledger-id="' + esc(step.ledgerId) + '">' +
      facts.filter(Boolean).map(esc).join(' · ') + '</li>';
  }

  function renderCaseItem(item, lookup, openCases, groupedExpiry = false) {
    const it = item && typeof item === 'object' ? item : {};
    const caseKey = String(it.key ?? '');
    const isOpen = caseKey !== '' && openCases.has(caseKey);
    const businessId = caseKey.match(/^(?:credit|project|proposal|decree|ledger):(.+)$/)?.[1];
    const rawTitle = String(it.title || '机构往来');
    const title = it.kind === 'decree' || it.steps?.some(st=>/^decree_/.test(st.type || '')) ? rawTitle : window.GameText.narrative(rawTitle);
    const ref = businessId ? window.GameText.reference(businessId) : '';
    const titleText = !ref ? title : caseKey.startsWith('ledger:') || title.startsWith('政令办理：') ? title + ' · ' + ref : ref;
    const steps = Array.isArray(it.steps) ? it.steps : [];
    const stepsHtml = steps.map(st => renderStep(st, lookup)).filter(Boolean).join('');

    const headMeta = [];
    if (!groupedExpiry && it.status != null && String(it.status).trim() !== '') {
      headMeta.push(`<span class="sb-case-status">状态：${esc(it.status)}</span>`);
    }

    const metaBlock = headMeta.length > 0
      ? `<div class="sb-case-meta">${headMeta.join(' · ')}</div>`
      : '';

    const bodyContent = stepsHtml
      ? `${metaBlock}<ul class="sb-step-list">${stepsHtml}</ul>`
      : `${metaBlock}<p class="sb-case-empty">无分步凭据记录。</p>`;

    return `<details class="sb-case" data-case="${esc(caseKey)}" data-open="${isOpen ? 'true' : 'false'}"${isOpen ? ' open' : ''}>` +
      `<summary class="sb-case-summary">` +
        `<span class="sb-case-title">${esc(titleText)}</span>` +
        `${Number.isInteger(it.tick) ? `<span class="sb-case-badge">第 ${esc(it.tick)} 日</span>` : ''}` +
      `</summary>` +
      `<div class="sb-case-body">${bodyContent}</div>` +
    `</details>`;
  }

  function proposalRows(items, lookup, openCases) {
    const current = [], expired = new Map();
    for (const item of items) {
      const notice = item.status === '已过期' && item.steps.findLast(step => step.type === 'proposal_expired');
      if (!notice?.from || !notice.to) { current.push(item); continue; }
      const key = 'expired:' + JSON.stringify([notice.to, notice.from]);
      if (!expired.has(key)) expired.set(key, {applicant:notice.to, reviewer:notice.from, rows:[], dates:[]});
      const batch = expired.get(key);
      batch.rows.push(item); batch.dates.push(notice.tick);
    }
    const rows = current.map(it => renderCaseItem(it, lookup, openCases));
    for (const [key, batch] of expired) {
      const cases = batch.rows.map(it => renderCaseItem(it, lookup, openCases, batch.rows.length > 1)).join('');
      if (batch.rows.length === 1) { rows.push(cases); continue; }
      const first = Math.min(...batch.dates), last = Math.max(...batch.dates);
      const period = first === last ? String(first) : first + '–' + last;
      const name = id => lookup.get(id) || window.GameText.label(id, '相关机构');
      rows.push(`<details class="sb-case" data-case="${esc(key)}"${openCases.has(key) ? ' open' : ''}>
        <summary class="sb-case-summary"><span class="sb-case-title">${esc(name(batch.applicant))} → ${esc(name(batch.reviewer))} · <span class="sb-case-count">已过期 ${batch.rows.length} 件</span></span><span class="sb-case-badge">通知于第 ${period} 日</span></summary>
        <div class="sb-case-body"><p class="sb-case-meta">按近期可见的过期通知统计。</p>${cases}</div></details>`);
    }
    return rows.join('');
  }

  function exchanges(items, agents) {
    const container = document.getElementById('exchanges');
    if (!container) return '';

    const expanded = Array.from(container.querySelectorAll('details[open]'));
    const openCategories = new Set(expanded.map(el => el.dataset.category).filter(Boolean));
    const openCases = new Set(expanded.map(el => el.dataset.case).filter(Boolean));
    const lookup = new Map(agents.map(agent => [agent.id, agent.name]));

    const grouped = new Map();
    for (const [key, meta] of Object.entries(KIND_META)) {
      grouped.set(key, { key, label: meta.label, order: meta.order, items: [] });
    }

    if (Array.isArray(items)) {
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const catKey = normalizeKind(item.kind);
        if (!catKey) continue;
        grouped.get(catKey).items.push(item);
      }
    }

    const nonEmptyCategories = Array.from(grouped.values())
      .filter(entry => entry.items.length > 0)
      .sort((a, b) => a.order - b.order);

    if (nonEmptyCategories.length === 0) {
      container.innerHTML = '<p class="sb-empty">暂无往来记录。</p>';
      return container.innerHTML;
    }

    const html = nonEmptyCategories.map(cat => {
      const isCatOpen = openCategories.has(cat.key);
      const casesHtml = cat.key === 'proposal' ? proposalRows(cat.items, lookup, openCases)
        : cat.items.map(it => renderCaseItem(it, lookup, openCases)).join('');
      return `<details class="sb-cat" data-category="${esc(cat.key)}" data-open="${isCatOpen ? 'true' : 'false'}"${isCatOpen ? ' open' : ''}>` +
        `<summary class="sb-cat-summary">` +
          `<span class="sb-cat-name">${esc(cat.label)}</span>` +
          `<span class="sb-cat-count">${cat.items.length}</span>` +
        `</summary>` +
        `<div class="sb-cat-body">${casesHtml}</div>` +
      `</details>`;
    }).join('');

    const summary = container.contains(document.activeElement) ? document.activeElement.closest('details') : null;
    const focusKey = summary?.dataset.case || summary?.dataset.category;
    container.innerHTML = html;
    if (focusKey) {
      const attr = summary.dataset.case ? 'data-case' : 'data-category';
      container.querySelector('[' + attr + '="' + CSS.escape(focusKey) + '"] > summary')?.focus({preventScroll:true});
    }
    return html;
  }

  window.Switchboard = { roster, dossier, exchanges, esc };
})();
