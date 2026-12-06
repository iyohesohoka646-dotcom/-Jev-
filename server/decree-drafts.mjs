import { RequestError } from './errors.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const check = (condition, message) => { if (!condition) throw new RequestError(400, message); };
// Ordering of scope/goal/constraint lists has no policy meaning. Reordering
// those lists must not count as correcting an unresolved interpretation error.
const canonical = value => Array.isArray(value)
  ? value.map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  : object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const same = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const clone = value => structuredClone(value);
const fields = ['goals', 'scope', 'hard_constraints', 'soft_priorities', 'duration_ticks', 'replaces_decree_id'];

function uniqueNames(value, allowed, label) {
  check(Array.isArray(value) && value.length <= 64 && value.every(id => typeof id === 'string' && allowed.includes(id)), `${label}含未登记项目`);
  check(new Set(value).size === value.length, `${label}不能重复`);
  return [...value];
}

/** Host shape checks; the authoritative Lua validator also runs before saving/confirming. */
export function interpretationOf(value, dictionary, decrees) {
  check(object(value) && Object.keys(value).every(key => fields.includes(key)), '政令解释含不支持的字段');
  const goals = uniqueNames(value.goals === undefined ? [] : value.goals, dictionary.goal_types, '政令目标');
  const sourceScope = value.scope === undefined ? { agents: [], regions: [] } : value.scope;
  check(object(sourceScope) && Object.keys(sourceScope).every(key => ['agents', 'regions'].includes(key)), '适用范围应包含主体和地区列表');
  const scope = {
    agents: uniqueNames(sourceScope.agents === undefined ? [] : sourceScope.agents, dictionary.agents.map(item => item.id), '适用主体'),
    regions: uniqueNames(sourceScope.regions === undefined ? [] : sourceScope.regions, dictionary.regions.map(item => item.id), '适用地区'),
  };
  const constraints = value.hard_constraints === undefined ? [] : value.hard_constraints;
  check(Array.isArray(constraints) && constraints.length <= 64, '硬约束应为最多 64 项的列表');
  const hard_constraints = constraints.map(rule => {
    check(object(rule) && dictionary.hard_constraint_types.includes(rule.type), '硬约束类型无效');
    if (rule.type === 'forbid_action') {
      check(Object.keys(rule).every(key => ['type', 'action_type'].includes(key)), '禁止动作约束含多余字段');
      check(dictionary.action_types.includes(rule.action_type), '请选择已登记的禁止动作');
      return { type: rule.type, action_type: rule.action_type };
    }
    check(Object.keys(rule).every(key => ['type', 'limit'].includes(key)), '数值约束含多余字段');
    check(typeof rule.limit === 'number' && Number.isFinite(rule.limit) && rule.limit >= 0, '预算或税率限制必须为非负数');
    check(rule.type !== 'max_tax_rate' || rule.limit <= 1, '税率应介于 0 和 1（20% 为 0.2）');
    return { type: rule.type, limit: rule.limit };
  });
  const priorities = value.soft_priorities === undefined ? {} : value.soft_priorities;
  check(object(priorities) && Object.entries(priorities).every(([key, weight]) =>
    dictionary.soft_priority_types.includes(key) && typeof weight === 'number' && Number.isFinite(weight) && weight >= 0 && weight <= 1
  ), '软优先级应使用已登记项目和 0 至 1 的权重');
  const normalized = { goals, scope, hard_constraints, soft_priorities: { ...priorities } };
  if (value.duration_ticks !== undefined) {
    check(Number.isSafeInteger(value.duration_ticks) && value.duration_ticks > 0, '有效期必须为正整数天');
    normalized.duration_ticks = value.duration_ticks;
  }
  if (value.replaces_decree_id !== undefined) {
    check(typeof value.replaces_decree_id === 'string' && decrees.get(value.replaces_decree_id)?.status === 'active', '要替代的政令尚未生效或已经失效');
    normalized.replaces_decree_id = value.replaces_decree_id;
  }
  return normalized;
}

export const meaningful = value => value.goals.length > 0 || value.hard_constraints.length > 0 ||
  Object.values(value.soft_priorities).some(weight => weight > 0);

const blank = () => ({ goals: [], scope: { agents: [], regions: [] }, hard_constraints: [], soft_priorities: {} });
const noEffect = () => ({ code: 'no_executable_content', level: 'error', field: 'interpretation', message: '尚无可执行目标、约束或优先级，请补充结构化内容后保存。' });

/** Per-world drafts only. Edits never mutate Lua policy before the explicit confirmation. */
export class DecreeDraftStore {
  constructor(game) { this.game = game; this.items = new Map(); }
  clear() { this.items.clear(); }

  create(native) {
    this.items.set(native.id, {
      run_id: this.game.reports.session_id, id: native.id, revision: 1,
      original_text: native.raw_text, issuer: native.issuer || 'player_leader',
      interpretation: blank(), diagnostics: [], interpreter: 'pending', pending: true, acknowledged: false,
    });
  }

  entry(id) {
    const entry = this.items.get(id);
    if (!entry || entry.run_id !== this.game.reports.session_id) throw new RequestError(404, '找不到该对局的草案，请重新拟办');
    return entry;
  }

  editable(id, revision) {
    const entry = this.entry(id);
    check(Number.isSafeInteger(revision) && revision > 0, '请提交已保存草案的正整数 draft_revision');
    if (entry.revision !== revision) throw new RequestError(409, '草案版本已更新，请载入最新预览后重新操作');
    if (this.game.decrees.get(id)?.status !== 'draft') throw new RequestError(409, '该草案已经确认或排队，不能再次修改或签发');
    return entry;
  }

  checkAlternative(ref, text) {
    check(object(ref) && Object.keys(ref).every(key => ['draft_id', 'draft_revision', 'alternative_id'].includes(key))
      && typeof ref.draft_id === 'string' && typeof ref.alternative_id === 'string', '改拟方案引用无效');
    const original = this.editable(ref.draft_id, ref.draft_revision);
    const choice = original.office_advice?.alternatives.find(item => item.id === ref.alternative_id);
    check(choice && choice.text === text, '所选改拟方案与原案记录不一致');
    return clone(ref);
  }

  async attach(id, runId, revision, response) {
    if (runId !== this.game.reports.session_id) throw new RequestError(409, '对局已变更，旧草案解释已取消');
    const entry = this.entry(id);
    if (!entry.pending || entry.revision !== revision || this.game.decrees.get(id)?.status !== 'draft') return this.view(id);
    let interpretation = blank(), diagnostics = [], interpreter = 'rules-v1';
    try {
      if (response.status !== 'ok') throw Error('unavailable');
      const draft = response.draft;
      if (response.run_id !== runId || draft?.run_id !== runId || draft?.draft_id !== id ||
          draft?.draft_revision !== revision || draft?.original_text !== entry.original_text) throw Error('correlation');
      entry.office_advice = entry.followup ? {
        status: 'accepted', source: 'rules-v1', opinion: '已依所选改拟文字生成新草案。', questions: [], alternatives: []
      } : response.office_advice;
      interpretation = interpretationOf(response.interpretation, this.game.dictionary, this.game.decrees);
      diagnostics = (Array.isArray(response.diagnostics) ? response.diagnostics : []).map(item => ({
        code: String(item.code || 'interpretation_notice'),
        level: ['warning', 'error', 'info'].includes(item.level) ? item.level : 'warning',
        message: String(item.message || '请核对解释内容'),
        ...(typeof item.fragment === 'string' ? { fragment: item.fragment } : {}),
        ...(typeof item.field === 'string' ? { field: item.field } : {}),
        ...(typeof item.rule_type === 'string' ? { rule_type: item.rule_type } : {}),
        ...(typeof item.action_type === 'string' ? { action_type: item.action_type } : {}),
      }));
      const validation = await this.game.kernel.call('validate_decree', id, interpretation);
      if (!validation.ok) diagnostics.push({ code: 'lua_validation', level: 'error', field: 'interpretation',
        message: '当前结构化解释未通过规则检查：' + validation.reason });
    } catch (error) {
      interpreter = 'unavailable';
      diagnostics = [{ code: 'interpreter_unavailable', level: 'error', field: 'interpretation',
        message: '自动解释暂不可用。可以手动补充目标、范围与约束并保存，也可以重新拟办。' }];
    }
    if (!meaningful(interpretation) && !diagnostics.some(item => item.code === 'no_executable_content')) diagnostics.push(noEffect());
    Object.assign(entry, { interpretation, diagnostics, interpreter, pending: false, acknowledged: false });
    this.decorate(id);
    return this.view(id);
  }

  async update(id, revision, value, acknowledged = false, scopeConfirmed = false) {
    const entry = this.editable(id, revision);
    check(typeof acknowledged === 'boolean', '核对标记必须为布尔值');
    check(typeof scopeConfirmed === 'boolean', '范围核对标记必须为布尔值');
    const interpretation = interpretationOf(value, this.game.dictionary, this.game.decrees);
    check(meaningful(interpretation), '请至少填写一个有效目标、约束或非零优先级');
    const validation = await this.game.kernel.call('validate_decree', id, interpretation);
    if (!validation.ok) throw new RequestError(400, '草案未通过规则检查：' + validation.reason);
    const changed = field => field === 'interpretation'
      ? !same(entry.interpretation, interpretation) : !same(entry.interpretation[field], interpretation[field]);
    const diagnostics = entry.diagnostics.map(item => {
      if (item.level !== 'error') return item;
      const field = item.field || 'interpretation';
      let resolved = ['no_executable_content', 'no_effect', 'lua_validation'].includes(item.code);
      if (!resolved && field === 'hard_constraints') {
        const type = item.rule_type || (item.code === 'invalid_tax' ? 'max_tax_rate' : undefined);
        const relevant = rule => rule.type === type && (!item.action_type || rule.action_type === item.action_type);
        const before = entry.interpretation.hard_constraints.filter(relevant);
        const after = interpretation.hard_constraints.filter(relevant);
        resolved = Boolean(type && after.length && !same(before, after));
        if (item.code === 'conflicting_constraint_values' && new Set(after.map(rule => rule.limit)).size > 1) resolved = false;
      } else if (!resolved) resolved = (field === 'scope' && scopeConfirmed) || changed(field);
      return resolved ? { ...item, level: 'info', code: 'manually_resolved_' + item.code,
        message: '已由玩家修改结构化字段并通过规则检查。原提示：' + item.message } : item;
    });
    Object.assign(entry, { interpretation, diagnostics, interpreter: 'manual', pending: false, acknowledged,
      revision: entry.revision + 1 });
    this.decorate(id);
    return this.view(id);
  }

  confirmable(id, revision) {
    const entry = this.editable(id, revision);
    if (entry.pending) throw new RequestError(409, '草案仍在解释中，请等待预览完成');
    if (!meaningful(entry.interpretation) || entry.diagnostics.some(item => item.level === 'error')) {
      throw new RequestError(400, '草案仍有待修正的解释问题，请修改对应字段或改写原文');
    }
    if (entry.diagnostics.some(item => item.level === 'warning') && !entry.acknowledged) {
      throw new RequestError(400, '请核对未识别或歧义提示，保存核对后的草案再确认');
    }
    return clone(entry.interpretation);
  }

  decorate(id) {
    const entry = this.entry(id), decree = this.game.decrees.get(id);
    if (decree) Object.assign(decree, { draft_revision: entry.revision,
      interpretation_status: entry.pending ? 'pending' : 'ready', interpreter: entry.interpreter,
      requires_review: entry.diagnostics.some(item => item.level === 'error' || (item.level === 'warning' && !entry.acknowledged)) });
  }

  view(id) {
    const entry = this.entry(id), decree = this.game.decrees.get(id);
    const p = entry.interpretation;
    const parameters = {};
    for (const key of ['duration_ticks', 'replaces_decree_id']) if (p[key] !== undefined) parameters[key] = p[key];
    const replacement = this.game.decrees.get(p.replaces_decree_id);
    const draft = {
      schema_version: '1.0', run_id: entry.run_id, draft_id: id, draft_revision: entry.revision,
      issuer_id: entry.issuer, original_text: entry.original_text,
      summary: `${p.scope.agents.length || p.scope.regions.length ? '指定范围' : '全国'}；${p.duration_ticks === undefined ? '未设到期日' : p.duration_ticks + ' 个游戏日'}；目标 ${p.goals.length} 项、硬约束 ${p.hard_constraints.length} 项。`,
      target_ids: p.scope.agents, goals: p.goals, priorities: Object.keys(p.soft_priorities),
      hard_constraints: { rules: p.hard_constraints }, parameters, scope: p.scope, soft_priorities: p.soft_priorities,
      native_version: decree?.version ?? 0, interpretation_status: entry.pending ? 'pending' : 'ready',
      revises: replacement ? { kind: 'decree', entity_id: replacement.id, revision: replacement.version } : null,
    };
    const can_confirm = decree?.status === 'draft' && !entry.pending && meaningful(p) &&
      !entry.diagnostics.some(item => item.level === 'error' || (item.level === 'warning' && !entry.acknowledged));
    return clone({ decree, draft, interpretation: p, diagnostics: entry.diagnostics, interpreter: entry.interpreter,
      office_advice: entry.office_advice ?? { status: 'unavailable', source: 'rules-v1',
        opinion: entry.pending ? '拟办中。' : '模型意见未取得，可依规则解释核对草案。', questions: [], alternatives: [] },
      ...(entry.followup ? {followup: entry.followup} : {}),
      ...(entry.basis ? {basis:entry.basis} : {}),
      acknowledged: entry.acknowledged, can_confirm, status: decree?.status, registered_dictionary: this.game.dictionary,
      session_id: entry.run_id });
  }
}
