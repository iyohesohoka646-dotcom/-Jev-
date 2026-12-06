import { randomUUID } from 'node:crypto';

const list = value => Array.isArray(value) ? value : [];
const reasonText = value => typeof value === 'string' ? value : value?.message || value?.code || '';

/** All Lua calls enter enqueue; only Python/model waiting happens outside it. */
export class DecisionScheduler {
  constructor(game, worker, enqueue, { mode = 'local', timeoutMs = 15000, concurrency = 4, perAgentTickLimit = 4, jevMaxCalls = Infinity } = {}) {
    this.game = game;
    this.worker = worker;
    this.enqueue = enqueue;
    this.mode = mode;
    this.jevMaxCalls = jevMaxCalls;
    this.jevRequests = 0;
    this.timeoutMs = timeoutMs;
    this.concurrency = concurrency;
    this.perAgentTickLimit = perAgentTickLimit;
    this.pending = new Map();
    this.inFlight = new Map();
    this.queued = new Map();
    this.history = [];
    this.starts = new Map();
    this.enabled = false;
    this.scheduled = false;
    this.lastError = null;
    game.scheduler = this;
    worker.onReady = () => this.kick();
  }

  status() {
    return { mode: this.mode, worker_status: this.worker.status,
      jev_calls_requested: this.jevRequests, jev_call_limit: Number.isFinite(this.jevMaxCalls) ? this.jevMaxCalls : null,
      last_error: this.worker.lastError || this.lastError,
      in_flight: this.inFlight.size, pending: this.pending.size, queued: this.queued.size,
      per_agent_tick_limit: this.perAgentTickLimit, recent_decisions: this.history.slice(-30) };
  }

  start() {
    this.enabled = true;
    this.wake(this.game.snapshot.agents_status.filter(a => a.active).map(a => a.id), 'initial_activation');
  }

  reset() {
    if (this.game.reports?.session_id) this.worker.cancelRun(this.game.reports.session_id);
    this.pending.clear(); this.inFlight.clear(); this.queued.clear(); this.starts.clear();
    this.history = []; this.lastError = null;
  }

  wake(ids, trigger = 'world_event') {
    const known = new Set((this.game.snapshot?.agents_status ?? []).map(a => a.id));
    for (const id of ids) {
      if (!known.has(id)) continue;
      // Repeated triggers while in flight become one fresh decision, never parallel requests.
      this.pending.set(id, { trigger, attempt: 0 });
    }
    this.kick();
  }

  kick() {
    if (!this.enabled || this.scheduled || this.game.snapshot?.paused || this.worker.status !== 'ready') return;
    this.scheduled = true;
    setImmediate(() => {
      this.enqueue(() => this.pump()).catch(error => { this.lastError = error.message; })
        .finally(() => { this.scheduled = false; });
    });
  }

  async pump() {
    if (!this.enabled || this.game.snapshot.paused || this.worker.status !== 'ready') return;
    const tick = this.game.snapshot.tick;
    let touched = false;
    for (const [agentId, trigger] of this.pending) {
      if (this.inFlight.size >= this.concurrency) break;
      if (this.inFlight.has(agentId)) continue;
      const count = this.starts.get(agentId);
      if (count?.tick === tick && count.count >= this.perAgentTickLimit) continue;
      this.pending.delete(agentId);
      this.starts.set(agentId, { tick, count: count?.tick === tick ? count.count + 1 : 1 });
      try {
        const source = await this.game.kernel.call('generate_candidates', agentId);
        touched = true;
        if (!source.ok) throw Error(source.reason || '候选生成失败');
        if (!list(source.candidates).length) {
          const rejected = source.rejected_candidates || {};
          const reasons = Object.entries(rejected).slice(0,10).map(([id, reason]) => `${id}: ${reasonText(reason)}`).join('；');
          this.append({ request_id: randomUUID(), run_id: this.game.reports.session_id, agent_id: agentId,
            requested_tick: tick, tick, trigger_type: trigger.trigger, status: 'blocked',
            model: '未调用模型', decision_source: 'lua_rules', rejected_candidates: rejected,
            reason: reasons ? `Lua 约束阻止所有候选：${reasons}；未调用模型。` : 'Lua 当前没有可执行候选；未调用模型。' });
          continue;
        }
        const requestId = randomUUID();
        const lifecycle = await this.game.kernel.call('begin_decision', requestId, agentId);
        if (!lifecycle.ok) throw Error(lifecycle.reason || '无法开始决策');
        touched = true;
        const entry = { request_id: requestId, run_id: this.game.reports.session_id, agent_id: agentId,
          source, candidate_set_id: `lua-${source.version_guard.candidate_batch_id}`, trigger: trigger.trigger,
          attempt: trigger.attempt, requested_tick: tick };
        this.inFlight.set(agentId, entry);
        const useJev = this.mode === 'jev' && list(source.candidates).length > 1 && this.jevRequests < this.jevMaxCalls;
        if (useJev) this.jevRequests++;
        const decisionMode = useJev ? 'jev' : 'local';
        // Never await this promise in the Lua/HTTP/clock command queue.
        this.worker.decide({ type: 'decide', run_id: entry.run_id, request_id: requestId,
          timeout_ms: this.timeoutMs, trigger_type: trigger.trigger, source, mode: decisionMode })
          .catch(error => ({ type: 'decision', run_id: entry.run_id, request_id: requestId,
            agent_id: agentId, candidate_set_id: entry.candidate_set_id, status: 'error',
            model: decisionMode, decision_source: useJev ? 'jev' : 'local_rules', error: error.message }))
          .then(reply => this.enqueue(() => this.receive(entry, reply)))
          .catch(error => { this.lastError = error.message; });
      } catch (error) {
        this.lastError = `${agentId}: ${error.message}`;
      }
    }
    if (touched) await this.game.refresh();
  }

  append(record) {
    this.history.push(record);
    if (this.history.length > 200) this.history.shift();
  }

  retry(entry, reason) {
    if (entry.attempt >= 1 || !/stale|candidate_batch|insufficient|proposal.*status/.test(reason || '')) return;
    this.pending.set(entry.agent_id, { trigger: 'dependency_changed', attempt: entry.attempt + 1 });
  }

  async receive(entry, reply) {
    if (entry.run_id !== this.game.reports.session_id || this.inFlight.get(entry.agent_id) !== entry) return;
    const record = { request_id: entry.request_id, run_id: entry.run_id, agent_id: entry.agent_id,
      requested_tick: entry.requested_tick, tick: this.game.snapshot.tick, trigger_type: entry.trigger,
      model: reply.model || this.mode, decision_source: reply.decision_source || (this.mode === 'jev' ? 'jev' : 'local_rules'),
      reason: reasonText(reply.reason), status: 'failed' };
    try {
      if (reply.run_id !== entry.run_id || reply.request_id !== entry.request_id || reply.agent_id !== entry.agent_id ||
          reply.candidate_set_id !== entry.candidate_set_id) throw Error('决策回包与请求/对局/候选集不匹配');
      if (reply.status !== 'ok') {
        record.status = reply.status === 'timeout' ? 'timeout' : 'failed';
        throw Error(reasonText(reply.error) || `决策状态 ${reply.status}`);
      }
      const chosen = list(entry.source.candidates).find(c => c.candidate_id === reply.candidate_id);
      if (!chosen) throw Error('决策选择了请求中不存在的候选');
      record.candidate_id = chosen.candidate_id;
      record.action_type = chosen.action_type;
      record.label = chosen.label || chosen.candidate_id;
      record.confidence = reply.confidence;
      record.probabilities = reply.probabilities;
      record.scores = reply.scores;
      const result = await this.game.kernel.call('apply_decision', entry.request_id, entry.agent_id,
        chosen.candidate_id, entry.source.version_guard);
      record.status = result.queued ? 'queued' : result.ok ? 'committed' : 'rejected';
      record.execution_reason = result.reason || (result.queued ? '暂停期间排队，恢复后重新校验' : 'ok');
      if (result.queued) this.queued.set(entry.request_id, { entry, record });
      if (!result.ok) this.retry(entry, result.reason);
      this.lastError = null;
    } catch (error) {
      record.error = error.message;
      this.lastError = error.message;
    } finally {
      // An end callback may never enter a new run: the run check above happens in the same queue.
      try { await this.game.kernel.call('end_decision', entry.request_id); }
      finally {
        this.inFlight.delete(entry.agent_id);
        this.append(record);
      }
      try { await this.game.refresh(); }
      finally { this.kick(); }
    }
  }

  observeDrained(drained = {}) {
    const results = list(drained.ai_results);
    for (const receipt of list(drained.decision_receipts)) {
      const job = this.queued.get(receipt.request_id);
      if (!job) continue;
      const result = results[receipt.ai_result_index - 1];
      if (!result) continue;
      job.record.status = result.ok ? 'committed' : 'rejected';
      job.record.tick = this.game.snapshot.tick;
      job.record.execution_reason = result.reason || 'ok';
      if (!result.ok) this.retry(job.entry, result.reason);
      this.queued.delete(receipt.request_id);
    }
  }
}
