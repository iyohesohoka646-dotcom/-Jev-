(function () {
  "use strict";

  const THEME = "serious";
  const ANCHORS = {
    industrial: { x: 49, y: 34, label: "工业区" },
    agricultural: { x: 27, y: 62, label: "农业区" },
    admin_commercial: { x: 69, y: 63, label: "行政商业区" },
  };

  const worldEventsByKey = {"spring_rain": {"label": "春雨润田", "polarity": "positive", "defaultRegion": "agricultural"}, "late_frost": {"label": "春季晚霜", "polarity": "negative", "defaultRegion": "agricultural"}, "summer_drought": {"label": "夏季干旱", "polarity": "negative", "defaultRegion": "agricultural"}, "summer_flood": {"label": "夏季洪涝", "polarity": "negative", "defaultRegion": "agricultural"}, "favorable_summer": {"label": "雨热适宜", "polarity": "positive", "defaultRegion": "agricultural"}, "cold_snap": {"label": "冬季寒潮", "polarity": "negative", "defaultRegion": "agricultural"}, "mild_winter": {"label": "暖冬晴好", "polarity": "positive", "defaultRegion": "agricultural"}, "bumper_harvest": {"label": "秋季丰收", "polarity": "positive", "defaultRegion": "agricultural"}, "poor_harvest": {"label": "秋季歉收", "polarity": "negative", "defaultRegion": "agricultural"}, "seasonal_epidemic": {"label": "季节性流行病", "polarity": "negative", "defaultRegion": "agricultural"}, "village_fair": {"label": "村镇集市", "polarity": "positive", "defaultRegion": "agricultural"}, "granary_loss": {"label": "粮仓损耗与救济", "polarity": "negative", "defaultRegion": "agricultural"}, "factory_fault": {"label": "工厂设备故障", "polarity": "negative", "defaultRegion": "industrial"}, "restock_order": {"label": "国内补货订单", "polarity": "neutral", "defaultRegion": "admin_commercial"}, "regional_food_shortage": {"label": "地区缺粮", "polarity": "negative", "defaultRegion": "agricultural"}, "wage_arrears": {"label": "欠薪风波", "polarity": "negative", "defaultRegion": "industrial"}, "material_dispute": {"label": "工农争料", "polarity": "negative", "defaultRegion": "industrial"}, "warehouse_audit": {"label": "仓库盘点与签报", "polarity": "neutral", "defaultRegion": "admin_commercial"}, "national_railway": {"label": "干线铁路建设", "polarity": "positive", "defaultRegion": "industrial"}, "general_strike": {"label": "罢工", "polarity": "negative", "defaultRegion": "industrial"}, "national_fiscal_crisis": {"label": "税收持续衰退", "polarity": "negative", "defaultRegion": "admin_commercial"}, "national_market_expansion": {"label": "市场持续扩张", "polarity": "positive", "defaultRegion": "admin_commercial"}};
  const luaEventMap = {"national_railway": "national_railway", "general_strike": "general_strike", "national_fiscal_crisis": "national_fiscal_crisis", "national_market_expansion": "national_market_expansion", "national_food_crisis": "regional_food_shortage", "national_harvest": "bumper_harvest", "national_cold_wave": "cold_snap", "basin_flood": "summer_flood", "spring_rain": "spring_rain", "late_frost": "late_frost", "summer_drought": "summer_drought", "summer_flood": "summer_flood", "favorable_summer": "favorable_summer", "cold_snap": "cold_snap", "mild_winter": "mild_winter", "bumper_harvest": "bumper_harvest", "poor_harvest": "poor_harvest", "seasonal_epidemic": "seasonal_epidemic", "village_fair": "village_fair", "granary_loss": "granary_loss", "factory_fault": "factory_fault", "restock_order": "restock_order", "regional_food_shortage": "regional_food_shortage", "wage_arrears": "wage_arrears", "material_dispute": "material_dispute", "warehouse_audit": "warehouse_audit", "fair_summer": "favorable_summer", "cold_wave": "cold_snap", "seasonal_illness": "seasonal_epidemic", "regional_market_fair": "village_fair", "grain_storage": "granary_loss", "factory_breakdown": "factory_fault", "domestic_order": "restock_order", "food_shortfall": "regional_food_shortage", "input_competition": "material_dispute", "warehouse_reporting": "warehouse_audit", "grain_storage_loss": "granary_loss", "reserve_delivery_opened": "granary_loss", "reserve_delivery_settled": "granary_loss", "reserve_delivery_failed": "granary_loss", "seasonal_illness_onset": "seasonal_epidemic"};
  const seenIds = new Set();
  const activeBuffs = { industrial: [], agricultural: [], admin_commercial: [] };
  let layerEl = null;
  let popoverEl = null;
  let currentSessionId = null;

  function cardSrc(key) {
    return `/art_packs/${THEME}/event_cards/${key}.svg`;
  }
  function buffSrc(key) {
    return `/art_packs/${THEME}/event_buffs/${key}.svg`;
  }

  function ensureLayer() {
    const wrap = document.querySelector(".map-canvas-wrap");
    if (!wrap) return null;
    if (!layerEl || !wrap.contains(layerEl)) {
      layerEl = document.createElement("div");
      layerEl.className = "evh-layer";
      wrap.appendChild(layerEl);
    }
    return layerEl;
  }

  function clearAll() {
    seenIds.clear();
    activeBuffs.industrial = [];
    activeBuffs.agricultural = [];
    activeBuffs.admin_commercial = [];
    if (popoverEl) { popoverEl.remove(); popoverEl = null; }
    if (layerEl) layerEl.innerHTML = "";
  }

  function renderTrays() {
    const layer = ensureLayer();
    if (!layer) return;
    layer.querySelectorAll(".evh-tray").forEach((n) => n.remove());
    Object.keys(ANCHORS).forEach((rid) => {
      const list = activeBuffs[rid];
      if (!list.length) return;
      const a = ANCHORS[rid];
      const tray = document.createElement("div");
      tray.className = "evh-tray";
      tray.style.left = Math.min(88, a.x + 9) + "%";
      tray.style.top = Math.min(88, a.y + 1) + "%";
      list.slice(-4).forEach((item) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "evh-buff" + (item.fresh ? " is-fresh" : "");
        btn.title = `${item.title}（点击查看简报）`;
        const img = document.createElement("img");
        img.src = buffSrc(item.eventKey);
        img.alt = item.title;
        btn.appendChild(img);
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          openPopover(item, rid);
        });
        tray.appendChild(btn);
        item.fresh = false;
      });
      layer.appendChild(tray);
    });
  }

  function openPopover(item, rid) {
    if (popoverEl) popoverEl.remove();
    const polText = item.polarity === "positive" ? "利好" : item.polarity === "negative" ? "警示" : "中性";
    popoverEl = document.createElement("div");
    popoverEl.className = "evh-popover";
    popoverEl.innerHTML = `
      <img class="evh-popover-art" src="${cardSrc(item.eventKey)}" alt="${item.title}">
      <div class="evh-popover-body">
        <div class="evh-popover-head">
          <span class="evh-popover-title">${item.title}</span>
          <span class="evh-tag is-${item.polarity || "neutral"}">${polText}</span>
        </div>
        <div style="opacity:.75;margin-bottom:5px;">${(ANCHORS[rid] && ANCHORS[rid].label) || rid}${item.date ? " · " + item.date : ""}</div>
        <div>${item.summary || item.title}</div>
        <div class="evh-popover-foot">
          <span>仅供观测 · 可通过拟令应对</span>
          <span style="display:flex;gap:4px;">
            <button type="button" class="evh-btn" data-act="dismiss">移除</button>
            <button type="button" class="evh-btn" data-act="close">关闭</button>
          </span>
        </div>
      </div>
    `;
    popoverEl.querySelector('[data-act="dismiss"]').addEventListener("click", () => {
      activeBuffs[rid] = activeBuffs[rid].filter((x) => x.eventKey !== item.eventKey);
      renderTrays();
      if (popoverEl) { popoverEl.remove(); popoverEl = null; }
    });
    popoverEl.querySelector('[data-act="close"]').addEventListener("click", () => {
      if (popoverEl) { popoverEl.remove(); popoverEl = null; }
    });
    document.body.appendChild(popoverEl);
  }

  function showRegionEvent(evObj) {
    const layer = ensureLayer();
    const regs = (evObj.regions || []).filter((r) => ANCHORS[r]);
    if (!regs.length) regs.push("agricultural");

    regs.forEach((rid, idx) => {
      const list = activeBuffs[rid];
      const pos = list.findIndex((x) => x.eventKey === evObj.eventKey);
      const rec = { ...evObj, region: rid, fresh: true };
      if (pos >= 0) list[pos] = rec;
      else list.push(rec);

      if (layer) {
        const a = ANCHORS[rid];
        const flash = document.createElement("div");
        flash.className = `evh-flash is-${evObj.polarity || "neutral"}`;
        flash.style.left = Math.min(82, Math.max(18, a.x + idx * 3)) + "%";
        flash.style.top = Math.max(30, a.y - 2) + "%";
        flash.innerHTML = `
          <img src="${cardSrc(evObj.eventKey)}" alt="${evObj.title}">
          <div class="evh-flash-cap">
            <span>${evObj.title}</span>
            <span>${a.label}</span>
          </div>
        `;
        layer.appendChild(flash);
        requestAnimationFrame(() => flash.classList.add("is-visible"));
        setTimeout(() => {
          flash.classList.remove("is-visible");
          flash.classList.add("is-leaving");
          setTimeout(() => flash.remove(), 380);
        }, 2000);
      }
    });
    renderTrays();
  }

  function processState(st) {
    if (!st || typeof st !== "object") return;
    if (st.session_id && currentSessionId && st.session_id !== currentSessionId) {
      clearAll();
    }
    if (st.session_id) currentSessionId = st.session_id;

    const incoming = [];
    if (Array.isArray(st.events)) incoming.push(...st.events);
    if (st.national_briefing && Array.isArray(st.national_briefing.news)) {
      incoming.push(...st.national_briefing.news);
    }

    incoming.forEach((ev) => {
      if (!ev || !ev.id || seenIds.has(ev.id)) return;
      seenIds.add(ev.id);
      const key =
        (ev.family && luaEventMap[ev.family]) ||
        (ev.kind && luaEventMap[ev.kind]) ||
        (ev.type && luaEventMap[ev.type]);
      if (!key || !worldEventsByKey[key]) return;
      const meta = worldEventsByKey[key];
      let regs = [];
      if (Array.isArray(ev.affected_regions) && ev.affected_regions.length) {
        regs = ev.affected_regions;
      } else if (ev.region && ANCHORS[ev.region]) {
        regs = [ev.region];
      } else {
        regs = [meta.defaultRegion || "agricultural"];
      }
      showRegionEvent({
        id: ev.id,
        eventKey: key,
        title: ev.title || meta.label,
        polarity: meta.polarity,
        regions: regs,
        date: ev.date || (st.snapshot && st.snapshot.date) || "",
        summary: ev.summary || ev.title || meta.label,
      });
    });
  }

  function closePopover() {
    if (popoverEl) { popoverEl.remove(); popoverEl = null; }
  }

  function watchMapVisibility() {
    const mapView = document.getElementById("view-map");
    if (!mapView) return;
    const sync = () => { if (mapView.hidden) closePopover(); };
    new MutationObserver(sync).observe(mapView, { attributes: true, attributeFilter: ["hidden"] });
    sync();
  }

  async function init() {
    window.addEventListener("game-state", (e) => processState(e.detail));
    watchMapVisibility();
    if (window.GameUI && typeof window.GameUI.subscribe === "function") {
      try {
        window.GameUI.subscribe((vm) => {
          if (vm && vm.raw) processState(vm.raw);
        });
      } catch (_) {}
    }
    try {
      const sr = await fetch("/api/state");
      if (sr.ok) processState(await sr.json());
    } catch (_) {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
