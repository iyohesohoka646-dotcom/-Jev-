(function () {
  'use strict';

  const TOPIC_KEYS = ['terrain', 'population', 'satisfaction', 'production'];
  const REGION_IDS = ['industrial', 'agricultural', 'admin_commercial'];
  const TOPIC_LABELS = {
    terrain: '地形',
    population: '人口',
    satisfaction: '满意度',
    production: '生产物资',
  };

  function isFiniteNum(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function formatNum(value) {
    const rounded = Math.round(value * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function parseInitialTopic() {
    try {
      const params = new URLSearchParams(window.location.search);
      const candidate = params.get('topic');
      return TOPIC_KEYS.includes(candidate) ? candidate : 'terrain';
    } catch (_) {
      return 'terrain';
    }
  }

  function syncUrlAndReturnLink(topic, returnLink) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('topic', topic);
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    } catch (_) {
      // Ignore history restrictions in sandboxed environments
    }
    if (returnLink) {
      returnLink.href = '/studio/index.html?topic=' + encodeURIComponent(topic);
    }
  }

  function getDistrictLayer(districts, id) {
    if (!districts) return null;
    if (typeof districts.get === 'function') return districts.get(id) || null;
    return districts[id] || null;
  }

  function getMetricValue(region, topic) {
    if (!region || typeof region !== 'object') return null;
    if (topic === 'population') return isFiniteNum(region.population) ? region.population : null;
    if (topic === 'satisfaction') return isFiniteNum(region.satisfaction) ? region.satisfaction : null;
    if (topic === 'production') {
      const val = region.inventory && region.inventory.production_goods;
      return isFiniteNum(val) ? val : null;
    }
    return null;
  }

  function getSatisfactionStyle(val, hover) {
    let fillColor = '#9aa5a0';
    if (isFiniteNum(val)) {
      if (val < 55) fillColor = '#c86d51';
      else if (val < 75) fillColor = '#d4a84f';
      else fillColor = '#4e8f76';
    }
    return {
      color: hover ? '#182421' : '#2c3b36',
      weight: hover ? 2.6 : 1.6,
      opacity: 0.92,
      fillColor,
      fillOpacity: hover ? 0.56 : 0.42,
      dashArray: null,
    };
  }

  function getProductionStyle(val, maxVal, hover) {
    let fillColor = '#9aa5a0';
    let fillOpacity = hover ? 0.42 : 0.28;
    if (isFiniteNum(val)) {
      if (val <= 0) {
        fillColor = '#dce6ea';
        fillOpacity = hover ? 0.48 : 0.34;
      } else {
        const ratio = val / maxVal;
        const lightness = Math.round(82 - ratio * 46);
        const sat = Math.round(38 + ratio * 30);
        fillColor = `hsl(202, ${sat}%, ${lightness}%)`;
        fillOpacity = hover ? Math.min(0.78, 0.36 + ratio * 0.34) : Math.min(0.68, 0.24 + ratio * 0.32);
      }
    }
    return {
      color: hover ? '#142630' : '#274252',
      weight: hover ? 2.6 : 1.6,
      opacity: 0.92,
      fillColor,
      fillOpacity,
      dashArray: null,
    };
  }

  function create({ map, districts, anchors, host, returnLink, onChange } = {}) {
    const rootEl = typeof host === 'string' ? document.querySelector(host) : host;
    const state = {
      topic: parseInitialTopic(),
      ready: false,
      regionsById: new Map(),
      lastSignature: '',
    };

    const buttons = new Map();
    let legendEl = null;
    let noticeEl = null;

    const markerLayer = typeof L !== 'undefined' && map ? L.layerGroup().addTo(map) : null;
    const markersById = new Map();

    if (markerLayer && anchors && typeof anchors === 'object') {
      for (const id of REGION_IDS) {
        const pt = anchors[id];
        if (Array.isArray(pt) && pt.length >= 2 && isFiniteNum(pt[0]) && isFiniteNum(pt[1])) {
          const marker = L.circleMarker([pt[0], pt[1]], {
            radius: 0,
            color: '#20312c',
            weight: 1.5,
            opacity: 0,
            fillColor: '#3b6e5c',
            fillOpacity: 0,
            interactive: false,
          });
          marker.addTo(markerLayer);
          markersById.set(id, marker);
        }
      }
    }

    function observedMax(topic) {
      if (!state.ready) return null;
      const values = REGION_IDS.map(id => getMetricValue(state.regionsById.get(id), topic)).filter(isFiniteNum);
      return values.length ? Math.max(...values) : null;
    }

    function hasMissingInActiveTopic() {
      if (!state.ready || state.topic === 'terrain') return false;
      for (const id of REGION_IDS) {
        if (getMetricValue(state.regionsById.get(id), state.topic) === null) return true;
      }
      return false;
    }

    function computeStyle(id, hover) {
      const isHover = Boolean(hover);
      if (state.topic === 'terrain') {
        return {
          color: isHover ? '#192420' : '#2f3e38',
          weight: isHover ? 2.6 : 1.75,
          opacity: 0.95,
          fillColor: '#4e6b5e',
          fillOpacity: isHover ? 0.14 : 0,
          dashArray: null,
        };
      }
      if (state.topic === 'population') {
        return {
          color: isHover ? '#192420' : '#31423c',
          weight: isHover ? 2.5 : 1.6,
          opacity: 0.9,
          fillColor: '#577368',
          fillOpacity: isHover ? 0.16 : 0.06,
          dashArray: null,
        };
      }
      const region = state.regionsById.get(id);
      const val = state.ready ? getMetricValue(region, state.topic) : null;
      if (state.topic === 'satisfaction') {
        return getSatisfactionStyle(val, isHover);
      }
      return getProductionStyle(val, observedMax('production'), isHover);
    }

    function applyDistrictStyles() {
      for (const id of REGION_IDS) {
        const layer = getDistrictLayer(districts, id);
        if (layer && typeof layer.setStyle === 'function') {
          layer.setStyle(computeStyle(id, false));
        }
      }
    }

    function updatePopulationMarkers() {
      if (!markersById.size) return;
      const showPop = state.topic === 'population' && state.ready;
      const scaleMax = observedMax('population');
      const maxRadius = 24;

      for (const [id, marker] of markersById.entries()) {
        const pop = showPop ? getMetricValue(state.regionsById.get(id), 'population') : null;
        if (showPop && isFiniteNum(pop) && pop > 0) {
          const radius = maxRadius * Math.sqrt(pop / scaleMax);
          marker.setRadius(radius);
          marker.setStyle({
            radius,
            color: '#1e302a',
            weight: 1.5,
            opacity: 0.88,
            fillColor: '#3f7361',
            fillOpacity: 0.34,
          });
        } else {
          marker.setRadius(0);
          marker.setStyle({
            radius: 0,
            opacity: 0,
            fillOpacity: 0,
          });
        }
      }
    }

    function renderLegend() {
      if (!legendEl || !noticeEl) return;
      legendEl.replaceChildren();

      if (state.topic === 'terrain') {
        noticeEl.hidden = true;
        return;
      }

      if (state.topic === 'population') {
        const item = document.createElement('span');
        item.className = 'atlas-topic-legend__item';
        const dot = document.createElement('i');
        dot.className = 'atlas-topic-swatch atlas-topic-swatch--circle';
        const largest = observedMax('population');
        const scale = largest === null ? '' : ' · 最高 ' + formatNum(largest) + ' 人';
        item.append(dot, document.createTextNode('圆面积表示人口' + scale));
        legendEl.appendChild(item);
      } else if (state.topic === 'satisfaction') {
        const head = document.createElement('span');
        head.className = 'atlas-topic-legend__unit';
        head.textContent = '满意度（分）';
        legendEl.appendChild(head);

        const tiers = [
          { text: '<55', cls: 'atlas-topic-swatch--sat-low' },
          { text: '55–<75', cls: 'atlas-topic-swatch--sat-mid' },
          { text: '≥75', cls: 'atlas-topic-swatch--sat-high' },
        ];
        for (const t of tiers) {
          const item = document.createElement('span');
          item.className = 'atlas-topic-legend__item';
          const sw = document.createElement('i');
          sw.className = `atlas-topic-swatch ${t.cls}`;
          item.append(sw, document.createTextNode(t.text));
          legendEl.appendChild(item);
        }
      } else if (state.topic === 'production') {
        const prodMax = observedMax('production');
        const item = document.createElement('span');
        item.className = 'atlas-topic-legend__item';
        const grad = document.createElement('i');
        grad.className = 'atlas-topic-swatch atlas-topic-swatch--cool-ramp';
        const scale = prodMax === null ? '单位' : prodMax === 0 ? '0 单位' : `0–${formatNum(prodMax)} 单位`;
        item.append(grad, document.createTextNode('生产物资库存 · ' + scale));
        legendEl.appendChild(item);
      }

      const missing = hasMissingInActiveTopic();
      noticeEl.hidden = state.ready && !missing;
      noticeEl.textContent = state.ready ? (missing ? '部分地区缺测' : '') : '正在读取';
    }

    function syncButtonStates() {
      for (const [key, btn] of buttons.entries()) {
        btn.setAttribute('aria-pressed', String(key === state.topic));
      }
    }

    function selectTopic(nextTopic) {
      if (!TOPIC_KEYS.includes(nextTopic) || nextTopic === state.topic) return;
      state.topic = nextTopic;
      state.lastSignature = '';
      syncButtonStates();
      syncUrlAndReturnLink(state.topic, returnLink);
      applyDistrictStyles();
      updatePopulationMarkers();
      renderLegend();
      if (typeof onChange === 'function') {
        onChange();
      }
    }

    function buildBar() {
      if (!rootEl) return;
      rootEl.replaceChildren();
      rootEl.classList.add('atlas-topic-bar');

      const nav = document.createElement('div');
      nav.className = 'atlas-topic-nav';
      nav.setAttribute('role', 'group');
      nav.setAttribute('aria-label', '地图专题切换');

      for (const key of TOPIC_KEYS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'atlas-topic-btn';
        btn.dataset.topic = key;
        btn.setAttribute('aria-pressed', String(key === state.topic));
        btn.textContent = TOPIC_LABELS[key];
        btn.addEventListener('click', () => selectTopic(key));
        nav.appendChild(btn);
        buttons.set(key, btn);
      }

      legendEl = document.createElement('div');
      legendEl.className = 'atlas-topic-legend';

      noticeEl = document.createElement('span');
      noticeEl.className = 'atlas-topic-notice';
      noticeEl.hidden = true;

      rootEl.append(nav, legendEl, noticeEl);
    }

    function computeSignature(vm) {
      const ready = Boolean(vm && vm.ready);
      const list = Array.isArray(vm && vm.regions) ? vm.regions : [];
      const parts = [state.topic, ready ? '1' : '0'];
      for (const id of REGION_IDS) {
        const r = list.find((item) => item && item.id === id);
        const pop = r && isFiniteNum(r.population) ? r.population : 'x';
        const sat = r && isFiniteNum(r.satisfaction) ? r.satisfaction : 'x';
        const inv = r && r.inventory && isFiniteNum(r.inventory.production_goods)
          ? r.inventory.production_goods
          : 'x';
        parts.push(`${id}:${pop}:${sat}:${inv}`);
      }
      return parts.join('|');
    }

    function update(vm) {
      const sig = computeSignature(vm);
      if (sig === state.lastSignature) return;
      state.lastSignature = sig;

      state.ready = Boolean(vm && vm.ready);
      state.regionsById.clear();
      const list = Array.isArray(vm && vm.regions) ? vm.regions : [];
      for (const item of list) {
        if (item && item.id) {
          state.regionsById.set(item.id, item);
        }
      }

      applyDistrictStyles();
      updatePopulationMarkers();
      renderLegend();
    }

    function label(region) {
      if (!state.ready || state.topic === 'terrain') return '';
      if (!region) return '缺测';

      if (state.topic === 'population') {
        return isFiniteNum(region.population) ? `${formatNum(region.population)}人` : '缺测';
      }
      if (state.topic === 'satisfaction') {
        return isFiniteNum(region.satisfaction) ? `${formatNum(region.satisfaction)}分` : '缺测';
      }
      if (state.topic === 'production') {
        const val = region.inventory && region.inventory.production_goods;
        return isFiniteNum(val) ? `${formatNum(val)}单位` : '缺测';
      }
      return '';
    }

    buildBar();
    syncUrlAndReturnLink(state.topic, returnLink);
    applyDistrictStyles();
    updatePopulationMarkers();
    renderLegend();

    return {
      update,
      label,
      style: computeStyle,
    };
  }

  window.AtlasTopics = Object.freeze({ create });
})();
