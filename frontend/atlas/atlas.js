(function () {
  "use strict";

  const MAP_WIDTH = 1586;
  const MAP_HEIGHT = 992;
  const MAP_BOUNDS = [
    [0, 0],
    [MAP_HEIGHT, MAP_WIDTH]
  ];

  // Normalized feature anchors: [x, y] -> Leaflet CRS.Simple [992 * (1 - y), 1586 * x]
  const REGION_ANCHORS = {
    industrial: { id: "industrial", fallbackName: "北部工业区", x: 0.49, y: 0.34 },
    agricultural: { id: "agricultural", fallbackName: "西南农业区", x: 0.27, y: 0.62 },
    admin_commercial: { id: "admin_commercial", fallbackName: "东南行政商业区", x: 0.69, y: 0.63 }
  };

  const REGION_IDS = ["industrial", "agricultural", "admin_commercial"];
  const PRIMARY_METRIC_KEYS = ["treasury_available", "industrial_output", "employment_rate"];

  const state = {
    vm: null,
    selectedRegionId: null,
    selectedEventId: null,
    menuOpen: false,
    map: null,
    topics: null,
    districtFocus: null,
    eventLayer: null,
    overlay: null,
    unsubscribe: null
  };

  const dom = {};
  let pendingAtlasEvent = null;
  let pendingAtlasSession = null;

  function toLatLng(spec) {
    return [MAP_HEIGHT * (1 - spec.y), MAP_WIDTH * spec.x];
  }

  function cacheDom() {
    dom.app = document.getElementById("atlasApp");
    dom.mapEl = document.getElementById("atlasMap");
    dom.dateEl = document.getElementById("atlasDate");
    dom.pauseBtn = document.getElementById("atlasPauseBtn");
    dom.pauseLabel = document.getElementById("atlasPauseLabel");
    dom.stateFlag = document.getElementById("atlasStateFlag");
    dom.stateText = document.getElementById("atlasStateText");
    dom.metricsList = document.getElementById("atlasMetricsList");
    dom.pendingBadge = document.getElementById("atlasPendingBadge");
    dom.decreeBtn = document.getElementById("atlasDecreeBtn");
    dom.resetViewBtn = document.getElementById("atlasResetViewBtn");
    dom.archiveBtn = document.getElementById("atlasArchiveBtn");
    dom.archiveMenu = document.getElementById("atlasArchiveMenu");

    dom.speedBtns = Array.from(document.querySelectorAll(".atlas-speed-btn[data-speed]"));
    dom.regionMarkers = Array.from(document.querySelectorAll(".atlas-marker[data-region-id]"));
    dom.menuActions = Array.from(document.querySelectorAll("#atlasArchiveMenu .atlas-menu-action[data-ui-open]"));
  }

  function positionMarkersAboveFeatures() {
    if (!state.map) {
      return;
    }
    const liftPx = window.innerWidth <= 520 ? 16 : 22;
    dom.regionMarkers.forEach((btn) => {
      const id = btn.getAttribute("data-region-id");
      const spec = REGION_ANCHORS[id];
      if (!spec) {
        return;
      }
      const pt = state.map.latLngToContainerPoint(toLatLng(spec));
      const x = Math.round(pt.x);
      const y = Math.round(pt.y - liftPx);
      btn.style.setProperty("--mx", `${x}px`);
      btn.style.setProperty("--my", `${y}px`);
      btn.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -100%)`;
    });
  }

  function computeMinZoom() {
    if (!state.map || !dom.mapEl) {
      return -2;
    }
    const rect = dom.mapEl.getBoundingClientRect();
    const vw = Math.max(240, rect.width || window.innerWidth || 390);
    const vh = Math.max(200, rect.height || window.innerHeight || 844);
    // In portrait the land, including all three seats, must fit across the
    // screen. Leave a water margin outside the 86% occupied by the coast.
    const coverScale = vw <= 560
      ? (vw - 12) / (MAP_WIDTH * 0.86)
      : Math.max(vw / MAP_WIDTH, vh / MAP_HEIGHT);
    // The CRS is expressed in native image pixels at zoom 0, including
    // before Leaflet has assigned its first map zoom.
    return state.map.getScaleZoom(coverScale, 0);
  }

  function resetMapView() {
    if (!state.map) {
      return;
    }
    state.map.invalidateSize({ pan: false });
    const minZoom = computeMinZoom();
    state.map.setMinZoom(minZoom);
    state.map.setMaxBounds(MAP_BOUNDS);

    state.map.setView([MAP_HEIGHT / 2, MAP_WIDTH / 2], minZoom, {animate:false});
    positionMarkersAboveFeatures();
  }

  function initLeafletMap() {
    if (!dom.mapEl || typeof window.L === "undefined") {
      return;
    }
    const map = window.L.map(dom.mapEl, {
      crs: window.L.CRS.Simple,
      zoomControl: false,
      attributionControl: false,
      maxBoundsViscosity: 1.0,
      inertia: true,
      bounceAtLimits: false,
      zoomSnap: 0.1,
      zoomDelta: 0.25
    });

    const overlay = window.L.imageOverlay("/atlas/terrain.webp", MAP_BOUNDS, {
      interactive: false
    });
    overlay.addTo(map);
    const districts = new Map();
    for (const [id, ring] of Object.entries(window.AtlasDistricts)) {
      const district = window.L.polygon(ring, {
        weight: 2, color: "#554b36", opacity: 0,
        fillColor: "#f2e9c9", fillOpacity: 0, bubblingMouseEvents: false
      }).addTo(map);
      districts.set(id, district);
      district.on("mouseover", () => district.setStyle(state.topics.style(id, true)));
      district.on("mouseout", () => district.setStyle(state.topics.style(id, false)));
      district.on("click", () => {
        const marker = dom.regionMarkers.find(button => button.dataset.regionId === id);
        if (marker && !marker.disabled) {
          marker.focus({preventScroll: true});
          marker.click();
        }
      });
    }

    map.setMaxZoom(2.5);
    map.setMaxBounds(MAP_BOUNDS);

    map.on("move zoom viewreset resize", positionMarkersAboveFeatures);
    map.on("movestart", () => setArchiveMenuOpen(false));

    state.map = map;
    state.overlay = overlay;
    resetMapView();
    state.topics = window.AtlasTopics.create({
      map,
      districts,
      anchors: Object.fromEntries(Object.entries(REGION_ANCHORS).map(([id, spec]) => [id, toLatLng(spec)])),
      host: document.getElementById("atlasTopics"),
      returnLink: document.getElementById("atlasReturn"),
      onChange: () => renderRegions(state.vm)
    });
    const queryParams = new URLSearchParams(location.search);
    const requestedRegion = queryParams.get('region');
    const requestedEvent = queryParams.get('event') || null;
    const requestedSession = queryParams.get('session') || null;
    pendingAtlasEvent = requestedEvent;
    pendingAtlasSession = requestedSession;
    state.selectedRegionId = REGION_IDS.includes(requestedRegion) ? requestedRegion : null;
    state.selectedEventId = null;
    state.districtFocus = window.DistrictFocus.atlas({
      host: document.getElementById('atlas-focus-host'),
      onOffice: id => openSecondary('region', id),
      onEvents: (id, topic) => navigateToStudioEvent({ eventId: state.selectedEventId, region: id, topic }),
      onClear: clearRegion
    });
    if (window.IncidentMarkers && typeof window.IncidentMarkers.mountAtlasMarkers === 'function') {
      state.eventLayer = window.IncidentMarkers.mountAtlasMarkers({
        map,
        onNavigateEvent: ({ eventId, region, topic, sessionId }) => {
          const activeTopic = state.topics?.current?.() || state.topics?.activeTopic || topic || new URLSearchParams(location.search).get('topic') || 'terrain';
          navigateToStudioEvent({ eventId, region, topic: activeTopic, sessionId });
        }
      });
    }
  }

  function navigateToStudioEvent({ eventId, region, topic, sessionId }) {
    const params = new URLSearchParams({ channel: 'events', origin: 'atlas' });
    if (eventId) params.set('event', eventId);
    if (region) params.set('region', region);
    const resolvedTopic = state.topics?.current?.() || state.topics?.activeTopic || topic || new URLSearchParams(location.search).get('topic') || 'terrain';
    params.set('topic', resolvedTopic);
    const effectiveSession = sessionId || (state.vm && state.vm.sessionId) || '';
    if (effectiveSession) params.set('session', effectiveSession);
    location.assign('/studio/?' + params);
  }

  function setSelectedRegion(id) {
    state.selectedRegionId = id;
    const address = new URL(location.href);
    if (id) address.searchParams.set('region', id);
    else address.searchParams.delete('region');
    history.replaceState(history.state, '', address);
    renderRegions(state.vm);
  }

  function clearRegion() {
    const previous = state.selectedRegionId;
    setSelectedRegion(null);
    dom.regionMarkers.find(button => button.dataset.regionId === previous)?.focus({preventScroll:true});
  }

  function openSecondary(kind, id) {
    if (!window.GameUI || typeof window.GameUI.open !== "function") {
      return;
    }
    if (id !== undefined) {
      window.GameUI.open(kind, id);
    } else {
      window.GameUI.open(kind);
    }
  }

  function setArchiveMenuOpen(open, restoreFocus) {
    const next = Boolean(open);
    state.menuOpen = next;
    if (dom.archiveMenu) {
      dom.archiveMenu.hidden = !next;
    }
    if (dom.archiveBtn) {
      dom.archiveBtn.setAttribute("aria-expanded", String(next));
      if (!next && restoreFocus && document.activeElement && dom.archiveMenu && dom.archiveMenu.contains(document.activeElement)) {
        dom.archiveBtn.focus();
      }
    }
  }

  function renderRegions(vm) {
    const address = new URL(location.href);
    if (pendingAtlasEvent && vm && vm.sessionId) {
      const sessionMatches = !pendingAtlasSession || pendingAtlasSession === vm.sessionId;
      if (sessionMatches) {
        const sessionEvents = window.IncidentMarkers && typeof window.IncidentMarkers.extractEvents === 'function'
          ? window.IncidentMarkers.extractEvents(vm || {})
          : [];
        const matchedEv = sessionEvents.find(ev => ev.id === pendingAtlasEvent) || null;
        state.selectedEventId = matchedEv ? matchedEv.id : null;
      } else {
        state.selectedEventId = null;
      }
      pendingAtlasEvent = null;
      pendingAtlasSession = null;
    }
    if (state.selectedEventId && window.IncidentMarkers && typeof window.IncidentMarkers.extractEvents === 'function') {
      const sessionEvents = window.IncidentMarkers.extractEvents(vm || {});
      const matchedEv = sessionEvents.find(ev => ev.id === state.selectedEventId) || null;
      if (!matchedEv) {
        state.selectedEventId = null;
      } else {
        const evRegions = typeof window.IncidentMarkers.regionIds === 'function'
          ? window.IncidentMarkers.regionIds(matchedEv)
          : (Array.isArray(matchedEv.affected_regions) ? matchedEv.affected_regions : []);
        if (state.selectedRegionId && evRegions.length > 0 && !evRegions.includes(state.selectedRegionId)) {
          state.selectedRegionId = null;
          address.searchParams.delete('region');
          history.replaceState(history.state, '', address);
        }
      }
    }
    const topic = state.topics?.current?.() || state.topics?.activeTopic || address.searchParams.get('topic') || 'terrain';
    const back = new URL('/studio/index.html', location.href);
    back.searchParams.set('topic', topic);
    if (state.selectedRegionId) back.searchParams.set('region', state.selectedRegionId);
    if ([address.searchParams.get('from'),address.searchParams.get('origin')].includes('regions')) back.searchParams.set('channel', 'regions');
    if (vm?.sessionId) back.searchParams.set('session', vm.sessionId);
    if (state.selectedEventId) back.searchParams.set('event', state.selectedEventId);
    if ((address.searchParams.get('channel') === 'events' || state.selectedEventId) && ![address.searchParams.get('from'),address.searchParams.get('origin')].includes('regions')) {
      back.searchParams.set('channel', 'events');
    }
    document.getElementById('atlasReturn').href = back.pathname + back.search;
    state.districtFocus?.update(vm, state.selectedRegionId, topic);
    state.eventLayer?.update(vm, topic, state.selectedEventId);
    const list = vm && Array.isArray(vm.regions) ? vm.regions : [];
    const byId = new Map();
    list.forEach((r) => {
      if (r && r.id) {
        byId.set(r.id, r);
      }
    });

    dom.regionMarkers.forEach((btn) => {
      const id = btn.getAttribute("data-region-id");
      const spec = REGION_ANCHORS[id];
      const rec = byId.get(id);
      const name = (rec && rec.name) || (spec && spec.fallbackName) || "地区";
      const count = window.DistrictFocus.newsFor(vm, id).length;
      btn.dataset.newsCount = String(count);
      const meta = state.topics?.label(rec) || "";
      const selected = state.selectedRegionId === id;

      const nameEl = btn.querySelector('[data-role="region-name"]');
      const metaEl = btn.querySelector('[data-role="region-meta"]');
      if (nameEl && nameEl.textContent !== name) {
        nameEl.textContent = name;
      }
      if (metaEl && metaEl.textContent !== meta) {
        metaEl.textContent = meta;
      }
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-pressed", String(selected));
    });

  }

  function selectPrimaryMetrics(vm) {
    const raw = vm && Array.isArray(vm.metrics) ? vm.metrics : [];
    const byKey = new Map();
    raw.forEach((item) => {
      if (item && item.key) {
        byKey.set(item.key, item);
      }
    });

    const ordered = [];
    PRIMARY_METRIC_KEYS.forEach((key) => {
      if (byKey.has(key)) {
        ordered.push(byKey.get(key));
      }
    });
    raw.forEach((item) => {
      if (!ordered.includes(item)) {
        ordered.push(item);
      }
    });

    return ordered.slice(0, 3);
  }

  function renderMetrics(vm) {
    if (!dom.metricsList) {
      return;
    }
    const items = selectPrimaryMetrics(vm);
    const fallbackLabels = ["可用财政", "工业日产出", "就业率"];

    while (dom.metricsList.children.length > items.length) {
      dom.metricsList.removeChild(dom.metricsList.lastElementChild);
    }

    if (items.length === 0) {
      fallbackLabels.forEach((lbl, idx) => {
        let card = dom.metricsList.children[idx];
        let lEl;
        let vEl;
        if (!card) {
          card = document.createElement("div");
          card.className = "atlas-metric-card px-frame-paper";
          lEl = document.createElement("span");
          lEl.className = "atlas-metric-label";
          vEl = document.createElement("span");
          vEl.className = "atlas-metric-value";
          card.appendChild(lEl);
          card.appendChild(vEl);
          dom.metricsList.appendChild(card);
        } else {
          lEl = card.querySelector(".atlas-metric-label");
          vEl = card.querySelector(".atlas-metric-value");
        }
        if (lEl && lEl.textContent !== lbl) {
          lEl.textContent = lbl;
        }
        if (vEl && vEl.textContent !== "—") {
          vEl.textContent = "—";
        }
      });
      return;
    }

    items.forEach((item, idx) => {
      let card = dom.metricsList.children[idx];
      let lEl;
      let vEl;
      if (!card) {
        card = document.createElement("div");
        card.className = "atlas-metric-card px-frame-paper";
        lEl = document.createElement("span");
        lEl.className = "atlas-metric-label";
        vEl = document.createElement("span");
        vEl.className = "atlas-metric-value";
        card.appendChild(lEl);
        card.appendChild(vEl);
        dom.metricsList.appendChild(card);
      } else {
        lEl = card.querySelector(".atlas-metric-label");
        vEl = card.querySelector(".atlas-metric-value");
      }

      const nextLabel = item.label ? String(item.label) : String(item.key || "指标");
      const nextValue = item.value !== undefined && item.value !== null && String(item.value) !== ""
        ? String(item.value)
        : "—";

      if (lEl && lEl.textContent !== nextLabel) {
        lEl.textContent = nextLabel;
      }
      if (vEl && vEl.textContent !== nextValue) {
        vEl.textContent = nextValue;
      }
    });
  }

  function resolveAvailability(vm) {
    if (!vm) {
      return "offline";
    }
    if (vm.offline === true) {
      return "offline";
    }
    if (vm.busy === true) {
      return "busy";
    }
    if (vm.ready === false) {
      return "offline";
    }
    if (vm.paused === true) {
      return "paused";
    }
    return "running";
  }

  function renderHud(vm) {
    const mode = resolveAvailability(vm);
    const paused = Boolean(vm && vm.paused);
    const speed = vm && typeof vm.speed === "number" ? vm.speed : 1;
    const day = vm && typeof vm.day === "number" ? vm.day : 0;
    const dateStr = vm && vm.dateLabel ? String(vm.dateLabel) : `第 ${day} 日`;
    const pending = vm && typeof vm.pendingCount === "number" ? vm.pendingCount : 0;
    const canControl = mode === "running" || mode === "paused";

    if (dom.dateEl) {
      if (dom.dateEl.textContent !== dateStr) {
        dom.dateEl.textContent = dateStr;
      }
      const dateParts = dateStr.match(/^(\d+)年(\d+)月(\d+)日$/);
      if (dateParts) dom.dateEl.dateTime = dateParts[1] + "-" + dateParts[2].padStart(2, "0") + "-" + dateParts[3].padStart(2, "0");
    }

    if (dom.pauseBtn) {
      dom.pauseBtn.disabled = !canControl;
      dom.pauseBtn.classList.toggle("is-disabled", !canControl);
      dom.pauseBtn.setAttribute("aria-pressed", String(paused));
      dom.pauseBtn.classList.toggle("is-active", paused);
    }

    if (dom.pauseLabel) {
      const nextPause = paused ? "继续" : "暂停";
      if (dom.pauseLabel.textContent !== nextPause) {
        dom.pauseLabel.textContent = nextPause;
      }
    }

    dom.speedBtns.forEach((btn) => {
      const s = Number(btn.getAttribute("data-speed"));
      const active = s === speed;
      btn.disabled = !canControl;
      btn.classList.toggle("is-disabled", !canControl);
      btn.setAttribute("aria-pressed", String(active));
      btn.classList.toggle("is-active", active);
    });

    if (dom.decreeBtn) {
      dom.decreeBtn.disabled = mode === "offline";
      dom.decreeBtn.classList.toggle("is-disabled", mode === "offline");
    }

    if (dom.pendingBadge) {
      const countText = String(pending);
      if (dom.pendingBadge.textContent !== countText) {
        dom.pendingBadge.textContent = countText;
      }
    }

    let text = "等待接入";
    if (mode === "busy") {
      text = vm && vm.statusText ? String(vm.statusText) : "处理中";
    } else if (mode === "paused") {
      text = vm && vm.statusText ? String(vm.statusText) : "已暂停";
    } else if (mode === "running") {
      text = vm && vm.statusText ? String(vm.statusText) : `${speed}× 运行`;
    } else if (vm && vm.statusText) {
      text = String(vm.statusText);
    }

    if (dom.stateFlag) {
      dom.stateFlag.setAttribute("data-status", mode);
    }
    if (dom.stateText && dom.stateText.textContent !== text) {
      dom.stateText.textContent = text;
    }
  }

  function applyVm(vm) {
    state.vm = vm || null;
    state.topics?.update(state.vm);
    renderHud(state.vm);
    renderMetrics(state.vm);
    renderRegions(state.vm);
    positionMarkersAboveFeatures();
  }

  function bindEvents() {
    const toolbar = document.querySelector(".atlas-top-bar");
    const measureToolbar = () => document.documentElement.style.setProperty(
      "--atlas-top-bottom", `${Math.ceil(toolbar.getBoundingClientRect().bottom)}px`
    );
    new ResizeObserver(measureToolbar).observe(toolbar);
    measureToolbar();
    document.getElementById("atlasZoomIn").addEventListener("click", () => state.map.zoomIn());
    document.getElementById("atlasZoomOut").addEventListener("click", () => state.map.zoomOut());
    if (dom.pauseBtn) {
      dom.pauseBtn.addEventListener("click", () => {
        if (dom.pauseBtn.disabled) {
          return;
        }
        if (window.GameUI && typeof window.GameUI.togglePause === "function") {
          window.GameUI.togglePause();
        }
      });
    }

    dom.speedBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) {
          return;
        }
        const s = Number(btn.getAttribute("data-speed"));
        if (s >= 1 && s <= 5 && window.GameUI && typeof window.GameUI.setSpeed === "function") {
          window.GameUI.setSpeed(s);
        }
      });
    });

    if (dom.resetViewBtn) {
      dom.resetViewBtn.addEventListener("click", () => {
        setArchiveMenuOpen(false);
        resetMapView();
      });
    }

    if (dom.decreeBtn) {
      dom.decreeBtn.addEventListener("click", () => {
        if (dom.decreeBtn.disabled) {
          return;
        }
        setArchiveMenuOpen(false);
        openSecondary("decree");
      });
    }

    if (dom.archiveBtn) {
      dom.archiveBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const next = !state.menuOpen;
        setArchiveMenuOpen(next, false);
        if (next && dom.menuActions.length > 0) {
          dom.menuActions[0].focus();
        }
      });

      dom.archiveBtn.addEventListener("keydown", (evt) => {
        if (evt.key === "ArrowDown" || evt.key === "Enter" || evt.key === " ") {
          if (!state.menuOpen) {
            evt.preventDefault();
            setArchiveMenuOpen(true, false);
            if (dom.menuActions.length > 0) {
              dom.menuActions[0].focus();
            }
          }
        }
      });
    }

    dom.menuActions.forEach((item, idx) => {
      item.addEventListener("click", () => {
        const kind = item.getAttribute("data-ui-open");
        setArchiveMenuOpen(false, true);
        if (kind) {
          openSecondary(kind);
        }
      });

      item.addEventListener("keydown", (evt) => {
        if (evt.key === "ArrowDown") {
          evt.preventDefault();
          const next = dom.menuActions[(idx + 1) % dom.menuActions.length];
          if (next) {
            next.focus();
          }
        } else if (evt.key === "ArrowUp") {
          evt.preventDefault();
          const prev = dom.menuActions[(idx - 1 + dom.menuActions.length) % dom.menuActions.length];
          if (prev) {
            prev.focus();
          }
        } else if (evt.key === "Escape") {
          evt.preventDefault();
          setArchiveMenuOpen(false, true);
        }
      });
    });

    document.addEventListener("click", (evt) => {
      if (!state.menuOpen) {
        return;
      }
      const target = evt.target;
      if (
        (dom.archiveMenu && dom.archiveMenu.contains(target)) ||
        (dom.archiveBtn && dom.archiveBtn.contains(target))
      ) {
        return;
      }
      setArchiveMenuOpen(false, false);
    });

    document.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape" && state.menuOpen) {
        evt.preventDefault();
        setArchiveMenuOpen(false, true);
      } else if (evt.key === "Escape" && state.selectedRegionId && !evt.defaultPrevented &&
                 !document.querySelector('dialog[open]') && evt.target.tagName !== 'SELECT') {
        evt.preventDefault();
        clearRegion();
      }
    });

    dom.regionMarkers.forEach((btn) => {
      btn.addEventListener("focus", () => {
        if (!btn.matches(':focus-visible')) return;
        const top = document.getElementById('atlasMetricsBar').getBoundingClientRect().bottom;
        const bottom = document.getElementById('atlasBottomBar').getBoundingClientRect().top;
        const rect = btn.getBoundingClientRect();
        if (rect.left < 0 || rect.right > innerWidth || rect.top < top || rect.bottom > bottom) {
          state.map.panInside(toLatLng(REGION_ANCHORS[btn.dataset.regionId]), {
            paddingTopLeft:[rect.width/2+4,top+rect.height+32],
            paddingBottomRight:[rect.width/2+4,innerHeight-bottom], animate:false
          });
        }
      });
      btn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const regionId = btn.getAttribute("data-region-id");
        if (!regionId) {
          return;
        }
        setArchiveMenuOpen(false);
        setSelectedRegion(state.selectedRegionId === regionId ? null : regionId);
      });
    });

    window.addEventListener("resize", () => {
      if (state.map) {
        state.map.invalidateSize({ pan: false });
        state.map.setMinZoom(computeMinZoom());
        positionMarkersAboveFeatures();
      }
    });
  }

  function connectAdapter() {
    if (window.GameUI && typeof window.GameUI.subscribe === "function") {
      if (typeof state.unsubscribe === "function") {
        state.unsubscribe();
      }
      state.unsubscribe = window.GameUI.subscribe(applyVm);
    } else {
      applyVm({
        ready: false,
        offline: true,
        busy: false,
        paused: true,
        speed: 1,
        day: 0,
        dateLabel: "第 0 日",
        regions: REGION_IDS.map((id) => ({
          id: id,
          name: REGION_ANCHORS[id].fallbackName
        })),
        metrics: [],
        pendingCount: 0,
        statusText: "等待接入"
      });
    }
  }

  function init() {
    cacheDom();
    initLeafletMap();
    bindEvents();
    applyVm(state.vm);
    connectAdapter();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
