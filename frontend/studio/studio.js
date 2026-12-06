(function () {
      "use strict";

      const TERRAIN_W = 1586;
      const TERRAIN_H = 992;

      const ANCHORS = {
        industrial: { x: TERRAIN_W * 0.49, y: TERRAIN_H * 0.34, label: "工业区" },
        agricultural: { x: TERRAIN_W * 0.27, y: TERRAIN_H * 0.62, label: "农业区" },
        admin_commercial: { x: TERRAIN_W * 0.69, y: TERRAIN_H * 0.63, label: "行政商业区" }
      };

      const state = {channel:'map',topic:'terrain',zoomed:false,draggingSlider:false,vm:{ready:false,speed:1,regions:[],metrics:[]}};

      // Elements
      const dutyRoom = document.getElementById("duty-room");
      const btnDecree = document.getElementById("btn-decree");
      const btnDirectory = document.getElementById("btn-directory");
      const pauseLever = document.getElementById("pause-lever");
      const speedSlider = document.getElementById("speed-slider");
      const sliderPuck = document.getElementById("slider-puck");
      const statusTag = document.getElementById("crt-status-tag");

      const polygonsLayer = document.getElementById("atlas-polygons-layer");
      const overlayLayer = document.getElementById("atlas-overlay-layer");
      const legendTitle = document.getElementById("legend-title");
      const legendBar = document.getElementById("legend-bar");
      const legendMin = document.getElementById("legend-min");
      const legendUnit = document.getElementById("legend-unit");
      const legendMax = document.getElementById("legend-max");
      const legendNote = document.getElementById("legend-note");
      const compactLegend=document.getElementById('compact-legend');
      const entryQuery = new URLSearchParams(location.search);
      const reportDesk = window.ReportDesk.create(entryQuery);
      let requestedRegion = entryQuery.get('region');
      let requestedChannel = entryQuery.get('channel');
      let requestedEvent = entryQuery.get('event');
      let requestedSession = entryQuery.get('session');
      let entryOrigin = entryQuery.get('origin');
      let pendingDeepLinkEvent = requestedEvent || null;
      let pendingDeepLinkSession = requestedSession || null;
      let crossSessionEventBlocked = false;
      let consumedDeepLinkSession = false;
      let missingEventId = null;
      let eventsDirectoryCollapsed = false;
      let eventsViewMode = 'events';
      state.selectedRegionId = Object.hasOwn(ANCHORS, requestedRegion) ? requestedRegion : null;
      state.selectedEventId = null;
      const focusHost = document.getElementById('studio-focus-host');
      const mapFocusParent = focusHost.parentElement;
      const eventsPage = document.getElementById('events-page');
      const eventMarkersLayer = document.getElementById('event-markers-layer');
      const dispatchBtn = document.getElementById('dispatch-cabinet');
      const dispatchStatusEl = document.getElementById('dispatch-status');
      const dispatchTitleEl = document.getElementById('dispatch-title');
      const dispatchMetaEl = document.getElementById('dispatch-meta');
      const dispatchAlertTagEl = document.getElementById('dispatch-alert-tag');
      const dispatchGlyphPathEl = dispatchBtn ? dispatchBtn.querySelector('.dispatch-glyph-path') : null;
      let dispatchLastSessionId = null;
      let dispatchInitialized = false;
      let dispatchSeenIds = new Set();
      let dispatchLastAlertId = null;
      let dispatchAlertTimer = null;
      let dispatchLatestEvent = null;

      const GLYPH_COLD_WAVE = "M-1,-7H1V-1H7V1H1V7H-1V1H-7V-1H-1Z M-4,-4H-2V-2H-4Z M2,-4H4V-2H2Z M-4,2H-2V4H-4Z M2,2H4V4H2Z";
      const GLYPH_RAILWAY = "M-6,-6H6V3H4V6H2V3H-2V6H-4V3H-6Z M-4,-4V-1H-1V-4Z M1,-4V-1H4V-4Z";
      const GLYPH_NOTICE = "M-1,-6H1V2H-1Z M-1,4H1V7H-1Z";

      function dispatchGlyphForFamily(family) {
        if (family === 'national_cold_wave') return GLYPH_COLD_WAVE;
        if (family === 'national_railway') return GLYPH_RAILWAY;
        return GLYPH_NOTICE;
      }

      function dispatchRegionLabel(ev) {
        const routeCode = window.IncidentMarkers?.getRouteInfo
          ? window.IncidentMarkers.getRouteInfo(ev, state.vm, 0)?.routeCode
          : '';
        if (typeof routeCode === 'string' && routeCode.trim()) return routeCode.trim();
        const regions = Array.isArray(ev && ev.affected_regions) ? ev.affected_regions : [];
        if (!regions.length) return '';
        return regions.map(r => (ANCHORS[r] && ANCHORS[r].label) || (window.IncidentMarkers?.regionName ? window.IncidentMarkers.regionName(r, state.vm) : r)).join('·');
      }

      function dispatchDateLabel(ev) {
        const d = ev?.tick;
        if (Number.isInteger(d) && d >= 0) return `第${d}日`;
        if (ev && typeof ev.dateLabel === 'string') {
          const m = ev.dateLabel.match(/第\s*\d+\s*日/);
          if (m) return m[0].replace(/\s+/g, '');
        }
        return '';
      }

      function pulseDispatchAlert() {
        if (!dispatchBtn) return;
        if (dispatchAlertTimer) {
          clearTimeout(dispatchAlertTimer);
          dispatchAlertTimer = null;
        }
        dispatchBtn.classList.add('is-new-alert');
        if (dispatchAlertTagEl) dispatchAlertTagEl.hidden = false;
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        dispatchAlertTimer = setTimeout(() => {
          dispatchBtn.classList.remove('is-new-alert');
          if (dispatchAlertTagEl) dispatchAlertTagEl.hidden = true;
          dispatchAlertTimer = null;
        }, reduced ? 400 : 2800);
      }

      function syncDispatchCabinet(nextVm) {
        if (!dispatchBtn) return;
        const sessionId = state.vm && state.vm.sessionId ? String(state.vm.sessionId) : null;
        if (sessionId && dispatchLastSessionId && sessionId !== dispatchLastSessionId) {
          dispatchInitialized = false;
          dispatchSeenIds = new Set();
          dispatchLastAlertId = null;
          dispatchBtn.classList.remove('is-new-alert');
          if (dispatchAlertTagEl) dispatchAlertTagEl.hidden = true;
          if (dispatchAlertTimer) {
            clearTimeout(dispatchAlertTimer);
            dispatchAlertTimer = null;
          }
        }
        if (sessionId) dispatchLastSessionId = sessionId;

        const briefing = state.vm && state.vm.nationalBriefing;
        const available = Boolean(briefing && briefing.available);
        const events = available && window.IncidentMarkers?.extractEvents ? window.IncidentMarkers.extractEvents(state.vm) : [];
        const latest = events.length > 0 ? events[0] : null;
        dispatchLatestEvent = latest;

        if (!available) {
          dispatchInitialized = false;
          dispatchBtn.dataset.state = 'offline';
          dispatchBtn.dataset.family = '';
          if (dispatchGlyphPathEl) dispatchGlyphPathEl.setAttribute('d', GLYPH_NOTICE);
          if (dispatchStatusEl) dispatchStatusEl.textContent = '等待接入';
          if (dispatchTitleEl) dispatchTitleEl.textContent = '来报链路未连接';
          if (dispatchMetaEl) dispatchMetaEl.textContent = '待机';
          dispatchBtn.setAttribute('aria-label', '来报电子屏 · 等待接入 · 点击查看事件频道');
          return;
        }

        if (!dispatchInitialized) {
          dispatchInitialized = true;
          dispatchSeenIds = new Set(events.map(item => item.id));
        } else {
          const newlyArrived = events.filter(item => item && item.id && !dispatchSeenIds.has(item.id));
          for (const item of events) {
            if (item && item.id) dispatchSeenIds.add(item.id);
          }
          const isUnrelatedOrPaused = Boolean(state.vm.paused) || (nextVm && !Object.hasOwn(nextVm, 'nationalBriefing') && !Object.hasOwn(nextVm, 'tick') && !Object.hasOwn(nextVm, 'news'));
          if (!isUnrelatedOrPaused && newlyArrived.length > 0) {
            const candidate = (latest && newlyArrived.some(n => n.id === latest.id)) ? latest : newlyArrived[0];
            if (candidate && candidate.id && candidate.id !== dispatchLastAlertId) {
              dispatchLastAlertId = candidate.id;
              pulseDispatchAlert();
            }
          }
        }

        if (!latest) {
          dispatchBtn.dataset.state = 'standby';
          dispatchBtn.dataset.family = '';
          if (dispatchGlyphPathEl) dispatchGlyphPathEl.setAttribute('d', GLYPH_NOTICE);
          if (dispatchStatusEl) dispatchStatusEl.textContent = '待机';
          if (dispatchTitleEl) dispatchTitleEl.textContent = '暂无最新来报';
          if (dispatchMetaEl) dispatchMetaEl.textContent = state.vm.ready && state.vm.dateLabel ? state.vm.dateLabel : '空态待机';
          dispatchBtn.setAttribute('aria-label', '来报电子屏 · 待机 · 点击进入事件频道');
          return;
        }

        const family = latest.family || '';
        const routeStr = dispatchRegionLabel(latest);
        const dateStr = dispatchDateLabel(latest);
        const metaParts = [];
        if (routeStr) metaParts.push(routeStr);
        if (dateStr) metaParts.push(dateStr);

        dispatchBtn.dataset.state = 'active';
        dispatchBtn.dataset.family = family;
        if (dispatchGlyphPathEl) dispatchGlyphPathEl.setAttribute('d', dispatchGlyphForFamily(family));
        const metaText = metaParts.join(' · ') || '来报';
        const fullInfo = [latest.title, routeStr, dateStr].filter(Boolean).join(' · ');
        if (dispatchStatusEl) dispatchStatusEl.textContent = '最新来报';
        if (dispatchTitleEl) {
          dispatchTitleEl.textContent = latest.title;
          dispatchTitleEl.title = latest.title || '';
        }
        if (dispatchMetaEl) {
          dispatchMetaEl.textContent = metaText;
          dispatchMetaEl.title = fullInfo;
        }
        dispatchBtn.setAttribute('title', fullInfo);
        dispatchBtn.setAttribute('aria-label', `来报电子屏 · ${fullInfo} · 点击进入事件详情`);
      }

      function focusSelectedEventDetail(eventId) {
        const container = document.getElementById('events-page') || document.getElementById('view-events');
        if (!container) return;
        const selectors = [];
        if (eventId) {
          selectors.push(`[data-event-id="${CSS.escape(eventId)}"] button, [data-event-id="${CSS.escape(eventId)}"] [tabindex], [data-event-id="${CSS.escape(eventId)}"]`);
        }
        selectors.push('.bulletin-item.is-selected button, .bulletin-item.is-selected [tabindex], .bulletin-item.is-selected, .is-selected[data-event-id]');
        selectors.push('button, [tabindex="0"], [role="button"]');
        for (const sel of selectors) {
          const target = container.querySelector(sel);
          if (target && typeof target.focus === 'function') {
            if (!target.hasAttribute('tabindex') && target.tagName !== 'BUTTON' && target.tagName !== 'A') {
              target.setAttribute('tabindex', '-1');
            }
            target.focus({ preventScroll: false });
            return;
          }
        }
        if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
        container.focus({ preventScroll: false });
      }

      if (dispatchBtn) {
        dispatchBtn.addEventListener('click', () => {
          const currentLatest = dispatchLatestEvent || ((window.IncidentMarkers?.extractEvents ? window.IncidentMarkers.extractEvents(state.vm) : [])[0] || null);
          crossSessionEventBlocked = false;
          pendingDeepLinkEvent = null;
          pendingDeepLinkSession = null;
          if (currentLatest && currentLatest.id) {
            state.selectedEventId = currentLatest.id;
            state.selectedRegionId = null;
          }
          setZoom(true);
          setChannel('events');
          if (typeof syncMapAddress === 'function') syncMapAddress();
          if (typeof renderEventsChannel === 'function') renderEventsChannel();
          if (typeof renderMap === 'function') renderMap();
          requestAnimationFrame(() => focusSelectedEventDetail(state.selectedEventId));
        });
      }

      const monitorFocus = window.DistrictFocus.monitor({
        host: focusHost,
        channel: () => state.channel,
        onSupply: id => window.GameUI.open('region', id),
        onAtlas: id => location.assign(atlasDestination(state.topic, id))
      });
      const eventsBulletin = window.DistrictFocus.bulletin('studio', () => state.channel, {
        allEvents: true,
        origin: entryOrigin,
        onPickEvent: (pickedId) => {
          if (!pickedId) return;
          state.selectedEventId = pickedId;
          pendingDeepLinkEvent = null;
          pendingDeepLinkSession = null;
          crossSessionEventBlocked = false;
          state.selectedRegionId = null;
          syncMapAddress();
          renderEventsChannel();
          renderMap();
        }
      });

      function atlasDestination(topic, region, eventId) {
        const query = new URLSearchParams({topic});
        if (region) query.set('region', region);
        if (state.channel === 'regions') query.set('from', 'regions');
        if (state.vm.sessionId) query.set('session', state.vm.sessionId);
        const activeEv = eventId || state.selectedEventId;
        if (activeEv) query.set('event', activeEv);
        return '/atlas/?' + query;
      }

      function syncMapAddress() {
        const address = new URL(location.href);
        const id = state.selectedRegionId;
        if (id) address.searchParams.set('region', id);
        else address.searchParams.delete('region');
        address.searchParams.set('topic', state.topic);
        if (state.vm && state.vm.sessionId) {
          address.searchParams.set('session', state.vm.sessionId);
        } else if (requestedSession) {
          address.searchParams.set('session', requestedSession);
        }
        if (state.channel === 'regions') {
          address.searchParams.set('channel', 'regions');
          address.searchParams.delete('event');
        } else if (state.channel === 'events') {
          address.searchParams.set('channel', 'events');
          if (state.selectedEventId) {
            address.searchParams.set('event', state.selectedEventId);
          } else if (pendingDeepLinkEvent && !crossSessionEventBlocked) {
            address.searchParams.set('event', pendingDeepLinkEvent);
          } else if (missingEventId) {
            address.searchParams.set('event', missingEventId);
          } else {
            address.searchParams.delete('event');
          }
          if (entryOrigin === 'atlas') address.searchParams.set('origin', 'atlas');
        } else {
          address.searchParams.delete('channel');
          if (state.selectedEventId) address.searchParams.set('event', state.selectedEventId);
          else address.searchParams.delete('event');
        }
        if (address.href !== location.href) {
          history.replaceState(history.state, '', address);
        }
      }

      function locateEventOnMap(ev) {
        if (!ev || !ev.id) return;
        state.selectedEventId = ev.id;
        pendingDeepLinkEvent = null;
        pendingDeepLinkSession = null;
        crossSessionEventBlocked = false;
        missingEventId = null;
        state.selectedRegionId = null;
        setZoom(true);
        setChannel('map');
        state.mapSignature = null;
        renderMap();
        const marker = eventMarkersLayer?.querySelector(`[data-event-id="${CSS.escape(ev.id)}"]`);
        if (marker && typeof marker.focus === 'function') {
          marker.focus({ preventScroll: true });
        }
      }

      function openEventDesk(eventId, trigger) {
        if (!eventId || !state.vm.ready || !window.GameDecrees) return false;
        if (typeof window.GameDecrees.compose !== 'function' || !window.GameDecrees.compose()) return false;
        if (typeof window.GameDecrees.setBasis === 'function' && state.vm.sessionId) {
          const events = window.IncidentMarkers?.extractEvents ? window.IncidentMarkers.extractEvents(state.vm) : [];
          const ev = events.find(item => item.id === eventId);
          window.GameDecrees.setBasis(state.vm.sessionId, { type: 'event', event_id: eventId }, false, ev ? ev.title : '');
        }
        return openDesk(trigger || null);
      }

      const ministryInboxHost = document.createElement('div');
      ministryInboxHost.id = 'studio-ministry-inbox-host';
      ministryInboxHost.className = 'events-ministry-host';
      let ministryInboxInstance = null;
      function ensureMinistryInbox() {
        if (!ministryInboxInstance && window.MinistryInbox && typeof window.MinistryInbox.create === 'function') {
          ministryInboxInstance = window.MinistryInbox.create({ host: ministryInboxHost });
        }
        return ministryInboxInstance;
      }
      function syncMinistryInbox(vm) {
        const instance = ensureMinistryInbox();
        if (instance && typeof instance.update === 'function') {
          instance.update(vm || state.vm);
        }
      }

      let eventsChrome = null;
      let lastEventsChromeSignature = '';
      let currentLocatableEvent = null;

      function ensureEventsPageChrome() {
        if (!eventsPage) return null;
        if (eventsChrome) return eventsChrome;

        const headEl = document.createElement('div');
        headEl.className = 'events-head';

        const titleEl = document.createElement('h2');
        titleEl.className = 'events-title';

        const actionsEl = document.createElement('div');
        actionsEl.className = 'events-head-actions';

        const modeTabsEl = document.createElement('div');
        modeTabsEl.className = 'events-mode-tabs';
        modeTabsEl.setAttribute('data-bureau-tabs', '');
        modeTabsEl.setAttribute('role', 'tablist');
        modeTabsEl.setAttribute('aria-label', '事件屏视图切换');

        const modeDefs = [
          { mode: 'events', label: '事件' },
          { mode: 'ministry', label: '部委来件' }
        ];
        const modeBtns = new Map();
        for (const item of modeDefs) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'events-mode-btn';
          btn.setAttribute('role', 'tab');
          btn.dataset.eventsMode = item.mode;
          btn.textContent = item.label;
          btn.addEventListener('click', () => {
            eventsViewMode = item.mode;
            renderEventsChannel();
            if (item.mode === 'ministry') {
              syncMinistryInbox(state.vm);
              const focusable = ministryInboxHost.querySelector('button,input,select,textarea,[tabindex]:not([tabindex="-1"])');
              if (focusable && typeof focusable.focus === 'function') {
                focusable.focus({ preventScroll: true });
              }
            }
          });
          modeTabsEl.append(btn);
          modeBtns.set(item.mode, btn);
        }

        const toggleDirBtn = document.createElement('button');
        toggleDirBtn.type = 'button';
        toggleDirBtn.className = 'events-toggle-btn';
        toggleDirBtn.addEventListener('click', () => {
          eventsDirectoryCollapsed = !eventsDirectoryCollapsed;
          renderEventsChannel();
        });

        const backAtlasLink = document.createElement('a');
        backAtlasLink.className = 'events-back-link';
        backAtlasLink.textContent = '返回疆域图';

        actionsEl.append(modeTabsEl, toggleDirBtn, backAtlasLink);
        headEl.append(titleEl, actionsEl);

        const noticeEl = document.createElement('p');
        noticeEl.className = 'events-notice';
        noticeEl.setAttribute('role', 'status');
        noticeEl.hidden = true;

        const focusPanelEl = document.createElement('section');
        focusPanelEl.className = 'events-focus-panel';
        focusPanelEl.setAttribute('aria-label', '当前事件详情与办理');
        focusPanelEl.append(eventsBulletin.host);

        const locateBtn = document.createElement('button');
        locateBtn.type = 'button';
        locateBtn.className = 'events-locate-btn';
        locateBtn.textContent = '地图定位';
        locateBtn.hidden = true;
        locateBtn.addEventListener('click', () => {
          if (currentLocatableEvent) locateEventOnMap(currentLocatableEvent);
        });
        const bulletinActions = eventsBulletin.host.querySelector('.district-actions');
        (bulletinActions || focusPanelEl).append(locateBtn);
        eventsBulletin.host.addEventListener('click', (e) => {
          const link = e.target.closest('.district-draft-decree');
          if (!link || link.hidden) return;
          const eventId = link.dataset.eventId || state.selectedEventId;
          if (openEventDesk(eventId, link)) e.preventDefault();
        });

        const ministrySectionEl = document.createElement('section');
        ministrySectionEl.className = 'events-ministry-section';
        ministrySectionEl.setAttribute('aria-label', '部委来件');
        ministrySectionEl.append(ministryInboxHost);

        const dirHeadEl = document.createElement('div');
        dirHeadEl.className = 'events-directory-head';
        dirHeadEl.hidden = true;
        const dirTitleEl = document.createElement('h3');
        dirTitleEl.className = 'events-directory-title';
        dirHeadEl.append(dirTitleEl, toggleDirBtn);

        const dirWrapEl = document.createElement('div');
        dirWrapEl.className = 'events-directory-wrap';
        const listEl = document.createElement('ul');
        listEl.className = 'events-list';
        listEl.setAttribute('role', 'listbox');
        listEl.setAttribute('aria-label', '地区重大事件列表');
        const emptyEl = document.createElement('p');
        emptyEl.className = 'events-empty';
        emptyEl.hidden = true;
        dirWrapEl.append(listEl, emptyEl);

        eventsPage.replaceChildren(headEl, noticeEl, focusPanelEl, ministrySectionEl, dirHeadEl, dirWrapEl);
        eventsChrome = {
          headEl,
          titleEl,
          modeBtns,
          toggleDirBtn,
          backAtlasLink,
          noticeEl,
          focusPanelEl,
          locateBtn,
          ministrySectionEl,
          dirHeadEl,
          dirTitleEl,
          dirWrapEl,
          listEl,
          emptyEl
        };
        return eventsChrome;
      }

      function syncEventsDirectoryList(listEl, events, currentEv, vm) {
        const activePickId = document.activeElement?.closest?.('.events-item__pick')?.dataset?.eventId || null;
        const existingById = new Map();
        for (const child of Array.from(listEl.children)) {
          const id = child.dataset?.eventId;
          if (id) existingById.set(id, child);
          else child.remove();
        }

        events.forEach((ev, idx) => {
          const info = window.IncidentMarkers
            ? window.IncidentMarkers.getRouteInfo(ev, vm, idx)
            : { code: `E${idx + 1}`, routeCode: (ev.affected_regions || []).join('—'), tickPart: `第${ev.tick}日`, titleText: ev.title, palette: { fill: '#e3a244', text: '#1b1409' } };
          const active = Boolean(currentEv && currentEv.id === ev.id);
          const labelText = `${info.tickPart ? info.tickPart + ' · ' : ''}${info.titleText}${ev.resolved ? ' · 已解决' : ''}`;
          const routeCode = info.routeCode || '';
          const bg = info.palette?.fill || '';
          const fg = info.palette?.text || '';

          let li = existingById.get(ev.id);
          let pickBtn;
          let badge;
          let labelSpan;
          if (li) {
            existingById.delete(ev.id);
            pickBtn = li.querySelector('.events-item__pick');
            badge = li.querySelector('.events-item__route');
            labelSpan = li.querySelector('.events-item__label');
          } else {
            li = document.createElement('li');
            li.dataset.eventId = ev.id;
            pickBtn = document.createElement('button');
            pickBtn.type = 'button';
            pickBtn.className = 'events-item__pick';
            pickBtn.dataset.eventId = ev.id;
            badge = document.createElement('span');
            badge.className = 'events-item__route';
            labelSpan = document.createElement('span');
            labelSpan.className = 'events-item__label';
            pickBtn.append(badge, labelSpan);
            pickBtn.addEventListener('click', () => {
              state.selectedEventId = ev.id;
              pendingDeepLinkEvent = null;
              pendingDeepLinkSession = null;
              crossSessionEventBlocked = false;
              missingEventId = null;
              state.selectedRegionId = null;
              syncMapAddress();
              renderEventsChannel();
              renderMap();
            });
            li.append(pickBtn);
          }

          li.className = active ? 'events-item is-selected' : 'events-item';
          pickBtn.setAttribute('aria-selected', String(active));
          if (badge.textContent !== routeCode) badge.textContent = routeCode;
          if (badge.style.background !== bg) badge.style.background = bg;
          if (badge.style.color !== fg) badge.style.color = fg;
          if (labelSpan.textContent !== labelText) labelSpan.textContent = labelText;

          if (listEl.children[idx] !== li) {
            listEl.insertBefore(li, listEl.children[idx] || null);
          }
        });

        for (const staleLi of existingById.values()) {
          staleLi.remove();
        }

        if (activePickId) {
          const toFocus = listEl.querySelector(`.events-item__pick[data-event-id="${CSS.escape(activePickId)}"]`);
          if (toFocus && typeof toFocus.focus === 'function') {
            toFocus.focus({ preventScroll: true });
          }
        }
      }

      function renderEventsChannel() {
        if (!eventsPage) return;
        const vm = state.vm || {};
        const events = window.IncidentMarkers ? window.IncidentMarkers.extractEvents(vm) : [];

        if (vm.sessionId && pendingDeepLinkEvent) {
          if (!pendingDeepLinkSession || pendingDeepLinkSession === vm.sessionId) {
            crossSessionEventBlocked = false;
            const found = events.find(item => item.id === pendingDeepLinkEvent) || null;
            if (found) {
              state.selectedEventId = found.id;
              state.selectedRegionId = null;
              missingEventId = null;
            } else {
              state.selectedEventId = null;
              missingEventId = pendingDeepLinkEvent;
            }
          } else {
            crossSessionEventBlocked = true;
            state.selectedEventId = null;
            missingEventId = null;
          }
          pendingDeepLinkEvent = null;
          pendingDeepLinkSession = null;
        } else if (vm.sessionId && requestedSession && requestedSession !== vm.sessionId && !state.selectedEventId && requestedEvent) {
          crossSessionEventBlocked = true;
        }

        const matchedEv = state.selectedEventId ? (events.find(item => item.id === state.selectedEventId) || null) : null;
        if (state.selectedEventId && !matchedEv) {
          missingEventId = state.selectedEventId;
          state.selectedEventId = null;
        } else if (matchedEv) {
          missingEventId = null;
        }

        const allowDefaultLatest = !matchedEv && !missingEventId && !crossSessionEventBlocked && !pendingDeepLinkEvent;
        const currentEv = matchedEv || (allowDefaultLatest ? (events[0] || null) : null);
        if (currentEv) {
          state.selectedEventId = currentEv.id;
        }

        eventsBulletin.host.hidden = !currentEv;

        if (!vm.expired && !vm.sessionExpired) {
          const address = new URL(location.href);
          address.searchParams.set('channel', 'events');
          if (vm.sessionId) {
            address.searchParams.set('session', vm.sessionId);
          } else if (requestedSession) {
            address.searchParams.set('session', requestedSession);
          }
          if (currentEv && currentEv.id) {
            address.searchParams.set('event', currentEv.id);
          } else if (missingEventId) {
            address.searchParams.set('event', missingEventId);
          } else if (!pendingDeepLinkEvent) {
            address.searchParams.delete('event');
          }
          if (entryOrigin === 'atlas') address.searchParams.set('origin', 'atlas');
          if (address.href !== location.href) {
            history.replaceState(history.state, '', address);
          }
        }

        const chrome = ensureEventsPageChrome();
        if (!chrome) return;

        eventsBulletin.update(vm, state.selectedRegionId, state.topic, {
          eventId: currentEv ? currentEv.id : null,
          allEvents: true,
          origin: entryOrigin
        });
        syncMinistryInbox(vm);

        const canLocateCurrent = Boolean(currentEv && (
          window.IncidentMarkers && typeof window.IncidentMarkers.canLocate === 'function'
            ? window.IncidentMarkers.canLocate(currentEv)
            : Array.isArray(currentEv.affected_regions) && currentEv.affected_regions.some(r => Object.hasOwn(ANCHORS, r))
        ));
        currentLocatableEvent = canLocateCurrent ? currentEv : null;

        const eventsSignature = events.map(e => `${e.id}:${e.tick ?? ''}:${e.title || ''}:${e.resolved ? 'r' : ''}`).join('\u0001');
        const pendingReports = (vm.agencyReports || []).filter(report => report.status === 'pending').length;
        const nextChromeSignature = JSON.stringify([
          vm.sessionId || '',
          events.length,
          currentEv ? currentEv.id : '',
          currentEv ? (currentEv.tick ?? '') : '',
          currentEv ? (currentEv.title || '') : '',
          canLocateCurrent,
          Boolean(missingEventId),
          eventsDirectoryCollapsed,
          eventsViewMode,
          pendingReports,
          Boolean(vm.nationalBriefing?.available),
          eventsSignature
        ]);

        if (nextChromeSignature === lastEventsChromeSignature) {
          return;
        }
        lastEventsChromeSignature = nextChromeSignature;

        const prevScrollTop = eventsPage.scrollTop;
        const activeSelector = document.activeElement?.dataset?.eventId
          ? `[data-event-id="${CSS.escape(document.activeElement.dataset.eventId)}"]`
          : (document.activeElement?.classList?.contains('events-toggle-btn') ? '.events-toggle-btn' : null);

        chrome.titleEl.textContent = eventsViewMode === 'ministry'
          ? `机构呈报 · ${pendingReports} 件待办`
          : '地区重大事件';

        for (const [mode, btn] of chrome.modeBtns.entries()) {
          const selected = mode === eventsViewMode;
          btn.setAttribute('aria-selected', String(selected));
          btn.classList.toggle('is-active', selected);
        }

        chrome.toggleDirBtn.hidden = events.length === 0 || eventsViewMode === 'ministry';
        if (events.length > 0) {
          chrome.toggleDirBtn.setAttribute('aria-expanded', String(!eventsDirectoryCollapsed));
          chrome.toggleDirBtn.textContent = eventsDirectoryCollapsed ? `展开 (${events.length})` : '收起';
          chrome.dirTitleEl.textContent = `事件目录 · ${events.length} 条`;
        }

        chrome.backAtlasLink.href = atlasDestination(state.topic, state.selectedRegionId, currentEv ? currentEv.id : null);

        if (missingEventId) {
          chrome.noticeEl.textContent = '这份来报已不在本期';
          chrome.noticeEl.hidden = false;
        } else {
          chrome.noticeEl.textContent = '';
          chrome.noticeEl.hidden = true;
        }

        chrome.locateBtn.hidden = !canLocateCurrent;
        if (canLocateCurrent) {
          chrome.locateBtn.dataset.locateEventId = currentEv.id;
        } else {
          delete chrome.locateBtn.dataset.locateEventId;
        }

        const showEventsSection = eventsViewMode !== 'ministry';
        const showMinistrySection = eventsViewMode !== 'events';
        chrome.focusPanelEl.hidden = !showEventsSection || !currentEv;
        chrome.ministrySectionEl.hidden = !showMinistrySection;
        chrome.dirHeadEl.hidden = !showEventsSection || events.length === 0;
        if (!showEventsSection) chrome.dirWrapEl.hidden = true;

        if (showEventsSection) {
          if (events.length > 0) {
            chrome.emptyEl.hidden = true;
            chrome.dirWrapEl.hidden = eventsDirectoryCollapsed;
            if (!eventsDirectoryCollapsed) {
              syncEventsDirectoryList(chrome.listEl, events, currentEv, vm);
            }
          } else {
            chrome.dirWrapEl.hidden = false;
            chrome.listEl.replaceChildren();
            chrome.emptyEl.textContent = vm.nationalBriefing?.available ? '当前没有近期重大地区事件' : '正在接入地区来报';
            chrome.emptyEl.hidden = false;
          }
        }

        eventsPage.scrollTop = prevScrollTop;
        if (activeSelector) {
          const ctrl = eventsPage.querySelector(activeSelector);
          if (ctrl && typeof ctrl.focus === 'function') {
            ctrl.focus({ preventScroll: true });
          }
        }
      }

      function chooseRegion(id) {
        state.selectedEventId = null;
        pendingDeepLinkEvent = null;
        const url = new URL(location.href);
        url.searchParams.delete('event');
        history.replaceState(history.state, '', url);
        state.selectedRegionId = id;
        syncMapAddress();
        renderMap();
      }
      compactLegend.addEventListener('click',()=>{
        const open=compactLegend.getAttribute('aria-expanded')!=='true';
        compactLegend.setAttribute('aria-expanded',String(open));
      });
      compactLegend.parentElement.addEventListener('keydown',e=>{
        if(e.key==='Escape'&&compactLegend.getAttribute('aria-expanded')==='true'){
          e.preventDefault();e.stopPropagation();compactLegend.setAttribute('aria-expanded','false');compactLegend.focus({preventScroll:true});
        }
      });

      const mobStatus = document.getElementById("mob-status");
      const mobPause = document.getElementById("mob-pause");
      const mobSpeedCycle = document.getElementById("mob-speed-cycle");
      const mobDecree = document.getElementById("mob-decree");
      const mobDirectory = document.getElementById("mob-directory");

      // Convert [north, east] -> [east, 992 - north]
      function toSvgPoint(pair) {
        const north = Number(pair[0]);
        const east = Number(pair[1]);
        return [east, TERRAIN_H - north];
      }

      function polygonPointsAttr(coords) {
        if (!Array.isArray(coords) || coords.length === 0) return "";
        return coords
          .map((pt) => {
            const [x, y] = toSvgPoint(pt);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ");
      }

      function getDistrictList() {
        const vmRegions = Array.isArray(state.vm.regions) ? state.vm.regions : [];
        const keys = ["industrial", "agricultural", "admin_commercial"];
        return keys.map((id) => {
          const found = vmRegions.find((r) => r && r.id === id);
          return {
            id,
            name: (found && found.name) || ANCHORS[id].label,
            newsCount: window.DistrictFocus.newsFor(state.vm, id).length,
            population: found ? found.population : null,
            satisfaction: found ? found.satisfaction : null,
            inventory: found && found.inventory ? found.inventory : {}
          };
        });
      }

      const portraitMode=window.matchMedia('(max-width:600px) and (orientation:portrait)');
      const crt=document.getElementById('crt-screen'), originalCrtParent=crt.parentElement;
      const mobileMonitor=document.getElementById('mobile-monitor');
      function syncCamera(){
        const small=portraitMode.matches;
        const near=small && state.zoomed;
        dutyRoom.classList.toggle('is-mobile-near',near);
        document.body.classList.toggle('mobile-near',near);
        if(near && crt.parentElement!==mobileMonitor)mobileMonitor.append(crt);
        if(!near && crt.parentElement!==originalCrtParent)originalCrtParent.append(crt);
        mobileMonitor.hidden=!near;
        window.StudioInstruments.sync(state.zoomed,near);
        crt.dataset.viewMode=state.zoomed?'near':'far';
      }
      portraitMode.addEventListener('change',syncCamera);

      function setZoom(nextZoomed) {
        state.zoomed = Boolean(nextZoomed);
        syncCamera();
        dutyRoom.classList.toggle("is-zoomed", state.zoomed);
      }

      function setChannel(nextChannel) {
        const valid = ["map", "finance", "regions", "events", "decree"];
        if(nextChannel === 'institutions') { if(state.channel==='decree')returnFromDesk();window.GameUI.open('org'); return; }
        if (!valid.includes(nextChannel)) return;
        if(state.channel==='decree' && nextChannel!=='decree') leaveDesk();
        state.channel = nextChannel; dutyRoom.dataset.channel=nextChannel;
        if (nextChannel === 'regions') document.getElementById('view-regions').append(focusHost);
        else mapFocusParent.insertBefore(focusHost, document.getElementById('map-legend'));
        syncMapAddress();

        document.querySelectorAll(".crt-tab").forEach((tab) => {
          const active = tab.getAttribute("data-channel") === nextChannel;
          tab.setAttribute("aria-selected", String(active));
        });

        document.getElementById("view-map").hidden = nextChannel !== "map";
        document.getElementById("view-finance").hidden = nextChannel !== "finance";
        document.getElementById("view-regions").hidden = nextChannel !== "regions";
        document.getElementById("view-events").hidden = nextChannel !== "events";
        document.getElementById("view-decree").hidden = nextChannel !== "decree";

        notifyStudioCharts();
        if (nextChannel === "events") {
          renderEventsChannel();
        } else {
          renderMap();
        }
      }

      function setTopic(nextTopic) {
        const valid = ["terrain", "population", "satisfaction", "production"];
        if (!valid.includes(nextTopic)) return;
        state.topic = nextTopic;
        if (state.selectedRegionId) syncMapAddress();
        document.querySelectorAll(".topic-chip").forEach((chip) => {
          chip.setAttribute("aria-pressed", String(chip.getAttribute("data-topic") === nextTopic));
        });
        renderMap();
      }

      function notifyStudioCharts() {
        const chartChannel = state.channel === "map" ? "map" : state.channel;
        if (window.StudioCharts && typeof window.StudioCharts.update === "function") {
          window.StudioCharts.update(chartChannel, state.vm);
        }
      }

      function satisfactionColor(val) {
        if (val === null || val === undefined || Number.isNaN(Number(val))) {
          return "rgba(110, 125, 120, 0.45)";
        }
        const n = Math.max(0, Math.min(100, Number(val)));
        if (n >= 75) return "rgba(111, 168, 156, 0.65)";
        if (n >= 55) return "rgba(194, 139, 70, 0.65)";
        return "rgba(168, 86, 75, 0.68)";
      }

      function productionColor(val, maxVal) {
        if (val === null || val === undefined || Number.isNaN(Number(val))) {
          return "rgba(110, 125, 120, 0.35)";
        }
        const n = Number(val);
        if (n === 0) return "rgba(70, 95, 115, 0.55)";
        if (!maxVal || maxVal <= 0) return "rgba(242, 184, 102, 0.5)";
        const ratio = Math.max(0.2, Math.min(1, n / maxVal));
        return `rgba(242, 184, 102, ${(0.25 + ratio * 0.55).toFixed(2)})`;
      }

      function renderMap() {
        const vm = state.vm || {};
        const districts = getDistrictList();
        const atlasObj = window.AtlasDistricts || {};
        if (state.channel === 'regions') {
          monitorFocus.update(vm, state.selectedRegionId, state.topic);
          return;
        }
        if (state.channel === 'events') {
          renderEventsChannel();
          return;
        }
        if(state.channel!=='map')return;
        if (state.selectedEventId && state.selectedRegionId) {
          state.selectedRegionId = null;
        }
        const loading = !vm.ready;
        const selected = state.selectedRegionId;
        monitorFocus.update(vm, selected, state.topic);
        document.getElementById('view-map').classList.toggle('has-district-focus', !!selected && !loading);
        document.getElementById('national-atlas').href = atlasDestination(state.topic, selected, state.selectedEventId);
        const eventsSnapshot = window.IncidentMarkers ? window.IncidentMarkers.extractEvents(vm).map(e => [e.id, e.tick, e.title]) : [];
        const signature=JSON.stringify([vm.sessionId,state.topic,selected,state.selectedEventId,state.zoomed,loading,districts,eventsSnapshot]);
        if(state.mapSignature===signature)return;
        state.mapSignature=signature;
        polygonsLayer.ownerSVGElement.dataset.layer=state.topic;
        const activeDistrict=document.activeElement?.getAttribute('data-testid');
        const maxPopulation=Math.max(0,...districts.map(r=>Number.isFinite(r.population)?r.population:0));

        polygonsLayer.innerHTML = "";
        overlayLayer.innerHTML = "";

        const prodNums = districts
          .map((d) => (d.inventory && d.inventory.production_goods !== null && d.inventory.production_goods !== undefined ? Number(d.inventory.production_goods) : null))
          .filter((v) => v !== null && !Number.isNaN(v));
        const maxProd = prodNums.length ? Math.max(...prodNums) : 0;

        districts.forEach((d) => {
          const polyCoords = Array.isArray(atlasObj[d.id]) && atlasObj[d.id].length >= 3
            ? atlasObj[d.id]
            : [];

          let fill = "rgba(120, 185, 160, 0.14)";
          let stroke = "rgba(200, 247, 220, 0.55)";
          let strokeWidth = 4;

          if (state.topic === "satisfaction") {
            fill = satisfactionColor(d.satisfaction);
            stroke = "#e6fff0";
            strokeWidth = 5;
          } else if (state.topic === "production") {
            const pv = d.inventory ? d.inventory.production_goods : null;
            fill = productionColor(pv, maxProd);
            if(Number.isFinite(pv) && pv>0 && maxProd>0){
              const template=document.getElementById('hatch-stock'), id='stock-'+d.id;
              let pattern=document.getElementById(id);
              if(!pattern){pattern=template.cloneNode(true);pattern.id=id;template.parentNode.append(pattern);}
              const pitch=Math.round(30-18*pv/maxProd);
              pattern.setAttribute('width',pitch);pattern.setAttribute('height',pitch);
              pattern.firstElementChild.setAttribute('y2',pitch);
              fill=`url(#${id})`;
            }
            stroke = "#ffd28a";
            strokeWidth = 5;
          }

          const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
          poly.setAttribute("points", polygonPointsAttr(polyCoords));
          poly.setAttribute("fill", fill);
          poly.setAttribute("stroke", stroke);
          poly.setAttribute("stroke-width", String(strokeWidth));
          poly.setAttribute("class", "district-hit");
          poly.setAttribute("data-testid", `district-${d.id}`);
          poly.setAttribute("tabindex", "0");
          poly.setAttribute("role", "button");
          poly.dataset.newsCount = String(d.newsCount);
          poly.setAttribute("aria-label", `定位${d.name}`);
          poly.setAttribute("aria-pressed", String(selected === d.id));

          const openRegion = () => {
            setZoom(true);
            chooseRegion(state.selectedRegionId === d.id ? null : d.id);
          };
          poly.addEventListener("click", openRegion);
          poly.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openRegion();
            }
          });
          polygonsLayer.appendChild(poly);

          // Anchor pin & topic-specific graphic encoding at exact anchor percentages
          const anchor = ANCHORS[d.id];
          const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
          g.setAttribute("pointer-events", "visiblePainted");
          g.style.cursor='pointer';
          g.addEventListener('click',openRegion);
          g.setAttribute("transform", `translate(${anchor.x}, ${anchor.y})`);

          if (state.topic === "population") {
            const pop = typeof d.population === "number" ? d.population : 0;
            const radius = !loading && Number.isFinite(d.population) && maxPopulation>0 ? 64*Math.sqrt(Math.max(0,pop)/maxPopulation) : 0;
            const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
            circle.setAttribute("r", String(radius.toFixed(1)));
            circle.setAttribute("fill", "rgba(76, 130, 140, 0.48)");
            circle.setAttribute("stroke", "#d0e2e1");
            circle.setAttribute("stroke-width", "5");
            g.appendChild(circle);
          } else {
            const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
            dot.setAttribute("r", "12");
            dot.setAttribute("fill", "#0b1714");
            dot.setAttribute("stroke", "#c8f7dc");
            dot.setAttribute("stroke-width", "4");
            g.appendChild(dot);
          }

          const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
          label.setAttribute("y", "-20");
          label.setAttribute("text-anchor", "middle");
          label.setAttribute("fill", "#f2fff8");
          label.setAttribute("font-size", "34");
          label.setAttribute("font-weight", "700");
          label.setAttribute("paint-order", "stroke");
          label.setAttribute("stroke", "#08120f");
          label.setAttribute("stroke-width", "8");

          let valBadge = "";
          if (loading) {
            valBadge = "加载中";
          } else if (state.topic === "population") {
            valBadge = typeof d.population === "number" ? `${d.population.toLocaleString("zh-CN")}人` : "缺测";
          } else if (state.topic === "satisfaction") {
            valBadge = typeof d.satisfaction === "number" ? `${d.satisfaction}分` : "缺测";
          } else if (state.topic === "production") {
            const pv = d.inventory ? d.inventory.production_goods : null;
            valBadge = pv === null || pv === undefined ? "缺测" : `${pv}`;
          }

          label.textContent = [d.name, valBadge].filter(Boolean).join(' · ');
          g.appendChild(label);
          overlayLayer.appendChild(g);
        });

        polygonsLayer.querySelectorAll('[data-testid^="district-"]').forEach((el) => {
          const regId = el.getAttribute('data-testid').replace(/^district-/, '');
          const isSelectedRegion = Boolean(selected && regId === selected);
          el.classList.toggle('is-selected-region', isSelectedRegion);
          if (isSelectedRegion) {
            el.setAttribute('data-selected-region', 'true');
          } else {
            el.removeAttribute('data-selected-region');
          }
        });

        if (window.IncidentMarkers && typeof window.IncidentMarkers.renderStudioMarkers === 'function') {
          window.IncidentMarkers.renderStudioMarkers({
            svg: polygonsLayer.ownerSVGElement,
            layer: eventMarkersLayer,
            vm,
            selectedEventId: state.selectedEventId,
            isFar: !state.zoomed && crt.dataset.viewMode === 'far',
            onSelectEvent: (ev) => {
              // When clicking event marker, go to events channel with this event selected
              state.selectedEventId = ev.id;
              pendingDeepLinkEvent = null;
              pendingDeepLinkSession = null;
              crossSessionEventBlocked = false;
              missingEventId = null;
              state.selectedRegionId = null;
              setZoom(true);
              setChannel('events');
              syncMapAddress();
              renderEventsChannel();
              requestAnimationFrame(() => focusSelectedEventDetail(state.selectedEventId));
            }
          });
        }
        if(activeDistrict?.startsWith('district-'))polygonsLayer.querySelector(`[data-testid="${activeDistrict}"]`)?.focus({preventScroll:true});
        // Update legend scale, units, missing vs 0 separation, and purpose
        const mapLegendEl = document.getElementById('map-legend');
        const isTerrain = state.topic === "terrain";
        if (mapLegendEl) mapLegendEl.hidden = isTerrain;
        if (compactLegend) compactLegend.hidden = isTerrain;
        if (isTerrain) {
          legendTitle.textContent = "";
          legendBar.style.background = "";
          legendMin.textContent = "";
          legendUnit.textContent = "";
          legendMax.textContent = "";
          legendNote.textContent = "";
        } else if (state.topic === "population") {
          legendTitle.textContent = "人口 · 圆面积";
          legendBar.style.background = "linear-gradient(90deg, rgba(116,214,255,0.25), rgba(116,214,255,0.85))";
          legendMin.textContent = "0人";
          legendUnit.textContent = "";
          legendMax.textContent = maxPopulation + "人";
          legendNote.textContent = loading ? "加载中" : "圆面积与人口成正比";
        } else if (state.topic === "satisfaction") {
          legendTitle.textContent = "满意度分区（满分100）";
          legendBar.style.background = "linear-gradient(90deg, var(--px-crimson), var(--px-amber), var(--px-phosphor))";
          legendMin.textContent = "0分";
          legendUnit.textContent = "至";
          legendMax.textContent = "100分";
          legendNote.textContent = loading ? "加载中" : "低于55／55至74／75以上";
        } else if (state.topic === "production") {
          legendTitle.textContent = "生产资料库存";
          legendBar.style.background = "linear-gradient(90deg, rgba(70,95,115,0.6), rgba(242,184,102,0.85))";
          legendMin.textContent = "0";
          legendUnit.textContent = "单位";
          legendMax.textContent = prodNums.length ? `${maxProd}` : "缺测";
          legendNote.textContent = loading ? "加载中" : "库存越多，纹线越密";
        }
      }

      function syncSliderUI(speed) {
        const clamped = Math.max(1, Math.min(5, Number(speed) || 1));
        speedSlider.setAttribute("aria-valuenow", String(clamped));
        // Position puck across 5 notches (0%, 25%, 50%, 75%, 100% inside padded track)
        const pct = ((clamped - 1) / 4) * 100;
        sliderPuck.style.left = `calc(8px + (100% - 16px) * ${pct / 100})`;
        mobSpeedCycle.textContent = `倍速 ${clamped}x`;
      }

      function applySpeed(nextSpeed) {
        const clamped = Math.max(1, Math.min(5, Number(nextSpeed) || 1));
        syncSliderUI(clamped);
        if (window.GameUI && typeof window.GameUI.setSpeed === "function") {
          window.GameUI.setSpeed(clamped);
        }
      }

      function applyVm(nextVm) {
        if (!nextVm || typeof nextVm !== "object") return;
        const prevSession = state.vm && state.vm.sessionId;
        state.vm = Object.assign({}, state.vm, nextVm);
        if (state.vm.sessionId) {
          if (prevSession && prevSession !== state.vm.sessionId) {
            state.selectedEventId = null;
            pendingDeepLinkEvent = null;
            pendingDeepLinkSession = null;
            crossSessionEventBlocked = false;
            consumedDeepLinkSession = true;
          }
          if (!consumedDeepLinkSession) {
            consumedDeepLinkSession = true;
            if (pendingDeepLinkEvent) {
              if (!pendingDeepLinkSession || pendingDeepLinkSession === state.vm.sessionId) {
                const events = window.IncidentMarkers && typeof window.IncidentMarkers.extractEvents === 'function'
                  ? window.IncidentMarkers.extractEvents(state.vm)
                  : [];
                const found = events.some(item => item.id === pendingDeepLinkEvent);
                if (found) {
                  state.selectedEventId = pendingDeepLinkEvent;
                  state.selectedRegionId = null;
                  crossSessionEventBlocked = false;
                } else {
                  state.selectedEventId = null;
                  crossSessionEventBlocked = true;
                }
              } else {
                state.selectedEventId = null;
                crossSessionEventBlocked = true;
              }
              pendingDeepLinkEvent = null;
              pendingDeepLinkSession = null;
            }
          }
        }

        window.StudioInstruments.setDate(state.vm.ready ? state.vm.dateLabel : '');
        syncDispatchCabinet(nextVm);

        const paused = Boolean(state.vm.paused);
        pauseLever.setAttribute("aria-pressed", String(paused));
        pauseLever.setAttribute("aria-label", paused ? "已暂停，点击运行" : "运行中，点击暂停");

        if(!state.draggingSlider)syncSliderUI(state.vm.speed || 1);

        const stateLabel = `${state.vm.speed}×`;
        const extra = state.vm.statusText ? ` · ${state.vm.statusText}` : "";
        statusTag.textContent = state.vm.ready ? `${stateLabel}${extra}` : state.vm.statusText;
        mobStatus.textContent = statusTag.textContent;

        notifyStudioCharts();
        syncMinistryInbox(state.vm);
        renderMap();
      }

      let entryEventDeskHandled = false;
      function openEventDeskFromEntry(){
        if (entryEventDeskHandled || entryQuery.get('desk') !== 'event' || !state.vm.ready) return;
        const eventId = entryQuery.get('event');
        if (!eventId) return;
        const events = window.IncidentMarkers?.extractEvents ? window.IncidentMarkers.extractEvents(state.vm) : [];
        if (!events.some(ev => ev.id === eventId)) return;
        state.selectedEventId = eventId;
        entryEventDeskHandled = openEventDesk(eventId, null);
      }
      function enterReportDesk(){
        reportDesk.update(state.vm, id => id ? openDesk(null, id) : window.GameDecrees?.compose() && openDesk(null));
        openEventDeskFromEntry();
      }
      window.addEventListener('decree-editor-ready',enterReportDesk);
      window.addEventListener('decree-editor-ready',openEventDeskFromEntry);
      const deskState={anchor:null,trigger:null,returnChannel:(entryQuery.get('desk')==='event' && entryQuery.get('channel')==='events') ? 'events' : null};
      function getDock(){return document.getElementById('decreeDock');}
  function ensureAnchor(dock) {
    if (!dock) return null;
    if (deskState.anchor && deskState.anchor.isConnected) {
      return deskState.anchor;
    }
    const existing = dock.parentNode?.querySelector?.('[data-decree-anchor="1"]');
    if (existing) {
      deskState.anchor = existing;
      return existing;
    }
    const anchor = document.createElement("span");
    anchor.setAttribute("data-decree-anchor", "1");
    anchor.hidden = true;
    anchor.style.display = "none";
    dock.parentNode?.insertBefore(anchor, dock);
    deskState.anchor = anchor;
    return anchor;
  }

  function restoreDockToAnchor() {
    const dock = getDock();
    if (!dock) return;
    const anchor = deskState.anchor;
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(dock, anchor);
    }
  }


      function leaveDesk(){
        const dock=getDock();
        if(!dock || dock.parentElement?.id!=='decree-screen-slot')return;
        reportDesk.abandon();
        restoreDockToAnchor(); dock.hidden=true;
      }
      function openDesk(trigger,id){
        const dock=getDock();
        if(!dock || !window.GameDecrees || !state.vm.ready)return false;
        ensureAnchor(dock);deskState.trigger=trigger;
        deskState.returnChannel=(state.channel==='events' || entryQuery.get('desk')==='event') ? 'events' : null;
        document.getElementById('decree-screen-slot').appendChild(dock);
        dock.hidden=false;setZoom(true);setChannel('decree');window.GameDecrees.select(id);
        document.getElementById('decree-back').focus({preventScroll:true});
        return true;
      }
      window.StudioDecree={open:openDesk};
      function returnFromDesk(){
        if(reportDesk.back())return;
        const backToEvents = deskState.returnChannel === 'events';
        deskState.returnChannel = null;
        if (entryQuery.get('desk') === 'event') {
          entryEventDeskHandled = true;
          const address = new URL(location.href);
          if (address.searchParams.has('desk')) {
            address.searchParams.delete('desk');
            history.replaceState(history.state, '', address);
          }
        }
        if (backToEvents) {
          setChannel('events');
          renderEventsChannel();
          const source = deskState.trigger;
          const reachable = source?.isConnected && source.getClientRects().length && !source.closest('dialog:not([open])');
          if (reachable && typeof source.focus === 'function') {
            source.focus({ preventScroll: true });
          }
          return;
        }
        setChannel('map');setZoom(false);
        const source=deskState.trigger;
        const reachable=source?.isConnected && source.getClientRects().length && !source.closest('dialog:not([open])');
        const target=reachable ? source : portraitMode.matches ? mobDecree : btnDecree;
        target.focus({preventScroll:true});
      }
      const sharedObserver=new MutationObserver(()=>{
        const dialogue=document.querySelector('dialog.game-details[open]');
        if(state.channel!=='decree'||!dialogue)return;
        const showDock=!getDock()?.hidden;
        setChannel('map');setZoom(false);
        if(showDock && dialogue.querySelector('.gd-content')?.hidden)getDock().hidden=false;
      });
      sharedObserver.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
      document.getElementById('decree-back').addEventListener('click',returnFromDesk);
      document.getElementById('view-regions').addEventListener('click',e=>{
        const row=e.target.closest('[data-region]');
        if(row) {
          setZoom(true);
          chooseRegion(row.dataset.region === state.selectedRegionId ? null : row.dataset.region);
        }
      });
      document.getElementById('view-finance').addEventListener('click',e=>{
        if(e.target.closest('[data-go="reports"]'))window.GameUI.open('reports');
      });

      // Physical button & lever bindings
      btnDecree.addEventListener("click", () => openDesk(btnDecree));

      btnDirectory.addEventListener("click", (e) => {
        if (window.StudioDirectory && typeof window.StudioDirectory.open === "function") {
          window.StudioDirectory.open(e.currentTarget);
        }
      });

      pauseLever.addEventListener("click", () => {
        if (window.GameUI && typeof window.GameUI.togglePause === "function") {
          window.GameUI.togglePause();
        }
      });

      window.StudioInstruments.mount(() => {
        if(state.channel === "decree" && state.zoomed) returnFromDesk(); else setZoom(!state.zoomed);
      });

      // 5-notch slider interactions: click notches, drag across track, arrow keys
      speedSlider.querySelectorAll(".slider-notch").forEach((notch) => {
        notch.addEventListener("click", (e) => {
          e.stopPropagation();
          const sp = Number(notch.getAttribute("data-speed"));
          applySpeed(sp);
        });
      });

      function speedFromClientX(clientX) {
        const rect = speedSlider.getBoundingClientRect();
        if (!rect.width) return 1;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        return Math.round(ratio * 4) + 1;
      }

      speedSlider.addEventListener("pointerdown", (e) => {
        if(e.button!==0 || !state.vm.ready)return;
        e.preventDefault();
        state.draggingSlider = true;
        speedSlider.focus({preventScroll:true});
        speedSlider.setPointerCapture(e.pointerId);
        syncSliderUI(speedFromClientX(e.clientX));
      });

      speedSlider.addEventListener("pointermove", (e) => {
        if (!state.draggingSlider) return;
        syncSliderUI(speedFromClientX(e.clientX));
      });

      speedSlider.addEventListener("pointerup", (e) => {
        if (!state.draggingSlider) return;
        state.draggingSlider = false;
        applySpeed(speedFromClientX(e.clientX));
        if (speedSlider.hasPointerCapture(e.pointerId)) {
          speedSlider.releasePointerCapture(e.pointerId);
        }
      });
      speedSlider.addEventListener('pointercancel',()=>{
        state.draggingSlider=false;syncSliderUI(state.vm.speed);
      });

      speedSlider.addEventListener("keydown", (e) => {
        const cur = Number(speedSlider.getAttribute("aria-valuenow")) || 1;
        if (e.key === "ArrowRight" || e.key === "ArrowUp") {
          e.preventDefault();
          applySpeed(Math.min(5, cur + 1));
        } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
          e.preventDefault();
          applySpeed(Math.max(1, cur - 1));
        }
      });

      // Channel tabs & map topic chips
      document.querySelectorAll(".crt-tab").forEach((tab) => {
        tab.addEventListener("click", () => {
          const next=tab.getAttribute('data-channel');
          if(next!=='institutions')setZoom(true);
          setChannel(next);
        });
      });

      document.querySelectorAll(".topic-chip").forEach((chip) => {
        chip.addEventListener("click", () => {
          setTopic(chip.getAttribute("data-topic"));
        });
      });

      // Mobile duty strip controls
      mobPause.addEventListener("click", () => {
        if (window.GameUI && typeof window.GameUI.togglePause === "function") {
          window.GameUI.togglePause();
        }
      });

      mobSpeedCycle.addEventListener("click", () => {
        const cur = Number(state.vm.speed) || 1;
        const next = cur >= 5 ? 1 : cur + 1;
        applySpeed(next);
      });

      mobDecree.addEventListener("click", () => openDesk(mobDecree));

      mobDirectory.addEventListener("click", (e) => {
        if (window.StudioDirectory && typeof window.StudioDirectory.open === "function") {
          window.StudioDirectory.open(e.currentTarget);
        }
      });

      // Escape: close open sub-layers/panels first, then exit close-up to far view
      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          if(e.defaultPrevented || document.querySelector('dialog[open]') || e.target.closest('input,textarea,select,[contenteditable]'))return;
          if(state.channel==='decree'){returnFromDesk();return;}
          if (state.channel === 'map' && state.selectedRegionId) {
            const id = state.selectedRegionId;
            chooseRegion(null);
            polygonsLayer.querySelector('[data-testid="district-'+id+'"]')?.focus({preventScroll:true});
            return;
          }
          if (state.zoomed) {
            setZoom(false);
          }
        }
      });

      // Connect to shared GameUI contract without duplicating Space or +/- shortcuts
      const initialTopic=entryQuery.get('topic');
      const fromAtlas=['terrain','population','satisfaction','production'].includes(initialTopic);
      setZoom(portraitMode.matches || fromAtlas);
      if(fromAtlas)setTopic(initialTopic);
      if (requestedChannel === 'regions') setChannel('regions');
      else if (requestedChannel === 'events') setChannel('events');
      window.GameUI.subscribe(applyVm);
      window.GameUI.subscribe(enterReportDesk);
    })();
