(function () {
  "use strict";

  var MAP_WIDTH = 1586;
  var MAP_HEIGHT = 992;
  var SVG_NS = "http://www.w3.org/2000/svg";
  var MAX_EXTRACTED_EVENTS = 50;

  var REGION_META = {
    industrial: {
      x: MAP_WIDTH * 0.49,
      y: MAP_HEIGHT * 0.34,
      label: "工业区",
      short: "工"
    },
    agricultural: {
      x: MAP_WIDTH * 0.27,
      y: MAP_HEIGHT * 0.62,
      label: "农业区",
      short: "农"
    },
    admin_commercial: {
      x: MAP_WIDTH * 0.69,
      y: MAP_HEIGHT * 0.63,
      label: "行政商业区",
      short: "商"
    }
  };

  var ALL_REGION_IDS = Object.keys(REGION_META);

  var PALETTES = {
    railwayPrimary: {
      stroke: "#b45309",
      fill: "#fef3c7",
      text: "#78350f",
      dash: "8 5"
    },
    railwaySecondary: {
      stroke: "#9f1239",
      fill: "#ffe4e6",
      text: "#881337",
      dash: "5 4"
    },
    weather: {
      stroke: "#0f766e",
      fill: "#ccfbf1",
      text: "#134e4a",
      dash: "3 4"
    },
    regional: {
      stroke: "#7c2d12",
      fill: "#ffedd5",
      text: "#431407",
      dash: "4 4"
    },
    national: {
      stroke: "#6d28d9",
      fill: "#ede9fe",
      text: "#4c1d95",
      dash: "5 4"
    }
  };

  var atlasInstanceCounter = 0;

  function isKnownRegion(id) {
    return typeof id === "string" && Object.prototype.hasOwnProperty.call(REGION_META, id);
  }

  function isExplicitNational(ev) {
    if (!ev || typeof ev !== "object") return false;
    if (Array.isArray(ev.affected_regions) && ev.affected_regions.indexOf("national") !== -1) return true;
    return ev.scope === "national" || ev.region === "national" || ev.national === true;
  }

  function isAllThreeRegions(regs) {
    if (!Array.isArray(regs) || regs.length < ALL_REGION_IDS.length) return false;
    var set = new Set(regs);
    return ALL_REGION_IDS.every(function (id) {
      return set.has(id);
    });
  }

  function isRailwayEvent(ev) {
    if (!ev || typeof ev !== "object") return false;
    return String(ev.family || "") === "national_railway";
  }

  function isWeatherEvent(ev) {
    if (!ev || typeof ev !== "object") return false;
    var fam = String(ev.family || "").toLowerCase();
    var kind = String(ev.kind || "").toLowerCase();
    var title = String(ev.title || "");
    return (
      fam.indexOf("cold") !== -1 ||
      fam.indexOf("weather") !== -1 ||
      fam.indexOf("storm") !== -1 ||
      fam.indexOf("frost") !== -1 ||
      fam.indexOf("flood") !== -1 ||
      kind.indexOf("cold") !== -1 ||
      kind.indexOf("weather") !== -1 ||
      kind.indexOf("storm") !== -1 ||
      kind.indexOf("frost") !== -1 ||
      kind.indexOf("flood") !== -1 ||
      /寒潮|风暴|洪涝|暴雨|暴雪|霜冻|天气/.test(title)
    );
  }

  function hasUnknownRegion(ev) {
    if (!ev || typeof ev !== "object") return false;
    var list = Array.isArray(ev.affected_regions) ? ev.affected_regions : [];
    for (var i = 0; i < list.length; i++) {
      var id = list[i];
      if (typeof id === "string" && id.trim() && id !== "national" && !isKnownRegion(id)) {
        return true;
      }
    }
    if (isRailwayEvent(ev) && ev.evidence && Array.isArray(ev.evidence.segments)) {
      for (var j = 0; j < ev.evidence.segments.length; j++) {
        var seg = ev.evidence.segments[j];
        if (!seg) continue;
        if (typeof seg.from === "string" && seg.from.trim() && seg.from !== "national" && !isKnownRegion(seg.from)) {
          return true;
        }
        if (typeof seg.to === "string" && seg.to.trim() && seg.to !== "national" && !isKnownRegion(seg.to)) {
          return true;
        }
      }
    }
    return false;
  }

  function getSortOrder(ev) {
    if (!ev || typeof ev !== "object") return 0;
    if (typeof ev.tick === "number" && isFinite(ev.tick)) return ev.tick;
    if (typeof ev.tick === "string" && ev.tick.trim() !== "" && isFinite(Number(ev.tick))) return Number(ev.tick);
    if (typeof ev.cursor === "number" && isFinite(ev.cursor)) return ev.cursor;
    if (typeof ev.cursor === "string" && ev.cursor.trim() !== "" && isFinite(Number(ev.cursor))) return Number(ev.cursor);
    return 0;
  }

  function compareOlderId(a, b) {
    var idA = String((a && a.id) || "");
    var idB = String((b && b.id) || "");
    if (idA < idB) return -1;
    if (idA > idB) return 1;
    return getSortOrder(a) - getSortOrder(b);
  }

  function regionName(id, vm) {
    if (!id) return "";
    if (vm && typeof vm === "object") {
      if (Array.isArray(vm.regions)) {
        for (var i = 0; i < vm.regions.length; i++) {
          var r = vm.regions[i];
          if (r && r.id === id && typeof r.name === "string" && r.name.trim()) {
            return r.name.trim();
          }
        }
      } else if (vm.regions && typeof vm.regions === "object" && vm.regions[id] && vm.regions[id].name) {
        return String(vm.regions[id].name);
      }
      if (vm.regionNames && typeof vm.regionNames === "object" && vm.regionNames[id]) {
        return String(vm.regionNames[id]);
      }
    }
    if (isKnownRegion(id)) {
      return REGION_META[id].label;
    }
    return "未知区域";
  }

  function regionIds(ev) {
    if (!ev || typeof ev !== "object") return [];
    if (isExplicitNational(ev)) return [];
    if (hasUnknownRegion(ev)) return [];

    var raw = [];
    if (isRailwayEvent(ev) && ev.evidence && Array.isArray(ev.evidence.segments) && ev.evidence.segments.length > 0) {
      var seg0 = ev.evidence.segments[0];
      if (seg0 && isKnownRegion(seg0.from)) raw.push(seg0.from);
      if (seg0 && isKnownRegion(seg0.to)) raw.push(seg0.to);
    }

    if (Array.isArray(ev.affected_regions)) {
      for (var i = 0; i < ev.affected_regions.length; i++) {
        var id = ev.affected_regions[i];
        if (isKnownRegion(id)) raw.push(id);
      }
    }

    var seen = new Set();
    var out = [];
    for (var j = 0; j < raw.length; j++) {
      var rid = raw[j];
      if (!seen.has(rid)) {
        seen.add(rid);
        out.push(rid);
      }
    }
    return out;
  }

  function canLocate(ev) {
    if (!ev || typeof ev !== "object") return false;
    if (isExplicitNational(ev)) return false;
    if (hasUnknownRegion(ev)) return false;

    var regs = regionIds(ev);
    if (!regs.length) return false;
    if (regs.length >= 3 || isAllThreeRegions(regs)) return false;

    if (isRailwayEvent(ev)) {
      var segs = ev.evidence && Array.isArray(ev.evidence.segments) ? ev.evidence.segments : [];
      if (segs.length > 0 && segs[0]) {
        var s0 = segs[0];
        if (isKnownRegion(s0.from) && isKnownRegion(s0.to) && s0.from !== s0.to) {
          return true;
        }
      }
      return regs.length === 2 && regs[0] !== regs[1];
    }

    return regs.length === 1 || regs.length === 2;
  }

  function matchesRegionFilter(ev, filter) {
    if (filter == null) return true;
    var regs = regionIds(ev);
    if (typeof filter === "string") {
      var trimmed = filter.trim();
      if (!trimmed) return true;
      return regs.indexOf(trimmed) !== -1;
    }
    if (Array.isArray(filter)) {
      if (!filter.length) return true;
      return regs.some(function (r) {
        return filter.indexOf(r) !== -1;
      });
    }
    if (filter instanceof Set) {
      if (!filter.size) return true;
      return regs.some(function (r) {
        return filter.has(r);
      });
    }
    return true;
  }

  function toFiniteNum(val) {
    if (typeof val === "number" && isFinite(val)) return val;
    if (typeof val === "string" && val.trim() !== "" && isFinite(Number(val))) return Number(val);
    return null;
  }

  function extractEvents(vm, optionalRegionFilter) {
    if (!vm || typeof vm !== "object") return [];
    var briefing = vm.nationalBriefing;
    if (!briefing || typeof briefing !== "object" || briefing.available === false) return [];
    if (!Array.isArray(briefing.news)) return [];

    var valid = [];
    for (var i = 0; i < briefing.news.length; i++) {
      var rawEv = briefing.news[i];
      if (!rawEv || typeof rawEv !== "object") continue;
      if (typeof rawEv.id !== "string" || !rawEv.id.trim()) continue;
      if (typeof rawEv.title !== "string" || !rawEv.title.trim()) continue;
      var hasFamily = typeof rawEv.family === "string" && rawEv.family.trim().length > 0;
      var hasIncidentId = typeof rawEv.incident_id === "string" && rawEv.incident_id.trim().length > 0;
      if (!hasFamily && !hasIncidentId) continue;

      valid.push(
        Object.assign({}, rawEv, {
          id: rawEv.id.trim(),
          title: rawEv.title.trim(),
          family: hasFamily ? rawEv.family.trim() : "",
          incident_id: hasIncidentId ? rawEv.incident_id.trim() : "",
          affected_regions: Array.isArray(rawEv.affected_regions) ? rawEv.affected_regions.slice() : [],
          _raw: rawEv,
          _feedIndex: i,
          _sortOrder: getSortOrder(rawEv)
        })
      );
    }

    valid.sort(function (a, b) {
      var tA = toFiniteNum(a.tick);
      var tB = toFiniteNum(b.tick);
      var tickNumA = tA !== null ? tA : -Infinity;
      var tickNumB = tB !== null ? tB : -Infinity;
      if (tickNumB !== tickNumA) return tickNumB - tickNumA;
      var cA = toFiniteNum(a.cursor);
      var cB = toFiniteNum(b.cursor);
      if (cA !== null && cB !== null && cB !== cA) return cB - cA;
      if (cA !== null && cB === null) return -1;
      if (cA === null && cB !== null) return 1;
      if (b._feedIndex !== a._feedIndex) return b._feedIndex - a._feedIndex;
      return compareOlderId(a, b);
    });

    var seenIds = new Set();
    var deduped = [];
    for (var j = 0; j < valid.length; j++) {
      var item = valid[j];
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      if (!matchesRegionFilter(item, optionalRegionFilter)) continue;
      deduped.push(item);
      if (deduped.length >= MAX_EXTRACTED_EVENTS) break;
    }

    return deduped;
  }

  function isTrulyNational(ev, regs) {
    if (isExplicitNational(ev)) return true;
    return isAllThreeRegions(regs);
  }

  function formatRegionsLabel(ev, vm) {
    var regs = regionIds(ev);
    if (isTrulyNational(ev, regs)) return "全国";
    if (!regs.length) return "范围未披露";
    if (regs.length === 1) return regionName(regs[0], vm);
    if (regs.length === 2) return regionName(regs[0], vm) + "—" + regionName(regs[1], vm);
    return regionName(regs[0], vm) + "等" + regs.length + "区";
  }

  function pickPalette(ev, regs, index) {
    if (isRailwayEvent(ev)) {
      var endpoints = typeof getRailwayEndpoints === "function" ? getRailwayEndpoints(ev, regs) : null;
      var routeKey = endpoints
        ? [endpoints.fromId, endpoints.toId].filter(Boolean).sort().join("+")
        : regs.slice().sort().join("+");
      if (!routeKey) routeKey = regs.slice().sort().join("+");
      if (routeKey.indexOf("industrial") !== -1 && routeKey.indexOf("agricultural") !== -1) {
        return PALETTES.railwayPrimary;
      }
      if (routeKey.indexOf("industrial") !== -1 && routeKey.indexOf("admin_commercial") !== -1) {
        return PALETTES.railwaySecondary;
      }
      var hash = 0;
      for (var k = 0; k < routeKey.length; k++) {
        hash = (hash * 31 + routeKey.charCodeAt(k)) | 0;
      }
      return Math.abs(hash) % 2 === 1 ? PALETTES.railwaySecondary : PALETTES.railwayPrimary;
    }
    if (isWeatherEvent(ev)) return PALETTES.weather;
    if (isTrulyNational(ev, regs)) return PALETTES.national;
    return PALETTES.regional;
  }

  function getRouteInfo(ev, vm, index) {
    var regs = regionIds(ev);
    var palette = pickPalette(ev, regs, index);
    var national = isTrulyNational(ev, regs);
    var routeCode = regs.length
      ? regs
          .map(function (id) {
            return REGION_META[id] ? REGION_META[id].short : regionName(id, vm).slice(0, 1);
          })
          .join("—")
      : national
      ? "全国"
      : "未披露";

    var tickPart = ev && ev.tick != null && ev.tick !== "" ? "第" + ev.tick + "日" : "";
    var regionText = formatRegionsLabel(ev, vm);
    var titleText = ev && ev.title ? String(ev.title).trim() : "重大事件";
    var ariaLabel = [tickPart, regionText, titleText].filter(Boolean).join(" · ");

    return {
      routeCode: routeCode,
      palette: palette,
      tickPart: tickPart,
      titleText: titleText,
      ariaLabel: ariaLabel,
      regionText: regionText,
      index: typeof index === "number" ? index : 0,
      eventId: ev && ev.id ? String(ev.id) : "",
      regions: regs,
      isNational: national
    };
  }

  function extractPolygonPoints(raw) {
    if (!raw) return [];
    var pts = [];
    function walk(node) {
      if (!Array.isArray(node) || !node.length) return;
      if (typeof node[0] === "number" && typeof node[1] === "number") {
        pts.push({ x: Number(node[1]), y: MAP_HEIGHT - Number(node[0]) });
        return;
      }
      if (node[0] && typeof node[0] === "object" && "lat" in node[0] && "lng" in node[0]) {
        for (var i = 0; i < node.length; i++) {
          pts.push({ x: Number(node[i].lng), y: MAP_HEIGHT - Number(node[i].lat) });
        }
        return;
      }
      for (var j = 0; j < node.length; j++) {
        walk(node[j]);
      }
    }
    walk(raw);
    return pts;
  }

  function getDistrictPoly(regionId) {
    var dict = typeof window !== "undefined" ? window.AtlasDistricts : null;
    if (!dict || !dict[regionId]) return [];
    return extractPolygonPoints(dict[regionId]);
  }

  function stableBoundaryAnchor(regionId, poly) {
    var base = REGION_META[regionId] || { x: MAP_WIDTH * 0.5, y: MAP_HEIGHT * 0.5 };
    if (!poly || !poly.length) return { x: base.x, y: base.y };
    var best = poly[0];
    var bestScore = Infinity;
    for (var i = 0; i < poly.length; i++) {
      var pt = poly[i];
      var dist = Math.hypot(pt.x - base.x, pt.y - base.y);
      var score = dist + pt.y * 0.04;
      if (score < bestScore) {
        bestScore = score;
        best = pt;
      }
    }
    return { x: best.x, y: best.y };
  }

  function insetEndpoint(fromPt, toPt, pullPx) {
    var dx = toPt.x - fromPt.x;
    var dy = toPt.y - fromPt.y;
    var len = Math.hypot(dx, dy) || 1;
    var ratio = Math.min(0.32, pullPx / len);
    return {
      x: fromPt.x + dx * ratio,
      y: fromPt.y + dy * ratio
    };
  }

  function getRailwayEndpoints(ev, regs) {
    var segs = ev && ev.evidence && Array.isArray(ev.evidence.segments) ? ev.evidence.segments : [];
    if (segs.length > 0 && segs[0]) {
      var s0 = segs[0];
      if (isKnownRegion(s0.from) && isKnownRegion(s0.to)) {
        return { fromId: s0.from, toId: s0.to };
      }
    }
    return {
      fromId: regs[0],
      toId: regs[1] || regs[0]
    };
  }

  function computePlacements(events, vm, selectedId) {
    var list = Array.isArray(events) ? events : extractEvents(vm);
    var locatable = list.filter(canLocate);
    var routeGroups = new Map();
    var areaGroups = new Map();

    for (var i = 0; i < locatable.length; i++) {
      var ev = locatable[i];
      var regs = regionIds(ev);

      if (isRailwayEvent(ev) && regs.length >= 2) {
        var endpoints = getRailwayEndpoints(ev, regs);
        var pairSorted = [endpoints.fromId, endpoints.toId].sort();
        var routeKey = pairSorted.join("+");
        if (!routeGroups.has(routeKey)) {
          routeGroups.set(routeKey, {
            key: routeKey,
            pairSorted: pairSorted,
            events: []
          });
        }
        routeGroups.get(routeKey).events.push(ev);
      } else {
        var areaKey = regs.slice().sort().join("+");
        if (!areaGroups.has(areaKey)) {
          areaGroups.set(areaKey, {
            key: areaKey,
            regions: regs.slice(),
            events: []
          });
        }
        areaGroups.get(areaKey).events.push(ev);
      }
    }

    var placements = [];
    var routeIndex = 0;

    routeGroups.forEach(function (grp) {
      var groupEvents = grp.events.slice();
      var latestRep = groupEvents[0];
      var selectedEv = selectedId
        ? groupEvents.find(function (e) {
            return e.id === selectedId;
          })
        : null;
      var rep = selectedEv || latestRep;
      var ep = getRailwayEndpoints(rep, grp.pairSorted);
      var pFrom = REGION_META[ep.fromId] || { x: MAP_WIDTH * 0.4, y: MAP_HEIGHT * 0.5 };
      var pTo = REGION_META[ep.toId] || { x: MAP_WIDTH * 0.6, y: MAP_HEIGHT * 0.5 };
      var start = insetEndpoint(pFrom, pTo, 34);
      var end = insetEndpoint(pTo, pFrom, 34);

      placements.push({
        id: rep.id,
        geometry: "route",
        regions: [ep.fromId, ep.toId],
        event: rep,
        events: groupEvents,
        count: grp.events.length,
        start: start,
        end: end,
        routeIndex: routeIndex++,
        selected: Boolean(selectedEv)
      });
    });

    areaGroups.forEach(function (grp) {
      var groupEvents = grp.events.slice();
      var latestRep = groupEvents[0];
      var selectedEv = selectedId
        ? groupEvents.find(function (e) {
            return e.id === selectedId;
          })
        : null;
      var rep = selectedEv || latestRep;
      var polygons = grp.regions.map(function (rid) {
        return {
          regionId: rid,
          points: getDistrictPoly(rid)
        };
      });

      var primaryRid = grp.regions[0];
      var primaryPoly = (polygons[0] && polygons[0].points) || [];
      var anchor = stableBoundaryAnchor(primaryRid, primaryPoly);
      var base = REGION_META[primaryRid] || { x: MAP_WIDTH * 0.5, y: MAP_HEIGHT * 0.5 };
      var vx = anchor.x - base.x;
      var vy = anchor.y - base.y;
      var vlen = Math.hypot(vx, vy) || 1;
      var glyph = {
        x: anchor.x + (vx / vlen) * 14,
        y: anchor.y + (vy / vlen) * 14
      };

      placements.push({
        id: rep.id,
        geometry: "area",
        regions: grp.regions.slice(),
        event: rep,
        events: groupEvents,
        count: grp.events.length,
        polygons: polygons,
        poly: primaryPoly,
        anchor: anchor,
        glyph: glyph,
        selected: Boolean(selectedEv)
      });
    });

    // SELECTED > latest
    placements.sort(function (a, b) {
      var selDiff = Number(Boolean(b.selected)) - Number(Boolean(a.selected));
      if (selDiff !== 0) return selDiff;
      var orderDiff = getSortOrder(b.event) - getSortOrder(a.event);
      if (orderDiff !== 0) return orderDiff;
      return compareOlderId(a.event, b.event);
    });

    return placements;
  }

  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] != null) el.setAttribute(k, String(attrs[k]));
      });
    }
    return el;
  }

  function attachInteractiveHandlers(targetEl, groupEl, item, vm, onSelect) {
    var info = getRouteInfo(item.event, vm, item.routeIndex);
    var scopeLabel = isTrulyNational(item.event, item.regions) ? "全国" : "地区";
    var countLabel = item.count > 1 ? " · 共" + item.count + "条" : "";
    var titleStr = info.regionText + "（" + scopeLabel + countLabel + "）：" + info.titleText;

    groupEl.setAttribute("role", "button");
    groupEl.setAttribute("tabindex", "0");
    groupEl.setAttribute("data-event-id", item.id);
    groupEl.setAttribute("data-geometry", item.geometry);
    groupEl.setAttribute("data-regions", item.regions.join(" "));
    groupEl.setAttribute("aria-pressed", item.selected ? "true" : "false");
    groupEl.setAttribute("aria-label", titleStr + " · " + info.ariaLabel);

    var titleNode = groupEl.querySelector("title");
    if (!titleNode) {
      titleNode = svgEl("title");
      groupEl.appendChild(titleNode);
    }
    titleNode.textContent = titleStr;

    function trigger(e) {
      if (e && typeof e.stopPropagation === "function") e.stopPropagation();
      if (typeof onSelect === "function") onSelect(item.event, item);
    }

    if (targetEl && typeof targetEl.addEventListener === "function") {
      targetEl.addEventListener("click", trigger);
    }
    if (!groupEl.dataset.keydownBound) {
      groupEl.dataset.keydownBound = "1";
      groupEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          trigger(e);
        }
      });
    }
  }

  function renderRoutePlacement(item, vm, onSelect) {
    var info = getRouteInfo(item.event, vm, item.routeIndex);
    var strokeW = item.selected ? "3" : "2";
    var dx = item.end.x - item.start.x;
    var dy = item.end.y - item.start.y;
    var len = Math.hypot(dx, dy) || 1;
    var nx = -dy / len;
    var ny = dx / len;
    var barHalf = item.selected ? 8 : 6;
    var angle = (Math.atan2(dy, dx) * 180) / Math.PI;

    var g = svgEl("g", {
      "pointer-events": "none"
    });

    var hitLine = svgEl("line", {
      x1: item.start.x.toFixed(1),
      y1: item.start.y.toFixed(1),
      x2: item.end.x.toFixed(1),
      y2: item.end.y.toFixed(1),
      stroke: "transparent",
      "stroke-width": "14",
      "vector-effect": "non-scaling-stroke",
      fill: "none",
      "pointer-events": "stroke",
      style: "cursor:pointer;"
    });

    var visLine = svgEl("line", {
      x1: item.start.x.toFixed(1),
      y1: item.start.y.toFixed(1),
      x2: item.end.x.toFixed(1),
      y2: item.end.y.toFixed(1),
      stroke: info.palette.stroke,
      "stroke-width": strokeW,
      "stroke-dasharray": info.palette.dash,
      "vector-effect": "non-scaling-stroke",
      fill: "none",
      "pointer-events": "none"
    });

    // Dual end-bars indicating schematic railway with real direction endpoints
    var startBar = svgEl("line", {
      x1: (item.start.x - nx * barHalf).toFixed(1),
      y1: (item.start.y - ny * barHalf).toFixed(1),
      x2: (item.start.x + nx * barHalf).toFixed(1),
      y2: (item.start.y + ny * barHalf).toFixed(1),
      stroke: info.palette.stroke,
      "stroke-width": strokeW,
      "vector-effect": "non-scaling-stroke",
      "pointer-events": "none"
    });

    var endBar = svgEl("line", {
      x1: (item.end.x - nx * barHalf).toFixed(1),
      y1: (item.end.y - ny * barHalf).toFixed(1),
      x2: (item.end.x + nx * barHalf).toFixed(1),
      y2: (item.end.y + ny * barHalf).toFixed(1),
      stroke: info.palette.stroke,
      "stroke-width": strokeW,
      "vector-effect": "non-scaling-stroke",
      "pointer-events": "none"
    });

    // Subtle directional tick near target end (avoiding solid single-direction arrow block)
    var dirTick = svgEl("polyline", {
      points: "-5,-3.5 0,0 -5,3.5",
      fill: "none",
      stroke: info.palette.stroke,
      "stroke-width": strokeW,
      "vector-effect": "non-scaling-stroke",
      "pointer-events": "none",
      transform: "translate(" + item.end.x.toFixed(1) + "," + item.end.y.toFixed(1) + ") rotate(" + angle.toFixed(1) + ")"
    });

    g.appendChild(hitLine);
    g.appendChild(visLine);
    g.appendChild(startBar);
    g.appendChild(endBar);
    g.appendChild(dirTick);

    attachInteractiveHandlers(hitLine, g, item, vm, onSelect);
    return g;
  }

  function renderAreaPlacement(item, vm, onSelect) {
    var info = getRouteInfo(item.event, vm, item.routeIndex);
    var g = svgEl("g", {
      "pointer-events": "none"
    });

    var polys = Array.isArray(item.polygons) && item.polygons.length ? item.polygons : [{ points: item.poly || [] }];
    var primaryHitTarget = null;

    for (var i = 0; i < polys.length; i++) {
      var pts = polys[i].points;
      if (!pts || pts.length < 3) continue;
      var ptsAttr = pts
        .map(function (p) {
          return p.x.toFixed(1) + "," + p.y.toFixed(1);
        })
        .join(" ");

      // Fill shape is pointer-events="none" so interior clicks pass through to underlying region
      var fillPoly = svgEl("polygon", {
        points: ptsAttr,
        fill: info.palette.fill,
        "fill-opacity": item.selected ? "0.16" : "0.07",
        stroke: "none",
        "pointer-events": "none"
      });

      var visBorder = svgEl("polygon", {
        points: ptsAttr,
        fill: "none",
        stroke: info.palette.stroke,
        "stroke-width": item.selected ? "2.4" : "1.5",
        "stroke-dasharray": info.palette.dash,
        "vector-effect": "non-scaling-stroke",
        "pointer-events": "none"
      });

      // Boundary-only hit path with non-scaling stroke
      var hitBorder = svgEl("polygon", {
        points: ptsAttr,
        fill: "none",
        stroke: "transparent",
        "stroke-width": "14",
        "vector-effect": "non-scaling-stroke",
        "pointer-events": "stroke",
        style: "cursor:pointer;"
      });

      if (!primaryHitTarget) primaryHitTarget = hitBorder;

      g.appendChild(fillPoly);
      g.appendChild(visBorder);
      g.appendChild(hitBorder);
    }

    // Short pixel callout / weather glyph along boundary
    var badgeGroup = svgEl("g", {
      "pointer-events": "auto",
      style: "cursor:pointer;"
    });

    var connector = svgEl("line", {
      x1: item.anchor.x.toFixed(1),
      y1: item.anchor.y.toFixed(1),
      x2: item.glyph.x.toFixed(1),
      y2: item.glyph.y.toFixed(1),
      stroke: info.palette.stroke,
      "stroke-width": "1.5",
      "vector-effect": "non-scaling-stroke",
      "pointer-events": "none"
    });

    var badgeCircle = svgEl("circle", {
      cx: item.glyph.x.toFixed(1),
      cy: item.glyph.y.toFixed(1),
      r: item.selected ? "8.5" : "7.5",
      fill: info.palette.fill,
      stroke: info.palette.stroke,
      "stroke-width": item.selected ? "2.2" : "1.5",
      "vector-effect": "non-scaling-stroke",
      "pointer-events": "auto"
    });

    var badgeText = svgEl("text", {
      x: item.glyph.x.toFixed(1),
      y: (item.glyph.y + 3).toFixed(1),
      "text-anchor": "middle",
      "font-size": "8.5",
      fill: info.palette.text,
      "pointer-events": "none"
    });
    badgeText.textContent = isWeatherEvent(item.event) ? "¤" : info.routeCode.slice(0, 1);

    badgeGroup.appendChild(connector);
    badgeGroup.appendChild(badgeCircle);
    badgeGroup.appendChild(badgeText);
    g.appendChild(badgeGroup);

    attachInteractiveHandlers(g, g, item, vm, onSelect);

    return g;
  }

  function renderPlacement(item, vm, onSelect) {
    if (item.geometry === "route") {
      return renderRoutePlacement(item, vm, onSelect);
    }
    return renderAreaPlacement(item, vm, onSelect);
  }

  function ensureMarkersLayer(svg, providedLayer) {
    if (providedLayer && providedLayer.nodeType === 1) {
      return providedLayer;
    }
    if (svg && svg.querySelector) {
      var existing = svg.querySelector("#event-markers-layer");
      if (existing) return existing;
    }
    var created = svgEl("g", {
      id: "event-markers-layer",
      "pointer-events": "none"
    });
    if (svg && typeof svg.appendChild === "function") {
      svg.appendChild(created);
    }
    return created;
  }

  function buildGeometrySignature(placements, selectedEventId) {
    return JSON.stringify({
      selected: selectedEventId || null,
      items: placements.map(function (p) {
        return {
          id: p.id,
          geometry: p.geometry,
          regions: p.regions,
          count: p.count,
          selected: Boolean(p.selected),
          evIds: p.events.map(function (e) {
            return e.id;
          })
        };
      })
    });
  }

  function renderStudioMarkers(params) {
    var opts = params && typeof params === "object" ? params : {};
    var svg = opts.svg || null;
    var vm = opts.vm;
    var selectedEventId = opts.selectedEventId != null ? opts.selectedEventId : opts.selectedId;
    var onSelectEvent = opts.onSelectEvent || opts.onSelect;

    var layer = ensureMarkersLayer(svg, opts.layer);
    if (!layer) return null;

    var events = extractEvents(vm);
    var placements = computePlacements(events, vm, selectedEventId);
    var sig = buildGeometrySignature(placements, selectedEventId);

    if (layer.getAttribute("data-render-sig") === sig) {
      return layer;
    }

    layer.setAttribute("data-render-sig", sig);
    while (layer.firstChild) {
      layer.removeChild(layer.firstChild);
    }

    for (var i = 0; i < placements.length; i++) {
      layer.appendChild(renderPlacement(placements[i], vm, onSelectEvent));
    }

    return layer;
  }

  function mountAtlasMarkers(params) {
    var opts = params && typeof params === "object" ? params : {};
    var map = opts.map;
    var onNavigateEvent = opts.onNavigateEvent;

    var svg = svgEl("svg", {
      xmlns: SVG_NS,
      viewBox: "0 0 " + MAP_WIDTH + " " + MAP_HEIGHT,
      width: MAP_WIDTH,
      height: MAP_HEIGHT,
      "data-atlas-markers": "true",
      style: "width:" + MAP_WIDTH + "px;height:" + MAP_HEIGHT + "px;pointer-events:none;overflow:visible;"
    });

    var layer = svgEl("g", {
      id: "event-markers-layer",
      "pointer-events": "none"
    });
    svg.appendChild(layer);

    var currentVm = null;
    var currentTopic = null;
    var currentSelectedId = null;
    var overlay = null;
    var paneName = "atlasIncidentMarkersPane_" + (++atlasInstanceCounter);

    function handleAtlasSelect(ev) {
      if (typeof onNavigateEvent === "function") {
        onNavigateEvent({
          eventId: ev && ev.id ? ev.id : null,
          region: null,
          topic: currentTopic != null ? currentTopic : null,
          sessionId: currentVm && currentVm.sessionId != null ? currentVm.sessionId : null
        });
      }
    }

    function syncMarkers() {
      renderStudioMarkers({
        svg: svg,
        layer: layer,
        vm: currentVm,
        selectedEventId: currentSelectedId,
        onSelectEvent: handleAtlasSelect
      });
    }

    function reposition() {}

    if (map && typeof map.createPane === "function" && typeof window !== "undefined" && window.L && typeof window.L.svgOverlay === "function") {
      var pane = map.createPane(paneName);
      if (pane) {
        pane.style.zIndex = "430";
        pane.style.pointerEvents = "none";
      }
      overlay = window.L.svgOverlay(svg, [[0, 0], [MAP_HEIGHT, MAP_WIDTH]], {
        pane: paneName,
        interactive: true
      }).addTo(map);
    }

    if (map && typeof map.on === "function") {
      map.on("zoomend moveend viewreset", reposition);
    }

    syncMarkers();

    return {
      update: function (vm, topic, selectedEventId) {
        currentVm = vm;
        if (arguments.length >= 2) {
          currentTopic = topic;
        }
        if (arguments.length >= 3) {
          currentSelectedId = selectedEventId;
        }
        syncMarkers();
      },
      reposition: reposition,
      setSelected: function (id) {
        currentSelectedId = id;
        syncMarkers();
      },
      destroy: function () {
        if (map && typeof map.off === "function") {
          map.off("zoomend moveend viewreset", reposition);
        }
        if (overlay && map && typeof map.removeLayer === "function") {
          map.removeLayer(overlay);
        }
        if (svg && svg.parentNode) {
          svg.parentNode.removeChild(svg);
        }
      }
    };
  }

  window.IncidentMarkers = {
    extractEvents: extractEvents,
    regionIds: regionIds,
    canLocate: canLocate,
    regionName: regionName,
    formatRegionsLabel: formatRegionsLabel,
    getRouteInfo: getRouteInfo,
    computePlacements: computePlacements,
    renderStudioMarkers: renderStudioMarkers,
    mountAtlasMarkers: mountAtlasMarkers
  };
})();
