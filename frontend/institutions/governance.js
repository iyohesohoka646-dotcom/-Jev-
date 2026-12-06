(() => {
  const RELATION_LABELS = {
    political_leadership: '政治领导',
    administrative: '行政管理',
    appointment: '人事任免',
    supervision: '监督监察',
    coordination: '统筹协调',
    approval: '审批核准',
    funding: '财政拨付',
    reporting: '工作汇报',
    ownership: '产权归属',
    employment: '雇佣聘用',
    contract: '契约履约',
    trade: '商贸往来',
    membership: '成员隶属',
    consultation: '咨议协商',
  };

  const SCOPE_LABELS = {
    admin_execution: '行政执行',
    info_report: '信息上报',
    produce_invest: '生产投资',
    resource_transfer: '资源调拨',
    contract_org: '机构契约',
    budget_allocation: '预算分配',
    central_arbitration: '中央裁决',
    '*': '全部权限',
  };

  const BASIS_LABELS = {
    constitution: '宪制规定',
    institutional_rules: '制度规定',
  };

  const toList = (val) => (!val ? [] : Object.values(val));

  const formatScope = (rawScope) => {
    const list = toList(rawScope).filter((s) => s !== undefined && s !== null && String(s).trim() !== '');
    if (!list.length) return '未列明';
    return list.map((item) => SCOPE_LABELS[String(item)] || '专项权限').join('、');
  };

  const formatBasis = (basis) => {
    if (basis === undefined || basis === null || String(basis).trim() === '') return '';
    const key = String(basis);
    return BASIS_LABELS[key] || window.GameText.narrative(key);
  };

  const formatPeriod = (rec) => {
    const hasStart = rec.effective_tick !== undefined && rec.effective_tick !== null && String(rec.effective_tick) !== '';
    const hasEnd = rec.expires_tick !== undefined && rec.expires_tick !== null && String(rec.expires_tick) !== '';
    if (!hasStart && !hasEnd) return '长期有效';
    if (!hasStart) return `至第 ${rec.expires_tick} 日`;
    return `第 ${rec.effective_tick} 日起${hasEnd ? '，至第 ' + rec.expires_tick + ' 日' : '，长期有效'}`;
  };

  const project = (net) => {
    const orgs = toList(net?.organizations);
    const offices = toList(net?.offices);
    const persons = net?.persons && typeof net.persons === 'object' ? net.persons : {};
    const rawEdges = toList(net?.edges);

    const agentByOrgId = new Map();
    for (const org of orgs) {
      if (!org || !org.id) continue;
      agentByOrgId.set(org.id, String(org.id).startsWith('org_') ? String(org.id).slice(4) : String(org.id));
    }

    const officesByAgent = new Map();
    for (const off of offices) {
      if (!off || !agentByOrgId.has(off.org_id)) continue;
      const agentId = agentByOrgId.get(off.org_id);
      const personName = off.person_id && persons[off.person_id] ? persons[off.person_id].name : '';
      const list = officesByAgent.get(agentId) || [];
      list.push({ title: off.title || '', person: personName || '' });
      officesByAgent.set(agentId, list);
    }

    const edges = rawEdges
      .filter((e) => e && e.active === true)
      .map((e) => ({
        key: `authority:${e.id}`,
        from: e.from_id,
        to: e.to_id,
        type: 'authority',
        typeName: RELATION_LABELS[e.relation_type] || '制度关系',
        count: 1,
        record: e,
      }));

    return { officesByAgent, edges };
  };

  const renderOffice = (projected, agentId, escape) => {
    const list = projected?.officesByAgent?.get(agentId) || [];
    if (!list.length) {
      return `<div class="kv-row"><span class="kv-k">${escape('登记职务')}</span><span class="kv-v">${escape('未登记')}</span></div>`;
    }
    return list
      .map((item) => {
        const incumbent = item.person ? item.person : '空缺';
        return `<div class="kv-row"><span>登记职务</span><strong>${escape(item.title || '未登记名称')}</strong></div>
          <div class="kv-row"><span>在任人</span><strong>${escape(incumbent)}</strong></div>`;
      })
      .join('');
  };

  const renderEdge = (edge, fromName, toName, escape) => {
    const rec = edge?.record && typeof edge.record === 'object' ? edge.record : edge || {};
    const fromId = edge?.from ?? rec.from_id ?? '';
    const toId = edge?.to ?? rec.to_id ?? '';
    const relationText = edge?.typeName || RELATION_LABELS[rec.relation_type] || '制度关系';
    const scopeText = formatScope(rec.scope);
    const periodText = formatPeriod(rec);
    const basisText = formatBasis(rec.basis);
    const decreeText = rec.decree_id ? window.GameText.reference(rec.decree_id) : '';

    const basisRow =
      basisText || decreeText
        ? `<div class="kv-row"><span class="kv-k">${escape('原始依据')}</span><span class="kv-v">${escape([basisText, decreeText].filter(Boolean).join(' / '))}</span></div>`
        : '';

    return (
      `<div class="panel-box" data-inspector-mode="authority">` +
      `<div class="panel-title">${escape('制度关系')} · ${escape(relationText)}</div>` +
      `<div class="kv-row"><span class="kv-k">${escape('关系主体')}</span><span class="kv-v"><button type="button" class="cmd-btn" data-action="select-node" data-node-id="${escape(fromId)}">${escape(fromName || window.GameText.label(fromId, '相关机构'))}</button></span></div>` +
      `<div class="kv-row"><span class="kv-k">${escape('指向')}</span><span class="kv-v"><button type="button" class="cmd-btn" data-action="select-node" data-node-id="${escape(toId)}">${escape(toName || window.GameText.label(toId, '相关机构'))}</button></span></div>` +
      `<div class="kv-row"><span class="kv-k">${escape('权限范围')}</span><span class="kv-v">${escape(scopeText)}</span></div>` +
      `<div class="kv-row"><span class="kv-k">${escape('生效起止')}</span><span class="kv-v">${escape(periodText)}</span></div>` +
      basisRow +
      `</div>`
    );
  };

  window.InstitutionGovernance = { project, renderOffice, renderEdge };
})();
