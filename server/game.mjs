import { randomUUID } from 'node:crypto';
import { RequestError } from './errors.mjs';
import { DecreeDraftStore, interpretationOf } from './decree-drafts.mjs';
export { RequestError } from './errors.mjs';

// Ten model years of 360 days and 12 months, including the opening balance.
const maxDays = 10 * 360 + 1;
const maxMonths = 10 * 12;

// A's encoder represents an empty Lua list as {}. Only canonicalize list fields.
function list(value) {
  return Array.isArray(value) ? value : [];
}

function check(condition, message) {
  if (!condition) throw new RequestError(400, message);
}

function normalizeDecree(decree) {
  decree.goals = list(decree.goals);
  decree.hard_constraints = list(decree.hard_constraints);
  if (decree.scope) {
    decree.scope.agents = list(decree.scope.agents);
    decree.scope.regions = list(decree.scope.regions);
  }
  return decree;
}

export class Game {
  constructor(kernel) {
    this.kernel = kernel;
    this.hostId = randomUUID();
    this.stateSequence = 0;
    this.events = [];
    this.decrees = new Map();
    this.drafts = new DecreeDraftStore(this);
    this.queued = new Map();
    this.eventCursor = 0;
  }

  updateSnapshot(snapshot) {
    snapshot.message_links = list(snapshot.message_links);
    this.snapshot = snapshot;
    const { tick, date, macro } = snapshot;
    const { treasury_balance, treasury_available, treasury_locked } = macro;
    const day = { tick, date, treasury_balance, treasury_available, treasury_locked };
    const { days } = this.reports;
    if (days.at(-1)?.tick === tick) {
      days[days.length - 1] = day;
    } else {
      days.push(day);
      if (days.length > maxDays) days.shift();
    }
  }

  state() {
    const state = { snapshot: this.snapshot, session_id: this.reports.session_id, regional_offices: this.regionalOffices, speed: this.speed, events: this.events, decrees: [...this.decrees.values()],
      national_briefing: this.nationalBriefing, event_orders: [...this.eventOrders.values()],
      agency_reports:this.agencyReports?.view() ?? [],
      decision_runtime: this.scheduler?.status() ?? { mode: 'local', worker_status: 'not_started', in_flight: 0, pending: 0, recent_decisions: [] },
      ...(this.dictionary ? { registered_dictionary: this.dictionary } : {}) };
    const signature = JSON.stringify(state);
    if (signature !== this.stateSignature) {
      this.stateSignature = signature;
      this.stateSequence++;
    }
    return { ...state, host_id: this.hostId, state_sequence: this.stateSequence };
  }

  async attach() {
    return this.initializeSession(await this.kernel.call('get_snapshot'));
  }

  async reset() {
    const { snapshot } = await this.kernel.call('reset');
    return this.initializeSession(snapshot);
  }

  async initializeSession(snapshot) {
    this.reports = { session_id: randomUUID(), days: [], months: [] };
    this.monthEvidence = new Map();
    this.eventOrders = new Map();
    this.agencyReports?.reset();
    this.actorFeeds = new Map();
    this.updateSnapshot(snapshot);
    // A restricts local government views to their jurisdictions. Keep only the IDs.
    this.regionalOffices = {};
    for (const agent of this.snapshot.agents_status.filter(agent => agent.system_group === 'local_gov')) {
      const view = await this.kernel.call('get_agent_view', agent.id);
      for (const regionId of Object.keys(view.visible_state.regions)) {
        (this.regionalOffices[regionId] ??= []).push(agent.id);
      }
    }
    this.speed = 1;
    this.events = [];
    this.decrees.clear();
    this.drafts.clear();
    this.queued.clear();
    this.eventCursor = 0;
    this.dictionary = undefined;
    await this.syncDecrees();
    await this.collectEvents({ wake: false });
    return this.state();
  }

  async syncDecrees() {
    const registry = await this.kernel.call('get_decree_registry');
    this.dictionary = registry.dictionary;
    const states = { PENDING_CONFIRM: 'draft', DRAFT: 'draft', ACTIVE: 'active', EXPIRED: 'expired', REPEALED: 'repealed' };
    for (const raw of list(registry.decrees)) {
      const previous = this.decrees.get(raw.id) ?? {};
      const decree = normalizeDecree(raw);
      this.decrees.set(raw.id, { ...previous, ...decree,
        status: this.queued.has(raw.id) ? 'queued' : (states[raw.status] ?? raw.status.toLowerCase()) });
      if (this.drafts.items.has(raw.id)) this.drafts.decorate(raw.id);
    }
  }

  async collectEvents({ wake = true } = {}) {
    const report = await this.kernel.call('get_player_report', { limit: 0 });
    const brief = report?.national_briefing;
    this.nationalBriefing = brief ? {news:list(brief.news), action_items:list(brief.action_items),
      decision_runtime_available:brief.decision_runtime_available === true} : null;
    for (;;) {
      const page = await this.kernel.call('get_events', this.eventCursor, 200);
      if (page.error) throw Error(page.error);
      for (const [index, event] of list(page.events).entries()) {
        // Raw A runtime rows (including private/local reports) are not leader news.
        // Regional UI reads national_briefing, institutions read get_world_events(viewer).
        if (event.cursor != null || event.family) continue;
        const entry = { ...event, id: event.id ?? `event-${this.eventCursor + index + 1}`,
          summary: event.summary || event.type || '世界状态更新' };
        this.events.push(entry);
        if (wake) await this.agencyReports?.proposal(entry);
        if (entry.type === 'monthly_report' && !this.reports.months.some(m => m.month_index === entry.month_index)) {
          const month = { ...entry };
          if (entry.tick === this.snapshot.tick) {
            month.regions = list(this.snapshot.regions).map(({ id, name, population, inventory, satisfaction }) => ({
              id, name, population, satisfaction, inventory: { production_goods: inventory?.production_goods }
            }));
          }
          this.reports.months.push(month);
          if (this.reports.months.length > maxMonths) this.monthEvidence.delete(this.reports.months.shift().month_index);
          await this.recordMonthEvidence(entry);
        }
        const recipients = [...list(entry.receivers), ...(typeof entry.receiver === 'string' ? [entry.receiver] : [])];
        if (wake) this.scheduler?.wake(recipients, entry.type);
      }
      if (!Number.isSafeInteger(page.next_cursor) || page.next_cursor < this.eventCursor ||
          (page.has_more && page.next_cursor === this.eventCursor)) throw Error('事件游标没有向前推进');
      this.eventCursor = page.next_cursor;
      if (!page.has_more) break;
    }
    if (wake) await this.agencyReports?.regional(this.nationalBriefing?.news);
    if (this.events.length > 200) this.events.splice(0, this.events.length - 200);
  }

  async refresh({ decrees = false } = {}) {
    this.updateSnapshot(await this.kernel.call('get_snapshot'));
    if (decrees) await this.syncDecrees();
    await this.collectEvents();
    return this.state();
  }

  async step() {
    const result = await this.kernel.call('step_tick');
    this.updateSnapshot(result.snapshot);
    await this.syncDecrees();
    await this.collectEvents();
    this.scheduler?.wake(list(result.woken_agents), 'world_tick');
    this.scheduler?.kick();
    return this.state();
  }

  async recordMonthEvidence({ month_index, tick }) {
    const agent_id = 'ministry_finance';
    const receipt = { session_id: this.reports.session_id, month_index, tick, agent_id };
    try {
      let cursor = 0;
      const entries = [];
      for (;;) {
        const page = await this.kernel.call('get_agent_ledger_page', agent_id, tick, cursor, 100);
        if (page.error || !page.entries) throw Error(page.error || '缺少主体可见账目');
        entries.push(...list(page.entries));
        if (!page.has_more) break;
        if (!Number.isSafeInteger(page.next_cursor) || page.next_cursor <= cursor) throw Error('账目游标没有向前推进');
        cursor = page.next_cursor;
      }
      this.monthEvidence.set(month_index, { ...receipt, available: true, complete: true, entries });
    } catch (error) {
      console.error('月结凭据读取失败', month_index, error.message);
      this.monthEvidence.set(month_index, { ...receipt, available: false, entries: null });
    }
  }

  reportEvidence(monthIndex) {
    const evidence = this.monthEvidence.get(monthIndex);
    if (!evidence) throw new RequestError(404, '找不到该月报');
    return evidence;
  }

  async governance() {
    const network = await this.kernel.call('get_governance_network');
    return { ...network, edges: list(network.edges), session_id: this.reports.session_id, tick: this.snapshot.tick };
  }

  async agentEvents(id, params) {
    if (!this.snapshot.agents_status.some(a => a.id === id)) throw new RequestError(404, '机构未登记');
    if (params.has('session_id') && params.get('session_id') !== this.reports.session_id) throw new RequestError(409, '对局已更换');
    if (!this.nationalBriefing) throw new RequestError(503, '内核未提供地区事件接口');
    // The cursor counts scanned rows, including invisible ones. Never filter the leader feed here.
    const eventId = params.get('event');
    const revision = this.snapshot.revision;
    const cached = this.actorFeeds.get(id);
    if (cached && cached.revision === revision && cached.eventId === eventId) return cached.reply;
    // Reproject on a revision change: a previously authorized row need not remain visible.
    let cursor = 0, recent = [], requested = null;
    let page;
    do {
      page = await this.kernel.call('get_world_events', id, cursor, 100);
      if (!page.ok || !Number.isSafeInteger(page.next_cursor) || page.next_cursor < cursor ||
          (page.has_more && page.next_cursor === cursor)) throw new RequestError(502, '机构可见事件读取失败');
      const rows = list(page.events);
      if (eventId && !requested) requested = rows.find(e => e.id === eventId) ?? null;
      recent = [...recent, ...rows].slice(-50);
      cursor = page.next_cursor;
    } while (page.has_more);
    const reply = {session_id:this.reports.session_id, agent_id:id, tick:this.snapshot.tick, revision, events:recent, requested_event:requested};
    this.actorFeeds.set(id, {revision, eventId, reply});
    return reply;
  }

  async applyEventResolution(basis, decree) {
    if (!basis || basis.type !== 'event' || typeof basis.event_id !== 'string') return null;
    try {
      const result = await this.kernel.call('resolve_world_event', basis.event_id, {
        decree_id: decree.id, text: decree.raw_text, source: 'decree',
      });
      return result?.ok ? result : null;
    } catch {
      return null;
    }
  }

  async resolveEvent(data, commandId) {
    check(typeof data.event_id === 'string' && data.event_id.length > 0 && data.event_id.length <= 128,
      '事件处置需要有效的 event_id');
    check(Object.keys(data).every(key => ['session_id','command_id','event_id','text','source','decree_id'].includes(key)),
      '事件处置含不支持的字段');
    check(this.nationalBriefing?.news.some(row => row.id === data.event_id), '该事件不在当前地区简报内');
    const result = await this.kernel.call('resolve_world_event', data.event_id, {
      ...(typeof data.decree_id === 'string' ? { decree_id: data.decree_id } : {}),
      ...(typeof data.text === 'string' ? { text: data.text } : {}),
      ...(typeof data.source === 'string' ? { source: data.source } : {}),
    });
    check(result?.ok, result?.reason || '事件处置失败');
    await this.refresh();
    return {ok:true, queued:false, event_id:data.event_id, resolution:result.resolution};
  }

  async decideEvent(data, commandId) {
    check(typeof data.session_id === 'string' && typeof data.command_id === 'string' &&
      Object.keys(data).every(k => ['session_id','command_id','case_id','choice_id'].includes(k)), '事件办理只接受本局案件和选项');
    const item = this.nationalBriefing?.action_items.find(i => i.case_id === data.case_id);
    check(this.nationalBriefing?.decision_runtime_available && item && list(item.choices).some(c => c.choice_id === data.choice_id), '该选项已不在当前可办范围');
    if (this.eventOrders.get(data.case_id)?.status === 'queued') throw new RequestError(409, '此案已有待执行决定');
    const result = await this.kernel.call('enqueue_player_command', {type:'national_event_decision',case_id:data.case_id,choice_id:data.choice_id,request_id:commandId});
    if (!result.ok) throw new RequestError(409, result.reason || '内核拒绝办理');
    this.eventOrders.set(data.case_id, {case_id:data.case_id, choice_id:data.choice_id, request_id:commandId, tick:this.snapshot.tick, status:result.queued?'queued':'applied'});
    // Keep pending orders until Lua drains them; only the last few finished receipts go on the wire.
    const finished = [...this.eventOrders.values()].filter(o => o.status !== 'queued');
    for (const o of finished.slice(0, Math.max(0, finished.length - 24))) this.eventOrders.delete(o.case_id);
    await this.refresh();
    return {ok:true, queued:!!result.queued, case_id:data.case_id, choice_id:data.choice_id, ledger_id:result.ledger_id};
  }

  async fiscalReports() {
    const { historical_samples: history } = await this.kernel.call('get_player_report', { limit: 0 });
    return { ...this.reports, revision: this.snapshot.revision,
      historical_samples: { ...history, months: list(history.months), years: list(history.years) } };
  }

  async reportObservation(period, index) {
    const source_id = `chronicle:${period}:${index}`;
    const trace = await this.kernel.call('get_trace', { source_id }, 'player_leader');
    const observations = list(trace.observations);
    if (!observations.length) throw new RequestError(404, '该期还没有结算样本');
    return { ...trace, observations, session_id: this.reports.session_id };
  }

  async agent(id) {
    const view = await this.kernel.call('get_agent_view', id);
    if (view.error) throw new RequestError(404, '找不到该主体');
    view.confirmed_deltas = list(view.confirmed_deltas);
    view.execution_results = list(view.execution_results);
    view.visible_state.active_decrees = list(view.visible_state.active_decrees).map(normalizeDecree);
    view.visible_state.active_plans = list(view.visible_state.active_plans);
    if (['commercial_bank', 'soe_enterprise', 'private_enterprise'].includes(id)) {
      const credit = await this.kernel.call('credit_positions', id);
      if (!credit.error && credit.ok !== false) view.visible_state.credit_positions = credit;
    }
    view.session_id = this.reports.session_id;
    view.revision = this.snapshot.revision;
    view.decision_history = this.scheduler?.history.filter(d => d.agent_id === id).slice(-10) ?? [];
    return view;
  }

  async submit(text) {
    check(typeof text === 'string' && text.trim().length > 0, '请输入政令原文');
    check(text.length <= 8000, '政令原文请控制在 8000 字符以内');
    const result = await this.kernel.call('submit_decree', text);
    if (!result.decree) throw new RequestError(400, result.reason);
    const decree = normalizeDecree(result.decree);
    this.decrees.set(decree.id, { id: decree.id, raw_text: decree.raw_text, status: 'draft', version: decree.version });
    this.drafts.create(decree);
    this.dictionary = result.registered_dictionary;
    await this.refresh({ decrees: true });
    return this.drafts.view(decree.id);
  }

  draft(id) { return this.drafts.view(id); }

  async saveDraft(id, revision, interpretation, acknowledged, scopeConfirmed) {
    return this.drafts.update(id, revision, interpretation, acknowledged, scopeConfirmed);
  }

  activate(decree, result) {
    decree.status = 'active';
    decree.version = result.decree_version;
    decree.effective_tick = result.effective_tick;
    decree.expiry_tick = result.expiry_tick;
    const replaced = this.decrees.get(decree.interpretation.replaces_decree_id);
    if (replaced) replaced.status = 'repealed';
  }

  async confirm(id, draftRevision, commandId = randomUUID()) {
    const decree = this.decrees.get(id);
    if (!decree) throw new RequestError(404, '找不到该政令');
    const stored = this.drafts.confirmable(id, draftRevision);
    let parsed = interpretationOf(stored, this.dictionary, this.decrees);
    let validation = await this.kernel.call('validate_decree', id, parsed);
    if (!validation.ok) {
      // The player's text is always deliverable. If a structured clause cannot
      // pass the kernel, issue the original as an intent directive instead of
      // turning the drafting screen into a dead end.
      parsed = { goals: [], scope: { agents: [], regions: [] }, hard_constraints: [], soft_priorities: {} };
      validation = await this.kernel.call('validate_decree', id, parsed);
      const entry = this.drafts.items.get(id);
      if (entry) {
        entry.interpretation = parsed;
        entry.intent_only = true;
        entry.diagnostics = [...entry.diagnostics.filter(item => item.code !== 'intent_only'), {
          code: 'lua_fallback', level: 'info', field: 'interpretation',
          message: '结构化条款未通过内核校验，已按原文作为施政意图签发，由 Jev 判断。',
        }];
      }
    }
    if (!validation.ok) throw new RequestError(400, '草案已不满足当前规则：' + validation.reason);
    const result = await this.kernel.call('enqueue_player_command', {
      type: 'confirm_decree', decree_id: id, interpretation: parsed, command_id: commandId,
    });
    if (!result.ok) throw new RequestError(400, result.reason);
    decree.interpretation = parsed;
    if (result.queued) {
      decree.status = 'queued';
      this.queued.set(id, { command_id: commandId });
    } else {
      this.activate(decree, result);
      await this.applyEventResolution(this.drafts.items.get(id)?.basis, decree);
    }
    await this.refresh({ decrees: true });
    return { ...result, draft_id: id, draft_revision: draftRevision };
  }

  async pause(paused) {
    check(typeof paused === 'boolean', 'paused 必须为布尔值');
    const result = await this.kernel.call('set_paused', paused);
    if (!paused) {
      for (const reply of list(result.drained?.player_results)) {
        if (reply.command_type === 'national_event_decision') {
          const order = [...this.eventOrders.values()].find(o => o.request_id === reply.request_id);
          if (order) Object.assign(order, {status:reply.ok?'applied':'rejected', reason:reply.reason, tick:this.snapshot.tick});
          continue;
        }
        const id = reply.decree_id ?? [...this.queued].find(([, v]) => v.command_id && v.command_id === reply.command_id)?.[0];
        const decree = this.decrees.get(id);
        if (!decree) continue; // Other player commands share this queue.
        if (reply.ok) {
          this.activate(decree, reply);
          await this.applyEventResolution(this.drafts.items.get(id)?.basis, decree);
        } else {
          decree.status = 'draft';
          decree.error = reply.reason;
        }
      }
      this.queued.clear();
      this.scheduler?.observeDrained(result.drained);
    }
    await this.refresh({ decrees: true });
    if (!paused) this.scheduler?.kick();
    return this.state();
  }

  async wakeAgent(id) {
    const result = await this.kernel.call('wake_agent', id);
    if (!result.ok) throw new RequestError(400, result.reason || '无法唤醒主体');
    await this.refresh();
    this.scheduler?.wake([id], 'manual');
    return this.state();
  }
}
