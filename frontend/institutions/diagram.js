(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const CANONICAL_SYSTEMS = [
    { key: 'central-politics', match: ['中央政治', '中央政治系统'], label: '中央政治系统', accent: '#9e382b', tint: '#f7ece8', border: '#b65b4d', badgeBg: '#9e382b' },
    { key: 'administration', match: ['行政管理', '行政管理系统'], label: '行政管理系统', accent: '#2f5c85', tint: '#eaf0f6', border: '#557fa3', badgeBg: '#2f5c85' },
    { key: 'supervision-stats', match: ['监督统计', '监督统计系统'], label: '监督统计系统', accent: '#7d3350', tint: '#f5ebef', border: '#9e5873', badgeBg: '#7d3350' },
    { key: 'local-governance', match: ['地方治理', '地方治理系统'], label: '地方治理系统', accent: '#2b6e63', tint: '#e9f3f0', border: '#4e8d82', badgeBg: '#2b6e63' },
    { key: 'economic-orgs', match: ['经济组织', '经济组织系统'], label: '经济组织系统', accent: '#9c6a1c', tint: '#f7f0e2', border: '#b9893d', badgeBg: '#9c6a1c' },
    { key: 'social-strata', match: ['社会阶层', '社会阶层系统'], label: '社会阶层系统', accent: '#564d7a', tint: '#efedf6', border: '#786f9c', badgeBg: '#564d7a' }
  ];

  const EXTRA_THEMES = [
    { accent: '#4d6438', tint: '#eef2e8', border: '#6f8758', badgeBg: '#4d6438' },
    { accent: '#8a4b24', tint: '#f6ede6', border: '#ab6c44', badgeBg: '#8a4b24' },
    { accent: '#355c6b', tint: '#e9f1f4', border: '#577e8d', badgeBg: '#355c6b' }
  ];

  const EDGE_COLORS = {
    trade: '#2b6e63',
    funding: '#9c6a1c',
    decree: '#9e382b',
    proposal: '#2f5c85',
    counter: '#6c4675',
    arbitration: '#7d3350',
    authority: '#6f533c',
    other: '#4d5753'
  };

  const viewStates = new WeakMap();

  function getViewState(container) {
    let st = viewStates.get(container);
    if (!st) {
      st = {
        scale: 1,
        tx: 0,
        ty: 0,
        userTransformed: false,
        searchQuery: '',
        collapsedGroups: new Set(),
        showOverviewStrip: false,
        lastSignature: '',
        lastWidth: 0,
        lastHeight: 0
      };
      viewStates.set(container, st);
    }
    return st;
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === 'text') node.textContent = String(v);
      else if (k === 'className') node.className = String(v);
      else if (k === 'hidden') node.hidden = Boolean(v);
      else node.setAttribute(k, String(v));
    }
    for (const c of children) {
      if (c !== null && c !== undefined) {
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  function svgEl(tag, attrs = {}, children = []) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    for (const c of children) {
      if (c !== null && c !== undefined) {
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      }
    }
    return node;
  }

  function resolveSystemTheme(groupName, index) {
    const g = String(groupName || '').trim();
    for (const sys of CANONICAL_SYSTEMS) {
      if (sys.match.some((m) => g === m || g.includes(m) || m.includes(g))) {
        return {
          key: sys.key,
          title: g || sys.label,
          accent: sys.accent,
          tint: sys.tint,
          border: sys.border,
          badgeBg: sys.badgeBg
        };
      }
    }
    let h = index;
    for (let i = 0; i < g.length; i += 1) h = (h * 31 + g.charCodeAt(i)) >>> 0;
    const fb = EXTRA_THEMES[h % EXTRA_THEMES.length];
    return {
      key: `sys-${h}`,
      title: g || '未命名系统',
      accent: fb.accent,
      tint: fb.tint,
      border: fb.border,
      badgeBg: fb.badgeBg
    };
  }

  function orderSystemGroups(groupMap) {
    const ordered = [];
    const used = new Set();

    for (const sys of CANONICAL_SYSTEMS) {
      for (const [gName] of groupMap.entries()) {
        if (used.has(gName)) continue;
        const clean = String(gName || '').trim();
        if (sys.match.some((m) => clean === m || clean.includes(m) || m.includes(clean))) {
          ordered.push(gName);
          used.add(gName);
        }
      }
    }

    for (const [gName] of groupMap.entries()) {
      if (!used.has(gName)) {
        ordered.push(gName);
        used.add(gName);
      }
    }
    return ordered;
  }

  function wrapLines(text, maxCharsPerLine = 8, maxLines = 3) {
    const str = String(text || '').trim();
    if (!str) return ['未命名机构'];
    if (str.length <= maxCharsPerLine) return [str];

    const lines = [];
    let cursor = 0;
    while (cursor < str.length && lines.length < maxLines) {
      if (lines.length === maxLines - 1 && str.length - cursor > maxCharsPerLine) {
        lines.push(`${str.slice(cursor, cursor + maxCharsPerLine - 1)}…`);
        break;
      }
      lines.push(str.slice(cursor, cursor + maxCharsPerLine));
      cursor += maxCharsPerLine;
    }
    return lines;
  }

  function buildInstitutionIcon(agentOrId, color, cx, cy, size = 18) {
    const id = String(agentOrId?.id || agentOrId || '').toLowerCase();
    const name = String(agentOrId?.name || agentOrId || '');
    const key = `${id} ${name}`;
    const half = size / 2;
    const x0 = cx - half;
    const y0 = cy - half;
    const g = svgEl('g', {
      transform: `translate(${x0.toFixed(1)}, ${y0.toFixed(1)})`,
      fill: 'none',
      stroke: color,
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round'
    });

    const mark = (d) => svgEl('path', { d });
    const circle = (r, cOffsetX = half, cOffsetY = half) =>
      svgEl('circle', { cx: cOffsetX, cy: cOffsetY, r });
    const rect = (rx, ry, rw, rh) =>
      svgEl('rect', { x: rx, y: ry, width: rw, height: rh, rx: '1.5' });

    if (key.includes('政治局') || key.includes('politburo')) {
      g.appendChild(circle(size * 0.42));
      g.appendChild(mark(`M ${half} ${size * 0.16} L ${half * 1.22} ${size * 0.42} L ${size * 0.84} ${half} L ${half * 1.22} ${size * 0.58} L ${half} ${size * 0.84} L ${half * 0.78} ${size * 0.58} L ${size * 0.16} ${half} L ${half * 0.78} ${size * 0.42} Z`));
    } else if (key.includes('办公厅') || key.includes('general_office')) {
      g.appendChild(rect(size * 0.2, size * 0.16, size * 0.6, size * 0.68));
      g.appendChild(mark(`M ${size * 0.34} ${size * 0.38} H ${size * 0.66} M ${size * 0.34} ${size * 0.54} H ${size * 0.66} M ${size * 0.34} ${size * 0.7} H ${size * 0.54}`));
    } else if (key.includes('组织部') || key.includes('organization')) {
      g.appendChild(circle(size * 0.16, half, size * 0.34));
      g.appendChild(mark(`M ${size * 0.24} ${size * 0.82} C ${size * 0.26} ${size * 0.58}, ${size * 0.74} ${size * 0.58}, ${size * 0.76} ${size * 0.82}`));
    } else if (key.includes('财经') || key.includes('finance_comm')) {
      g.appendChild(mark(`M ${size * 0.22} ${size * 0.76} V ${size * 0.52} M ${half} ${size * 0.76} V ${size * 0.34} M ${size * 0.78} ${size * 0.76} V ${size * 0.22} M ${size * 0.18} ${size * 0.76} H ${size * 0.82}`));
    } else if (key.includes('国务院') || key.includes('state_council')) {
      g.appendChild(mark(`M ${size * 0.16} ${size * 0.4} L ${half} ${size * 0.18} L ${size * 0.84} ${size * 0.4} Z M ${size * 0.26} ${size * 0.4} V ${size * 0.74} M ${half} ${size * 0.4} V ${size * 0.74} M ${size * 0.74} ${size * 0.4} V ${size * 0.74} M ${size * 0.16} ${size * 0.82} H ${size * 0.84}`));
    } else if (key.includes('发改') || key.includes('ndrc')) {
      g.appendChild(circle(size * 0.38));
      g.appendChild(mark(`M ${half} ${size * 0.24} V ${half} L ${size * 0.68} ${size * 0.62}`));
    } else if (key.includes('财政') || key.includes('treasury') || key.includes('mof') || key.includes('国库')) {
      g.appendChild(rect(size * 0.18, size * 0.26, size * 0.64, size * 0.5));
      g.appendChild(circle(size * 0.13, half, half));
    } else if (key.includes('人民银行') || key.includes('pboc') || key.includes('银行') || key.includes('bank')) {
      g.appendChild(circle(size * 0.38));
      g.appendChild(mark(`M ${size * 0.32} ${size * 0.42} H ${size * 0.68} M ${size * 0.32} ${size * 0.56} H ${size * 0.68} M ${half} ${size * 0.28} V ${size * 0.72}`));
    } else if (key.includes('工信') || key.includes('工业') || key.includes('miit') || key.includes('国企') || key.includes('soe')) {
      g.appendChild(rect(size * 0.22, size * 0.44, size * 0.56, size * 0.38));
      g.appendChild(mark(`M ${size * 0.22} ${size * 0.44} L ${size * 0.42} ${size * 0.26} V ${size * 0.44} L ${size * 0.62} ${size * 0.26} V ${size * 0.44}`));
    } else if (key.includes('农业') || key.includes('农民') || key.includes('mara') || key.includes('farmer') || key.includes('agri')) {
      g.appendChild(mark(`M ${half} ${size * 0.82} V ${size * 0.26} M ${half} ${size * 0.52} C ${size * 0.25} ${size * 0.48}, ${size * 0.25} ${size * 0.28}, ${half} ${size * 0.32} M ${half} ${size * 0.66} C ${size * 0.75} ${size * 0.62}, ${size * 0.75} ${size * 0.42}, ${half} ${size * 0.46}`));
    } else if (key.includes('商务') || key.includes('商业') || key.includes('mofcom') || key.includes('commerce')) {
      g.appendChild(mark(`M ${size * 0.2} ${size * 0.38} H ${size * 0.8} L ${size * 0.66} ${size * 0.22} M ${size * 0.8} ${size * 0.62} H ${size * 0.2} L ${size * 0.34} ${size * 0.78}`));
    } else if (key.includes('人社') || key.includes('人力资源') || key.includes('工人') || key.includes('mohrss') || key.includes('worker')) {
      g.appendChild(mark(`M ${size * 0.24} ${size * 0.68} L ${size * 0.58} ${size * 0.34} M ${size * 0.52} ${size * 0.24} C ${size * 0.64} ${size * 0.2}, ${size * 0.78} ${size * 0.34}, ${size * 0.74} ${size * 0.46} L ${size * 0.62} ${size * 0.38} Z M ${size * 0.2} ${size * 0.76} L ${size * 0.32} ${size * 0.64}`));
    } else if (key.includes('民政') || key.includes('mca')) {
      g.appendChild(mark(`M ${half} ${size * 0.78} C ${size * 0.2} ${size * 0.58}, ${size * 0.2} ${size * 0.26}, ${half} ${size * 0.38} C ${size * 0.8} ${size * 0.26}, ${size * 0.8} ${size * 0.58}, ${half} ${size * 0.78} Z`));
    } else if (key.includes('自然资源') || key.includes('mnr')) {
      g.appendChild(mark(`M ${size * 0.16} ${size * 0.76} L ${size * 0.46} ${size * 0.32} L ${size * 0.66} ${size * 0.62} L ${size * 0.76} ${size * 0.46} L ${size * 0.88} ${size * 0.76} Z`));
    } else if (key.includes('生态') || key.includes('环境') || key.includes('mee')) {
      g.appendChild(mark(`M ${size * 0.24} ${size * 0.74} C ${size * 0.24} ${size * 0.34}, ${size * 0.64} ${size * 0.22}, ${size * 0.78} ${size * 0.24} C ${size * 0.78} ${size * 0.62}, ${size * 0.52} ${size * 0.74}, ${size * 0.24} ${size * 0.74} Z M ${size * 0.24} ${size * 0.74} L ${size * 0.62} ${size * 0.38}`));
    } else if (key.includes('国资') || key.includes('sasac')) {
      g.appendChild(rect(size * 0.22, size * 0.24, size * 0.56, size * 0.52));
      g.appendChild(mark(`M ${size * 0.36} ${size * 0.5} L ${size * 0.48} ${size * 0.62} L ${size * 0.66} ${size * 0.38}`));
    } else if (key.includes('纪委') || key.includes('监委') || key.includes('ccdi')) {
      g.appendChild(mark(`M ${half} ${size * 0.18} L ${size * 0.78} ${size * 0.28} V ${size * 0.52} C ${size * 0.78} ${size * 0.7}, ${half} ${size * 0.84}, ${half} ${size * 0.84} C ${half} ${size * 0.84}, ${size * 0.22} ${size * 0.7}, ${size * 0.22} ${size * 0.52} V ${size * 0.28} Z`));
    } else if (key.includes('审计') || key.includes('audit')) {
      g.appendChild(circle(size * 0.24, size * 0.44, size * 0.44));
      g.appendChild(mark(`M ${size * 0.62} ${size * 0.62} L ${size * 0.8} ${size * 0.8}`));
    } else if (key.includes('统计') || key.includes('stats')) {
      g.appendChild(mark(`M ${size * 0.24} ${size * 0.76} V ${size * 0.48} M ${size * 0.46} ${size * 0.76} V ${size * 0.28} M ${size * 0.68} ${size * 0.76} V ${size * 0.4}`));
    } else if (key.includes('民营') || key.includes('private') || key.includes('资本') || key.includes('capital')) {
      g.appendChild(mark(`M ${half} ${size * 0.18} L ${size * 0.82} ${half} L ${half} ${size * 0.82} L ${size * 0.18} ${half} Z`));
    } else {
      g.appendChild(rect(size * 0.22, size * 0.22, size * 0.56, size * 0.56));
      g.appendChild(circle(size * 0.12));
    }

    return g;
  }

function computePedigreeLayout(agents, edges, isCompact) {
  const groupMap = new Map();
  for (const a of agents || []) {
    if (!a || !a.id) continue;
    const g = a.group || '未分组系统';
    if (!groupMap.has(g)) groupMap.set(g, []);
    groupMap.get(g).push(a);
  }

  const orderedGroups = orderSystemGroups(groupMap);
  const systemBlocks = [];
  const nodeRects = new Map();

  const boardW = isCompact ? 760 : 1380;
  const marginX = isCompact ? 18 : 28;
  const trunkX = Math.round(boardW / 2);
  const pairGapX = isCompact ? 16 : 34;
  const halfSpanW = Math.floor((boardW - marginX * 2 - pairGapX) / 2);

  const topTitleY = isCompact ? 34 : 38;
  const rootStartY = isCompact ? 62 : 68;
  const pairGapY = isCompact ? 18 : 16;
  const blockHeaderH = isCompact ? 28 : 26;
  const blockPadX = isCompact ? 8 : 10;
  const blockPadY = isCompact ? 8 : 8;
  const cardGapX = isCompact ? 6 : 8;
  const cardGapY = isCompact ? 6 : 7;

  // Pair 6 systems into 3 left-right symmetric rows (left: even idx, right: odd idx)
  const pairCount = Math.ceil(orderedGroups.length / 2);
  let cursorY = rootStartY;
  const pairRows = [];

  for (let p = 0; p < pairCount; p++) {
    const leftIdx = p * 2;
    const rightIdx = p * 2 + 1;
    const pairItems = [leftIdx, rightIdx].filter((i) => i < orderedGroups.length);

    let maxRowH = 0;
    const rowSpecs = [];

    for (const gIdx of pairItems) {
      const groupName = orderedGroups[gIdx];
      const members = groupMap.get(groupName) || [];
      const theme = resolveSystemTheme(groupName, gIdx);
      const side = gIdx % 2 === 0 ? 'left' : 'right';

      let cols;
      if (isCompact) {
        cols = members.length <= 1 ? 1 : 2;
      } else if (members.length >= 10) {
        cols = 3; // 行政管理 12 -> 3列4行
      } else if (members.length >= 4) {
        cols = 2;
      } else {
        cols = Math.max(1, members.length);
      }

      const cardW = Math.max(
        78,
        Math.floor((halfSpanW - blockPadX * 2 - cardGapX * (cols - 1)) / cols)
      );
      const maxCharsPerLine = Math.max(4, Math.floor((cardW - 30) / 12.5));
      const wrappedMembers = members.map((m) => wrapLines(m.name, maxCharsPerLine, 2));
      const maxLines = wrappedMembers.reduce((acc, lines) => Math.max(acc, lines.length), 1);
      const cardH = isCompact
        ? Math.max(36, 16 + maxLines * 13)
        : Math.max(34, 15 + maxLines * 13);

      const rows = Math.ceil(members.length / cols);
      const blkH = blockHeaderH + blockPadY * 2 + rows * cardH + Math.max(0, rows - 1) * cardGapY;
      maxRowH = Math.max(maxRowH, blkH);
      rowSpecs.push({ gIdx, side, groupName, members, theme, cols, cardW, cardH, rows, blkH, wrappedMembers });
    }

    const rowY = cursorY;
    for (const spec of rowSpecs) {
      const blkX = spec.side === 'left' ? marginX : trunkX + pairGapX / 2;
      const blkY = rowY;
      const blkH = maxRowH; // symmetric alignment per pair row

      const block = {
        key: spec.theme.key,
        groupName: spec.groupName,
        title: spec.theme.title,
        count: spec.members.length,
        theme: spec.theme,
        side: spec.side,
        pairIndex: p,
        x: blkX,
        y: blkY,
        w: halfSpanW,
        h: blkH,
        headerH: blockHeaderH,
        branchAnchorX: spec.side === 'left' ? blkX + halfSpanW : blkX,
        branchAnchorY: blkY + blockHeaderH / 2,
        cards: []
      };

      spec.members.forEach((agent, idx) => {
        const r = Math.floor(idx / spec.cols);
        const c = idx % spec.cols;
        const rowItems = r === spec.rows - 1 ? spec.members.length - r * spec.cols : spec.cols;
        const rowW = rowItems * spec.cardW + (rowItems - 1) * cardGapX;
        const startX = blkX + blockPadX + Math.max(0, (halfSpanW - blockPadX * 2 - rowW) / 2);

        const cx = startX + c * (spec.cardW + cardGapX);
        const cy = blkY + blockHeaderH + blockPadY + r * (spec.cardH + cardGapY);

        const rectInfo = {
          id: agent.id,
          agent,
          groupName: spec.groupName,
          theme: spec.theme,
          side: spec.side,
          x: cx,
          y: cy,
          w: spec.cardW,
          h: spec.cardH,
          cx: cx + spec.cardW / 2,
          cy: cy + spec.cardH / 2,
          lines: spec.wrappedMembers[idx],
          isExternal: false
        };
        block.cards.push(rectInfo);
        nodeRects.set(agent.id, rectInfo);
      });

      systemBlocks.push(block);
    }

    pairRows.push({
      pairIndex: p,
      y: rowY,
      h: maxRowH,
      midY: rowY + blockHeaderH / 2
    });
    cursorY += maxRowH + pairGapY;
  }

  const trunkEndY =
    pairRows.length > 0 ? pairRows[pairRows.length - 1].midY : rootStartY + 40;

  // External endpoints (only when edges reference non-roster ids)
  const externalMap = new Map();
  for (const e of edges || []) {
    if (!e) continue;
    if (e.from && !nodeRects.has(e.from) && !externalMap.has(e.from)) {
      externalMap.set(e.from, { id: e.from, name: e.fromName || e.from });
    }
    if (e.to && !nodeRects.has(e.to) && !externalMap.has(e.to)) {
      externalMap.set(e.to, { id: e.to, name: e.toName || e.to });
    }
  }

  let externalZone = null;
  const externalItems = Array.from(externalMap.values());
  if (externalItems.length > 0) {
    const extCols = Math.min(4, externalItems.length);
    const extCardW = Math.floor((boardW - marginX * 2 - cardGapX * (extCols - 1)) / extCols);
    const extCardH = 40;
    const extRows = Math.ceil(externalItems.length / extCols);
    const extH = 26 + blockPadY * 2 + extRows * extCardH + Math.max(0, extRows - 1) * cardGapY;

    externalZone = {
      x: marginX,
      y: cursorY + 4,
      w: boardW - marginX * 2,
      h: extH,
      cards: []
    };

    externalItems.forEach((ext, idx) => {
      const r = Math.floor(idx / extCols);
      const c = idx % extCols;
      const cx = marginX + blockPadX + c * (extCardW + cardGapX);
      const cy = externalZone.y + 26 + blockPadY + r * (extCardH + cardGapY);
      const info = {
        id: ext.id,
        agent: { id: ext.id, name: ext.name, group: '外部往来端点（非在册主体）' },
        groupName: '外部往来端点（非在册主体）',
        theme: {
          key: 'external-endpoint',
          title: '外部往来端点',
          accent: '#6e5330',
          tint: '#f6f1e4',
          border: '#b6a382',
          badgeBg: '#6e5330'
        },
        x: cx,
        y: cy,
        w: extCardW,
        h: extCardH,
        cx: cx + extCardW / 2,
        cy: cy + extCardH / 2,
        lines: wrapLines(ext.name, Math.max(6, Math.floor((extCardW - 34) / 13)), 2),
        isExternal: true
      };
      externalZone.cards.push(info);
      nodeRects.set(ext.id, info);
    });

    cursorY = externalZone.y + extH + 14;
  }

  const totalH = Math.max(isCompact ? 520 : 760, cursorY + 18);
  return {
    boardW,
    totalH,
    trunkX,
    topTitleY,
    rootStartY,
    trunkEndY,
    pairRows,
    systemBlocks,
    externalZone,
    nodeRects,
    isCompact: Boolean(isCompact)
  };
}

function appendPedigreeRoot(panGroup, layout, total, flowCount, authorityMode, networkNotice) {
  if (!panGroup || !layout) return;
  panGroup.querySelectorAll('.pedigree-root-layer').forEach((n) => n.remove());

  const ink = '#2b2218';
  const branchInk = '#6d5b45';
  const paperTint = '#fbf7ee';
  const eventInk = '#9e2a2b'; // Distinct from organizational branch lines

  const gRoot = svgEl('g', { class: 'pedigree-root-layer' });

  // Subtle warm paper base sheet
  gRoot.appendChild(
    svgEl('rect', {
      x: 8,
      y: 8,
      width: layout.boardW - 16,
      height: layout.totalH - 16,
      rx: 6,
      fill: paperTint,
      stroke: '#c9b89b',
      'stroke-width': 1.2
    })
  );

  // Centered chart title above central trunk
  const titleW = layout.isCompact ? 340 : 420;
  const titleH = layout.isCompact ? 30 : 34;
  const titleX = layout.trunkX - titleW / 2;
  const titleY = 14;

  gRoot.appendChild(
    svgEl('rect', {
      x: titleX,
      y: titleY,
      width: titleW,
      height: titleH,
      rx: 4,
      fill: '#f3ead8',
      stroke: ink,
      'stroke-width': 1.5
    })
  );
  gRoot.appendChild(
    svgEl(
      'text',
      {
        x: layout.trunkX,
        y: titleY + titleH / 2 + 5,
        'text-anchor': 'middle',
        fill: ink,
        'font-size': layout.isCompact ? 14 : 16,
        'font-weight': '700',
        'letter-spacing': '1.2'
      },
      '组织谱系'
    )
  );

  // Central trunk line (roster organization structure)
  const trunkTopY = titleY + titleH;
  gRoot.appendChild(
    svgEl('line', {
      x1: layout.trunkX,
      y1: trunkTopY,
      x2: layout.trunkX,
      y2: layout.trunkEndY,
      stroke: ink,
      'stroke-width': 2.2
    })
  );
  gRoot.appendChild(
    svgEl('circle', {
      cx: layout.trunkX,
      cy: trunkTopY,
      r: 3.5,
      fill: ink
    })
  );

  // Symmetric left-right system branches from central trunk
  const gBranches = svgEl('g', { class: 'pedigree-system-branches' });
  for (const blk of layout.systemBlocks || []) {
    const startX = layout.trunkX;
    const endX = blk.branchAnchorX;
    const y = blk.branchAnchorY;
    const midX = startX + (endX - startX) * 0.55;

    // Stepped pedigree branch line
    const d = `M ${startX} ${y} L ${midX} ${y} L ${endX} ${y}`;
    gBranches.appendChild(
      svgEl('path', {
        d,
        fill: 'none',
        stroke: branchInk,
        'stroke-width': 1.6
      })
    );
    gBranches.appendChild(
      svgEl('circle', {
        cx: startX,
        cy: y,
        r: 3,
        fill: branchInk
      })
    );
    gBranches.appendChild(
      svgEl('circle', {
        cx: endX,
        cy: y,
        r: 2.5,
        fill: blk.theme?.accent || branchInk
      })
    );
  }
  gRoot.appendChild(gBranches);

  gRoot.appendChild(svgEl('text',{x:27,y:34,fill:branchInk,'font-size':12},
    [authorityMode ? '细枝 · 归组　箭头 · 制度关系' : '细枝 · 归组　箭头 · 往来']));
  gRoot.appendChild(svgEl('text',{x:layout.boardW-28,y:34,'text-anchor':'end',fill:branchInk,'font-size':12},
    [total+' 个主体 · '+(networkNotice || (authorityMode ? (flowCount ? flowCount+' 项关系' : '当前范围暂无登记') : flowCount+' 笔往来'))]));
  panGroup.insertBefore(gRoot, panGroup.firstChild);
}

function appendSystemBase(gBlock, blk, layout) {
  if (!gBlock || !blk) return;
  gBlock.querySelectorAll('.pedigree-sys-base').forEach((n) => n.remove());

  const ink = '#2b2218';
  const subInk = '#6c5d4b';
  const accent = blk.theme?.accent || '#4a3b2c';
  const subtleTint = '#f8f3e7'; // Faint local tint on warm paper; avoids heavy multi-color blocks

  const gBase = svgEl('g', { class: 'pedigree-sys-base' });

  // Faint localized block container
  gBase.appendChild(
    svgEl('rect', {
      x: blk.x,
      y: blk.y,
      width: blk.w,
      height: blk.h,
      rx: 4,
      fill: subtleTint,
      stroke: '#c7b699',
      'stroke-width': 1
    })
  );

  // System header bar
  const hdrH = blk.headerH || 26;
  gBase.appendChild(
    svgEl('rect', {
      x: blk.x,
      y: blk.y,
      width: blk.w,
      height: hdrH,
      rx: 4,
      fill: '#efe6d4',
      stroke: '#c7b699',
      'stroke-width': 1
    })
  );

  // Accent ink marker on header left
  gBase.appendChild(
    svgEl('rect', {
      x: blk.x + 6,
      y: blk.y + 6,
      width: 4,
      height: hdrH - 12,
      rx: 1.5,
      fill: accent
    })
  );

  // System title & count (no overlap)
  gBase.appendChild(
    svgEl(
      'text',
      {
        x: blk.x + 16,
        y: blk.y + hdrH / 2 + 4.5,
        'text-anchor': 'start',
        fill: ink,
        'font-size': layout?.isCompact ? 12 : 12.5,
        'font-weight': '700'
      },
      blk.title
    )
  );
  gBase.appendChild(
    svgEl(
      'text',
      {
        x: blk.x + blk.w - 10,
        y: blk.y + hdrH / 2 + 4,
        'text-anchor': 'end',
        fill: subInk,
        'font-size': 10.5
      },
      `${blk.count}`
    )
  );

  // Clear sub-branches / brackets from header spine down to each institution card
  const gSub = svgEl('g', { class: 'pedigree-card-branches' });
  const cards = blk.cards || [];
  if (cards.length > 0) {
    const spineY = blk.y + hdrH + 4;
    const minX = cards.reduce((m, c) => Math.min(m, c.cx), cards[0].cx);
    const maxX = cards.reduce((m, c) => Math.max(m, c.cx), cards[0].cx);
    const midTopX = blk.x + blk.w / 2;

    gSub.appendChild(
      svgEl('line', {
        x1: midTopX,
        y1: blk.y + hdrH,
        x2: midTopX,
        y2: spineY,
        stroke: subInk,
        'stroke-width': 1
      })
    );

    if (maxX > minX) {
      gSub.appendChild(
        svgEl('line', {
          x1: minX,
          y1: spineY,
          x2: maxX,
          y2: spineY,
          stroke: subInk,
          'stroke-width': 1
        })
      );
    }

    for (const c of cards) {
      gSub.appendChild(
        svgEl('line', {
          x1: c.cx,
          y1: spineY,
          x2: c.cx,
          y2: c.y,
          stroke: subInk,
          'stroke-width': 1
        })
      );
      gSub.appendChild(
        svgEl('circle', {
          cx: c.cx,
          cy: c.y,
          r: 2,
          fill: accent
        })
      );
    }
  }
  gBase.appendChild(gSub);

  gBlock.insertBefore(gBase, gBlock.firstChild);
}

  function buildEdgePath(edge, a, b, index, parallel, layout, labels) {
    const cards = [...layout.nodeRects.values()];
    const padding = 4;
    const offset = Math.max(-12, Math.min(12, (index - (parallel - 1) / 2) * 5));
    const sockets = card => [
      [card.x - padding, card.cy + offset], [card.x + card.w + padding, card.cy + offset],
      [card.cx + offset, card.y - padding], [card.cx + offset, card.y + card.h + padding]
    ];
    const sources = sockets(a), targets = sockets(b);
    let points;
    if (a.id === b.id) {
      const [outX, outY] = sources[1], [inX, inY] = targets[2];
      points = [[outX,outY],[outX+3,outY],[outX+3,inY-3],[inX,inY-3],[inX,inY]];
    } else {
      const rects = cards.map(c => ({l:c.x-padding,r:c.x+c.w+padding,t:c.y-padding,b:c.y+c.h+padding}));
      const guides=(sides,axis)=>[...new Set([...rects.flatMap(r=>sides.map(k=>r[k])),...sources.map(p=>p[axis]),...targets.map(p=>p[axis])])].sort((u,v)=>u-v);
      const xs=guides(['l','r'],0), ys=guides(['t','b'],1);
      const xCount=xs.length;
      const key=([x,y])=>ys.indexOf(y)*xCount+xs.indexOf(x);
      const targetsByKey=new Set(targets.map(key));
      const best=new Map(), parent=new Map();
      const estimate=(x,y)=>Math.min(...targets.map(([tx,ty])=>Math.abs(tx-x)+Math.abs(ty-y)));
      const queue=sources.map(point=>({cell:key(point),cost:0,rank:estimate(...point)}));
      for (const item of queue) best.set(item.cell,0);
      let end;
      while(queue.length) {
        queue.sort((p,q)=>q.rank-p.rank);
        const item=queue.pop();
        if(item.cost!==best.get(item.cell))continue;
        if(targetsByKey.has(item.cell)){end=item.cell;break;}
        const ix=item.cell%xCount, iy=Math.floor(item.cell/xCount), x=xs[ix], y=ys[iy];
        for(const [nx,ny] of [[ix-1,iy],[ix+1,iy],[ix,iy-1],[ix,iy+1]]) {
          if(nx<0||nx>=xCount||ny<0||ny>=ys.length)continue;
          const tx=xs[nx],ty=ys[ny],at=ny*xCount+nx;
          const blocked=ix===nx
            ? rects.some(r=>x>r.l&&x<r.r&&Math.max(y,ty)>r.t&&Math.min(y,ty)<r.b)
            : rects.some(r=>y>r.t&&y<r.b&&Math.max(x,tx)>r.l&&Math.min(x,tx)<r.r);
          if(blocked)continue;
          const prev=parent.get(item.cell);
          const turn=prev!==undefined && ((prev%xCount===ix)!==(ix===nx)) ? 12:0;
          const cost=item.cost+Math.abs(tx-x)+Math.abs(ty-y)+turn;
          if(cost>=(best.get(at)??Infinity))continue;
          best.set(at,cost);parent.set(at,item.cell);queue.push({cell:at,cost,rank:cost+estimate(tx,ty)});
        }
      }
      if(end===undefined)return null;
      points=[];
      for(let cur=end;cur!==undefined;cur=parent.get(cur))points.unshift([xs[cur%xCount],ys[Math.floor(cur/xCount)]]);
      points=points.filter((p,i,all)=>i===0||i===all.length-1||!((all[i-1][0]===p[0]&&p[0]===all[i+1][0])||(all[i-1][1]===p[1]&&p[1]===all[i+1][1])));
    }
    const segments=points.slice(1).map((p,i)=>({a:points[i],b:p,length:Math.abs(p[0]-points[i][0])+Math.abs(p[1]-points[i][1])})).sort((u,v)=>v.length-u.length);
    const hits=(x,y)=>cards.some(c=>x+36>c.x&&x-36<c.x+c.w&&y+10>c.y&&y-10<c.y+c.h)
      ||labels.some(p=>Math.abs(x-p[0])<77&&Math.abs(y-p[1])<24);
    for(const s of segments){
      for(const f of [.5,.35,.65,.2,.8]){
        const x=s.a[0]+(s.b[0]-s.a[0])*f,y=s.a[1]+(s.b[1]-s.a[1])*f;
        if(hits(x,y))continue;
        labels.push([x,y]);
        return {d:points.map((p,i)=>(i?'L':'M')+p.join(' ')).join(' '),lx:x,ly:y,showLabel:true};
      }
    }
    return {d:points.map((p,i)=>(i?'L':'M')+p.join(' ')).join(' '),lx:0,ly:0,showLabel:false};
  }

  function applyTransform(panGroup, st) {
    if (!panGroup) return;
    panGroup.setAttribute(
      'transform',
      `translate(${st.tx.toFixed(1)}, ${st.ty.toFixed(1)}) scale(${st.scale.toFixed(3)})`
    );
  }

  function fitToViewport(st, stageEl, boardW, totalH) {
    if (!stageEl || !boardW || !totalH) return;
    const vw = Math.max(240, stageEl.clientWidth || 800);
    const vh = stageEl.clientHeight || 520;
    const pad = vw <= 460 ? 8 : 16;
    const scaleX = (vw - pad * 2) / boardW;
    const scaleY = (vh - pad * 2) / totalH;
    // On desktop, favor readability so plaque text stays crisp; on mobile, fit full overview cleanly
    const rawScale = Math.min(scaleX, scaleY);
    st.scale = Math.max(0.1, Math.min(1.4, Number(rawScale.toFixed(3))));
    st.tx = Math.round((vw - boardW * st.scale) / 2);
    st.ty = Math.max(8, Math.round((vh - totalH * st.scale) / 2));
    st.userTransformed = false;
  }

  function focusNodeInView(st, stageEl, rectInfo) {
    if (!stageEl || !rectInfo) return;
    const vw = Math.max(240, stageEl.clientWidth || 800);
    const vh = stageEl.clientHeight || 520;
    st.scale = Math.max(st.scale, Math.min(vw * 0.76 / rectInfo.w, 1.65));
    st.tx = Math.round(vw / 2 - rectInfo.cx * st.scale);
    st.ty = Math.round(vh / 2 - rectInfo.cy * st.scale);
    st.userTransformed = true;
  }

  function draw(container, { agents = [], edges = [], selectedNode = null, selectedEdge = null, authorityMode = false, networkNotice = '' } = {}) {
    if (!container) return;

    const st = getViewState(container);
    const activeEl = document.activeElement;
    const focusedNodeId = activeEl?.closest?.('[data-diagram-node]')?.getAttribute('data-diagram-node') || null;
    const focusedEdgeKey = activeEl?.closest?.('[data-diagram-edge]')?.getAttribute('data-diagram-edge') || null;
    const hadSearchFocus = Boolean(activeEl && activeEl.classList && activeEl.classList.contains('chart-search-input'));
    const searchSelStart = hadSearchFocus ? activeEl.selectionStart : null;
    const searchSelEnd = hadSearchFocus ? activeEl.selectionEnd : null;

    container.innerHTML = '';

    const shell = el('div', { class: 'civic-chart-shell' });

    // Top chart toolbar: Search, Zoom, Reset, Overview toggle
    const toolbar = el('div', { class: 'chart-toolbar', role: 'region', 'aria-label': '组织挂图视野与检索工具' });

    const searchWrap = el('div', { class: 'chart-search-wrap' });
    const searchInput = el('input', {
      type: 'search',
      class: 'chart-search-input',
      placeholder: '检索机构或系统…',
      'aria-label': '检索机构名称或所属系统',
      value: st.searchQuery
    });

    const clearSearchBtn = el('button', {
      type: 'button',
      class: 'chart-mini-btn',
      title: '清空检索',
      'aria-label': '清空检索',
      text: '×'
    });
    if (!st.searchQuery) clearSearchBtn.hidden = true;

    searchWrap.appendChild(searchInput);
    searchWrap.appendChild(clearSearchBtn);

    const zoomGroup = el('div', { class: 'chart-zoom-group' });
    const zoomOutBtn = el('button', { type: 'button', class: 'chart-mini-btn', 'aria-label': '缩小挂图', title: '缩小', text: '－' });
    const zoomLabel = el('span', { class: 'chart-zoom-readout', 'aria-live': 'off' });
    const zoomInBtn = el('button', { type: 'button', class: 'chart-mini-btn', 'aria-label': '放大挂图', title: '放大', text: '＋' });
    const resetBtn = el('button', { type: 'button', class: 'chart-mini-btn is-primary', 'aria-label': '恢复全图视野', title: '恢复全图', text: '归位全图' });
    const overviewBtn = el('button', {
      type: 'button',
      class: `chart-mini-btn ${st.showOverviewStrip ? 'is-active' : ''}`,
      'aria-pressed': st.showOverviewStrip ? 'true' : 'false',
      text: '系统导览'
    });

    zoomGroup.appendChild(zoomOutBtn);
    zoomGroup.appendChild(zoomLabel);
    zoomGroup.appendChild(zoomInBtn);
    zoomGroup.appendChild(resetBtn);
    zoomGroup.appendChild(overviewBtn);

    toolbar.appendChild(searchWrap);
    toolbar.appendChild(zoomGroup);
    shell.appendChild(toolbar);

    const safeAgents = Array.isArray(agents) ? agents.filter((a) => a && a.id) : [];
    const safeEdges = Array.isArray(edges) ? edges.filter((e) => e && e.from && e.to) : [];

    if (safeAgents.length === 0) {
      const emptyBox = el('div', { class: 'civic-empty-state' }, [
        el('div', { class: 'civic-empty-title', text: '暂未载入在册机构名册' }),
        el('div', { class: 'civic-empty-sub', text: '等待系统快照同步全部 29 个在册主体状态。' })
      ]);
      shell.appendChild(emptyBox);
      container.appendChild(shell);
      return;
    }

    const containerW = container.clientWidth || window.innerWidth || 800;
    const isCompact = containerW <= 560;
    const layout = computePedigreeLayout(safeAgents, safeEdges, isCompact);

    // Optional compact system jump bar (especially helpful on 390px mobile overview)
    if (st.lastCompact !== isCompact) { st.showOverviewStrip = isCompact; st.lastCompact = isCompact; }
    overviewBtn.classList.toggle('is-active',st.showOverviewStrip);
    overviewBtn.setAttribute('aria-pressed',String(st.showOverviewStrip));
    const overviewStrip = el('div', {
      class: 'chart-overview-strip',
      hidden: !st.showOverviewStrip
    });
    layout.systemBlocks.forEach((blk) => {
      const jumpBtn = el('button', {
        type: 'button',
        class: 'chart-sys-chip',
        style: `--sys-accent:${blk.theme.accent};--sys-tint:${blk.theme.tint}`,
        text: `${blk.title}（${blk.count}）`
      });
      jumpBtn.addEventListener('click', () => {
        const stage = shell.querySelector('.civic-stage');
        if (!stage) return;
        const vw = Math.max(240, stage.clientWidth || 800);
        const vh = Math.max(260, stage.clientHeight || 520);
        if (st.scale < 0.85) st.scale = 0.95;
        const centerX = blk.x + blk.w / 2;
        const centerY = blk.y + Math.min(blk.h / 2, 140);
        st.tx = Math.round(vw / 2 - centerX * st.scale);
        st.ty = Math.round(vh / 2 - centerY * st.scale);
        st.userTransformed = true;
        applyTransform(panGroup, st);
        updateZoomLabel();
      });
      overviewStrip.appendChild(jumpBtn);
    });
    shell.appendChild(overviewStrip);

    // Contextual selection banner inside chart (local relations & quick action)
    const selectedEdgeObj = selectedEdge ? safeEdges.find((e) => e.key === selectedEdge) : null;
    const selectedNodeRect = selectedNode ? layout.nodeRects.get(selectedNode) : null;
    if (selectedEdgeObj || selectedNodeRect) {
      const banner = el('div', { class: 'chart-focus-banner', role: 'status' });
      if (selectedEdgeObj) {
        banner.appendChild(el('span', {
          class: 'chart-focus-text',
          text: `${authorityMode ? '制度关系' : '往来聚焦'}：${selectedEdgeObj.fromName || selectedEdgeObj.from} → ${selectedEdgeObj.toName || selectedEdgeObj.to}（${selectedEdgeObj.typeName || selectedEdgeObj.type}${authorityMode ? '' : ' ×'+selectedEdgeObj.count}）`
        }));
      } else if (selectedNodeRect) {
        const outCount = safeEdges.filter((e) => e.from === selectedNode).reduce((s, e) => s + (e.count || 1), 0);
        const inCount = safeEdges.filter((e) => e.to === selectedNode).reduce((s, e) => s + (e.count || 1), 0);
        const extNote = selectedNodeRect.isExternal ? ' · 外部端点（非在册）' : ` · ${selectedNodeRect.groupName}`;
        banner.appendChild(el('span', {
          class: 'chart-focus-text',
          text: `已选机构：${selectedNodeRect.agent.name}${extNote}（${networkNotice || ((authorityMode ? '制度关系 · 出向 ' : '当期发出 ') +outCount+ (authorityMode ? ' / 入向 ' : ' / 收到 ')+inCount)}）`
        }));
        const centerBtn = el('button', {
          type: 'button',
          class: 'chart-mini-btn',
          text: '定位此机构'
        });
        centerBtn.addEventListener('click', () => {
          const stage = shell.querySelector('.civic-stage');
          focusNodeInView(st, stage, selectedNodeRect);
          applyTransform(panGroup, st);
          updateZoomLabel();
        });
        banner.appendChild(centerBtn);
      }
      shell.appendChild(banner);
    }

    const stage = el('div', {
      class: 'civic-stage',
      'aria-label': '政务纸本组织挂图画布（可拖动平移、滚轮或双指缩放）'
    });

    const svg = svgEl('svg', {
      class: 'civic-svg',

      role: 'group',
      'aria-label': `国家机构组织架构图（共 ${safeAgents.length} 个在册主体）`
    });

    const defs = svgEl('defs');
    const paperPattern = svgEl('pattern', {
      id: 'civic-paper-grid',
      width: '24',
      height: '24',
      patternUnits: 'userSpaceOnUse'
    }, [
      svgEl('path', {
        d: 'M 24 0 L 0 0 0 24',
        fill: 'none',
        stroke: 'rgba(110, 96, 76, 0.09)',
        'stroke-width': '1'
      })
    ]);
    defs.appendChild(paperPattern);

    const makeArrow = (id, fill) => svgEl('marker', {
      id,
      viewBox: '0 0 10 10',
      refX: '8.5',
      refY: '5',
      markerWidth: '7',
      markerHeight: '7',
      orient: 'auto-start-reverse'
    }, [
      svgEl('path', { d: 'M 0 1.4 L 9.2 5 L 0 8.6 z', fill })
    ]);

    defs.appendChild(makeArrow('civic-arr-selected', '#b83227'));
    defs.appendChild(makeArrow('civic-arr-dim', 'rgba(92, 84, 72, 0.22)'));
    Object.entries(EDGE_COLORS).forEach(([tKey, col]) => {
      defs.appendChild(makeArrow(`civic-arr-${tKey}`, col));
    });
    svg.appendChild(defs);

    // Archival sheet backing
    svg.appendChild(svgEl('rect', {
      x: 0,
      y: 0,
      width: layout.boardW,
      height: layout.totalH,
      fill: '#f4efe4'
    }));
    svg.appendChild(svgEl('rect', {
      x: 0,
      y: 0,
      width: layout.boardW,
      height: layout.totalH,
      fill: 'url(#civic-paper-grid)'
    }));

    const panGroup = svgEl('g', { class: 'civic-pan-layer' });

    // Top archival hanging-scroll / wall-chart masthead
    appendPedigreeRoot(panGroup, layout, safeAgents.length, safeEdges.reduce((total, e) => total + e.count,0), authorityMode, networkNotice);

    // Draw each system block & its real institution plaques
    const q = st.searchQuery.trim().toLowerCase();
    const matchedIds = new Set();
    if (q) {
      layout.nodeRects.forEach((info, id) => {
        const hay = `${info.agent.name || ''} ${info.groupName || ''} ${info.agent.stateLabel || ''}`.toLowerCase();
        if (hay.includes(q)) matchedIds.add(id);
      });
    }

    const neighborIds = new Set();
    if (selectedNode) {
      neighborIds.add(selectedNode);
      for (const e of safeEdges) {
        if (e.from === selectedNode) neighborIds.add(e.to);
        if (e.to === selectedNode) neighborIds.add(e.from);
      }
    }

    layout.systemBlocks.forEach((blk) => {
      const gBlock = svgEl('g', { class: 'civic-system-block', 'data-system-key': blk.key });

      appendSystemBase(gBlock, blk, layout);

      blk.cards.forEach((card) => {
        const isSel = selectedNode === card.id;
        const isSearchMatch = q ? matchedIds.has(card.id) : false;
        const isRelatedToSel = selectedNode ? neighborIds.has(card.id) : false;
        const isRelatedToEdge = selectedEdgeObj
          ? (selectedEdgeObj.from === card.id || selectedEdgeObj.to === card.id)
          : false;

        let dimmed = false;
        if (q && !isSearchMatch && !isSel) dimmed = true;
        else if (selectedNode && !isRelatedToSel) dimmed = true;
        else if (selectedEdgeObj && !isRelatedToEdge) dimmed = true;

        const strokeCol = isSel
          ? '#9e382b'
          : isRelatedToEdge
            ? '#2f5c85'
            : isSearchMatch
              ? '#9c6a1c'
              : card.theme.border;

        const fillCol = isSel
          ? '#fff6e5'
          : isSearchMatch
            ? '#fffaf0'
            : '#fcfaf5';

        const gNode = svgEl('g', {
          class: `civic-node-plaque ${isSel ? 'is-selected' : ''} ${dimmed ? 'is-dimmed' : ''} ${isSearchMatch ? 'is-matched' : ''}`,
          'data-diagram-node': card.id,
          role: 'button',
          tabindex: '0',
          'aria-label': `${card.agent.name}（${card.groupName}）`
        });

        // Subtle drop shadow plate
        gNode.appendChild(svgEl('rect', {
          x: card.x + 2,
          y: card.y + 2.5,
          width: card.w,
          height: card.h,
          rx: '3',
          fill: 'rgba(66, 54, 40, 0.12)'
        }));

        // Main nameplate
        gNode.appendChild(svgEl('rect', {
          x: card.x,
          y: card.y,
          width: card.w,
          height: card.h,
          rx: '3',
          fill: fillCol,
          stroke: strokeCol,
          'stroke-width': isSel || isSearchMatch ? '2.4' : '1.4'
        }));

        // Left system color strip
        gNode.appendChild(svgEl('rect', {
          x: card.x,
          y: card.y,
          width: 5,
          height: card.h,
          rx: '1.5',
          fill: card.theme.accent
        }));

        // Institution icon badge on left
        const iconBoxSize = 22;
        const iconCx = card.x + 19;
        const iconCy = card.cy;
        gNode.appendChild(svgEl('circle', {
          cx: iconCx,
          cy: iconCy,
          r: iconBoxSize / 2,
          fill: card.theme.tint,
          stroke: card.theme.border,
          'stroke-width': '1'
        }));
        gNode.appendChild(buildInstitutionIcon(card.agent, card.theme.accent, iconCx, iconCy, 15));

        // Institution full Chinese name lines
        const textX = card.x + 36;
        const lineStep = 17;
        const totalTextH = card.lines.length * lineStep;
        const firstBaselineY = card.y + (card.h - totalTextH) / 2 + 13;

        card.lines.forEach((ln, lIdx) => {
          gNode.appendChild(svgEl('text', {
            x: textX,
            y: firstBaselineY + lIdx * lineStep,
            fill: dimmed ? 'rgba(42, 36, 30, 0.36)' : '#1e1b18',
            'font-size': '13.5',
            'font-weight': isSel ? '700' : '600'
          }, [ln]));
        });

        gBlock.appendChild(gNode);
      });

      panGroup.appendChild(gBlock);
    });

    // External endpoints annex (clearly marked as outside roster)
    if (layout.externalZone) {
      const ext = layout.externalZone;
      const gExt = svgEl('g', { class: 'civic-external-zone' });
      gExt.appendChild(svgEl('rect', {
        x: ext.x,
        y: ext.y,
        width: ext.w,
        height: ext.h,
        rx: '4',
        fill: '#f2ece0',
        stroke: '#8c6f46',
        'stroke-width': '1.5',
        'stroke-dasharray': '6 4'
      }));
      gExt.appendChild(svgEl('text', {
        x: ext.x + 16,
        y: ext.y + 22,
        fill: '#7a5c32',
        'font-size': '13',
        'font-weight': '700'
      }, ['外部往来方']));

      ext.cards.forEach((card) => {
        const isSel = selectedNode === card.id;
        const gNode = svgEl('g', {
          class: `civic-node-plaque is-external ${isSel ? 'is-selected' : ''}`,
          'data-diagram-node': card.id,
          role: 'button',
          tabindex: '0',
          'aria-label': `${card.agent.name}（外部端点，非在册主体）`
        });
        gNode.appendChild(svgEl('rect', {
          x: card.x,
          y: card.y,
          width: card.w,
          height: card.h,
          rx: '3',
          fill: isSel ? '#fff6e5' : '#fcfaf5',
          stroke: isSel ? '#9e382b' : '#8c6f46',
          'stroke-width': isSel ? '2.2' : '1.4',
          'stroke-dasharray': isSel ? 'none' : '4 2'
        }));
        const iconCx = card.x + 19;
        const iconCy = card.cy;
        gNode.appendChild(buildInstitutionIcon(card.agent, '#7a5c32', iconCx, iconCy, 15));
        gNode.appendChild(svgEl('text', {
          x: card.x + 35,
          y: card.cy + 5,
          fill: '#2b241c',
          'font-size': '13.5',
          'font-weight': '700'
        }, [card.lines[0] || card.agent.name]));
        gExt.appendChild(gNode);
      });

      panGroup.appendChild(gExt);
    }

    // Draw directional flow lines & badges on top of blocks so active relations stand out
    const pairBuckets = new Map();
    for (const e of safeEdges) {
      const pairKey = [e.from, e.to].sort().join('::');
      if (!pairBuckets.has(pairKey)) pairBuckets.set(pairKey, []);
      pairBuckets.get(pairKey).push(e);
    }

    const placedLabels = [];
    const edgesLayer = svgEl('g', { class: 'civic-edges-layer' });

    for (const e of safeEdges) {
      const p1 = layout.nodeRects.get(e.from);
      const p2 = layout.nodeRects.get(e.to);
      if (!p1 || !p2) continue;

      const pairKey = [e.from, e.to].sort().join('::');
      const groupList = pairBuckets.get(pairKey) || [e];
      const idxInGroup = groupList.findIndex((item) => item.key === e.key);
      const geometry = buildEdgePath(e, p1, p2, idxInGroup, groupList.length, layout, placedLabels);
      if (!geometry) continue;
      const {d, lx, ly, showLabel} = geometry;

      const isEdgeSel = selectedEdge === e.key;
      const isNodeRelated = !selectedNode || e.from === selectedNode || e.to === selectedNode;
      const hasSearchFilter = Boolean(q);
      const isSearchRelated = !hasSearchFilter || matchedIds.has(e.from) || matchedIds.has(e.to);
      const dimmed = (selectedEdge && !isEdgeSel) || (selectedNode && !isNodeRelated) || (!isSearchRelated && !isEdgeSel);

      const baseColor = EDGE_COLORS[e.type] || EDGE_COLORS.other;
      const strokeColor = isEdgeSel ? '#b83227' : dimmed ? 'rgba(92, 84, 72, 0.22)' : baseColor;
      const markerUrl = isEdgeSel
        ? 'url(#civic-arr-selected)'
        : dimmed
          ? 'url(#civic-arr-dim)'
          : `url(#civic-arr-${EDGE_COLORS[e.type] ? e.type : 'other'})`;

      const badgeLabel = authorityMode ? e.typeName : `${e.typeName || e.type || '往来'} ×${e.count ?? 1}`;
      const badgeW = Math.max(54, badgeLabel.length * 9.5 + 16);
      const badgeH = 20;

      const gEdge = svgEl('g', {
        class: `civic-edge-line ${isEdgeSel ? 'is-selected' : ''} ${dimmed ? 'is-dimmed' : ''}`,
        'data-diagram-edge': e.key,
        role: 'button',
        tabindex: '0',
        'aria-label': `${e.fromName || e.from} ${authorityMode ? '指向' : '发往'} ${e.toName || e.to}，${badgeLabel}`
      });

      // Invisible wider hit path for easy clicking/tapping
      gEdge.appendChild(svgEl('path', {
        d,
        fill: 'none',
        stroke: 'transparent',
        'stroke-width': '14'
      }));

      gEdge.appendChild(svgEl('path', {
        d,
        fill: 'none',
        stroke: strokeColor,
        'stroke-width': isEdgeSel ? '3.2' : isNodeRelated && selectedNode ? '2.5' : '1.8',
        'stroke-dasharray': e.type === 'counter' ? '5 3' : undefined,
        'marker-end': markerUrl
      }));

      if (showLabel) gEdge.appendChild(svgEl('rect', {
        x: (lx - badgeW / 2).toFixed(1),
        y: (ly - badgeH / 2).toFixed(1),
        width: badgeW,
        height: badgeH,
        rx: '3',
        fill: isEdgeSel ? '#fff5e4' : '#fcfaf5',
        stroke: strokeColor,
        'stroke-width': isEdgeSel ? '2' : '1.2'
      }));

      if (showLabel) gEdge.appendChild(svgEl('text', {
        x: lx.toFixed(1),
        y: (ly + 4).toFixed(1),
        'text-anchor': 'middle',
        fill: dimmed ? 'rgba(60, 52, 44, 0.35)' : '#1e1b18',
        'font-size': '11.5',
        'font-weight': '700'
      }, [badgeLabel]));

      edgesLayer.appendChild(gEdge);
    }

    panGroup.appendChild(edgesLayer);
    svg.appendChild(panGroup);
    stage.appendChild(svg);
    shell.appendChild(stage);
    container.appendChild(shell);

    const updateZoomLabel = () => {
      zoomLabel.textContent = `${Math.round(st.scale * 100)}%`;
    };

    const sig = `${safeAgents.length}:${layout.boardW}:${layout.totalH}:${isCompact ? 'm' : 'd'}`;
    if (!st.userTransformed || st.lastSignature !== sig) {
      fitToViewport(st, stage, layout.boardW, layout.totalH);
      st.lastSignature = sig;
    } else {
      const vw = stage.clientWidth || containerW;
      const vh = stage.clientHeight || 520;
      const maxPanX = Math.max(120, layout.boardW * st.scale * 0.75);
      const maxPanY = Math.max(120, layout.totalH * st.scale * 0.75);
      st.tx = Math.max(-maxPanX, Math.min(vw - 80, st.tx));
      st.ty = Math.max(-maxPanY, Math.min(vh - 60, st.ty));
    }

    if (selectedNode && st.lastSelected !== selectedNode && layout.nodeRects.has(selectedNode)) {
      focusNodeInView(st, stage, layout.nodeRects.get(selectedNode));
    }
    if (st.lastSelected && !selectedNode && !selectedEdge) fitToViewport(st, stage, layout.boardW, layout.totalH);
    st.lastSelected = selectedNode;
    applyTransform(panGroup, st);
    updateZoomLabel();

    // Wire toolbar controls
    const zoomBy = (factor, anchorX, anchorY) => {
      const vw = stage.clientWidth || 800;
      const vh = stage.clientHeight || 520;
      const px = anchorX ?? vw / 2;
      const py = anchorY ?? vh / 2;
      const nextScale = Math.max(0.32, Math.min(3.2, Number((st.scale * factor).toFixed(3))));
      const ratio = nextScale / st.scale;
      st.tx = px - (px - st.tx) * ratio;
      st.ty = py - (py - st.ty) * ratio;
      st.scale = nextScale;
      st.userTransformed = true;
      applyTransform(panGroup, st);
      updateZoomLabel();
    };

    zoomInBtn.addEventListener('click', () => zoomBy(1.22));
    zoomOutBtn.addEventListener('click', () => zoomBy(0.82));
    resetBtn.addEventListener('click', () => {
      if (selectedNode || selectedEdge) {
        document.querySelector('#inspector [data-action="clear-selection"]')?.click();
        return;
      }
      fitToViewport(st, stage, layout.boardW, layout.totalH);
      applyTransform(panGroup, st);
      updateZoomLabel();
    });
    overviewBtn.addEventListener('click', () => {
      st.showOverviewStrip = !st.showOverviewStrip;
      overviewStrip.hidden = !st.showOverviewStrip;
      overviewBtn.classList.toggle('is-active', st.showOverviewStrip);
      overviewBtn.setAttribute('aria-pressed', st.showOverviewStrip ? 'true' : 'false');
    });

    searchInput.addEventListener('input', (ev) => {
      st.searchQuery = ev.target.value || '';
      clearSearchBtn.hidden = !st.searchQuery;
      const queryLower = st.searchQuery.trim().toLowerCase();
      if (queryLower) {
        for (const [, rectInfo] of layout.nodeRects.entries()) {
          const hay = `${rectInfo.agent.name || ''} ${rectInfo.groupName || ''}`.toLowerCase();
          if (hay.includes(queryLower)) {
            focusNodeInView(st, stage, rectInfo);
            break;
          }
        }
      }
      draw(container, { agents, edges, selectedNode, selectedEdge, authorityMode, networkNotice });
    });

    clearSearchBtn.addEventListener('click', () => {
      st.searchQuery = '';
      draw(container, { agents, edges, selectedNode, selectedEdge, authorityMode, networkNotice });
    });

    // Wheel zoom on stage
    stage.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const rect = stage.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const factor = ev.deltaY < 0 ? 1.12 : 0.89;
      zoomBy(factor, px, py);
    }, { passive: false });

    // Pointer drag & touch pinch pan/zoom
    let isDragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let origTx = 0;
    let origTy = 0;
    let pinchStartDist = 0;
    let pinchStartScale = 1;
    let pinchMidX = 0;
    let pinchMidY = 0;

    stage.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      isDragging = true;
      dragStartX = ev.clientX;
      dragStartY = ev.clientY;
      origTx = st.tx;
      origTy = st.ty;

    });

    stage.addEventListener('pointermove', (ev) => {
      if (!isDragging) return;
      const dx = ev.clientX - dragStartX;
      const dy = ev.clientY - dragStartY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        stage.setPointerCapture?.(ev.pointerId);
        st.tx = origTx + dx;
        st.ty = origTy + dy;
        st.userTransformed = true;
        applyTransform(panGroup, st);
      }
    });

    const endDrag = (ev) => {
      if (!isDragging) return;
      isDragging = false;
      try {
        stage.releasePointerCapture?.(ev.pointerId);
      } catch (_) {
        // ignore if not captured
      }
    };

    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    stage.addEventListener('touchstart', (ev) => {
      if (ev.touches.length === 2) {
        isDragging = false;
        const t0 = ev.touches[0];
        const t1 = ev.touches[1];
        pinchStartDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY) || 1;
        pinchStartScale = st.scale;
        const rect = stage.getBoundingClientRect();
        pinchMidX = (t0.clientX + t1.clientX) / 2 - rect.left;
        pinchMidY = (t0.clientY + t1.clientY) / 2 - rect.top;
      }
    }, { passive: true });

    stage.addEventListener('touchmove', (ev) => {
      if (ev.touches.length === 2) {
        ev.preventDefault();
        const t0 = ev.touches[0];
        const t1 = ev.touches[1];
        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY) || pinchStartDist;
        const ratio = dist / pinchStartDist;
        const nextScale = Math.max(0.32, Math.min(3.2, Number((pinchStartScale * ratio).toFixed(3))));
        const scaleChange = nextScale / st.scale;
        st.tx = pinchMidX - (pinchMidX - st.tx) * scaleChange;
        st.ty = pinchMidY - (pinchMidY - st.ty) * scaleChange;
        st.scale = nextScale;
        st.userTransformed = true;
        applyTransform(panGroup, st);
        updateZoomLabel();
      }
    }, { passive: false });

    // Restore focus if redraw occurred while a node/edge/search was focused
    if (hadSearchFocus) {
      searchInput.focus({ preventScroll: true });
      if (typeof searchSelStart === 'number' && typeof searchSelEnd === 'number') {
        try {
          searchInput.setSelectionRange(searchSelStart, searchSelEnd);
        } catch (_) {
          // ignore if unsupported input type
        }
      }
    } else if (focusedNodeId) {
      container.querySelector(`[data-diagram-node="${CSS.escape(focusedNodeId)}"]`)?.focus({ preventScroll: true });
    } else if (focusedEdgeKey) {
      container.querySelector(`[data-diagram-edge="${CSS.escape(focusedEdgeKey)}"]`)?.focus({ preventScroll: true });
    }
  }

  window.InstitutionDiagram = { draw };
})();
