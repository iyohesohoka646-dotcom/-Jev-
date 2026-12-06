import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openKernel } from '../server/kernel.mjs';
import { Game } from '../server/game.mjs';
import { CommandRegistry } from '../server/commands.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const policy = overrides => ({ goals: ['boost_industrial_output'], scope: { agents: [], regions: [] },
  hard_constraints: [{ type: 'max_fiscal_spend', limit: 80 }, { type: 'min_food_budget', limit: 35 }],
  soft_priorities: { industrial_priority: 0.8 }, duration_ticks: 90, ...overrides });
const queue = () => { let tail = Promise.resolve(); return work => {
  const result = tail.then(work); tail = result.catch(() => {}); return result;
}; };
const ready = async predicate => {
  for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw Error('operation did not start');
};
async function world(t) {
  const kernel = await openKernel(root + '/lua_kernel');
  t.after(() => kernel.close());
  const game = new Game(kernel); await game.reset(); return game;
}
test('office alternatives remain optional text and bind acceptance to the exact original revision', async t => {
  const game = await world(t);
  const original = await game.submit('缩小贫富差距');
  const id = original.draft.draft_id;
  const ref = {draft_id: id, draft_revision: 1, alternative_id: 'a1'};
  game.drafts.entry(id).office_advice = {status: 'ready', alternatives: [
    {id: 'a1', label: '改变政策目标：支持就业', text: '促进就业'}
  ]};
  assert.deepEqual(game.drafts.checkAlternative(ref, '促进就业'), ref);
  assert.throws(() => game.drafts.checkAlternative(ref, '稳定财政'), error => error.status === 400);
  assert.deepEqual(game.draft(id).interpretation.goals, []);
  assert.equal(game.draft(id).draft.original_text, '缩小贫富差距');
  await game.saveDraft(id, 1, policy(), true);
  assert.throws(() => game.drafts.checkAlternative(ref, '促进就业'), error => error.status === 409);
});
function parsed(request, interpretation = policy(), diagnostics = []) {
  return { type: 'decree_interpretation', status: 'ok', run_id: request.run_id, request_id: request.request_id,
    draft: { run_id: request.run_id, draft_id: request.id, draft_revision: request.revision,
      original_text: request.text }, interpretation, diagnostics, interpreter: 'rules-v1' };
}

test('versioned edits stay a preview; old confirmation fails; paused confirmation applies the saved version once', async t => {
  const game = await world(t);
  await game.pause(true);
  const created = await game.submit('未来90天，优先发展工业');
  const id = created.draft.draft_id;
  assert.equal(created.draft.draft_revision, 1);
  assert.equal(created.draft.native_version, 0);
  assert.equal(created.can_confirm, false);
  const revision = (await game.kernel.call('get_snapshot')).revision;
  const saved = await game.saveDraft(id, 1, policy(), false);
  assert.equal(saved.draft.draft_revision, 2);
  assert.equal(saved.can_confirm, true);
  assert.equal((await game.kernel.call('get_snapshot')).revision, revision, 'A preflight is read-only');
  assert.equal((await game.kernel.call('get_decree_registry')).decrees[0].status, 'PENDING_CONFIRM');
  await assert.rejects(game.confirm(id, 1), error => error.status === 409);
  const confirmed = await game.confirm(id, 2, 'queue-policy');
  assert.equal(confirmed.queued, true);
  await assert.rejects(game.saveDraft(id, 2, policy(), false), error => error.status === 409);
  await assert.rejects(game.confirm(id, 2), error => error.status === 409);
  await game.pause(false);
  const active = game.decrees.get(id);
  assert.equal(active.status, 'active');
  assert.deepEqual(active.hard_constraints, policy().hard_constraints);
  assert.equal(active.soft_priorities.industrial_priority, 0.8);
  assert.equal(game.events.filter(event => event.type === 'decree_activated' && event.decree_id === id).length, 1);
});

test('registered scope, percentages, multiple bans and scope-aware fiscal constraints are checked before saving', async t => {
  const game = await world(t);
  const id = (await game.submit('禁止新增贷款和还款')).draft.draft_id;
  for (const scope of [false, null, { agents: ['not_registered'], regions: [] }, { agents: ['commercial_bank', 'commercial_bank'], regions: [] }]) {
    await assert.rejects(game.saveDraft(id, 1, policy({ scope }), false), error => error.status === 400);
  }
  await assert.rejects(game.saveDraft(id, 1, policy({ hard_constraints: [{ type: 'max_tax_rate', limit: 20 }] }), false), error => error.status === 400);
  const contradictory = [{ type: 'max_fiscal_spend', limit: 20 }, { type: 'min_food_budget', limit: 35 }];
  await assert.rejects(game.saveDraft(id, 1, policy({ hard_constraints: contradictory }), false), error => error.status === 400);
  assert.equal(game.draft(id).draft.draft_revision, 1, 'rejected edits do not advance the draft');
  const saved = await game.saveDraft(id, 1, policy({ goals: [], scope: { agents: ['commercial_bank'], regions: [] },
    hard_constraints: [{ type: 'forbid_action', action_type: 'loan' }, { type: 'forbid_action', action_type: 'loan_repayment' }], soft_priorities: {} }), false);
  assert.equal(saved.can_confirm, true, 'a pure prohibition needs no invented goal');
  await game.confirm(id, 2);
  assert.deepEqual(game.decrees.get(id).scope.agents, ['commercial_bank']);
  assert.equal(game.decrees.get(id).hard_constraints.length, 2);
  const other = (await game.submit('只约束工业拨款')).draft.draft_id;
  assert.equal((await game.saveDraft(other, 1, policy({ scope: { agents: ['ministry_industry'], regions: [] },
    hard_constraints: contradictory }), false)).can_confirm, true, 'industrial cap and food floor concern different allocations');
});

test('parser warnings and errors stay visible but never block delivery', async t => {
  const game = await world(t);
  const created = await game.submit('支持工业，并施展魔法');
  const request = { id: created.draft.draft_id, run_id: created.session_id, revision: 1, text: created.draft.original_text };
  const warning = { code: 'unrecognized', level: 'warning', field: 'text', message: '施展魔法暂未支持' };
  const preview = await game.drafts.attach(request.id, request.run_id, 1, parsed(request, policy(), [warning]));
  assert.equal(preview.can_confirm, true);
  assert.ok(preview.diagnostics.some(item => item.code === 'unrecognized'));
  const reviewed = await game.saveDraft(request.id, 1, preview.interpretation, true);
  assert.equal(reviewed.can_confirm, true);
  const confirmed = await game.confirm(request.id, reviewed.draft.draft_revision);
  assert.equal(confirmed.ok, true);

  const second = await game.submit('在未知地区发展工业');
  const r = { id: second.draft.draft_id, run_id: second.session_id, revision: 1, text: second.draft.original_text };
  await game.drafts.attach(r.id, r.run_id, 1, parsed(r, policy(), [{ code: 'unknown_scope', level: 'error', field: 'scope', message: '范围无法识别' }]));
  const acknowledged = await game.saveDraft(r.id, 1, policy(), true);
  assert.equal(acknowledged.can_confirm, true);
  const corrected = await game.saveDraft(r.id, 2, policy({ scope: { agents: ['ministry_industry'], regions: [] } }), true);
  assert.equal(corrected.can_confirm, true);

  const conflict = await game.submit('财政支出不超过50，财政支出不超过40');
  const c = { id: conflict.draft.draft_id, run_id: conflict.session_id, revision: 1, text: conflict.draft.original_text };
  const conflicting = policy({ hard_constraints: [{ type: 'max_fiscal_spend', limit: 50 }, { type: 'max_fiscal_spend', limit: 40 }] });
  await game.drafts.attach(c.id, c.run_id, 1, parsed(c, conflicting,
    [{ code: 'conflicting_constraint_values', level: 'error', field: 'hard_constraints', rule_type: 'max_fiscal_spend', message: '请明确上限' }]));
  assert.equal((await game.saveDraft(c.id, 1, { ...conflicting, hard_constraints: [
    ...conflicting.hard_constraints, { type: 'max_fiscal_spend', limit: 30 }] }, true)).can_confirm, true);

  const third = await game.submit('在未知范围保障就业');
  const s = { id: third.draft.draft_id, run_id: third.session_id, revision: 1, text: third.draft.original_text };
  await game.drafts.attach(s.id, s.run_id, 1, parsed(s, policy(), [{ code: 'unknown_scope', level: 'error', field: 'scope', message: '范围无法识别' }]));
  const explicitlyGlobal = await game.saveDraft(s.id, 1, policy(), false, true);
  assert.equal(explicitlyGlobal.can_confirm, true, 'explicit reviewed scope can intentionally be nationwide');
  assert.deepEqual(explicitlyGlobal.interpretation.scope, { agents: [], regions: [] });
});

test('unrelated edits do not turn parser notes into another blocking gate', async t => {
  const game = await world(t);
  const first = await game.submit('财政支出不超过50，税率不超过120%');
  const r = { id: first.draft.draft_id, run_id: first.session_id, revision: 1, text: first.draft.original_text };
  const original = policy({ hard_constraints: [{ type: 'max_fiscal_spend', limit: 50 }] });
  await game.drafts.attach(r.id, r.run_id, 1, parsed(r, original,
    [{ code: 'invalid_tax', level: 'error', field: 'hard_constraints', rule_type: 'max_tax_rate', message: '税率超限' }]));
  const unrelated = await game.saveDraft(r.id, 1, { ...original,
    hard_constraints: [{ type: 'max_fiscal_spend', limit: 40 }] }, true);
  assert.equal(unrelated.can_confirm, true);
  const corrected = await game.saveDraft(r.id, 2, { ...unrelated.interpretation,
    hard_constraints: [...unrelated.interpretation.hard_constraints, { type: 'max_tax_rate', limit: 0.2 }] }, true);
  assert.equal(corrected.can_confirm, true);

  const second = await game.submit('对财政部、工信部和未知部门，优先工业');
  const s = { id: second.draft.draft_id, run_id: second.session_id, revision: 1, text: second.draft.original_text };
  const scoped = policy({ scope: { agents: ['ministry_finance', 'ministry_industry'], regions: [] } });
  await game.drafts.attach(s.id, s.run_id, 1, parsed(s, scoped,
    [{ code: 'unknown_scope', level: 'error', field: 'scope', message: '未知部门' }]));
  const reordered = await game.saveDraft(s.id, 1, { ...scoped,
    scope: { agents: ['ministry_industry', 'ministry_finance'], regions: [] } }, true);
  assert.equal(reordered.can_confirm, true);
});

test('an unparsed decree is delivered as an intent directive to Jev', async t => {
  const game = await world(t);
  const text = '让城市夜晚更明亮，大家心情更好';
  const created = await game.submit(text);
  const request = { id: created.draft.draft_id, run_id: created.session_id, revision: 1, text };
  const preview = await game.drafts.attach(request.id, request.run_id, 1, parsed(request,
    { goals: [], scope: { agents: [], regions: [] }, hard_constraints: [], soft_priorities: {} }, []));
  assert.equal(preview.draft.intent_only, true);
  assert.equal(preview.can_confirm, true);
  assert.equal(preview.draft.delivery, 'jev_intent');
  assert.ok(preview.diagnostics.some(item => item.code === 'intent_only'));
  const confirmation = await game.confirm(request.id, preview.draft.draft_revision);
  assert.equal(confirmation.ok, true);
  const registry = await game.kernel.call('get_decree_registry');
  const native = registry.decrees.find(item => item.id === request.id);
  assert.equal(native.status, 'ACTIVE');
  assert.equal(native.raw_text, text);
  assert.deepEqual(native.goals, {});
  const candidates = await game.kernel.call('generate_candidates', 'ministry_industry');
  const visible = candidates.view.visible_state.active_decrees.find(item => item.id === request.id);
  assert.equal(visible.raw_text, text, 'Jev receives the original text as a directive');
});

test('a kernel-invalid structured clause is delivered as intent instead of blocking', async t => {
  const game = await world(t);
  const text = '财政支出不超过20，粮食预算至少35';
  const created = await game.submit(text);
  const request = { id: created.draft.draft_id, run_id: created.session_id, revision: 1, text };
  const contradictory = policy({ hard_constraints: [
    { type: 'max_fiscal_spend', limit: 20 }, { type: 'min_food_budget', limit: 35 },
  ] });
  const preview = await game.drafts.attach(request.id, request.run_id, 1, parsed(request, contradictory, []));
  assert.equal(preview.can_confirm, true);
  const confirmation = await game.confirm(request.id, preview.draft.draft_revision);
  assert.equal(confirmation.ok, true);
  const active = game.decrees.get(request.id);
  assert.equal(active.status, 'active');
  assert.equal(active.raw_text, text);
  assert.deepEqual(active.goals, []);
  assert.deepEqual(game.draft(request.id).interpretation.goals, []);
  assert.ok(game.draft(request.id).diagnostics.some(item => item.code === 'lua_fallback'));
});

test('one deferred interpretation per command; clock and edits proceed while it waits; late result cannot overwrite edits', async t => {
  const game = await world(t), enqueue = queue(), commands = new CommandRegistry();
  const body = { text: '优先发展工业', session_id: game.reports.session_id, command_id: 'interpret-once' };
  let release, prepared, calls = 0;
  const submit = () => commands.executeDeferred(game, '/api/decrees', body, enqueue,
    async () => {
      const created = await game.submit(body.text);
      prepared = { id: created.draft.draft_id, run_id: created.session_id, revision: 1, text: body.text };
      return prepared;
    },
    async request => { calls++; return new Promise(resolve => { release = () => resolve(parsed(request)); }); },
    async (request, reply) => game.drafts.attach(request.id, request.run_id, request.revision, reply));
  const first = submit();
  await ready(() => calls === 1);
  const duplicate = submit();
  await enqueue(() => game.step());
  assert.equal(game.snapshot.tick, 1);
  const edited = await enqueue(() => game.saveDraft(prepared.id, 1, policy({ duration_ticks: 30 }), false));
  release();
  const [a, b] = await Promise.all([first, duplicate]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
  assert.equal(a.draft.draft_revision, edited.draft.draft_revision);
  assert.equal(a.interpretation.duration_ticks, 30);
  assert.equal(game.decrees.size, 1);
});

test('reset rejects late interpretation and old-session confirmation even when native draft IDs repeat', async t => {
  const game = await world(t), enqueue = queue(), commands = new CommandRegistry();
  const oldRun = game.reports.session_id;
  let release;
  const pending = commands.executeDeferred(game, '/api/decrees', { text: '保障就业', session_id: oldRun, command_id: 'old-draft' }, enqueue,
    async () => {
      const result = await game.submit('保障就业');
      return { id: result.draft.draft_id, revision: 1, run_id: oldRun, text: '保障就业' };
    }, request => new Promise(resolve => { release = () => resolve(parsed(request)); }),
    (request, reply) => game.drafts.attach(request.id, request.run_id, request.revision, reply));
  const rejected = assert.rejects(pending, error => error.status === 409);
  await ready(() => release);
  await enqueue(() => game.reset());
  const fresh = await enqueue(() => game.submit('保障粮食供应'));
  release(); await rejected;
  assert.equal(fresh.draft.draft_id, 'decree_001');
  assert.equal(game.draft('decree_001').draft.original_text, '保障粮食供应');
  await assert.rejects(commands.execute(game, '/api/decrees/decree_001/confirm',
    { session_id: oldRun, command_id: 'stale-confirm' }, () => game.confirm('decree_001', 1)), error => error.status === 409);
});
