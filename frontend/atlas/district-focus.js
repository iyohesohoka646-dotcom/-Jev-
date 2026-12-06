(function () {
  const TOPICS = {
    terrain: { label: "基础地形", numeric: false },
    population: { label: "人口", unit: "人", numeric: true, get: (r) => r?.population },
    satisfaction: { label: "满意度", unit: "分", numeric: true, get: (r) => r?.satisfaction },
    production: { label: "生产库存", unit: "单位", numeric: true, get: (r) => r?.inventory?.production_goods }
  };

  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const fmt = (v) => (isNum(v) ? v.toLocaleString("zh-CN") : "读数未报");
  const getTopic = (t) => (TOPICS[t] ? t : "terrain");
  const getRegions = (vm) => (Array.isArray(vm?.regions) ? vm.regions.filter((r) => r && r.id) : []);

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function monitor({ host, onAtlas, channel = 'map', onSupply }) {
    host.classList.add("focus-monitor");
    host.hidden = true;
    const textEl = el("span", "focus-monitor__text");
    const btnAtlas = el("button", "focus-monitor__btn", "地图");
    btnAtlas.type = "button";
    let currentId = null;

    btnAtlas.addEventListener("click", () => {
      if (currentId && typeof onAtlas === "function") onAtlas(currentId);
    });
    host.replaceChildren(textEl, btnAtlas);
    if (onSupply) {
      const supply = el('button', 'focus-monitor__btn', '民生供应');
      supply.type = 'button';
      supply.onclick = () => onSupply(currentId);
      host.append(supply);
    }

    return {
      update(vm, selectedId, topic) {
        const regions = getRegions(vm);
        const reg = regions.find((r) => r.id === selectedId);
        if (!reg) {
          currentId = null;
          host.hidden = true;
          return;
        }
        currentId = reg.id;
        const tKey = getTopic(topic);
        const spec = TOPICS[tKey];
        if (!spec.numeric) {
          textEl.textContent = `定位 · ${reg.name}`;
        } else {
          const val = spec.get(reg);
          const reading = isNum(val) ? `${fmt(val)} ${spec.unit}` : "读数未报";
          textEl.textContent = `${reg.name} · ${spec.label} ${reading}`;
        }
        host.hidden = false;
      }
    };
  }

  function atlas({ host, onOffice, onClear, onEvents }) {
    host.classList.add("focus-atlas");
    host.hidden = true;

    const headEl = el("strong", "focus-atlas__name");
    const readingEl = el("span", "focus-atlas__reading");
    const cmpWrap = el("label", "focus-atlas__cmp-wrap");
    const cmpLabel = el("span", "focus-atlas__cmp-label", "对照地区");
    const selectEl = el("select", "focus-atlas__select");
    selectEl.setAttribute("aria-label", "对照地区");
    cmpWrap.append(cmpLabel, selectEl);
    const diffEl = el("span", "focus-atlas__diff");
    diffEl.setAttribute("aria-live", "polite");

    const actionsEl = el("div", "focus-atlas__actions");
    const btnOffice = el("button", "focus-atlas__btn is-primary", "属地机构");
    btnOffice.type = "button";
    const btnEvents = el("a", "focus-atlas__btn focus-atlas__events-link", "事件");
    btnEvents.href = "/studio/?channel=events&origin=atlas";
    const btnClear = el("button", "focus-atlas__btn", "取消选择");
    btnClear.type = "button";
    actionsEl.append(btnOffice, btnEvents, btnClear);

    host.replaceChildren(headEl, readingEl, cmpWrap, diffEl, actionsEl);

    let lastVm = null;
    let currentId = null;
    let currentTopic = "terrain";
    let compareId = null;

    selectEl.addEventListener("change", () => {
      compareId = selectEl.value;
      render();
    });
    btnOffice.addEventListener("click", () => {
      if (currentId && typeof onOffice === "function") onOffice(currentId);
    });
    btnEvents.addEventListener("click", (evt) => {
      if (currentId && typeof onEvents === "function") {
        evt.preventDefault();
        onEvents(currentId, currentTopic);
      }
    });
    btnClear.addEventListener("click", () => {
      if (typeof onClear === "function") onClear();
    });

    function render() {
      const regions = getRegions(lastVm);
      const reg = regions.find((r) => r.id === currentId);
      if (!reg) {
        host.hidden = true;
        return;
      }
      host.hidden = false;
      headEl.textContent = reg.name || reg.id;
      const eventQuery = new URLSearchParams({ channel: "events", region: reg.id, topic: getTopic(currentTopic), origin: "atlas" });
      if (lastVm && lastVm.sessionId) eventQuery.set("session", lastVm.sessionId);
      btnEvents.href = "/studio/?" + eventQuery;
      const spec = TOPICS[getTopic(currentTopic)];

      if (!spec.numeric) {
        readingEl.hidden = true;
        cmpWrap.hidden = true;
        diffEl.hidden = true;
        return;
      }

      const val = spec.get(reg);
      readingEl.hidden = false;
      readingEl.textContent = `${spec.label}：${isNum(val) ? `${fmt(val)}${spec.unit}` : "读数未报"}`;

      const others = regions.filter((r) => r.id !== reg.id);
      if (!others.length) {
        cmpWrap.hidden = true;
        diffEl.hidden = true;
        return;
      }

      cmpWrap.hidden = false;
      diffEl.hidden = false;
      if (!others.some((r) => r.id === compareId)) {
        compareId = others[0].id;
      }

      const hadFocus = document.activeElement === selectEl;
      const existingIds = Array.from(selectEl.options).map((o) => o.value);
      const nextIds = others.map((o) => o.id);
      if (existingIds.join(",") !== nextIds.join(",")) {
        selectEl.replaceChildren(
          ...others.map((o) => {
            const opt = el("option", "", o.name || o.id);
            opt.value = o.id;
            return opt;
          })
        );
      } else {
        others.forEach((o, i) => {
          const label = o.name || o.id;
          if (selectEl.options[i].textContent !== label) selectEl.options[i].textContent = label;
        });
      }
      selectEl.value = compareId;
      if (hadFocus) selectEl.focus({ preventScroll: true });

      const peer = others.find((r) => r.id === compareId) || others[0];
      const peerName = peer.name || peer.id;
      const peerVal = spec.get(peer);

      let comparison;
      if (!isNum(val) || !isNum(peerVal)) {
        comparison = !isNum(val) && !isNum(peerVal)
          ? `与${peerName}均读数未报`
          : !isNum(val) ? `${reg.name || reg.id}读数未报` : `${peerName}读数未报`;
      } else {
        const delta = val - peerVal;
        if (delta === 0) {
          comparison = "两区持平";
        } else {
          const dir = delta > 0 ? "高" : "低";
          comparison = `比${peerName}${dir} ${fmt(Math.abs(delta))} ${spec.unit}`;
        }
      }
      if (diffEl.textContent !== comparison) diffEl.textContent = comparison;
    }

    return {
      update(vm, selectedId, topic) {
        lastVm = vm;
        currentId = selectedId || null;
        currentTopic = topic || "terrain";
        render();
      }
    };
  }

  function extractFacts(vm, regionFilter) {
    if (window.IncidentMarkers && typeof window.IncidentMarkers.extractEvents === "function") {
      return window.IncidentMarkers.extractEvents(vm, regionFilter);
    }
    const briefing = vm && vm.nationalBriefing;
    if (!briefing || !briefing.available || !Array.isArray(briefing.news)) return [];
    const deduped = new Map();
    for (const row of briefing.news) {
      if (!row || typeof row !== "object") continue;
      if (!row.id || typeof row.id !== "string") continue;
      if (!row.family && !row.incident_id) continue;
      if (typeof row.title !== "string" || !row.title.trim()) continue;
      if (regionFilter && Array.isArray(row.affected_regions) && row.affected_regions.length > 0 && !row.affected_regions.includes(regionFilter)) continue;
      if (!deduped.has(row.id)) {
        deduped.set(row.id, row);
      }
    }
    return [...deduped.values()].sort((a, b) => (Number(b && b.tick) || 0) - (Number(a && a.tick) || 0)).slice(0, 50);
  }

  function newsFor(vm, region) {
    return extractFacts(vm, region);
  }

  function allNationalNews(vm) {
    return extractFacts(vm);
  }

  function bulletin(from, channel, extraOpts) {
    const host = el('section', 'district-bulletin');
    const heading = el('div', 'district-bulletin__head');
    const count = el('strong');
    heading.append(count);
    const picker = el('select', 'district-event-picker');
    picker.setAttribute('aria-label', '选择地区简报');
    const card = el('article', 'district-event');
    const title = el('strong');
    const summary = el('p');
    const meta = el('small');
    card.append(title, summary, meta);
    const status = el('p', 'district-receipt');
    status.setAttribute('role', 'status');
    const choices = el('div', 'district-choices');
    const calls = el('div', 'district-calls');
    const actions = el('div', 'district-actions');
    const draftDecree = el('a', 'district-draft-decree', '据此拟令');
    draftDecree.hidden = true;
    const resolveBtn = el('button', 'district-resolve', '标记已解决');
    resolveBtn.type = 'button';
    resolveBtn.hidden = true;
    actions.append(draftDecree, resolveBtn);
    host.append(heading, picker, card, status, choices, calls, actions);
    let vm, region, topic, eventId, signature;
    let callOpts = {};
    const requestStates = new Map();
    const list = value => Array.isArray(value) ? value : [];

    function resolveOpts() {
      const base = typeof extraOpts === 'function' ? (extraOpts() || {}) : (extraOpts || {});
      return Object.assign({}, base, callOpts);
    }

    function render() {
      const opts = resolveOpts();
      const activeChannel = typeof channel === 'function' ? channel() : channel;
      const isEventsChannel = activeChannel === 'events' || Boolean(opts.allEvents);
      const rows = isEventsChannel ? allNationalNews(vm || {}) : newsFor(vm || {}, region);
      const preferredId = Object.hasOwn(opts, 'eventId') ? opts.eventId : eventId;
      const missingRequestedEvent = Boolean(preferredId && !rows.some(item => item.id === preferredId));
      const row = preferredId ? (rows.find(item => item.id === preferredId) || null) : (rows[0] || null);
      eventId = row ? row.id : (missingRequestedEvent ? preferredId : null);
      const resolved = Boolean(row && (row.resolved || row.resolution ||
        ['resolved', 'closed', 'completed', 'settled'].includes(String(row.status || '').toLowerCase())));
      const brief = (vm && vm.nationalBriefing) || {};
      const caseId = row?.incident_id;
      const session = vm && vm.sessionId;
      const action = caseId ? list(brief.action_items).find(item => item.case_id === caseId) : null;
      const options = list(action?.choices).filter(c => c?.choice_id && c.label && c.enabled !== false);
      const receipt = caseId ? list(brief.receipts).filter(r => r.case_id === caseId).sort((a,b) => (b.tick || 0) - (a.tick || 0))[0] : null;
      const queued = caseId ? list(brief.queued_cases).includes(caseId) : false;
      const explicitlyClosed = Boolean(
        action?.closed ||
        action?.resolved ||
        ['closed', 'resolved', 'completed', 'settled'].includes(String(action?.status || '').toLowerCase())
      );
      const closed = resolved || explicitlyClosed || (!options.length && Boolean(receipt?.status === 'applied' || receipt?.closed || receipt?.resolved));
      const request = caseId ? requestStates.get(caseId) : null;
      if (request?.queued && (queued || JSON.stringify(receipt) !== JSON.stringify(request.receipt))) requestStates.delete(caseId);
      const pending = (caseId && requestStates.get(caseId)) || (row && requestStates.get(row.id)) || null;
      const busy = Boolean(!vm || vm.busy || !vm.ready || vm.offline || !session || pending?.waiting || pending?.queued || queued);
      const effectiveRegion = (row && Array.isArray(row.affected_regions) && row.affected_regions.includes(region))
        ? region
        : (row && Array.isArray(row.affected_regions) && row.affected_regions[0]) || region || '';
      const relatedIds = [
        ...list(vm && vm.regionalOffices && effectiveRegion && vm.regionalOffices[effectiveRegion]),
        ...list(row && row.affected_regions).flatMap(r => list(vm && vm.regionalOffices && vm.regionalOffices[r])),
        ...list(row && row.actors),
        ...list(row && row.related_agents),
        row && row.actor,
        row && row.target
      ].filter(Boolean);
      const related = new Set(relatedIds);
      const agents = list(vm && vm.agents).filter(agent => related.has(agent.id));
      const resolveScopeLabel = (id) => {
        const regName = list(vm && vm.regions).find(r => r.id === id)?.name;
        if (regName) return regName;
        if (window.GameText && typeof window.GameText.reference === 'function') {
          const refText = window.GameText.reference(id, '事件记录');
          if (refText && refText !== id) return refText;
        }
        if (window.GameText && typeof window.GameText.label === 'function') {
          const lbl = window.GameText.label(id, '');
          if (lbl) return lbl;
        }
        return window.GameText && typeof window.GameText.label === 'function'
          ? window.GameText.label('unknown_scope', '范围待核')
          : '范围待核';
      };
      const rawRegions = list(row && row.affected_regions);
      const unspecifiedScopeText = window.GameText && typeof window.GameText.label === 'function'
        ? window.GameText.label('national_or_unspecified', '全国/范围待核')
        : '全国/范围待核';
      const regionLabels = rawRegions.length ? [...new Set(rawRegions.map(resolveScopeLabel))] : [unspecifiedScopeText];
      const validRegionIds = ['industrial', 'agricultural', 'admin_commercial'];
      const legalRegion = (row && Array.isArray(row.affected_regions) && row.affected_regions.find(r => validRegionIds.includes(r))) ||
        (effectiveRegion && validRegionIds.includes(effectiveRegion) ? effectiveRegion : '') ||
        (region && validRegionIds.includes(region) ? region : '');
      const srcQuery = new URLSearchParams(location.search);
      const hasAtlasOrigin = opts.origin === 'atlas' || srcQuery.get('origin') === 'atlas';
      const canDraftDecree = Boolean(row && typeof row.id === 'string' && row.id.trim() && !missingRequestedEvent && !resolved);
      let decreeHref = '';
      if (canDraftDecree) {
        const dq = new URLSearchParams();
        dq.set('desk', 'event');
        dq.set('channel', 'events');
        dq.set('event', row.id);
        if (session) dq.set('session', session);
        const topicParam = typeof getTopic === 'function' ? getTopic(topic) : (topic || 'terrain');
        if (topicParam) dq.set('topic', topicParam);
        if (legalRegion) dq.set('region', legalRegion);
        if (hasAtlasOrigin) dq.set('origin', 'atlas');
        decreeHref = '/studio/?' + dq.toString();
      }
      const rowKey = row ? [row.id, row.tick, row.title, row.summary, row.assessment, ...(row.affected_regions || [])].join('|') : '';
      const next = JSON.stringify([session, region, effectiveRegion, topic, activeChannel, brief.available, rowKey, missingRequestedEvent, regionLabels, options, agents, receipt, queued, closed, pending, busy, resolved, row?.resolution, opts.origin || '', decreeHref]);
      if (signature === next) return;
      signature = next;
      if (isEventsChannel) {
        count.textContent = brief.available
          ? (rows.length ? `重大事件 · ${rows.length} 条` : '当前没有近期重大地区事件')
          : '当前暂无地区重大事件简报';
      } else {
        count.textContent = brief.available ? `地区简报 · ${rows.length} 条` : '地区简报暂不可读';
      }
      picker.hidden = rows.length < 2;
      picker.replaceChildren(...rows.map(r => {
        const rRegs = list(r.affected_regions);
        const places = rRegs.length ? [...new Set(rRegs.map(resolveScopeLabel))] : [unspecifiedScopeText];
        const opt = el('option', '', [r.title || '简报', places.join('、'), r.tick != null && `第 ${r.tick} 日`].filter(Boolean).join(' · '));
        opt.value = r.id;
        return opt;
      }));
      if (row) picker.value = row.id;
      card.hidden = !row;
      card.dataset.eventId = row?.id || '';
      card.classList.toggle('is-resolved', resolved);
      title.textContent = row?.title || '';
      summary.textContent = row?.summary || '';
      const assessment = {observed:'已观测', expected:'预期影响'}[row?.assessment];
      meta.textContent = row ? [`第 ${row.tick} 日`, regionLabels.join('、'), assessment].filter(Boolean).join(' · ') : '';
      if (missingRequestedEvent && !pending && !receipt && !queued) {
        status.textContent = '此来报已不在本期';
      }
      calls.replaceChildren();
      if (session) for (const actor of agents) {
        const link = el('a', 'district-call', '接通 ' + actor.name);
        const source = new URLSearchParams(location.search);
        const fromAtlas = opts.origin === 'atlas' || source.get('origin') === 'atlas';
        const query = isEventsChannel
          ? new URLSearchParams({
              from: 'studio',
              actor: actor.id,
              channel: 'events',
              ...(row?.id ? { event: row.id } : {}),
              session,
              ...(effectiveRegion ? { region: effectiveRegion } : {}),
              topic: getTopic(topic),
              call: '1',
              ...(fromAtlas ? { origin: 'atlas' } : {})
            })
          : new URLSearchParams({ from, actor: actor.id, call: '1', region: effectiveRegion || region || '', topic: getTopic(topic), session });
        if (!isEventsChannel) {
          if (row) query.set('event', row.id);
          if (activeChannel === 'regions') query.set('channel', 'regions');
          if (from === 'atlas' && [source.get('from'),source.get('origin')].includes('regions')) query.set('origin','regions');
        }
        link.href = '/institutions/?' + query;
        link.dataset.actor = actor.id;
        if (row?.id) link.dataset.eventId = row.id;
        calls.append(link);
      }
      const nextChoices = (row && !closed && options.length > 0 && typeof window.GameUI?.decideEvent === 'function' && !queued && !pending?.queued)
        ? options
        : [];
      const existingChoiceBtns = Array.from(choices.querySelectorAll('button'));
      const choicesUnchanged = existingChoiceBtns.length === nextChoices.length && nextChoices.every((choice, idx) => {
        const btn = existingChoiceBtns[idx];
        return btn &&
          btn.dataset.caseId === caseId &&
          btn.dataset.choiceId === choice.choice_id &&
          btn.textContent === choice.label &&
          btn.disabled === busy;
      });
      if (!choicesUnchanged) {
        const frag = document.createDocumentFragment();
        for (const choice of nextChoices) {
          const button = el('button', '', choice.label);
          button.type = 'button';
          button.disabled = busy;
          button.dataset.caseId = caseId;
          button.dataset.choiceId = choice.choice_id;
          button.onclick = async () => {
            if (!button.isConnected || button.disabled || vm.sessionId !== session) return;
            requestStates.set(caseId, {waiting:true});
            render();
            let result;
            try { result = await window.GameUI.decideEvent(caseId, choice.choice_id, session); } catch (_) { /* Keep current A options for retry. */ }
            if (session !== vm.sessionId) return;
            requestStates.set(caseId, {queued:Boolean(result?.ok && result.queued), receipt,
              message:result?.ok ? '请求已提交' : (result?.reason || '提交未完成，请核对当前选项。')});
            render();
          };
          frag.append(button);
        }
        choices.replaceChildren(frag);
      }
      const resultText = receipt ? `第 ${receipt.tick} 日回执：${receipt.status === 'applied' ? '已执行' : '已拒绝'}${receipt.reason ? ' · ' + receipt.reason : ''}` : '';
      const activeStatusText = [pending?.waiting ? '正在提交' : queued || pending?.queued ? '已排队，等待执行回执' : pending?.message, resultText].filter(Boolean).join(' · ');
      const resolutionRef = row?.resolution?.decree_id
        ? (window.GameText?.reference?.(row.resolution.decree_id, '政令') || '政令')
        : '';
      const resolvedText = resolved
        ? [`第 ${row?.resolution?.tick ?? row?.tick ?? '—'} 日`, '已解决', resolutionRef].filter(Boolean).join(' · ')
        : '';
      if (resolvedText) {
        status.textContent = resolvedText;
      } else if (activeStatusText) {
        status.textContent = activeStatusText;
      } else if (missingRequestedEvent) {
        status.textContent = '这份来报已不在本期';
      } else {
        status.textContent = '';
      }
      if (canDraftDecree && decreeHref) {
        draftDecree.hidden = false;
        draftDecree.href = decreeHref;
        draftDecree.dataset.eventId = row.id;
      } else {
        draftDecree.hidden = true;
        draftDecree.removeAttribute('href');
        delete draftDecree.dataset.eventId;
      }
      const canResolve = Boolean(row && !resolved && !missingRequestedEvent && !options.length && session &&
        typeof window.GameUI?.resolveEvent === 'function');
      resolveBtn.hidden = !canResolve;
      resolveBtn.disabled = busy;
      if (canResolve) {
        resolveBtn.dataset.eventId = row.id;
        resolveBtn.onclick = async () => {
          if (!resolveBtn.isConnected || resolveBtn.disabled || resolved || vm.sessionId !== session) return;
          requestStates.set(row.id, { waiting: true });
          render();
          let result;
          try { result = await window.GameUI.resolveEvent(row.id, session); } catch (_) { /* keep the current row for retry */ }
          if (session !== vm.sessionId) return;
          requestStates.set(row.id, { message: result?.ok ? '已记录处置，正在刷新简报' : '处置未完成，请重试' });
          render();
        };
      } else {
        delete resolveBtn.dataset.eventId;
        resolveBtn.onclick = null;
      }
    }
    picker.onchange = () => {
      eventId = picker.value;
      callOpts = Object.assign({}, callOpts, { eventId });
      if (typeof resolveOpts().onPickEvent === 'function') resolveOpts().onPickEvent(eventId);
      render();
    };
    return {
      host,
      update(next, id, key, nextOpts) {
        const sessionChanged = Boolean(vm?.sessionId && next?.sessionId && vm.sessionId !== next.sessionId) || (!vm?.sessionId && Boolean(next?.sessionId) && vm !== undefined);
        if (sessionChanged) {
          requestStates.clear();
          callOpts = {};
          eventId = (nextOpts && Object.hasOwn(nextOpts, 'eventId')) ? nextOpts.eventId : null;
        }
        if (nextOpts && typeof nextOpts === 'object') {
          callOpts = Object.assign({}, callOpts, nextOpts);
          if (Object.hasOwn(nextOpts, 'eventId')) eventId = nextOpts.eventId;
        }
        if (vm?.sessionId !== next?.sessionId || region !== id) {
          const source = new URLSearchParams(location.search);
          const srcSession = source.get('session');
          if (!eventId && srcSession && next?.sessionId && srcSession === next.sessionId && source.get('event')) {
            eventId = source.get('event');
          }
        }
        vm = next; region = id; topic = key;
        render();
      }
    };
  }

  window.DistrictFocus = { monitor, atlas, newsFor, bulletin };
})();
