(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.InstitutionActivity = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const listStr = (v) =>
    Array.isArray(v) ? v.map(str).filter(Boolean) : str(v) ? [str(v)] : [];
  const recipients = (row) => [...new Set([row.receiver, row.receivers, row.to, row.target].flatMap(listStr))];
  const numTick = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const isPrivate = (ev) => {
    const vis = str(ev?.visibility || ev?.privacy || ev?.classification || ev?.payload?.visibility).toLowerCase();
    return vis === "private" || vis === "secret" || Boolean(ev?.is_private);
  };
  const pickLedger = (ev, priv) => {
    if (priv) return str(ev?.ledger_id);
    return str(ev?.ledger_id || ev?.payload?.ledger_id);
  };
  const pickRegions = (ev, priv) => {
    const out = new Set();
    const add = (r) => { const s = str(r); if (s) out.add(s); };
    add(ev?.region); add(ev?.region_id); listStr(ev?.affected_regions).forEach(add);
    if (!priv && ev?.payload && typeof ev.payload === "object") {
      add(ev.payload.region); add(ev.payload.region_id);
    }
    return [...out];
  };
  const officeSet = (regionalOffices, regionId) => {
    const rid = str(regionId);
    if (!rid || !regionalOffices || typeof regionalOffices !== "object") return new Set();
    const raw = regionalOffices[rid];
    if (Array.isArray(raw)) return new Set(raw.map(str).filter(Boolean));
    if (raw && typeof raw === "object") return new Set(Object.values(raw).map(str).filter(Boolean));
    return new Set();
  };
  const stepMatchRegion = (step, regionId, offices) => {
    const rid = str(regionId);
    if (!rid) return true;
    if (step.regions.includes(rid)) return true;
    const pts = [step.from, step.to, ...step.receivers].filter(Boolean);
    return pts.some((p) => offices.has(p));
  };
  const stepMatchActors = (step, actorId, partnerId) => {
    const aid = str(actorId), pid = str(partnerId);
    const recs = step.receivers;
    const isSender = aid && step.from === aid;
    const isRec = aid && recs.includes(aid);
    if (aid && !isSender && !isRec) return false;
    if (pid) {
      if (aid) {
        if (isSender) return recs.includes(pid) && pid !== aid;
        if (isRec) return step.from === pid && pid !== aid;
        return false;
      }
      const all = [step.from, ...recs].filter(Boolean);
      return all.includes(pid) && all.length > 1;
    }
    return true;
  };
  const mapDecisionStatus = (s) => {
    const u = str(s).toUpperCase();
    if (u === "SUSPENDED") return { label: "已暂停", rank: 2 };
    if (u === "CANCELLED") return { label: "已取消", rank: 2 };
    if (u === "ACTIVE") return { label: "执行中", rank: 2 };
    if (u === "REVIEW_REQUIRED") return { label: "待复核", rank: 2 };
    return { label: "已裁决", rank: 2 };
  };
  const classifyEvent = (ev, idx, priv) => {
    const t = str(ev?.type);
    const p = !priv && ev?.payload && typeof ev.payload === "object" ? ev.payload : {};
    const proposalId = str(ev?.proposal_id || p.proposal_id);
    const planId = str(ev?.plan_id || p.plan_id);
    const decreeId = str(ev?.decree_id || p.decree_id);
    const ledgerId = pickLedger(ev, priv);
    const tick = numTick(ev?.tick ?? p.tick);
    const effTick = typeof (ev?.effective_tick ?? p.effective_tick) === "number" ? numTick(ev?.effective_tick ?? p.effective_tick) : null;
    const fallbackKey = "single:" + (str(ev?.id) || ("idx_" + idx));

    if (["credit_proposed", "credit_rejected", "loan_issued", "loan_repaid"].includes(t)) {
      let label = "信用事项", status = "办理中", rank = 1;
      if (t === "credit_proposed") { label = "贷款申请已提交"; status = "已申请"; rank = 2; }
      else if (t === "credit_rejected") { label = "贷款申请被拒"; status = "申请被拒"; rank = 2; }
      else if (t === "loan_issued" && ledgerId) { label = "贷款已放款"; status = "已放款"; rank = 3; }
      else if (t === "loan_repaid" && ledgerId) { label = "已收到还款"; status = "还款已入账"; rank = 3; }
      return { key: proposalId ? "credit:" + proposalId : fallbackKey, kind: "credit", title: "贷款申请", label, status, rank, subst: rank >= 2, ledgerId, tick };
    }
    if (["plan_blocked", "plan_unblocked", "plan_review_required", "plan_decision", "plan_completed"].includes(t) || planId) {
      let label = "项目动态", status = "已记录", rank = 1;
      if (t === "plan_created") { label = "项目已建立，等待开工"; status = "待开工"; rank = 2; }
      else if (t === "plan_blocked") { label = "项目受阻"; status = "已受阻"; rank = 2; }
      else if (t === "plan_unblocked") { label = "解除受阻继续推进"; status = "执行中"; rank = 2; }
      else if (t === "plan_review_required") { label = "项目需复核"; status = "待复核"; rank = 2; }
      else if (t === "plan_decision") {
        const d = mapDecisionStatus(ev?.status || p.status || p.decision_status);
        label = "项目决议：" + d.label; status = d.label; rank = d.rank;
      } else if (t === "plan_completed") { label = "项目已完成"; status = "已完成"; rank = 3; }
      return { key: planId ? "project:" + planId : fallbackKey, kind: "project", title: "项目执行", label, status, rank, subst: rank >= 2, ledgerId, tick };
    }
    if (["decree_activated", "decree_effective", "decree_expired", "decree_repealed", "decree_replaced"].includes(t)) {
      const excerpt = str(p.raw_text || ev?.title || p.excerpt).slice(0, 24);
      const scheduled = effTick !== null && effTick > tick;
      let label = scheduled ? "政令已预约生效" : "政令已生效", status = scheduled ? "已预约" : "生效中", rank = scheduled ? 1 : 2;
      if (t === "decree_expired") { label = "政令已到期"; status = "已到期"; rank = 2; }
      else if (t === "decree_repealed") { label = "政令已废止"; status = "已废止"; rank = 2; }
      else if (t === "decree_replaced") { label = "政令已被替代"; status = "已替代"; rank = 2; }
      else if (t === "decree_activated") { label = scheduled ? "政令已登记，待生效" : "政令已签发"; status = scheduled ? "待生效" : "已签发"; }
      return { key: decreeId ? "decree:" + decreeId : fallbackKey, kind: "decree", title: excerpt ? "政令办理：" + excerpt : "政令办理", label, status, rank, subst: rank >= 2, ledgerId, tick };
    }
    if (["application", "counter", "request_arbitration", "approval", "proposal_expired"].includes(t) || proposalId) {
      let label = "提案推进", status = "办理中", rank = 1;
      if (t === "application") { label = "提交提案申请"; status = "已提交"; rank = 2; }
      else if (t === "counter") { label = "提出还盘意见"; status = "协商中"; rank = 2; }
      else if (t === "request_arbitration") { label = "申请仲裁裁决"; status = "仲裁中"; rank = 2; }
      else if (t === "approval") { label = "裁决已出结果"; status = "已裁决"; rank = 3; }
      else if (t === "proposal_expired") { label = "提案已过期"; status = "已过期"; rank = 2; }
      return { key: proposalId ? "proposal:" + proposalId : fallbackKey, kind: "proposal", title: "预算提案", label, status, rank, subst: rank >= 2, ledgerId, tick };
    }
    const sum = priv ? "" : str(ev?.summary || ev?.title || ev?.label);
    const hasCn = /[\u4e00-\u9fa5]/.test(sum) && !/[a-zA-Z_]{3,}\(/.test(sum);
    return { key: fallbackKey, kind: "routine", title: hasCn ? sum.slice(0, 24) : "机构动态", label: hasCn ? sum : "已记录动态", status: "已记录", rank: 0, subst: false, ledgerId, tick };
  };
  const mapDelta = (d) => {
    const dt = str(d?.type || d?.delta_type);
    const lid = str(d?.ledger_id || d?.id);
    if (!lid) return null;
    const key = "ledger:" + lid;
    // Some budget entries store a decision candidate in plan_id; a project receipt has a project operation.
    const planKey = str(d.plan_id) ? "project:" + d.plan_id : key;
    const loanKey = str(d.proposal_id) ? "credit:" + d.proposal_id : key;
    if (dt === "loan") return { key: loanKey, kind: "credit", title: "贷款账目", label: "账目确认已放款", status: "已放款", subst: true, ledgerId: lid };
    if (dt === "loan_repayment") return { key: loanKey, kind: "credit", title: "还款账目", label: "已收到还款", status: "还款已入账", subst: true, ledgerId: lid };
    if (dt === "produce_invest") return { key: planKey, kind: "project", title: "生产投入", label: "生产投入已记账", status: "投入已记账", subst: true, ledgerId: lid };
    if (dt === "plan_review") return { key: planKey, kind: "project", title: "项目复核", label: "项目复核已记账", status: "复核已记账", subst: true, ledgerId: lid };
    if (dt === "budget_allocation") return { key, kind: "proposal", title: "预算分配凭据", label: "预算分配已记账", status: "已记账", subst: true, ledgerId: lid };
    return { key, kind: "routine", title: "账目事项", label: "账目已确认", status: "已确认", subst: false, ledgerId: lid };
  };

  function incidentItems({ events, actorEvents, actorId, partnerId, regionId } = {}) {
    if (partnerId) return [];
    const toArr = v => (Array.isArray(v) ? v : []);
    const zh = (s, fb = '') => (typeof s === 'string' && /[\u4e00-\u9fa5]/.test(s) ? s.trim() : fb);
    const src = actorId
      ? (actorEvents && !Array.isArray(actorEvents) && actorEvents.agent_id === actorId ? toArr(actorEvents.events) : [])
      : toArr(events);

    const groups = new Map();
    for (const e of src) {
      const regions = toArr(e?.affected_regions).filter(Boolean);
      if (!e?.family || !e?.incident_id || !e?.id || !regions.length) continue;
      if (regionId && !regions.includes(regionId)) continue;

      const key = `incident:${e.family}:${e.incident_id}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { seen: new Set(), list: [] }));
      if (g.seen.has(e.id)) continue;
      g.seen.add(e.id);
      g.list.push({ e, regions });
    }

    return Array.from(groups, ([key, { list }]) => {
      list.sort((a, b) => (Number(a.e.tick) || 0) - (Number(b.e.tick) || 0));
      const steps = list.map(({ e, regions }) => {
        const t = zh(e.title, '区域动态');
        const s = zh(e.summary);
        return {
          tick: Number(e.tick) || 0,
          label: s && s !== t ? `${t}：${s}` : t,
          from: '',
          to: '',
          receivers: [],
          sourceId: e.id,
          ledgerId: e.ledger_id ?? '',
          regions,
        };
      });
      const first = list[0].e;
      const last = list[list.length - 1].e;
      const status = zh(last.title) || zh(last.status, '阶段更新');
      return {
        key,
        kind: 'incident',
        title: zh(first.title) || status,
        status,
        tick: steps[steps.length - 1].tick,
        actors: [],
        steps,
      };
    });
  }

  function project({ events = [], links = [], actorEvents, agentView, actorId, partnerId, regionId, regionalOffices = {} } = {}) {
    const aid = str(actorId), pid = str(partnerId), rid = str(regionId);
    const offices = officeSet(regionalOffices, rid);
    const groups = new Map(), seenSignatures = new Set(), seenLedgerDir = new Set();
    const ensureGroup = (key, kind, title, tick) => {
      if (!groups.has(key)) {
        groups.set(key, { key, kind, title, status: "已记录", tick, actors: new Set(), steps: [], _subst: false, _order: groups.size });
      }
      const g = groups.get(key);
      if (tick > g.tick) g.tick = tick;
      return g;
    };
    const addStep = (g, step, meta) => {
      const sig = JSON.stringify([g.key, step.tick, step.from, step.receivers, step.sourceId, step.ledgerId, step.label]);
      if (seenSignatures.has(sig)) return;
      seenSignatures.add(sig);
      [step.from, step.to, ...step.receivers].filter(Boolean).forEach((a) => g.actors.add(a));
      g.steps.push(step);
      if (meta.subst) g._subst = true;
      if ((meta.rank >= 1 && (!g._formal || step.tick >= g._formalTick)) || (!g._formal && meta.rank === 0)) {
        g.status = meta.status;
        if (meta.rank >= 1) { g._formal = true; g._formalTick = step.tick; }
      }
      if (step.ledgerId) for (const to of step.receivers.length ? step.receivers : [""]) seenLedgerDir.add(`${step.ledgerId}|${step.from}|${to}`);
    };

    const scopedEvents = aid && actorEvents?.agent_id === aid && Array.isArray(actorEvents.events) ? actorEvents.events : [];
    const inputEvents = [...(Array.isArray(events) ? events : []), ...scopedEvents];
    inputEvents.forEach((ev, idx) => {
      if (!ev || typeof ev !== "object") return;
      if (ev.family && ev.incident_id && listStr(ev.affected_regions).length) return;
      const priv = isPrivate(ev);
      const from = str(ev.sender || ev.actor || ev.from);
      const recs = recipients(ev);
      const regs = pickRegions(ev, priv);
      if (!from && !recs.length && !regs.length) return;
      const cls = classifyEvent(ev, idx, priv);
      const step = {
        tick: cls.tick, type: str(ev.type), label: cls.label, from, to: recs[0] || "", receivers: recs,
        sourceId: str(ev.id || cls.ledgerId), ledgerId: cls.ledgerId, regions: regs
      };
      if (!stepMatchRegion(step, rid, offices) || !stepMatchActors(step, aid, pid)) return;
      const g = ensureGroup(cls.key, cls.kind, cls.title, cls.tick);
      addStep(g, step, cls);
    });

    if (aid && agentView && typeof agentView === "object" && str(agentView.agent_id) === aid) {
      const deltas = Array.isArray(agentView.confirmed_deltas) ? agentView.confirmed_deltas : [];
      deltas.forEach((d) => {
        if (!d || typeof d !== "object") return;
        const st = str(d.status || d.state).toUpperCase();
        if (st !== "COMMITTED") return;
        const info = mapDelta(d);
        if (!info) return;
        const from = str(d.actor || d.from || d.sender);
        const recs = recipients(d);
        const tick = numTick(d.tick);
        const step = {
          tick, label: info.label, from, to: recs[0] || "", receivers: recs,
          sourceId: str(d.id || d.ledger_id), ledgerId: info.ledgerId, regions: pickRegions(d, true)
        };
        if (!stepMatchRegion(step, rid, offices) || !stepMatchActors(step, aid, pid)) return;
        if (info.ledgerId && seenLedgerDir.has(`${info.ledgerId}|${step.from}|${step.to}`)) return;
        const g = ensureGroup(info.key, info.kind, info.title, tick);
        addStep(g, step, { rank: info.subst ? 2 : 0, status: info.status, subst: info.subst });
      });
    }

    (Array.isArray(links) ? links : []).forEach((lk, idx) => {
      if (!lk || typeof lk !== "object") return;
      const from = str(lk.from), to = str(lk.to), recs = to ? [to] : [];
      const tick = numTick(lk.tick), lid = str(lk.ledger_id);
      const regs = listStr(lk.region || lk.region_id);
      if (!from || !to) return;
      const step = { tick, label: "机构往来", from, to, receivers: recs, sourceId: str(lk.id || lid), ledgerId: lid, regions: regs };
      if (!stepMatchRegion(step, rid, offices) || !stepMatchActors(step, aid, pid)) return;
      if (lid && seenLedgerDir.has(`${lid}|${from}|${to}`)) return;
      const key = "link:" + (str(lk.id) || JSON.stringify([lid, from, to, tick, lk.link_type, lk.label]));
      const g = ensureGroup(key, "routine", "机构往来", tick);
      addStep(g, step, { rank: 0, status: "往来中", subst: false });
    });

    const incidents = incidentItems({events, actorEvents, actorId, partnerId, regionId});
    return [...groups.values()]
      .filter((g) => g.steps.length > 0)
      .map((g) => {
        g.steps.sort((a, b) => a.tick - b.tick);
        return {
          key: g.key, kind: g.kind, title: g.title, status: g.status, tick: g.tick,
          actors: [...g.actors], steps: g.steps, _subst: g._subst, _order: g._order
        };
      })
      .concat(incidents.map((item, i) => ({ ...item, _subst: true, _order: groups.size + i })))
      .sort((a, b) => (b._subst - a._subst) || (b.tick - a.tick) || (a._order - b._order))
      .map(({ _subst, _order, ...item }) => item);
  }

  return { project };
});
