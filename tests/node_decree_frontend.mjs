import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const { createDecreeController } = createRequire(import.meta.url)('../frontend/decree.js');
const clone = value => JSON.parse(JSON.stringify(value));
const dictionary = { goal_types: ['raise_employment', 'ensure_food_supply'], hard_constraint_types: ['forbid_action', 'max_tax_rate', 'max_fiscal_spend'],
  action_types: ['loan', 'loan_repayment'], soft_priority_types: ['food_security_priority'],
  agents: [{ id: 'ministry_finance', name: '财政部' }], regions: [{ id: 'industrial', name: '工业区' }] };
const interpretation = { goals: ['raise_employment'], scope: { agents: [], regions: [] }, hard_constraints: [], soft_priorities: {}, duration_ticks: 90 };
function envelope({ id = 'decree_001', revision = 1, run = 'run-1', value = interpretation, diagnostics = [], acknowledged = false, canConfirm = true, status = 'draft' } = {}) {
  return { decree: { id, raw_text: '提高就业', status: 'PENDING_CONFIRM' },
    draft: { draft_id: id, draft_revision: revision, run_id: run, original_text: '提高就业', summary: '促进就业',
      interpretation_status: canConfirm ? 'ready' : 'pending' }, interpretation: clone(value), diagnostics, interpreter: 'rules-v1',
    acknowledged, can_confirm: canConfirm, status, registered_dictionary: dictionary };
}
const gameState = (run = 'run-1', revision = 1) => ({ session_id: run, snapshot: { tick: 0, paused: false }, registered_dictionary: dictionary,
  decrees: [{ id: 'decree_001', raw_text: '提高就业', status: 'draft', draft_revision: revision }] });
const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => clone(data) });
function harness(handler, stored = {}) {
  const calls = [], values = new Map(Object.entries(stored)); let id = 0;
  const controller = createDecreeController({ fetch: async (url, options = {}) => {
    const call = { url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : undefined };
    calls.push(call); return handler(call, calls.length);
  }, uuid: () => `cmd-${++id}`, storage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) } });
  return { controller, calls, values };
}

test('an old host without office advice offers only a registered alternative and preserves the original on a manual retry', async () => {
  const empty={goals:[],hard_constraints:[],soft_priorities:{},scope:{regions:[],agents:[]}};
  const original=envelope({value:empty,canConfirm:false});
  original.draft.original_text='劫富济贫';
  const opinion=global.DecreeAdvice.describe({envelope:original});
  assert.equal(opinion.alternatives[0].text,'提高就业');
  assert.equal(opinion.alternatives[0].local,true);
  const unavailable=clone(original);unavailable.registered_dictionary.goal_types=[];
  assert.deepEqual(global.DecreeAdvice.describe({envelope:unavailable}).alternatives,[]);
  let failure=true;
  const h=harness(call=>{
    if(call.method==='GET')return response(original);
    if(call.url==='/api/decrees') {
      if(failure){failure=false;throw Error('connection reset');}
      return response(envelope({id:'decree_002'}));
    }
    return response(envelope({id:'decree_002',revision:2,value:call.body.interpretation}));
  });
  h.controller.receiveState(gameState());await h.controller.loadDraft('decree_001');
  h.controller.startManual();h.controller.edit({goals:['raise_employment'],duration_ticks:21});
  await h.controller.saveDraft();assert(h.controller.controls().canRetry);
  await h.controller.retry();
  assert.equal(h.calls[1].body.command_id,h.calls[2].body.command_id);
  assert.notEqual(h.calls[2].body.text,original.draft.original_text);assert.equal(h.calls[2].body.followup,undefined);
  assert.equal(h.calls[3].url,'/api/decrees/decree_002/draft');assert.equal(h.calls[3].body.interpretation.duration_ticks,21);
  assert.equal(h.controller.getState().parents.decree_002,'decree_001');assert(h.controller.controls().canConfirm);
});

test('auto interpretation → editable version → confirm only saved ID/version, including queued receipt', async () => {
  const h = harness(call => {
    if (call.url === '/api/decrees') return response(envelope());
    if (call.url.endsWith('/draft')) return response(envelope({ revision: 2, value: call.body.interpretation }));
    return response({ ok: true, queued: true, draft_revision: 2 });
  });
  h.controller.receiveState(gameState()); h.controller.setText('提高就业'); await h.controller.create();
  assert.deepEqual(h.controller.getState().edit.goals, ['raise_employment']);
  assert.equal(h.controller.getState().envelope.interpreter, 'rules-v1');
  assert.equal(h.controller.controls().canConfirm, true);
  h.controller.edit({ duration_ticks: '120' });
  assert.equal(h.controller.controls().canConfirm, false);
  await h.controller.confirm();
  assert.equal(h.calls.length, 1, 'Unsaved edits cannot issue a confirm request');
  await h.controller.saveDraft();
  assert.equal(h.calls[1].body.draft_revision, 1);
  assert.equal(h.calls[1].body.interpretation.duration_ticks, 120);
  assert.equal(h.controller.getState().envelope.draft.draft_revision, 2);
  await h.controller.confirm();
  assert.deepEqual(Object.keys(h.calls[2].body).sort(), ['command_id', 'draft_id', 'draft_revision', 'session_id']);
  assert.equal(h.calls[2].body.draft_revision, 2);
  assert.equal(h.calls[2].body.draft_id, 'decree_001');
  assert.equal(h.controller.getState().envelope.status, 'queued');
  assert.equal(h.controller.controls().canConfirm, false);
});

test('constraint-only drafts save multiple rules, scope, priorities and replacement without a goal', async () => {
  const h = harness(call => response(envelope(call.method === 'POST' ? { revision: 2, value: call.body.interpretation } : {})));
  h.controller.receiveState(gameState()); await h.controller.loadDraft('decree_001');
  const value = { goals: [], scope: { agents: ['ministry_finance'], regions: ['industrial'] },
    hard_constraints: [{ type: 'forbid_action', action_type: 'loan' }, { type: 'forbid_action', action_type: 'loan_repayment' }, { type: 'max_tax_rate', limit: 0.15 }],
    soft_priorities: { food_security_priority: 0.8 }, duration_ticks: 90, replaces_decree_id: 'decree_old' };
  h.controller.edit(value); await h.controller.saveDraft();
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls[1].body.interpretation, value);
  assert.equal(h.controller.controls().canConfirm, true);
});

test('diagnostic acknowledgement must be saved and cannot override server errors', async () => {
  let mode = 'warning';
  const h = harness(call => {
    const saved = call.method === 'POST';
    return response(envelope({ revision: saved ? 2 : 1, diagnostics: [{ code: 'ambiguous', level: mode, message: '请核对', fragment: '适度' }],
      acknowledged: saved, canConfirm: saved && mode === 'warning' }));
  });
  h.controller.receiveState(gameState()); await h.controller.loadDraft('decree_001');
  h.controller.acknowledge(true);
  assert.equal(h.controller.controls().canConfirm, false);
  await h.controller.saveDraft();
  assert.equal(h.calls[1].body.acknowledge_warnings, true);
  assert.equal(h.controller.controls().canConfirm, true);
  mode = 'error'; await h.controller.loadDraft('decree_001'); h.controller.acknowledge(true); await h.controller.saveDraft();
  assert.equal(h.controller.controls().canConfirm, false);
  const count = h.calls.length; await h.controller.confirm(); assert.equal(h.calls.length, count);
});

test('a positive soft priority alone remains editable; an all-zero policy is delivered as intent', async () => {
  const priorityOnly = { goals: [], scope: { agents: [], regions: [] }, hard_constraints: [], soft_priorities: { social_stability: 0.8 } };
  const h = harness(call => response(envelope(call.method === 'POST' ? { revision: 2, value: call.body.interpretation } : { value: priorityOnly })));
  h.controller.receiveState(gameState()); await h.controller.loadDraft('decree_001');
  h.controller.edit({ soft_priorities: { social_stability: 0.6 } }); await h.controller.saveDraft();
  assert.equal(h.calls[1].body.interpretation.soft_priorities.social_stability, 0.6);
  assert.deepEqual(h.calls[1].body.interpretation.goals, []);
  assert.equal(h.controller.controls().canConfirm, true);
  h.controller.edit({ soft_priorities: { social_stability: 0 } }); await h.controller.saveDraft();
  assert.equal(h.calls.length, 3);
  assert.deepEqual(h.calls[2].body.interpretation, { goals: [], scope: { agents: [], regions: [] }, hard_constraints: [], soft_priorities: { social_stability: 0 } });
  assert.equal(h.controller.controls().canConfirm, true, 'an empty policy can still be issued as intent');
});

test('network retry reuses command identity and editing starts a new command', async () => {
  const h = harness((_call, count) => { if (count === 1 || count === 3) throw Error('temporary network failure'); return response(envelope()); });
  h.controller.receiveState(gameState()); h.controller.setText('提高就业'); await h.controller.create();
  assert.equal(h.controller.controls().canRetry, true);
  await h.controller.retry();
  assert.deepEqual(h.calls[1].body, h.calls[0].body);
  assert.equal(h.calls[1].body.session_id, 'run-1');
  h.controller.compose(); h.controller.setText('提高就业'); await h.controller.create();
  h.controller.setText('保障粮食供应'); await h.controller.create();
  assert.notEqual(h.calls[3].body.command_id, h.calls[2].body.command_id);
  assert.equal(h.calls[3].body.text, '保障粮食供应');
});

test('explicit nationwide scope correction sends scope_confirmed without inventing scope changes', async () => {
  const h = harness(call => response(envelope(call.method === 'POST'
    ? { revision: 2, value: call.body.interpretation, acknowledged: true }
    : { diagnostics: [{ code: 'unknown_scope', level: 'error', field: 'scope', message: '未知地区' }], canConfirm: false })));
  h.controller.receiveState(gameState()); await h.controller.loadDraft('decree_001');
  h.controller.acknowledge(true);
  assert.equal(h.controller.controls().canConfirm, false);
  h.controller.confirmScope(true); await h.controller.saveDraft();
  assert.equal(h.calls[1].body.scope_confirmed, true);
  assert.deepEqual(h.calls[1].body.interpretation.scope, { agents: [], regions: [] });
  assert.equal(h.controller.controls().canConfirm, true);
});

test('409 reloads server draft and never uploads stale edits over the new revision', async () => {
  const h = harness((call, count) => {
    if (call.method === 'POST') return response({ error: 'draft_revision_conflict' }, 409);
    return response(envelope({ revision: count === 1 ? 1 : 3, value: count === 1 ? interpretation : { ...interpretation, duration_ticks: 180 } }));
  });
  h.controller.receiveState(gameState()); await h.controller.loadDraft('decree_001');
  h.controller.edit({ duration_ticks: 30 }); await h.controller.saveDraft();
  assert.deepEqual(h.calls.map(c => c.method), ['GET', 'POST', 'GET']);
  assert.equal(h.controller.getState().envelope.draft.draft_revision, 3);
  assert.equal(h.controller.getState().edit.duration_ticks, 180);
  assert.equal(h.controller.getState().dirty, false);
  assert.equal(h.controller.getState().retry, null);
  assert.match(h.controller.getState().message.text, /冲突/);
});

test('reset ignores a late create response from the previous run', async () => {
  let resolve;
  const h = harness(() => new Promise(done => { resolve = done; }));
  h.controller.receiveState(gameState()); h.controller.setText('提高就业'); const pending = h.controller.create();
  h.controller.receiveState({ ...gameState('run-2'), decrees: [] });
  resolve(response(envelope({ run: 'run-1' }))); await pending;
  assert.equal(h.controller.getState().sid, 'run-2');
  assert.equal(h.controller.getState().envelope, null);
  assert.equal(h.controller.getState().selectedId, null);
  assert.equal(h.controller.getState().busy, false);
});

test('storage restores only an ID; interpretation and revision always come from GET', async () => {
  const h = harness(() => response(envelope({ revision: 4 })), { 'decreeDock.v1': JSON.stringify({ sid: 'run-1', text: '待拟原文',
    draft: { id: 'decree_001', draft_revision: 999, goals: ['invalid_local_goal'], days: 999 } }) });
  await h.controller.receiveState(gameState());
  assert.equal(h.calls[0].url, '/api/decrees/decree_001/draft');
  assert.equal(h.controller.getState().envelope.draft.draft_revision, 4);
  assert.deepEqual(h.controller.getState().edit.goals, ['raise_employment']);
  const persisted = JSON.parse(h.values.get('decreeDock.v2'));
  assert.deepEqual(Object.keys(persisted).sort(), ['open', 'selectedId', 'sid', 'text']);
});

test('failed selection cannot confirm another draft using the previous envelope', async () => {
  const h = harness((_call, count) => { if (count > 1) throw Error('temporary'); return response(envelope()); });
  h.controller.receiveState(gameState()); await h.controller.loadDraft('decree_001');
  assert.equal(h.controller.controls().canConfirm, true);
  await h.controller.loadDraft('decree_002');
  assert.equal(h.controller.getState().envelope, null);
  assert.equal(h.controller.controls().canConfirm, false);
  const count = h.calls.length; await h.controller.confirm(); assert.equal(h.calls.length, count);
});

test('world updates retain unsaved edits; newer server draft versions block confirmation', async () => {
  const h = harness(() => response(envelope()));
  h.controller.receiveState(gameState()); await h.controller.loadDraft('decree_001');
  h.controller.edit({ duration_ticks: '75' });
  const epoch = h.controller.getState().formEpoch;
  h.controller.receiveState({ ...gameState('run-1', 2), snapshot: { tick: 2, paused: true } });
  assert.equal(h.controller.getState().edit.duration_ticks, '75');
  assert.equal(h.controller.getState().formEpoch, epoch);
  assert.equal(h.controller.getState().remoteChanged, true);
  assert.equal(h.controller.controls().canConfirm, false);
});

test('mounted form preserves its input nodes during world updates and shows interpretation diagnostics', async () => {
  class Element {
    constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.listeners = {}; }
    setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'value') this.value = String(v); }
    addEventListener(k, fn) { this.listeners[k] = fn; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = [...children]; }
  }
  const dock = new Element('div'), head = new Element('head'), listeners = {};
  const document = { readyState: 'complete', head, getElementById: () => dock, createElement: tag => new Element(tag) };
  const window = { document, crypto: { randomUUID: () => 'dom-command' }, localStorage: { getItem: () => null, setItem() {} },
    fetch: async () => response(envelope({ diagnostics: [{ code: 'unknown', level: 'warning', message: '未识别片段', fragment: '适度' }], canConfirm: true })),
    addEventListener: (type, fn) => { listeners[type] = fn; }, dispatchEvent: event => listeners[event.type]?.(event) };
  const context = vm.createContext({ window, CustomEvent: class { constructor(type, data) { this.type = type; this.detail = data?.detail; } } });
  vm.runInContext(readFileSync(new URL('../frontend/decree.js', import.meta.url), 'utf8'), context);
  const find = (node, predicate) => predicate(node) ? node : node?.children?.map(child => typeof child === 'object' && find(child, predicate)).find(Boolean);
  window.dispatchEvent({ type: 'game-state', detail: gameState() });
  const input = find(dock, n => n.tagName === 'textarea');
  const composeHint = JSON.stringify(dock);
  assert.match(composeHint, /最稳写法/);
  assert.match(composeHint, /未来30天，财政支出不超过8/);
  input.value = '提高就业'; input.listeners.input({ target: input });
  window.dispatchEvent({ type: 'game-state', detail: { ...gameState(), snapshot: { tick: 1, paused: false } } });
  assert.equal(find(dock, n => n.tagName === 'textarea'), input);
  const button = find(dock, n => n.tagName === 'button' && n.children.includes('解释原文并生成草案'));
  await button.listeners.click();
  const text = JSON.stringify(dock);
  assert.match(text, /rules-v1/);
  assert.match(text, /未识别片段/);
  assert.match(text, /施行范围 · 全国/);
  const buttonNamed = label => find(dock, n => n.tagName === 'button' && n.children.includes(label));
  buttonNamed('修改范围').listeners.click();
  const custom = find(dock, n => n.tagName === 'label' && n.children.includes('指定范围'));
  custom.children[0].listeners.change();
  assert.match(JSON.stringify(dock), /符合任一项即适用/);
  assert.ok(Object.hasOwn(buttonNamed('采用此范围').attributes, 'disabled'));
  buttonNamed('取消').listeners.click();
  assert.match(JSON.stringify(dock), /施行范围 · 全国/);
  const confirm = find(dock, n => n.tagName === 'button' && n.children.includes('按已保存版本确认签发'));
  assert.ok(!Object.hasOwn(confirm.attributes, 'disabled'), 'warning-only drafts can be signed without another blocking step');
});
