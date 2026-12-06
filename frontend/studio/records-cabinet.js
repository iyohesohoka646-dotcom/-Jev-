(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  /**
   * 实物与工作流单一数据源：
   * 场景内像素图层、实物热区按钮、右席放大镜 <dialog> 均复用同一组定义。
   */
  const STUDIO_ENTRIES = [
    {
      key: 'docket',
      formalName: '政令案卷',
      workflow: 'docket',
      symbolId: 'symbol-docket-rack',
      // 768x432 场景坐标：左墙木护板与地板交界处 (y=248 落脚)
      bounds: { x: 16, y: 202, width: 118, height: 46 },
      viewBox: '0 0 118 46',
      mobileSummary: '查看草案、已签发的政令和生效状态。'
    },
    {
      key: 'events',
      formalName: '政务动态',
      workflow: 'events',
      symbolId: 'symbol-events-ledger',
      // 768x432 场景坐标：右墙下沿靠地处 (y=248 落脚，避开右侧显示面板与日期)
      bounds: { x: 642, y: 202, width: 118, height: 46 },
      viewBox: '0 0 118 46',
      mobileSummary: '按时间查阅政务变化和关联记录。'
    },
    {
      key: 'reports',
      formalName: '财政月报',
      workflow: 'reports',
      symbolId: 'symbol-reports-folio',
      // 768x432 场景坐标：右侧小凳左侧立架位 (y=246 落脚)
      bounds: { x: 609, y: 207, width: 34, height: 40 },
      viewBox: '0 0 34 40',
      mobileSummary: '对照国库余额、各区数据及已结月份。'
    },
    {
      key: 'help',
      formalName: '操作手册',
      workflow: 'help',
      symbolId: 'symbol-help-manual',
      // 768x432 场景坐标：左侧仪表柜下方墙rail处
      bounds: { x: 146, y: 196, width: 50, height: 24 },
      viewBox: '0 0 50 24',
      mobileSummary: '查询走时、拟令和调阅资料的操作方法。'
    }
  ];

  const entryByKey = new Map(STUDIO_ENTRIES.map((item) => [item.key, item]));

  const state = {
    lastTrigger: null,
    activeEntryKey: STUDIO_ENTRIES[0].key,
    dialogEl: null,
    hotspotEls: new Map()
  };

  function createSvgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  }

  /**
   * 构建与 768x432 场景材质层次一致的像素 <symbol> 资产
   */
  function buildPixelSymbols(defs) {
    // 1. 档案盘架 (118x46)：架体、3个磁带/硬盘盘片匣、4本案卷脊
    const docketSym = createSvgEl('symbol', {
      id: 'symbol-docket-rack',
      viewBox: '0 0 118 46',
      'shape-rendering': 'crispEdges'
    });
    docketSym.append(
      // 底部落脚阴影与底座
      createSvgEl('rect', { x: 2, y: 43, width: 114, height: 3, fill: '#12131c', opacity: '0.65' }),
      createSvgEl('rect', { x: 4, y: 2, width: 110, height: 41, fill: '#5b3922' }),
      createSvgEl('rect', { x: 6, y: 4, width: 106, height: 37, fill: '#232736' }),
      // 中间横隔板
      createSvgEl('rect', { x: 6, y: 21, width: 106, height: 3, fill: '#7a4e2d' }),
      createSvgEl('rect', { x: 4, y: 40, width: 110, height: 3, fill: '#8a5935' }),
      // 上层：3个电子硬盘/磁带盘片模块
      createSvgEl('rect', { x: 10, y: 7, width: 28, height: 12, fill: '#9aa0a8' }),
      createSvgEl('rect', { x: 12, y: 9, width: 24, height: 8, fill: '#1b202c' }),
      createSvgEl('rect', { x: 14, y: 11, width: 8, height: 4, fill: '#c85a32' }),
      createSvgEl('rect', { x: 25, y: 12, width: 9, height: 2, fill: '#cfc5b4' }),

      createSvgEl('rect', { x: 44, y: 7, width: 28, height: 12, fill: '#9aa0a8' }),
      createSvgEl('rect', { x: 46, y: 9, width: 24, height: 8, fill: '#1b202c' }),
      createSvgEl('rect', { x: 48, y: 11, width: 8, height: 4, fill: '#d49b4b' }),
      createSvgEl('rect', { x: 59, y: 12, width: 9, height: 2, fill: '#cfc5b4' }),

      createSvgEl('rect', { x: 78, y: 7, width: 28, height: 12, fill: '#9aa0a8' }),
      createSvgEl('rect', { x: 80, y: 9, width: 24, height: 8, fill: '#1b202c' }),
      createSvgEl('rect', { x: 82, y: 11, width: 8, height: 4, fill: '#c85a32' }),
      createSvgEl('rect', { x: 93, y: 12, width: 9, height: 2, fill: '#cfc5b4' }),

      // 下层：4册直立案卷脊标
      createSvgEl('rect', { x: 11, y: 26, width: 18, height: 13, fill: '#c85a32' }),
      createSvgEl('rect', { x: 13, y: 29, width: 14, height: 2, fill: '#e6dfd3' }),
      createSvgEl('rect', { x: 33, y: 26, width: 18, height: 13, fill: '#cfc5b4' }),
      createSvgEl('rect', { x: 35, y: 29, width: 14, height: 2, fill: '#3c4354' }),
      createSvgEl('rect', { x: 55, y: 26, width: 18, height: 13, fill: '#7a4e2d' }),
      createSvgEl('rect', { x: 57, y: 29, width: 14, height: 2, fill: '#e6dfd3' }),
      createSvgEl('rect', { x: 77, y: 26, width: 28, height: 13, fill: '#3b485e' }),
      createSvgEl('rect', { x: 80, y: 29, width: 22, height: 2, fill: '#d49b4b' })
    );

    // 2. 值班动态台账架 (118x46)：立式台账册、分栏签条与状态指示条
    const eventsSym = createSvgEl('symbol', {
      id: 'symbol-events-ledger',
      viewBox: '0 0 118 46',
      'shape-rendering': 'crispEdges'
    });
    eventsSym.append(
      createSvgEl('rect', { x: 2, y: 43, width: 114, height: 3, fill: '#12131c', opacity: '0.65' }),
      createSvgEl('rect', { x: 6, y: 3, width: 106, height: 39, fill: '#2a2f3d' }),
      createSvgEl('rect', { x: 8, y: 5, width: 102, height: 35, fill: '#6e472b' }),
      // 三本倾斜/分列动态台账册
      createSvgEl('path', { d: 'M14 9 L42 9 L42 36 L14 36 Z', fill: '#d8cfc0' }),
      createSvgEl('rect', { x: 14, y: 9, width: 4, height: 27, fill: '#c85a32' }),
      createSvgEl('rect', { x: 22, y: 13, width: 15, height: 2, fill: '#2a2f3d' }),
      createSvgEl('rect', { x: 22, y: 18, width: 12, height: 2, fill: '#c85a32' }),
      createSvgEl('rect', { x: 22, y: 23, width: 15, height: 2, fill: '#2a2f3d' }),

      createSvgEl('path', { d: 'M46 9 L74 9 L74 36 L46 36 Z', fill: '#cfc5b4' }),
      createSvgEl('rect', { x: 46, y: 9, width: 4, height: 27, fill: '#3c485e' }),
      createSvgEl('rect', { x: 54, y: 13, width: 15, height: 2, fill: '#2a2f3d' }),
      createSvgEl('rect', { x: 54, y: 18, width: 15, height: 2, fill: '#2a2f3d' }),
      createSvgEl('rect', { x: 54, y: 23, width: 10, height: 2, fill: '#d49b4b' }),

      createSvgEl('path', { d: 'M78 9 L104 9 L104 36 L78 36 Z', fill: '#b89f78' }),
      createSvgEl('rect', { x: 78, y: 9, width: 4, height: 27, fill: '#8a3b22' }),
      createSvgEl('rect', { x: 86, y: 14, width: 13, height: 3, fill: '#c85a32' }),
      createSvgEl('rect', { x: 86, y: 21, width: 13, height: 2, fill: '#2a2f3d' }),

      createSvgEl('rect', { x: 4, y: 40, width: 110, height: 3, fill: '#8a5935' })
    );

    // 3. 月报合订匣 (34x40)：独立月报档案匣
    const reportsSym = createSvgEl('symbol', {
      id: 'symbol-reports-folio',
      viewBox: '0 0 34 40',
      'shape-rendering': 'crispEdges'
    });
    reportsSym.append(
      createSvgEl('rect', { x: 2, y: 37, width: 30, height: 3, fill: '#12131c', opacity: '0.65' }),
      createSvgEl('rect', { x: 4, y: 4, width: 26, height: 33, fill: '#7a4e2d' }),
      createSvgEl('rect', { x: 7, y: 7, width: 20, height: 27, fill: '#cfc5b4' }),
      createSvgEl('rect', { x: 9, y: 10, width: 16, height: 4, fill: '#c85a32' }),
      createSvgEl('rect', { x: 9, y: 17, width: 16, height: 2, fill: '#2a2f3d' }),
      createSvgEl('rect', { x: 9, y: 21, width: 12, height: 2, fill: '#2a2f3d' }),
      createSvgEl('rect', { x: 14, y: 27, width: 6, height: 4, fill: '#d49b4b' })
    );

    // 4. 值守规程夹 (50x24)：墙轨小夹板
    const helpSym = createSvgEl('symbol', {
      id: 'symbol-help-manual',
      viewBox: '0 0 50 24',
      'shape-rendering': 'crispEdges'
    });
    helpSym.append(
      createSvgEl('rect', { x: 2, y: 21, width: 46, height: 2, fill: '#12131c', opacity: '0.6' }),
      createSvgEl('rect', { x: 4, y: 3, width: 42, height: 18, fill: '#6e472b' }),
      createSvgEl('rect', { x: 7, y: 5, width: 36, height: 14, fill: '#dfd6c7' }),
      createSvgEl('rect', { x: 18, y: 2, width: 14, height: 4, fill: '#9aa0a8' }),
      createSvgEl('rect', { x: 11, y: 9, width: 28, height: 2, fill: '#3c4354' }),
      createSvgEl('rect', { x: 11, y: 13, width: 20, height: 2, fill: '#c85a32' })
    );

    defs.append(docketSym, eventsSym, reportsSym, helpSym);
  }

  /**
   * 注入唯一 768x432 场景像素层与无障碍实物热区按钮
   */
  function mountSceneLayer(cameraEl) {
    if (!cameraEl) return;

    let svgLayer = cameraEl.querySelector('#studio-pixel-layer');
    if (!svgLayer) {
      svgLayer = createSvgEl('svg', {
        id: 'studio-pixel-layer',
        class: 'studio-pixel-layer',
        viewBox: '0 0 768 432',
        width: '768',
        height: '432',
        'aria-hidden': 'true'
      });
      const defs = createSvgEl('defs');
      buildPixelSymbols(defs);
      const propsGroup = createSvgEl('g', { class: 'studio-scene-props' });

      for (const item of STUDIO_ENTRIES) {
        const useEl = createSvgEl('use', {
          href: `#${item.symbolId}`,
          x: item.bounds.x,
          y: item.bounds.y,
          width: item.bounds.width,
          height: item.bounds.height,
          class: `studio-prop-use studio-prop-${item.key}`
        });
        propsGroup.append(useEl);
      }

      svgLayer.append(defs, propsGroup);
      cameraEl.append(svgLayer);
    }

    for (const item of STUDIO_ENTRIES) {
      const pctLeft = (item.bounds.x / 768) * 100;
      const pctTop = (item.bounds.y / 432) * 100;
      const pctWidth = (item.bounds.width / 768) * 100;
      const pctHeight = (item.bounds.height / 432) * 100;

      let btn = cameraEl.querySelector(`.studio-hotspot[data-entry="${item.key}"]`);
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "studio-hotspot";
        btn.dataset.entry = item.key;
        btn.dataset.workflow = item.workflow;
        const labelSpan = document.createElement("span");
        labelSpan.className = "studio-hotspot-label";
        labelSpan.textContent = item.formalName;

        btn.append(labelSpan);

        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          btn.focus({preventScroll:true});
          window.GameUI.open(item.workflow);
        });


        cameraEl.append(btn);
      }

      btn.setAttribute('aria-label', item.formalName);
      btn.style.setProperty('--prop-left', `${pctLeft.toFixed(3)}%`);
      btn.style.setProperty('--prop-right', `${(pctLeft+pctWidth).toFixed(3)}%`);
      btn.style.top = `${pctTop.toFixed(3)}%`;
      btn.style.width = `${pctWidth.toFixed(3)}%`;
      btn.style.height = `${pctHeight.toFixed(3)}%`;

      state.hotspotEls.set(item.key, btn);
    }
  }

  /**
   * 渲染放大镜 <dialog> 内的共享像素视图与工作流入口
   */
  function renderMagnifierContent(entryKey) {
    const dialog = state.dialogEl;
    if (!dialog) return;

    const entry = entryByKey.get(entryKey) || STUDIO_ENTRIES[0];
    state.activeEntryKey = entry.key;

    const titleEl = dialog.querySelector('#studio-mag-title');
    const summaryEl = dialog.querySelector('#studio-mag-summary');
    const magSvg = dialog.querySelector('#studio-mag-svg');
    const openWorkflowBtn = dialog.querySelector('#studio-mag-workflow-btn');
    const switcherEl = dialog.querySelector('#studio-mag-switcher');

    if (titleEl) titleEl.textContent = '案卷柜';
    if (summaryEl) summaryEl.textContent = entry.mobileSummary;

    if (magSvg) {
      magSvg.setAttribute('viewBox', entry.viewBox);
      let useEl = magSvg.querySelector('use');
      if (!useEl) {
        useEl = createSvgEl('use');
        magSvg.append(useEl);
      }
      useEl.setAttribute('href', `#${entry.symbolId}`);
      useEl.setAttribute('x', '0');
      useEl.setAttribute('y', '0');
      useEl.setAttribute('width', '100%');
      useEl.setAttribute('height', '100%');
    }

    if (openWorkflowBtn) {
      openWorkflowBtn.textContent = '调阅';
      openWorkflowBtn.dataset.workflow = entry.workflow;
    }

    if (switcherEl) {
      for (const tabBtn of switcherEl.querySelectorAll('button[data-entry]')) {
        const isCurrent = tabBtn.dataset.entry === entry.key;
        tabBtn.setAttribute('aria-pressed', String(isCurrent));
        tabBtn.classList.toggle('is-active', isCurrent);
      }
    }
  }

  /**
   * 触发对应业务窗口并妥善管理焦点还原
   */
  function launchWorkflow(workflow) {
    const returnFocusTarget = state.lastTrigger;
    closeMagnifier(false);

    returnFocusTarget?.focus({preventScroll:true});
    window.GameUI.open(workflow);
  }

  function buildMagnifierDialog() {
    if (state.dialogEl) return state.dialogEl;

    const dialog = document.createElement('dialog');
    dialog.className = 'studio-magnifier-dialog';
    dialog.setAttribute('aria-labelledby', 'studio-mag-title');

    const shell = document.createElement('div');
    shell.className = 'studio-mag-shell';

    const header = document.createElement('div');
    header.className = 'studio-mag-header';

    const title = document.createElement('h2');
    title.id = 'studio-mag-title';
    title.className = 'studio-mag-title';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'studio-mag-close';
    closeBtn.setAttribute('aria-label', '关闭实物放大视图');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      closeMagnifier(true);
    });

    header.append(title, closeBtn);

    // 切换栏：即使在近景、键盘或 390 竖屏下也能一致切换四类实物入口
    const switcher = document.createElement('div');
    switcher.id = 'studio-mag-switcher';
    switcher.className = 'studio-mag-switcher';
    switcher.setAttribute('role', 'group');
    switcher.setAttribute('aria-label', '资料种类');

    for (const item of STUDIO_ENTRIES) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'studio-mag-tab';
      tab.dataset.entry = item.key;
      tab.textContent = item.formalName;
      tab.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        renderMagnifierContent(item.key);
      });
      switcher.append(tab);
    }

    const stage = document.createElement('div');
    stage.className = 'studio-mag-stage';

    const magSvg = createSvgEl('svg', {
      id: 'studio-mag-svg',
      class: 'studio-mag-svg',
      'shape-rendering': 'crispEdges',
      'aria-hidden': 'true'
    });
    magSvg.append(createSvgEl('use'));
    stage.append(magSvg);


    const summary = document.createElement('p');
    summary.id = 'studio-mag-summary';
    summary.className = 'studio-mag-summary';

    const actions = document.createElement('div');
    actions.className = 'studio-mag-actions';

    const openBtn = document.createElement('button');
    openBtn.id = 'studio-mag-workflow-btn';
    openBtn.type = 'button';
    openBtn.className = 'studio-mag-primary';
    openBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      launchWorkflow(openBtn.dataset.workflow || state.activeEntryKey);
    });

    actions.append(openBtn);
    shell.append(header, switcher, stage, summary, actions);
    dialog.append(shell);

    // 原生 Esc 优先关闭当前放大层，阻止向底层场景穿透
    dialog.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      closeMagnifier(true);
    });

    dialog.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        closeMagnifier(true);
      }
    });

    // 点击遮罩背景关闭
    dialog.addEventListener('click', (ev) => {
      if (ev.target === dialog) {
        ev.stopPropagation();
        closeMagnifier(true);
      }
    });

    document.body.append(dialog);
    state.dialogEl = dialog;
    return dialog;
  }

  function resolveEntryFromTrigger(trigger) {
    if (!trigger) return state.activeEntryKey;
    if (typeof trigger === 'string' && entryByKey.has(trigger)) {
      return trigger;
    }
    if (trigger instanceof Element) {
      const direct = trigger.closest('[data-entry]');
      if (direct && entryByKey.has(direct.dataset.entry)) {
        return direct.dataset.entry;
      }
      const wfEl = trigger.closest('[data-workflow]');
      if (wfEl) {
        const match = STUDIO_ENTRIES.find((item) => item.workflow === wfEl.dataset.workflow);
        if (match) return match.key;
      }
    }
    return state.activeEntryKey;
  }

  function openMagnifier(entryKeyOrTrigger, explicitTriggerEl = null) {
    const dialog = buildMagnifierDialog();

    if (explicitTriggerEl instanceof Element) {
      state.lastTrigger = explicitTriggerEl;
    } else if (entryKeyOrTrigger instanceof Element) {
      state.lastTrigger = entryKeyOrTrigger;
    } else if (document.activeElement instanceof Element && !dialog.contains(document.activeElement)) {
      state.lastTrigger = document.activeElement;
    }

    const resolvedKey =
      typeof entryKeyOrTrigger === 'string' && entryByKey.has(entryKeyOrTrigger)
        ? entryKeyOrTrigger
        : resolveEntryFromTrigger(entryKeyOrTrigger || state.lastTrigger);

    renderMagnifierContent(resolvedKey);

    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }

    const primaryBtn = dialog.querySelector('#studio-mag-workflow-btn');
    if (primaryBtn && typeof primaryBtn.focus === 'function') {
      primaryBtn.focus();
    }
  }

  function closeMagnifier(restoreFocus = true) {
    const dialog = state.dialogEl;
    if (!dialog) return;

    if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }

    if (restoreFocus && state.lastTrigger && typeof state.lastTrigger.focus === 'function') {
      const target = state.lastTrigger;
      state.lastTrigger = null;
      requestAnimationFrame(() => target.focus());
    } else {
      state.lastTrigger = null;
    }
  }

  function init() {
    const cameraEl = document.querySelector('.room-camera');
    if (cameraEl) {
      mountSceneLayer(cameraEl);
    }
    const nearKey = document.getElementById('records-detent');
    if (nearKey) nearKey.onclick = () => openMagnifier(nearKey);
    buildMagnifierDialog();
  }

  window.StudioDirectory = {
    open(trigger) {
      if (!document.querySelector('#studio-pixel-layer')) {
        init();
      }
      openMagnifier(trigger);
    },
    close() {
      closeMagnifier(true);
    },
    focusEntry(key) {
      const btn = state.hotspotEls.get(key);
      if (btn && typeof btn.focus === 'function') {
        btn.focus();
      }
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
