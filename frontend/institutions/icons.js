(() => {
  'use strict';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const icons = new Map();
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

  function render(agent) {
    const key = JSON.stringify([agent.id, agent.name]);
    if (!icons.has(key)) {
      const svg = svgEl('svg', {viewBox: '0 0 20 20', 'aria-hidden': 'true', focusable: 'false'});
      svg.appendChild(buildInstitutionIcon(agent, 'currentColor', 10, 10, 18));
      icons.set(key, svg.outerHTML);
    }
    return icons.get(key);
  }

  window.InstitutionIcon = { render };
})();
