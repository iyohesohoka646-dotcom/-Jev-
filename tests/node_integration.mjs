import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { openKernel } from '../server/kernel.mjs';
import { Game } from '../server/game.mjs';
import { DecisionScheduler } from '../server/scheduler.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, milliseconds = 5000) {
  const end = Date.now() + milliseconds;
  while (Date.now() < end) { const result = await predicate(); if (result) return result; await delay(20); }
  throw Error('Condition did not become true');
}
function commandQueue() {
  let tail = Promise.resolve();
  return fn => { const result = tail.then(fn); tail = result.catch(() => {}); return result; };
}

test('real HTTP → Python local rules → one Lua world; pause, IDs, resume, reset, stream', { timeout: 20000 }, async t => {
  const child = spawn(process.execPath, ['server/main.mjs'], {
    cwd: root, env: { ...process.env, PORT: '0', DECISION_MODE: 'local' }, stdio: ['ignore', 'pipe', 'pipe']
  });
  let errors = '';
  child.stderr.on('data', data => { errors += data.toString(); });
  t.after(async () => { child.kill('SIGTERM'); if (child.exitCode === null) await once(child, 'exit'); });
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Host startup: ' + errors)), 12000);
    child.stdout.on('data', data => {
      const match = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { clearTimeout(timer); resolve(match[0]); }
    });
    child.on('error', error => { clearTimeout(timer); reject(error); });
  });
  const get = async route => { const response = await fetch(base + route); assert.equal(response.status, 200); return response.json(); };
  const initial = await get('/api/state');
  assert.equal(initial.snapshot.revision, 0, 'Opening the host must attach to the world created by Lua');
  const sid = initial.session_id;
  const post = async (route, body, id, session = sid) => {
    const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, session_id: session, command_id: id }) });
    return { status: response.status, data: await response.json() };
  };
  const active = await until(async () => {
    const state = await get('/api/state');
    return state.decision_runtime.recent_decisions.some(d => d.status === 'committed') ? state : false;
  });
  assert.equal(active.snapshot.agents_status.length, 29);
  assert.equal(active.decision_runtime.worker_status, 'ready', errors);
  assert.ok(active.decision_runtime.recent_decisions.every(d => d.decision_source !== 'jev'));

  const paused = (await post('/api/pause', { paused: true }, 'pause-one')).data;
  await post('/api/speed', { speed: 5 }, 'speed-five');
  await delay(200);
  assert.equal((await get('/api/state')).snapshot.tick, paused.snapshot.tick);
  const text = '未来90天，财政支出不超过80，粮食预算至少35，优先发展工业';
  const drafted = await post('/api/decrees', { text }, 'draft-one');
  assert.equal(drafted.status, 200);
  assert.equal(drafted.data.interpreter, 'rules-v1');
  assert.equal(drafted.data.can_confirm, true);
  assert.equal(drafted.data.interpretation.duration_ticks, 90);
  assert.ok(drafted.data.interpretation.hard_constraints.some(rule => rule.type === 'max_fiscal_spend' && rule.limit === 80));
  assert.ok(drafted.data.interpretation.hard_constraints.some(rule => rule.type === 'min_food_budget' && rule.limit === 35));
  const duplicate = await post('/api/decrees', { text }, 'draft-one');
  assert.deepEqual(duplicate, drafted);
  assert.equal((await post('/api/decrees', { text: '不同命令' }, 'draft-one')).status, 409);
  const id = drafted.data.decree.id;
  assert.equal((await get(`/api/decrees/${id}/draft`)).draft.draft_revision, 1);
  const saved = await post(`/api/decrees/${id}/draft`, { draft_revision: 1,
    interpretation: { ...drafted.data.interpretation, duration_ticks: 30, scope: { agents: ['ministry_finance'], regions: [] } },
    acknowledge_warnings: false }, 'save-one');
  assert.equal(saved.status, 200);
  assert.equal(saved.data.draft.draft_revision, 2);
  assert.equal((await post(`/api/decrees/${id}/confirm`, { draft_id: id, draft_revision: 1 }, 'stale-confirm')).status, 409);
  assert.equal((await post(`/api/decrees/${id}/confirm`, { draft_id: id, draft_revision: 2,
    interpretation: { goals: ['raise_employment'] } }, 'forged-confirm')).status, 400);
  const confirmation = { draft_id: id, draft_revision: 2 };
  const confirmed = await post(`/api/decrees/${id}/confirm`, confirmation, 'confirm-one');
  assert.equal(confirmed.data.queued, true);
  assert.deepEqual(await post(`/api/decrees/${id}/confirm`, confirmation, 'confirm-one'), confirmed);
  assert.equal((await get('/api/state')).decrees.filter(d => d.id === id).length, 1);
  const resumed = (await post('/api/pause', { paused: false }, 'resume-one')).data;
  assert.equal(resumed.decrees.find(d => d.id === id).status, 'active');
  assert.deepEqual(resumed.decrees.find(d => d.id === id).scope.agents, ['ministry_finance']);
  assert.equal(resumed.decrees.find(d => d.id === id).expiry_tick - resumed.decrees.find(d => d.id === id).effective_tick, 30);
  assert.ok(resumed.events.some(e => e.type === 'decree_activated' && e.decree_id === id));
  await until(async () => (await get('/api/state')).snapshot.tick > paused.snapshot.tick, 4000);

  const controller = new AbortController();
  const stream = await fetch(base + '/api/stream', { signal: controller.signal });
  assert.equal(stream.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const firstFrame = await stream.body.getReader().read();
  assert.match(new TextDecoder().decode(firstFrame.value), /event: state/);
  controller.abort();
  const reset = await post('/api/reset', {}, 'reset-one');
  assert.equal(reset.status, 200);
  assert.notEqual(reset.data.session_id, sid);
  assert.equal(reset.data.snapshot.tick, 0);
  assert.equal(reset.data.speed, 1);
  assert.equal((await post('/api/pause', { paused: true }, 'old-pause')).status, 409);
  assert.equal((await post('/api/reset', {}, 'reset-one')).status, 409);
  const fresh = await get('/api/state');
  assert.ok(fresh.decision_runtime.recent_decisions.every(d => d.run_id === fresh.session_id));
});

test('pending model does not block clock; paused choice drains by request ID; old run is ignored', { timeout: 10000 }, async t => {
  const kernel = await openKernel(root + '/lua_kernel');
  t.after(() => kernel.close());
  const game = new Game(kernel); await game.reset();
  const jobs = [];
  const worker = { status: 'ready', lastError: null,
    decide(request) { return new Promise(resolve => jobs.push({ request, resolve })); }, cancelRun() {} };
  const enqueue = commandQueue();
  const scheduler = new DecisionScheduler(game, worker, enqueue, { concurrency: 1 });
  scheduler.enabled = true;
  scheduler.wake(['ministry_industry'], 'manual');
  await until(() => jobs.length === 1);
  scheduler.wake(['ministry_industry', 'ministry_industry'], 'repeated_event');
  assert.equal(jobs.length, 1);
  await enqueue(() => game.step());
  assert.equal(game.snapshot.tick, 1, 'Clock must advance while the model promise is unresolved');
  await enqueue(() => game.pause(true));
  const finish = job => job.resolve({ type: 'decision', run_id: job.request.run_id, request_id: job.request.request_id,
    agent_id: job.request.source.agent_id, candidate_set_id: `lua-${job.request.source.version_guard.candidate_batch_id}`,
    status: 'ok', candidate_id: job.request.source.candidates[0].candidate_id, model: 'test-local', decision_source: 'local_rules' });
  finish(jobs[0]);
  await until(() => scheduler.history.some(h => h.status === 'queued'));
  assert.equal(game.snapshot.tick, 1);
  const queuedId = jobs[0].request.request_id;
  await enqueue(() => game.pause(false));
  assert.equal(scheduler.history.find(h => h.request_id === queuedId).status, 'committed');
  await until(() => jobs.length === 2);
  const old = jobs[1];
  await enqueue(async () => { scheduler.reset(); await game.reset(); });
  finish(old);
  await delay(60);
  await enqueue(() => game.refresh());
  assert.equal(game.snapshot.tick, 0);
  assert.equal(scheduler.history.length, 0);
  assert.equal((await game.agent('ministry_industry')).confirmed_deltas.length, 0);
  scheduler.enabled = false;
});

test('native event cursor preserves immediate decrees and calendar monthly reports', async t => {
  const kernel = await openKernel(root + '/lua_kernel');
  t.after(() => kernel.close());
  const game = new Game(kernel); await game.reset();
  const { decree } = await game.submit('促进就业');
  const preview = await game.saveDraft(decree.id, 1, { goals: ['raise_employment'], duration_ticks: 90 }, false);
  await game.confirm(decree.id, preview.draft.draft_revision);
  assert.ok(game.events.some(e => e.type === 'decree_activated' && e.decree_id === decree.id));
  for (let day = 0; day < 30; day++) await game.step();
  assert.equal(game.reports.months.length, 1);
  assert.equal(game.reportEvidence(1).available, true);
  assert.equal(game.reportEvidence(1).complete, true);
  assert.ok(game.reportEvidence(1).entries.every(e => e.tick === 30));
  const eventIds = game.events.map(e => e.id);
  await game.refresh();
  assert.deepEqual(game.events.map(e => e.id), eventIds);
});

test('monthly evidence archives all pages beyond the old 200-entry cap', async () => {
  const requested = [];
  const all = Array.from({ length: 201 }, (_, i) => ({ ledger_id: `ledger-${i}`, tick: 30 }));
  const kernel = { async call(method, agent, tick, cursor, limit) {
    assert.equal(method, 'get_agent_ledger_page'); requested.push(cursor);
    const entries = all.slice(cursor, cursor + limit);
    return { entries, next_cursor: cursor + entries.length, has_more: cursor + entries.length < all.length, total_entries: all.length };
  } };
  const game = new Game(kernel); game.reports = { session_id: 'test-run' }; game.monthEvidence = new Map();
  await game.recordMonthEvidence({ month_index: 1, tick: 30 });
  assert.deepEqual(requested, [0, 100, 200]);
  assert.equal(game.reportEvidence(1).entries.length, 201);
  assert.equal(game.reportEvidence(1).entries[0].ledger_id, 'ledger-0');
});
