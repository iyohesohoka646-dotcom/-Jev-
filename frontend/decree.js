// Server-owned, versioned decree drafts. The browser edits previews; only Lua executes decrees.
(function (global) {
  'use strict';
  const KEY = 'decreeDock.v2';
  const LABEL = {
    boost_industrial_output: '提高工业产出', ensure_food_supply: '保障粮食供应', stabilize_finance: '稳定财政', raise_employment: '促进就业',
    max_tax_rate: '税率上限', max_fiscal_spend: '财政支出上限', min_food_budget: '粮食预算下限', forbid_action: '禁止动作',
    industrial_priority: '工业优先', food_security_priority: '粮食安全', fiscal_discipline: '财政纪律', social_stability: '社会稳定',
    produce_invest: '生产与投资', resource_transfer: '资源转移', budget_allocation: '预算拨付', contract_org: '跨部门协商',
    admin_execution: '行政执行', info_report: '信息报告', loan: '新增贷款', loan_repayment: '偿还贷款', plan_review: '项目复核',
    central_arbitration: '中央裁决', goals: '政策目标', hard_constraints: '硬约束', scope: '适用范围', duration_ticks: '有效期限',
    soft_priorities: '软优先级', replaces_decree_id: '替换政令'
  };
  const STATUS = { draft: '草案', queued: '排队待生效', active: '生效中', expired: '已期满', repealed: '已废止' };
  const DEF = { goal_types: ['boost_industrial_output', 'ensure_food_supply', 'stabilize_finance', 'raise_employment'],
    hard_constraint_types: ['max_tax_rate', 'max_fiscal_spend', 'min_food_budget', 'forbid_action'],
    soft_priority_types: ['industrial_priority', 'food_security_priority', 'fiscal_discipline', 'social_stability'], action_types: [], agents: [], regions: [] };
  const array = value => Array.isArray(value) ? value : [];
  const copy = value => JSON.parse(JSON.stringify(value));
  const key = value => typeof value === 'string' ? value : value && (value.id || value.type || value.key || value.name);
  const name = value => (value && typeof value === 'object' && (value.label || value.name)) || LABEL[key(value)] || key(value) || '—';
  const reference = value => global.GameText?.reference?.(value,'政令') || String(value || '').replace(/^decree_(\d+)$/, '政令第$1号');
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;

  function normalizeInterpretation(edit) {
    const result = { goals: array(edit.goals).slice(), scope: { agents: array(edit.scope?.agents).slice(), regions: array(edit.scope?.regions).slice() },
      hard_constraints: copy(array(edit.hard_constraints)), soft_priorities: { ...(edit.soft_priorities || {}) } };
    for (const rule of result.hard_constraints) {
      if (rule.type === 'forbid_action') {
        if (typeof rule.action_type !== 'string' || !rule.action_type) throw Error('请为每条“禁止动作”选择具体动作。');
      } else {
        if (typeof rule.limit !== 'number' || !Number.isFinite(rule.limit) || rule.limit < 0) throw Error(`${name(rule.type)}须填写非负数值。`);
        if (rule.type === 'max_tax_rate' && rule.limit > 1) throw Error('税率应介于 0% 和 100%。');
      }
    }
    for (const [priority, value] of Object.entries(result.soft_priorities)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw Error(`${name(priority)}的权重应介于 0 和 1。`);
    }
    if (edit.duration_ticks !== '' && edit.duration_ticks !== null && edit.duration_ticks !== undefined) {
      const days = Number(edit.duration_ticks);
      if (!Number.isSafeInteger(days) || days < 1) throw Error('有效期限须为正整数游戏日，或留空。');
      result.duration_ticks = days;
    }
    if (edit.replaces_decree_id) result.replaces_decree_id = edit.replaces_decree_id;
    return result;
  }

  // The editor consumes the same read-only opinion shape in online and offline runs.
  // Only a server draft and its versioned confirmation can change the simulation.
  function localAlternative(envelope) {
    if (!envelope || envelope.status!=='draft') return null;
    const original=String(envelope.draft?.original_text || '').trim();
    if (!/^(?:请|要求|实行|实施|推行)?\s*(?:劫富济贫|缩小贫富差距)[。！!；;\s]*$/.test(original)) return null;
    const goals=array(envelope.registered_dictionary?.goal_types).map(key);
    if (!goals.includes('raise_employment')) return null;
    return {id:'local:raise_employment',label:'改变政策目标',text:'提高就业',
      effect_summary:'目标：促进就业；范围：全国',local:true};
  }

  function officeAdvice(state) {
    const envelope = state.envelope;
    if (!envelope) return null;
    const source = envelope.office_advice;
    const original = envelope.draft?.original_text || '';
    const dict = envelope.registered_dictionary || {};
    const current = Object.keys(DEF).filter(k => ['goal_types','hard_constraint_types','soft_priority_types','action_types'].includes(k));
    const knownActions = ['produce_invest','resource_transfer','budget_allocation','contract_org','admin_execution','info_report','loan','loan_repayment','plan_review'];
    const known = current.every(k => Array.isArray(dict[k]) && dict[k].length && dict[k].every(x => (k === 'action_types' ? knownActions : DEF[k]).includes(key(x))));
    const redistribution = /^(?:请|要求|实行|实施|推行)?\s*劫富济贫[。！!；;\s]*$/.test(original.trim());
    const goals = array(envelope.interpretation?.goals);
    const errors = array(envelope.diagnostics).filter(x=>x.level === 'error' || x.level === 'warning');
    const empty = !goals.length && !array(envelope.interpretation?.hard_constraints).length && !Object.values(envelope.interpretation?.soft_priorities || {}).some(v => v > 0);
    const alternatives = array(source?.alternatives).filter(a=>a && a.id && a.label && a.text);
    const localAlt = empty && !alternatives.length && localAlternative(envelope);
    if (localAlt) alternatives.push(localAlt);
    const modeled = source?.status === 'ready' && source.source !== 'rules-v1';
    const intentOnly = Boolean(envelope.draft?.intent_only || envelope.intent_only || empty);
    const constrained = envelope.status === 'draft' && (empty || (redistribution && known));
    let opinion = modeled || source?.status === 'accepted' ? source.opinion : '';
    if (!opinion && redistribution && known) {
      opinion = '原意是按收入重新分配。现有政令不能向富裕群体定向征税，也不能给低收入群体定向发放补助。';
    } else if (!opinion && empty) {
      opinion = '未生成结构化执行条款。可保留原意按施政意图签发，交由 Jev 在主体决策中判断。';
    } else if (!opinion && !errors.length) {
      opinion = '可按下列条款核对签发。';
    }
    const effects = goals.includes('raise_employment') ? '就业将列为政策目标，效果报告跟踪就业率；实际变化取决于经济运行。' : '';
    const questions = array(source?.questions).filter(q=>q.field && q.prompt && errors.some(e=>e.field === q.field));
    for (const diagnostic of errors) if (diagnostic.field && !questions.some(q=>q.field===diagnostic.field)) {
      questions.push({field:diagnostic.field,prompt:diagnostic.message});
    }
    // Advice is optional. A draft is never held back while the player chooses
    // between the original intent and a model-proposed alternative.
    const choiceOnly = false;
    return {source:modeled ? '模型拟办' : source?.status === 'accepted' ? '改拟稿 · 规则核验' : '本地规则拟办',
      opinion, alternatives, questions, effects, constrained, choiceOnly, intentOnly,
      effectSummary: envelope.effect_summary || envelope.draft?.effect_summary || '',
      accepted:source?.status === 'accepted'};
  }
  global.DecreeAdvice = { describe: officeAdvice };


  function createDecreeController({ fetch: request = global.fetch.bind(global), storage,
    uuid = () => global.crypto?.randomUUID?.() || `decree-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    onChange = () => {}, onRefresh = () => {} } = {}) {
    if (!storage) { try { storage = global.localStorage; } catch (_) {} }
    const M = { ready: false, sid: null, tick: null, paused: false, open: true, text: '', list: [], dict: null,
      selectedId: null, envelope: null, edit: null, dirty: false, acknowledge: false, scopeConfirmed: false, remoteChanged: false,
      busy: false, loading: false, message: null, retry: null, basis: null, basisPending:false, basisLabel:'', manual:false, parents:{}, formEpoch: 0 };
    let epoch = 0, serial = 0, saved = null;
    try { saved = JSON.parse(storage?.getItem(KEY) || storage?.getItem('decreeDock.v1') || 'null'); if (typeof saved?.open === 'boolean') M.open = saved.open; } catch (_) {}
    const persist = () => {
      if (!M.ready || !M.sid) return;
      try { storage?.setItem(KEY, JSON.stringify({ sid: M.sid, open: M.open, text: M.text, selectedId: M.selectedId,
        ...(Object.keys(M.parents).length ? {parents:M.parents} : {}) })); } catch (_) {}
    };
    const notify = () => { persist(); onChange(copy(M)); };
    const say = (kind, text) => { M.message = { kind, text }; };
    const token = () => ({ epoch, serial: ++serial, sid: M.sid });
    const current = t => t.epoch === epoch && t.serial === serial && t.sid === M.sid;
    const guard = t => { if (!current(t)) throw Object.assign(Error('stale'), { stale: true }); };
    const draftStatus = () => M.envelope?.status || M.list.find(d => String(d.id) === M.selectedId)?.status || 'draft';
    const editable = () => M.ready && !!M.envelope && draftStatus() === 'draft';
    const controls = () => ({ canSave: editable() && !M.busy && M.dirty,
      canConfirm: editable() && !M.busy && !M.dirty && !M.remoteChanged && M.envelope.can_confirm === true
        && M.envelope.draft.interpretation_status === 'ready',
      canRetry: !M.busy && !!M.retry && M.retry.sid === M.sid });

    function installEnvelope(envelope, expectedId) {
      const draft = envelope?.draft;
      if (!draft || typeof draft.draft_id !== 'string' || !Number.isSafeInteger(draft.draft_revision) || draft.draft_revision < 1 || !envelope.interpretation) {
        throw Error('服务未返回有效的草案版本，请检查草案接口。');
      }
      if (draft.run_id !== M.sid) throw Object.assign(Error('对局已经变更，正在重新同步。'), { staleRun: true });
      if (expectedId && draft.draft_id !== expectedId) throw Error('草案响应编号与所选草案不一致。');
      M.envelope = copy(envelope); M.selectedId = draft.draft_id;
      M.manual = false;
      M.edit = copy(envelope.interpretation);
      M.edit.goals = array(M.edit.goals); M.edit.hard_constraints = array(M.edit.hard_constraints);
      M.edit.scope = { agents: array(M.edit.scope?.agents), regions: array(M.edit.scope?.regions) };
      M.edit.soft_priorities = M.edit.soft_priorities || {};
      M.dict = envelope.registered_dictionary || M.dict;
      M.acknowledge = envelope.acknowledged === true; M.scopeConfirmed = false; M.dirty = false; M.remoteChanged = false; M.formEpoch++;
    }

    async function read(path, options, t) {
      const response = await request(path, { cache: 'no-store', ...options });
      let data;
      try { data = await response.json(); } catch (_) { throw Error('服务器响应无法读取，可重试同一请求。'); }
      guard(t);
      if (!response.ok || data.ok === false) throw Object.assign(Error(String(data.error?.message || data.error || data.reason || data.message || `请求失败（HTTP ${response.status}）`)), { status: response.status });
      if (data.session_id && data.session_id !== t.sid) throw Object.assign(Error('对局已经变更，正在重新同步。'), { staleRun: true });
      return data;
    }

    async function fetchLatest(id, t) {
      const envelope = await read(`/api/decrees/${encodeURIComponent(id)}/draft`, undefined, t);
      guard(t); installEnvelope(envelope, id);
    }

    async function loadDraft(id) {
      if (!M.ready || !M.sid) return;
      M.manual=false;
      const t = token();
      if (M.envelope?.draft.draft_id !== String(id)) { M.envelope = null; M.edit = null; M.dirty = false; M.formEpoch++; }
      M.selectedId = String(id); M.retry = null; M.busy = true; M.loading = true; M.message = null; notify();
      try { await fetchLatest(String(id), t); }
      catch (error) {
        if (!current(t)) return;
        if (error.staleRun) { M.ready = false; onRefresh(); }
        if (error.status === 404) { M.selectedId = null; M.envelope = null; M.edit = null; M.formEpoch++; }
        say('error', error.status === 404 ? '该草案已不存在，请重新拟办。' : error.message);
      } finally { if (current(t)) { M.busy = false; M.loading = false; notify(); } }
    }

    function operation(kind, path, body) {
      const signature = JSON.stringify(canonical({ sid: M.sid, kind, path, body }));
      return M.retry?.signature === signature ? M.retry
        : { kind, path, body: copy(body), signature, sid: M.sid, commandId: uuid(), draftId: M.selectedId };
    }

    async function run(op) {
      if (!M.ready || M.busy || op.sid !== M.sid) return;
      const t = token(); M.busy = true; M.message = null; M.retry = null; notify();
      try {
        const reply = await read(op.path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...op.body, session_id: op.sid, command_id: op.commandId }) }, t);
        guard(t);
        if (op.kind === 'confirm') {
          if (M.envelope && M.selectedId === op.draftId) {
            M.envelope.status = reply.queued ? 'queued' : 'active'; M.envelope.can_confirm = false; M.formEpoch++;
          }
          say('success', reply.queued ? '政令已排队，恢复运行后由内核确认生效。' : `政令已生效${reply.decree_version ? `，政令版本 ${reply.decree_version}` : ''}。`);
        } else {
          installEnvelope(reply, op.kind === 'save' ? op.draftId : undefined);
          if (op.kind === 'create') M.text = '';
          say('success', op.kind === 'create' ? '已生成结构化预览，请核对解释、范围与诊断。' : `已保存草案 v${M.envelope.draft.draft_revision}，请按该版本确认。`);
        }
        onRefresh();
      } catch (error) {
        if (!current(t)) return;
        if (error.status === 409) {
          M.remoteChanged = true;
          say('error', '这份草案已更新，正在调取最新稿。');
          notify(); onRefresh();
          if (op.draftId) {
            try {
              await fetchLatest(op.draftId, t);
              say('error', `版本冲突：已调取第 ${M.envelope.draft.draft_revision} 稿，请重新核对。`);
            } catch (reloadError) {
              if (!current(t)) return;
              if (reloadError.staleRun) M.ready = false;
              say('error', `版本冲突，最新草案读取失败：${reloadError.message}`);
            }
          }
        } else if (error.staleRun) {
          M.ready = false; say('error', error.message); onRefresh();
        } else {
          M.retry = op;
          say('error', `${error.message} 可重试。`);
        }
      } finally { if (current(t)) { M.busy = false; notify(); } }
    }

    const controller = {
      getState: () => copy(M), controls,
      setBasis(sid, ref, pending=false, label='') {
        if (sid !== M.sid) return;
        const next=ref?copy(ref):null;
        const nextLabel=next?String(label||''):'';
        if (JSON.stringify(next)===JSON.stringify(M.basis) && M.basisPending===pending && M.basisLabel===nextLabel) return;
        M.basis=next; M.basisPending=pending; M.basisLabel=nextLabel; M.formEpoch++; notify();
      },
      setOpen(value) { M.open = !!value; notify(); },
      setText(value) { if (M.busy) return; M.text = value; M.retry = null; notify(); },
      compose() { if (M.busy) return; serial++; M.selectedId = null; M.envelope = null; M.edit = null; M.manual=false; M.dirty = false; M.scopeConfirmed = false; M.basis=null; M.basisPending=false; M.basisLabel=''; M.retry = null; M.message = null; M.formEpoch++; notify(); },
      startManual() {
        if (!editable() || M.busy) return;
        M.edit={goals:[],hard_constraints:[],scope:{agents:[],regions:[]},soft_priorities:{}};
        M.manual=true; M.dirty=true; M.message=null; M.retry=null; M.formEpoch++; notify();
      },
      async independentDraft(text) {
        if (!editable() || M.busy || M.basisPending) return null;
        const parent=M.selectedId, sid=M.sid;
        const op=operation('create','/api/decrees',{text,...(M.basis?{basis:M.basis}:{})});
        op.localParent=parent;
        await run(op);
        if (M.sid!==sid || M.selectedId===parent) return null;
        M.parents[M.selectedId]=parent; M.formEpoch++; notify(); return M.selectedId;
      },
      loadDraft,
      edit(change, structural = false) {
        if (!editable() || M.busy) return;
        const next = copy(M.edit); if (typeof change === 'function') change(next); else Object.assign(next, copy(change));
        M.edit = next; M.dirty = true; M.retry = null; M.message = null; if (structural) M.formEpoch++; notify();
      },
      acknowledge(value) { if (!editable() || M.busy) return; M.acknowledge = !!value; M.dirty = true; M.retry = null; notify(); },
      applyScope(scope) {
        if (!editable() || M.busy) return;
        M.edit.scope = copy(scope); M.scopeConfirmed = true; M.dirty = true;
        M.message = null; M.retry = null; M.formEpoch++; notify();
      },
      confirmScope(value) { if (!editable() || M.busy) return; M.scopeConfirmed = !!value; M.dirty = true; M.retry = null; notify(); },
      create() {
        if (M.basisPending) { say('error','请先核对来源，再递交拟办。'); notify(); return Promise.resolve(); }
        if (!M.text.trim()) { say('error', '请先输入政令原文。'); notify(); return Promise.resolve(); }
        return run(operation('create', '/api/decrees', { text: M.text.trim(), ...(M.basis ? {basis: M.basis} : {}) }));
      },
      createAlternative(id) {
        if (!M.ready || M.busy || !M.envelope || M.envelope.status !== 'draft') return Promise.resolve();
        const alternative = array(M.envelope.office_advice?.alternatives).find(a => a.id === id);
        if (!alternative?.text) return Promise.resolve();
        return run(operation('create', '/api/decrees', {text:alternative.text, followup:{
          draft_id:M.envelope.draft.draft_id, draft_revision:M.envelope.draft.draft_revision, alternative_id:alternative.id
        }}));
      },
      async saveDraft() {
        if (!controls().canSave) return Promise.resolve();
        let interpretation;
        try { interpretation = normalizeInterpretation(M.edit); }
        catch (error) { say('error', error.message); notify(); return Promise.resolve(); }
        if (M.manual) {
          const dictLabel=(field,id)=>name(array(M.dict?.[field]).find(x=>key(x)===id) || id);
          const area=interpretation.scope.regions.map(id=>dictLabel('regions',id));
          const named=interpretation.scope.agents.map(id=>dictLabel('agents',id));
          const clauses=[...area,...named];
          if (!clauses.length) clauses.push('全国');
          clauses.push(...interpretation.goals.map(name));
          for (const r of interpretation.hard_constraints) clauses.push(r.type==='forbid_action'?'禁止'+dictLabel('action_types',r.action_type)
            : name(r.type)+(r.type==='max_tax_rate'?Number((r.limit*100).toFixed(8))+'%':String(r.limit)));
          for (const [id,value] of Object.entries(interpretation.soft_priorities)) clauses.push(name(id)+'优先程度 '+value);
          if (interpretation.duration_ticks) clauses.push('有效期'+interpretation.duration_ticks+'天');
          if (interpretation.replaces_decree_id) clauses.push('替换'+reference(interpretation.replaces_decree_id));
          if (!await controller.independentDraft(clauses.join('，')+'。')) return;
          M.edit=copy(interpretation); M.dirty=true; M.scopeConfirmed=true;
        }
        return run(operation('save', `/api/decrees/${encodeURIComponent(M.selectedId)}/draft`, {
          draft_revision: M.envelope.draft.draft_revision, interpretation, acknowledge_warnings: M.acknowledge,
          ...(M.scopeConfirmed ? { scope_confirmed: true } : {}) }));
      },
      confirm() {
        if (!controls().canConfirm) { say('error', M.dirty ? '修改尚未保存，请先保存新草案版本。' : '该草案暂不能确认，请核对并修正诊断。'); notify(); return Promise.resolve(); }
        return run(operation('confirm', `/api/decrees/${encodeURIComponent(M.selectedId)}/confirm`, {
          draft_id: M.selectedId, draft_revision: M.envelope.draft.draft_revision }));
      },
      retry() {
        if (!controls().canRetry) return Promise.resolve();
        if (M.retry.localParent) return M.manual ? controller.saveDraft() : controller.independentDraft(M.retry.body.text);
        return run(M.retry);
      },
      receiveState(state) {
        if (!state?.snapshot || !Number.isInteger(state.snapshot.tick) || !Array.isArray(state.decrees)) return;
        const sid = state.session_id ? String(state.session_id) : null;
        if (!sid) { M.ready = false; say('error', '服务器未提供对局编号，草案操作暂不可用。'); notify(); return; }
        if (M.sid && M.sid !== sid) {
          epoch++; serial++; M.text = ''; M.selectedId = null; M.envelope = null; M.edit = null; M.dict = null;
          M.basis=null; M.basisPending=false; M.manual=false; M.parents={};
          M.busy = false; M.loading = false; M.dirty = false; M.scopeConfirmed = false; M.retry = null; M.remoteChanged = false; M.message = null; M.formEpoch++;
        }
        M.sid = sid; M.ready = true; M.tick = state.snapshot.tick; M.paused = !!state.snapshot.paused;
        M.list = copy(state.decrees); M.dict = state.registered_dictionary || M.dict;
        const selected = M.list.find(d => String(d.id) === M.selectedId);
        if (selected && M.envelope) {
          if (selected.status !== M.envelope.status) M.formEpoch++;
          if (selected.status !== 'draft') { M.envelope.status = selected.status; M.envelope.can_confirm = false; }
          else if (M.envelope.status !== 'draft') { M.envelope.status = 'draft'; M.envelope.can_confirm = false; M.remoteChanged = true; }
          if (Number.isInteger(selected.draft_revision) && selected.draft_revision > M.envelope.draft.draft_revision) M.remoteChanged = true;
        }
        let restoreId;
        if (saved) {
          if (String(saved.sid || '') === sid) {
            if (saved.parents && typeof saved.parents==='object' && !Array.isArray(saved.parents)) M.parents=saved.parents;
            if (typeof saved.text === 'string') { M.text = saved.text; M.formEpoch++; }
            const id = saved.selectedId ?? saved.draft?.id;
            if (id && M.list.some(d => String(d.id) === String(id))) restoreId = String(id);
          }
          saved = null;
        }
        notify();
        if (restoreId) return loadDraft(restoreId); // Persisted interpretations and revisions are never trusted.
      }
    };
    return controller;
  }

  const CSS = `
.dd{background:#fbf9f1;border:1px solid #d9d3c0;padding:16px 20px;color:#2a2a24;font:14px/1.6 "PingFang SC","Microsoft YaHei",system-ui,sans-serif}.dd *{box-sizing:border-box}.dd h3,.dd h4{margin:0 0 8px}.dd-h,.dd-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.dd-h{justify-content:space-between;margin-bottom:12px}.dd-n{font-size:12px;color:#7a7566}.dd textarea,.dd input,.dd select,.dd button{font:inherit}.dd-ta,.dd-in,.dd select{background:#f1eee4;border:1px solid #d9d3c0;border-radius:3px;padding:6px 9px;color:inherit}.dd-ta{width:100%;min-height:90px;resize:vertical}.dd-in{max-width:180px;width:100%}.dd button{cursor:pointer}.dd button:disabled{opacity:.5;cursor:default}.dd-btn{padding:7px 15px;border:1px solid #9fb09a;background:#e6ebd9;color:#1f4d3d;font-weight:700}.dd-btn.primary{background:#6b2c2c;color:#fff;border-color:#6b2c2c}.dd-small{padding:3px 8px;background:transparent;border:1px solid #d9d3c0;color:#6b2c2c}.dd-section{margin:14px 0}.dd-chip{display:inline-flex;align-items:center;gap:6px;margin:0 8px 7px 0;padding:3px 8px;border:1px solid #d9d3c0}.dd-chip:has(input:checked){background:#e6ebd9;border-color:#9fb09a}.dd-fieldset{margin:0;padding:0;border:0;min-width:0}.dd-rule,.dd-priority{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0;padding:8px;border:1px solid #e6e1d0}.dd-rule select{max-width:100%}.dd-scope{max-height:240px;overflow:auto;padding:8px 0}.dd details>summary{cursor:pointer;font-weight:700}.dd-raw{padding:9px 12px;border-left:3px solid #b8955a;background:#f6f2e4;white-space:pre-wrap;overflow-wrap:anywhere}.dd-intent{margin:12px 0;padding:11px 13px;background:#edf1e4;border:1px solid #9fb09a;border-left:3px solid #6b2c2c}.dd-intent h4{margin:0 0 4px;color:#1f4d3d}.dd-intent p{margin:0;color:#3f4a3c}.dd-hint{margin:10px 0 12px;padding:10px 12px;background:#f6f2e4;border:1px solid #e0d8c2;border-left:3px solid #b8955a}.dd-hint-pattern{margin:0 0 4px;color:#3f3528}.dd-hint-pattern strong{color:#6b2c2c}.dd-hint-note{margin:0;color:#7a7566;font-size:12px;line-height:1.5}.dd-hint-more{margin-top:7px}.dd-hint-more>summary{cursor:pointer;color:#6b2c2c;font-size:12px;font-weight:700}.dd-hint-list{display:grid;gap:5px;margin-top:6px}.dd-hint-example{display:flex;gap:8px;align-items:baseline;width:100%;padding:5px 8px;border:1px solid #e0d8c2;background:#fbf9f1;color:#2a2a24;font:inherit;font-size:12px;text-align:left;cursor:pointer}.dd-hint-example:hover,.dd-hint-example:focus-visible{background:#eee9dd;border-color:#b8955a}.dd-hint-example strong{flex:0 0 auto;color:#1f4d3d}.dd-hint-example span{min-width:0;overflow-wrap:anywhere}.dd-diagnostics{padding:10px 12px;background:#fff2d6;border:1px solid #d6bd85}.dd-diagnostics ul{margin:5px 0;padding-left:22px}.dd-error{color:#a03a2c}.dd-msg{margin:10px 0;padding:8px 10px;background:#eee9dd;white-space:pre-wrap}.dd-msg.error{color:#a03a2c}.dd-msg.success{color:#1f4d3d}.dd-msg.warning{color:#8a6a2c}.dd-status{padding:8px 0;font-weight:700}.dd-list{list-style:none;padding:0;margin:6px 0;max-height:270px;overflow:auto}.dd-record{display:flex;gap:10px;align-items:flex-start;padding:9px 0;border-top:1px solid #e6e1d0}.dd-record button{flex:1;text-align:left;background:transparent;border:0;color:#6b2c2c;padding:0;overflow-wrap:anywhere}.dd-pill{font-size:12px;background:#ebe8dc;padding:1px 7px;white-space:nowrap}.dd-inline{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.dd-footer{border-top:1px solid #d9d3c0;margin-top:12px;padding-top:12px}@media(max-width:520px){.dd{padding:12px}.dd-rule{align-items:flex-start}.dd-rule select{width:100%}.dd-actions .dd-btn{flex:1}}
`;

  function scopeDescription(scope, agents, regions) {
    const labels = (ids,rows) => array(ids).map(id => rows.find(item=>item.id===id)?.name || '未登记名称').join('、');
    const places = labels(scope?.regions,regions), names = labels(scope?.agents,agents);
    return places || names ? [places && ('辖区含'+places), names && ('点名'+names)].filter(Boolean).join('，或') : '全国';
  }

  function createScopePicker({ h, scope = {}, agents = [], regions = [], unresolved = false, onApply }) {
    const initA = [...(scope.agents || [])];
    const initR = [...(scope.regions || [])];
    const hasInit = initA.length > 0 || initR.length > 0;
    let open = !!unresolved;
    let mode = unresolved ? (hasInit ? 'custom' : null) : (hasInit ? 'custom' : 'all');
    let draftA = [...initA], draftR = [...initR], dim = null, q = '';
    const wrap = h('section', { class:'pe-scope', 'aria-label':'施行范围' });

    const labelFor = (list,id) => list.find(row=>row.id === id)?.name || '未登记名称';
    const toggleId = (arr, id) => arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id];
    const summaryText = () => unresolved ? '施行范围待确认' : scopeDescription(scope, agents, regions);

    function render() {
      if (!open) {
        wrap.replaceChildren(h('div', { class: 'pe-scope-bar' },
          h('span', { class: 'pe-scope-cur' }, unresolved ? summaryText() : '施行范围 · '+summaryText()),
          h('button', { type: 'button', class: 'pe-btn', onclick: () => {
            open = true; mode = hasInit ? 'custom' : (unresolved ? null : 'all');
            draftA = [...initA]; draftR = [...initR]; dim = null; q = ''; render();
          } }, '修改范围')
        ));
        return;
      }

      const list = dim === 'agents' ? agents : dim === 'regions' ? regions : [];
      const picked = dim === 'agents' ? draftA : draftR;
      const results = h('div', { class: 'pe-opts' });
      function updateResults() {
        const kw = q.trim();
        const matches = kw ? list.filter(item => item.name.includes(kw)) : dim === 'regions' ? list : [];
        results.replaceChildren(...(matches.length ? matches.map(item => h('button', {
          type:'button', class:'pe-opt' + (picked.includes(item.id) ? ' is-on' : ''),
          'aria-pressed':String(picked.includes(item.id)), onclick:() => {
            if (dim === 'agents') draftA = toggleId(draftA, item.id);
            else draftR = toggleId(draftR, item.id);
          dim = null; q = '';
            render();
          }
        }, item.name)) : [h('span',{class:'pe-hint',role:'status'}, kw ? '没有找到这个名称' : '输入机构名称查询')]));
      }
      if (dim) updateResults();
      const chips = (rows, ids, isRegion) => ids.map(id => h('button',{
        type:'button',class:'pe-picked', 'aria-label':'移除'+labelFor(rows,id),onclick:()=>{
          if (isRegion) draftR = draftR.filter(x=>x!==id);
          else draftA = draftA.filter(x=>x!==id);
          render();
        }
      }, labelFor(rows,id)+' ×'));
      const canApply = mode === 'all' || (mode === 'custom' && (draftA.length > 0 || draftR.length > 0));

      wrap.replaceChildren(h('div', { class: 'pe-scope-panel' },
        h('h4', {}, unresolved ? '这份政令在哪里施行？' : '修改施行范围'),
        h('div', { class: 'pe-scope-radios' },
          h('label', { class: `pe-radio ${mode === 'all' ? 'is-on' : ''}` },
            h('input', { type: 'radio', name: 'pe-mode', checked: mode === 'all', onchange: () => {
              mode = 'all'; dim = null; q = ''; render();
            } }), '全国'
          ),
          h('label', { class: `pe-radio ${mode === 'custom' ? 'is-on' : ''}` },
            h('input', { type: 'radio', name: 'pe-mode', checked: mode === 'custom', onchange: () => {
              mode = 'custom';
              render();
            } }), '指定范围'
          )
        ),
        mode === 'custom' && h('div', { class: 'pe-scope-dims' },
          h('button', { type: 'button', class: `pe-tab ${dim === 'regions' ? 'is-on' : ''}`, onclick: () => {
            dim = dim === 'regions' ? null : 'regions'; q = ''; render();
          } }, `添加地区（${draftR.length}）`),
          h('button', { type: 'button', class: `pe-tab ${dim === 'agents' ? 'is-on' : ''}`, onclick: () => {
            dim = dim === 'agents' ? null : 'agents'; q = ''; render();
          } }, `添加机构（${draftA.length}）`)
        ),
        mode === 'custom' && h('div',{class:'pe-hint'},'辖区包含所选地区，或被单独点名，符合任一项即适用。'),
        mode === 'custom' && (draftR.length + draftA.length > 0) && h('div',{class:'pe-selected'},
          ...chips(regions,draftR,true),...chips(agents,draftA,false)),
        mode === 'custom' && dim && h('div', { class: 'pe-scope-search' },
          dim === 'agents' && h('input', { type:'search',class:'pe-input',value:q,
            'aria-label':'检索机构',placeholder:'输入名称，如「财政」',oninput:e=>{q=e.target.value;updateResults();} }),
          results),
        h('div', { class: 'pe-scope-actions' },
          h('button', { type: 'button', class: 'pe-btn pe-btn-primary', disabled: !canApply, onclick: () => {
            if (!canApply) return; open = false;
            onApply(mode === 'all' ? {agents:[],regions:[]} : {agents:[...draftA],regions:[...draftR]});
          } }, '采用此范围'),
          h('button', { type: 'button', class: 'pe-btn', onclick: () => {
            open = false; draftA = [...initA]; draftR = [...initR]; dim = null; q = ''; render();
          } }, '取消')
        )
      ));

    }

    render();
    return wrap;
  }

  function policyChoice(h, alt, accept) {
    const clauses = typeof alt?.effect_summary === 'string' ? alt.effect_summary.split('；').map(s=>s.trim()).filter(Boolean) : [];
    const headingIndex = clauses.findIndex(clause=>!/^范围[：:]/.test(clause));
    const heading = headingIndex>=0 ? clauses[headingIndex] : '';
    const details = clauses.filter((_,i)=>i!==headingIndex).map(clause=>clause.replace(/^软偏好[：:]/,'政策偏好：').replace(/^硬约束[：:]/,'限制：'));
    const change = /改变政策目标|不同政策/.test(alt.label);
    return h('div', { class: 'pe-alt-card' },
      h('div', { class: 'pe-alt-head' },
        h('span', { class: 'pe-alt-badge' }, change ? '改换目标' : '另案'),
        h('strong', { class: 'pe-alt-label' }, heading.replace(/^目标[：:]/,'政策目标 · ').replace(/^硬约束[：:]/,'限制：').replace(/^软偏好[：:]/,'政策偏好：') || '备选拟文')
      ),
      clauses.length
        ? (details.length ? h('div', { class: 'pe-alt-effect' }, details.join('　·　')) : null)
        : h('div', { class: 'pe-alt-effect' },
            h('div', null, alt?.text || '（无拟文）'),
            h('div', { class: 'pe-alt-note' }, '这份旧稿未附条款摘要，另立草案后可核对。')
          ),
      clauses.length>0 && h('details',{class:'pe-alt-text'},h('summary',{},'查看拟文'),h('p',{},alt.text)),
      h('div', { class: 'pe-scope-actions' },
        h('button', { type: 'button', class: 'pe-btn pe-btn-primary', 'data-alternative':alt.id, onclick: () => accept(alt.id) }, '按此另拟草案')
      )
    );
  }

  function mount(document) {
    const dock = document.getElementById('decreeDock'); if (!dock) return;
    const h = (tag, attrs, ...children) => {
      const element = document.createElement(tag);
      for (const [k, value] of Object.entries(attrs || {})) {
        if (k.startsWith('on')) element.addEventListener(k.slice(2), value);
        else if (value !== false && value !== null && value !== undefined) element.setAttribute(k, value === true ? '' : value);
      }
      element.append(...children.flat().filter(value => value !== null && value !== undefined && value !== false));
      return element;
    };
    document.head.append(h('style', {}, CSS));
    const title = h('h3', {}, '政令拟办'), headerInfo = h('span', { class: 'dd-n' }), toggle = h('button', { type: 'button', class: 'dd-small' });
    const form = h('div'), messages = h('div', { role: 'status' }), actions = h('div', { class: 'dd-actions dd-screen-actions' });
    const savedStatus = h('div', { class: 'dd-status' }), records = h('div', { class: 'dd-footer' });
    const archive = h('details', { class: 'dd-history' }, h('summary', {}, '政令记录'), records);
    const body = h('div', { class: 'dd-b' }, form, savedStatus, messages, archive);
    const root = h('section', { class: 'dd' }, h('div', { class: 'dd-h' }, title, headerInfo, toggle), body, actions);
    dock.replaceChildren(root);

    let renderedEpoch = -1, recordsSignature = '', fieldset, createButton;
    const draftOpenGroups = new Map();
    let prevAvailable = false, previousActions = '', editSummaryKey = '', currentSummary = null, groupNodes = [];
    let activeDraftKey = '', keptId = '', originNote = null;
    function originalDraft(id) {
      if (!id) return;
      keptId = '';
      if (originNote?.id === id && originNote.previousText !== undefined) controller.setText(originNote.previousText);
      originNote = null;
      controller.loadDraft(id);
    }
    function reviseOriginal(state) {
      originNote = {session:state.sid, id:state.selectedId, previousText:state.text};
      controller.setText(state.envelope.draft.original_text);
      controller.compose();
      form.querySelector('textarea')?.focus();
    }
    function advicePanel(state, advice) {
      const box = h('section',{class:'dd-office','data-office-source':state.envelope.office_advice?.source || 'rules-v1'},
        h('h4',{},'办公厅拟办意见'));
      if (advice.choiceOnly) {
        const local = advice.alternatives.find(a=>a.local);
        box.append(h('p', {class:'dd-brief-lead'}, local ? '原意是收入再分配，现有解释没有形成这类条款。另拟就业会改变政策目标。' : '原文尚无可签发的条款。可保留原案，或另拟政策。'));
      } else if (advice.accepted) {
        box.append(h('p', {class:'dd-brief-lead'}, '这是一份另立的草案，原案保留。'));
      } else if (advice.effects) {
        box.append(h('p', {class:'dd-brief-lead'}, advice.effects));
      }
      if (advice.opinion && !['可按下列条款核对签发。'].includes(advice.opinion) && !advice.accepted) {
        box.append(h('details',{class:'dd-advice-detail'},h('summary',{},'查看拟办说明'),h('p',{},advice.opinion)));
      }
      if (advice.constrained || (advice.alternatives.length && state.envelope.status==='draft')) {
        const controls = h('div',{class:'dd-office-actions'});
        const original = h('blockquote',{class:'dd-office-original'},state.envelope.draft.original_text);
        box.append(original);
        if (advice.alternatives.length) {
          const proposals = h('div',{class:'dd-alt-list'});
          for (const alt of advice.alternatives) proposals.append(policyChoice(h,alt,async id=>{
            originNote={session:state.sid,id:state.selectedId};
            if (alt.local) {
              await controller.independentDraft(alt.text);
            } else await controller.createAlternative(id);
          }));
          box.append(proposals);
        }
        const keep = h('p',{class:'dd-office-kept',role:'status'},keptId===state.selectedId?'原意已保留。此案停在草案阶段。':'');
        controls.append(h('button',{type:'button',class:'dd-small',onclick:()=>{
          keptId=state.selectedId;
          keep.textContent='原意已保留。此案停在草案阶段。';
        }},'坚持原意'),h('button',{type:'button',class:'dd-small',onclick:()=>reviseOriginal(state)},'修改原意'),
          h('button',{type:'button',class:'dd-small dd-manual-draft',onclick:()=>{
            originNote={session:state.sid,id:state.selectedId};controller.startManual();
          }},'手工拟定条款'));
        box.append(controls,keep);
      }
      return box;
    }

    const refresh = () => global.dispatchEvent(new CustomEvent('game-refresh'));
    const controller = createDecreeController({ onChange: render, onRefresh: refresh });

    function getDraftKey(state) {
      if (!state || !state.envelope) return '__new__';
      return state.selectedId !== undefined && state.selectedId !== null && state.selectedId !== ''
        ? String(state.sid) + '/' + state.selectedId
        : '__draft__';
    }

    function captureOpenGroups(draftKey) {
      if (!draftKey) return;
      const openSet = new Set();
      for (const [key, el] of groupNodes) if (el.open) openSet.add(key);
      draftOpenGroups.set(draftKey, openSet);
    }

    function bindGroup(detailsEl, groupKey, defaultOpen) {
      detailsEl.setAttribute('data-group', groupKey);
      groupNodes.push([groupKey,detailsEl]);
      const keyName = activeDraftKey || '__new__';
      let openSet = draftOpenGroups.get(keyName);
      if (openSet) {
        detailsEl.open = openSet.has(groupKey);
      } else {
        detailsEl.open = Boolean(defaultOpen);
      }
      detailsEl.addEventListener('toggle', () => {
        const currentKey = keyName;
        let set = draftOpenGroups.get(currentKey);
        if (!set) {
          set = new Set();
          draftOpenGroups.set(currentKey, set);
        }
        if (detailsEl.open) set.add(groupKey);
        else set.delete(groupKey);
      });
      return detailsEl;
    }

    global.GameDecrees = {
      setBasis(sid, ref, pending, label) {controller.setBasis(sid,ref,pending,label);},
      select(id) {
        const s = controller.getState() || {};
        controller.setOpen(true);
        if (id === undefined || id === null || id === '') return;
        const target = String(id);
        const same = s.selectedId !== undefined && s.selectedId !== null && String(s.selectedId) === target;
        if (!same || !s.envelope) controller.loadDraft(target);
      },
      compose() {
        const s = controller.getState() || {};
        if (s.busy || !s.ready) return false;
        controller.setOpen(true);
        if (s.selectedId) controller.compose();
        return true;
      }
    };

    toggle.addEventListener('click', () => controller.setOpen(!controller.getState().open));
    const choices = (state, field) => Array.isArray(state.dict?.[field]) ? state.dict[field] : DEF[field] || [];
    const checkbox = (checked, change, attrs = {}) => h('input', { type: 'checkbox', checked, onchange: e => change(e.target.checked), ...attrs });
    const option = (item, selected) => h('option', { value: key(item), selected: key(item) === selected }, name(item));
    const findLabel = (state, field, id) => {
      const hit = choices(state, field).find(item => key(item) === String(id));
      return hit ? name(hit) : name(id);
    };

    function buildEditSummary(state, edit, envelope) {
      const parts = [];

      const goalLabels = array(edit.goals).map(g => findLabel(state, 'goal_types', g));
      if (goalLabels.length) parts.push(`目标：${goalLabels.join('、')}`);

      const rules = array(edit.hard_constraints);
      if (rules.length) {
        const ruleTexts = rules.map(r => {
          const tLabel = findLabel(state, 'hard_constraint_types', r.type);
          if (r.type === 'forbid_action') {
            return `${tLabel}（${r.action_type ? findLabel(state, 'action_types', r.action_type) : '未选动作'}）`;
          }
          const val = r.limit === '' || r.limit === undefined || r.limit === null
            ? '未填'
            : r.type === 'max_tax_rate' ? `${Number(r.limit) * 100}%` : `${r.limit}预算单位`;
          return `${tLabel} ${val}`;
        });
        parts.push(`约束：${ruleTexts.join('；')}`);
      }

      if (edit.duration_ticks !== '' && edit.duration_ticks !== undefined && edit.duration_ticks !== null) {
        parts.push(`期限：${edit.duration_ticks}日`);
      }
      const priEntries = Object.entries(edit.soft_priorities || {});
      if (priEntries.length) {
        parts.push(`偏好：${priEntries.map(([k, v]) => `${findLabel(state, 'soft_priority_types', k)}(${v})`).join('、')}`);
      }
      if (edit.replaces_decree_id) {
        parts.push(`替换：${reference(edit.replaces_decree_id)}`);
      }
      return parts;
    }

    function editor(state) {
      const nextDraftKey = getDraftKey(state);
      if (activeDraftKey && activeDraftKey !== nextDraftKey) {
        captureOpenGroups(activeDraftKey);
      } else if (activeDraftKey === nextDraftKey) {
        captureOpenGroups(nextDraftKey);
      }
      activeDraftKey = nextDraftKey;
      groupNodes = []; currentSummary = null;

      const envelope = state.envelope, edit = state.edit;
      fieldset = h('fieldset', { class: 'dd-fieldset' });
      createButton = null;

      if (!envelope) {
        const ta = h('textarea', {
          class: 'dd-ta',
          'aria-label': '政令原文',
          placeholder: '输入政令原文…',
          oninput: e => controller.setText(e.target.value)
        }, state.text || '');
        createButton = h('button', {
          class: 'dd-btn primary',
          type: 'button',
          onclick: () => controller.create()
        }, '解释原文并生成草案');
        if (state.basis) {
          const what = state.basis.type === 'agency_report' ? '机构呈报' : '事件';
          fieldset.append(h('div', { class: 'dd-basis' },
            h('strong', {}, '依据' + what),
            h('span', {}, state.basisLabel || state.basis.event_id || state.basis.report_id || '已登记记录')));
        }
        if (originNote?.session === state.sid) fieldset.append(h('button',{type:'button',class:'dd-small',
          onclick:()=>originalDraft(originNote.id)},'取消修改，返回原案'));
        const examples = [
          ['限制支出', '未来30天，财政支出不超过8。'],
          ['保障粮食', '针对农业区，未来30天，优先保障粮食供应。'],
          ['应对罢工', '针对工业区，未来15天，优先维护社会稳定，促进就业。'],
          ['预算与产业', '未来90天，财政支出不超过80，粮食预算至少35，优先发展工业。'],
          ['约束信贷', '针对商业银行，未来30天，禁止新增贷款。']
        ];
        const hint = h('section', { class: 'dd-hint', 'aria-label': '政令写法提示' },
          h('p', { class: 'dd-hint-pattern' },
            h('strong', {}, '最稳写法：'), '针对某地区或机构，未来若干天，具体条款。'),
          h('p', { class: 'dd-hint-note' },
            '范围和期限可省略；机构尽量写全名。签发只登记目标、约束或优先级，不会立即扣款、拨粮或补薪。'),
          h('details', { class: 'dd-hint-more' },
            h('summary', {}, '常用写法（点击填入）'),
            h('div', { class: 'dd-hint-list' }, ...examples.map(([label, text]) =>
              h('button', {
                type: 'button',
                class: 'dd-hint-example',
                onclick: () => {
                  ta.value = text;
                  controller.setText(text);
                  ta.focus();
                }
              }, h('strong', {}, label), h('span', {}, text))))));
        fieldset.append(ta, hint, createButton);
        form.replaceChildren(fieldset);
        return;
      }


      const advice = officeAdvice(state);
      if (state.manual) fieldset.append(h('div',{class:'dd-office'},h('h4',{},'手工另拟'),h('p',{},'选择要施行的条款，保存后另立草案。原稿保留。'),
        h('button',{type:'button',class:'dd-small',onclick:()=>originalDraft(state.selectedId)},'取消并返回原案')));
      else if (advice.constrained || advice.accepted || advice.alternatives.length) fieldset.append(advicePanel(state,advice));
      const intentOnly = Boolean(envelope.draft?.intent_only || envelope.intent_only || advice.intentOnly);
      if (intentOnly) fieldset.append(h('section',{class:'dd-intent','aria-label':'施政意图'},
        h('h4',{},'施政意图 · 交 Jev 判断'),
        h('p',{},advice.effectSummary || '未生成结构化执行条款。原文将作为施政意图进入主体决策，由 Jev 判断；不直接改写指标。')));
      const fromId = envelope.followup?.draft_id || state.parents[state.selectedId];
      if (fromId && envelope.status==='draft') fieldset.append(h('button',{type:'button',class:'dd-small',onclick:()=>originalDraft(fromId)},'返回原案'));
      if (advice.choiceOnly) {
        form.replaceChildren(fieldset);
        return;
      }
      const diagnostics = state.manual ? [] : array(envelope.diagnostics).filter(d => d.level === 'error' || (d.level === 'warning' && !envelope.acknowledged));
      const hasScopeError = diagnostics.some(d => d.level === 'error' && d.field === 'scope');

      const scopePending = hasScopeError && !state.scopeConfirmed;
      const optionRows = field => choices(state,field).map(item=>({id:key(item),name:name(item)}));
      const scopePicker = envelope.status==='draft'
        ? createScopePicker({h,scope:edit.scope,agents:optionRows('agents'),regions:optionRows('regions'),
          unresolved:scopePending,onApply:scope=>controller.applyScope(scope)})
        : h('section',{class:'pe-scope'},h('div',{class:'pe-scope-bar'},
            '签发范围 · '+scopeDescription(edit.scope,optionRows('agents'),optionRows('regions'))));
      const summaryItems = buildEditSummary(state, edit, envelope);
      currentSummary = h('ul', { class: 'dd-summary-list' }, summaryItems.map(line => h('li', {}, line)));
      const summaryBox = h('section', { class: 'dd-summary-box' },
        h('h4', {}, envelope.status==='draft'?'待签条款':'签发条款'),
        currentSummary,
        advice.effects && !advice.constrained && !advice.accepted ? h('p',{class:'dd-n'}, advice.effects) : null
      );
      if (scopePending) fieldset.append(scopePicker);
      if (summaryItems.length) fieldset.append(summaryBox);
      if (!scopePending) fieldset.append(scopePicker);

      const visibleDiagnostics = diagnostics.filter(d=>d.field!=='scope');
      if (visibleDiagnostics.length && !scopePending) {
        const next = visibleDiagnostics.find(d=>d.level==='error') || visibleDiagnostics.find(d=>d.field==='duration_ticks' && !edit.duration_ticks) || visibleDiagnostics.find(d=>d.field!=='duration_ticks') || visibleDiagnostics[0];
        const question = advice.questions.find(q=>q.field === next.field);
        const diagSection = h('section', {class:'dd-diag-box'}, h('h4',{},'请核对'),
          h('p',{},(next.field === 'duration_ticks' ? '原文中的有效期还不能执行。你希望政令持续多少个游戏日？' :
            next.field === 'text' ? '这段原文没有进入生效条款：' + (next.fragment || next.message) : question?.prompt || next.message)));
        if (visibleDiagnostics.length > 1) {
          const others = visibleDiagnostics.filter(d=>d!==next);
          diagSection.append(h('details',{},h('summary',{},'其余待核对项（' + others.length + '）'),
            h('ul',{},others.map(d=>h('li',{},d.message)))));
        }
        const groups = {hard_constraints:'constraints',goals:'goals',duration_ticks:'preferences',soft_priorities:'preferences'};
        if (groups[next.field]) diagSection.append(h('button',{type:'button',class:'dd-small',onclick:()=>{
          const group = form.querySelector('[data-group="'+groups[next.field]+'"]');
          if (group) { group.open=true; group.querySelector('summary')?.focus(); }
        }},'查看并修改'));
        if (next.field==='duration_ticks' && !edit.duration_ticks) {
          const day = h('input',{class:'dd-in',type:'number',step:1,min:1,'aria-label':'确定替案的有效天数'});
          diagSection.append(h('label',{},'有效期 ',day,' 游戏日'),h('button',{type:'button',class:'dd-small',onclick:()=>{
            const value=Number(day.value);
            if (!Number.isSafeInteger(value) || value < 1) { day.focus(); day.reportValidity(); return; }
            controller.edit({duration_ticks:value},true);
          }},'采用此期限'));
        }
        if (!visibleDiagnostics.some(d=>d.level==='error') && visibleDiagnostics.some(d=>d.level==='warning')) diagSection.append(h('label',{class:'dd-chip'},
          checkbox(Boolean(state.acknowledge), value=>controller.acknowledge(value)), '已核对原文，以列出的可执行条款为准'));
        fieldset.append(diagSection);
      }

      const goalsBody = h('div', { class: 'dd-group-body' },
        h('p', { class: 'dd-n' }, '也可单独拟定限制条款或政策偏好。')
      );
      for (const item of choices(state, 'goal_types')) {
        const gKey = key(item);
        goalsBody.append(h('label', { class: 'dd-chip' },
          checkbox(array(edit.goals).includes(gKey), checked => controller.edit(next => {
            next.goals = array(next.goals).filter(value => value !== gKey);
            if (checked) next.goals.push(gKey);
          })),
          name(item)
        ));
      }
      const goalsGroup=bindGroup(h('details', { class: 'dd-group' }, h('summary', {}, '目标'), goalsBody), 'goals', false);
      if(state.manual && !edit.goals.length) goalsGroup.open=true;
      fieldset.append(goalsGroup);

      const constraintsBody = h('div', { class: 'dd-group-body' });
      array(edit.hard_constraints).forEach((rule, index) => {
        const typeSelect = h('select', {
          'aria-label': `第${index + 1}条约束类型`,
          onchange: e => controller.edit(next => {
            next.hard_constraints[index] = e.target.value === 'forbid_action'
              ? { type: e.target.value, action_type: '' }
              : { type: e.target.value, limit: '' };
          }, true)
        }, choices(state, 'hard_constraint_types').map(item => option(item, rule.type)));

        const valueControl = rule.type === 'forbid_action'
          ? h('select', {
              'aria-label': `第${index + 1}条禁止动作`,
              onchange: e => controller.edit(next => { next.hard_constraints[index].action_type = e.target.value; })
            }, h('option', { value: '' }, '选择禁止动作'), choices(state, 'action_types').map(item => option(item, rule.action_type)))
          : h('input', {
              class: 'dd-in',
              type: 'number',
              min: 0,
              max: rule.type === 'max_tax_rate' ? 100 : undefined,
              step: 'any',
              'aria-label': `第${index + 1}条约束数值`,
              value: typeof rule.limit === 'number' ? rule.limit * (rule.type === 'max_tax_rate' ? 100 : 1) : '',
              oninput: e => controller.edit(next => {
                next.hard_constraints[index].limit = e.target.value === '' ? '' : Number(e.target.value) / (rule.type === 'max_tax_rate' ? 100 : 1);
              })
            });

        const unitText = rule.type === 'forbid_action' ? '' : rule.type === 'max_tax_rate' ? '%' : '预算单位';
        const removeBtn = h('button', {
          type: 'button',
          class: 'dd-small',
          onclick: () => controller.edit(next => { next.hard_constraints.splice(index, 1); }, true)
        }, '移除');

        constraintsBody.append(h('div', { class: 'dd-rule' }, typeSelect, valueControl, unitText, removeBtn));
      });
      constraintsBody.append(h('button', {
        type: 'button',
        class: 'dd-small',
        onclick: () => controller.edit(next => { next.hard_constraints.push({ type: 'forbid_action', action_type: '' }); }, true)
      }, '＋ 添加约束'));
      fieldset.append(bindGroup(h('details', { class: 'dd-group' }, h('summary', {}, '约束'), constraintsBody), 'constraints', false));

      const prefBody = h('div', { class: 'dd-group-body' });
      prefBody.append(h('h4', {}, '政策偏好（0～1）'));
      for (const item of choices(state, 'soft_priority_types')) {
        const id = key(item);
        const enabled = Object.prototype.hasOwnProperty.call(edit.soft_priorities || {}, id);
        const weight = h('input', {
          class: 'dd-in',
          type: 'number',
          min: 0,
          max: 1,
          step: 'any',
          value: enabled ? edit.soft_priorities[id] : 0.5,
          disabled: !enabled,
          'aria-label': `${name(item)}权重`,
          oninput: e => controller.edit(next => {
            next.soft_priorities[id] = e.target.value === '' ? '' : Number(e.target.value);
          })
        });
        prefBody.append(h('div', { class: 'dd-priority' },
          h('label', {},
            checkbox(enabled, checked => {
              weight.disabled = !checked;
              controller.edit(next => {
                if (checked) next.soft_priorities[id] = Number(weight.value);
                else delete next.soft_priorities[id];
              });
            }),
            ` ${name(item)}`
          ),
          weight
        ));
      }

      const durationInput = h('input', {
        class: 'dd-in',
        type: 'number',
        min: 1,
        step: 1,
        value: edit.duration_ticks ?? '',
        'aria-label': '期限（游戏日）',
        oninput: e => controller.edit({ duration_ticks: e.target.value })
      });
      prefBody.append(
        h('h4', {}, '期限（游戏日）'),
        h('div', { class: 'dd-inline' },
          durationInput,
          ...[30, 90, 180, 360].map(days => h('button', {
            type: 'button',
            class: 'dd-small',
            onclick: () => {
              durationInput.value = days;
              controller.edit({ duration_ticks: days });
            }
          }, String(days)))
        ),
        h('p', { class: 'dd-n' }, '留空即不设期限。')
      );

      const replacesSelect = h('select', {
        'aria-label': '替换一份生效中的政令',
        onchange: e => controller.edit({ replaces_decree_id: e.target.value })
      }, h('option', { value: '' }, '不替换现行政令'));
      for (const decree of array(state.list).filter(d => d.status === 'active' && String(d.id) !== String(state.selectedId))) {
        replacesSelect.append(h('option', {
          value: decree.id,
          selected: String(decree.id) === String(edit.replaces_decree_id || '')
        }, `${reference(decree.id)} · ${String(decree.raw_text || '').slice(0, 70)}`));
      }
      prefBody.append(h('h4', {}, '替换现行政令'), replacesSelect);
      fieldset.append(bindGroup(h('details', { class: 'dd-group' }, h('summary', {}, '优先级、期限与替换'), prefBody), 'preferences', false));

      const sourceLabel = global.GameText?.label?.(envelope.interpreter, '规则解释') || (envelope.interpreter === 'manual' ? '人工修订' : '规则解释');
      const metaBody = h('div', { class: 'dd-group-body', 'data-interpreter':envelope.interpreter },
        h('p', { class: 'dd-n' }, `案号 ${reference(state.selectedId)} · 第 ${envelope.draft.draft_revision} 稿 · ${sourceLabel}`),
        h('div', { class: 'dd-raw' }, envelope.draft.original_text || envelope.decree?.raw_text || '')
      );
      fieldset.append(bindGroup(h('details', { class: 'dd-group' }, h('summary', {}, '原文与解释来源'), metaBody), 'meta', false));

      form.replaceChildren(fieldset);
    }

    function getBlockReasons(state, gate) {
      if (!state.envelope || gate.canConfirm) return [];
      const reasons = [];
      if (!state.ready) reasons.push('正在同步对局，暂不可签发');
      if (state.busy) reasons.push('正在处理请求');
      if (state.dirty) reasons.push('有未保存修改，请先保存草案新版本');
      if (state.envelope.status && state.envelope.status !== 'draft') {
        reasons.push(`当前状态为「${STATUS[state.envelope.status] || state.envelope.status}」，此案已结束拟办`);
      }
      if (!reasons.length) reasons.push('当前条件未满足可签发状态，请检查保存状态与诊断');
      return reasons;
    }

    function render(state) {
      const s = state || controller.getState() || {};
      const advice = officeAdvice(s);
      const held = advice?.choiceOnly;
      body.hidden = !s.open;
      actions.hidden = !s.open || (!s.envelope && !controller.controls().canRetry);
      toggle.textContent = s.open ? '收起' : '展开';
      const available = s.ready && !s.busy;
      if (available && !prevAvailable) Promise.resolve().then(() => global.dispatchEvent(new CustomEvent('decree-editor-ready')));
      prevAvailable = available;
      headerInfo.textContent = !s.ready ? '同步中' : !s.envelope ? '起草' : s.envelope.status !== 'draft' ? '回执' : s.dirty ? '核对 · 待保存' : '核对条款';
      if (renderedEpoch !== s.formEpoch) {
        editor(s);
        editSummaryKey = '';
        renderedEpoch = s.formEpoch;
      }

      if (s.envelope && s.edit) {
        const lines = buildEditSummary(s,s.edit,s.envelope);
        const signature = JSON.stringify(lines);
        if (signature !== editSummaryKey) {
          currentSummary?.replaceChildren(...lines.map(line => h('li',{},line)));
          editSummaryKey = signature;
        }
      }
      if (fieldset) {
        fieldset.disabled = !s.ready || s.busy || (Boolean(s.envelope) && s.envelope.status !== 'draft');
      }
      if (createButton) {
        createButton.disabled = !s.ready || s.busy || s.basisPending || !String(s.text || '').trim();
      }

      const gate = controller.controls();
      savedStatus.textContent = s.loading
        ? '正在调取草案…'
        : s.envelope
          ? s.dirty
            ? '有未保存的编辑：请先保存新版本，再确认。'
            : `${STATUS[s.envelope.status] || s.envelope.status} · 第 ${s.envelope.draft.draft_revision} 稿${gate.canConfirm ? ' · 可确认' : ''}`
          : '';

      if (held) savedStatus.textContent = '';
      if (held) headerInfo.textContent = '待议原意';
      const notes = [];
      if (s.message && (s.message.kind !== 'success' || s.envelope?.status !== 'draft')) notes.push(h('p', { class: `dd-msg ${s.message.kind || ''}` }, s.message.text));
      if (s.remoteChanged) notes.push(h('p', { class: 'dd-msg warning' }, '服务器已有更新的草案版本，请载入最新版本后核对。'));
      if (!held && s.envelope && s.paused && s.envelope.status === 'draft' && gate.canConfirm) {
        notes.push(h('p', { class: 'dd-msg warning' }, '模拟已暂停：确认后先排队，恢复时由内核复核生效。'));
      }
      const blockReasons = held || array(s.envelope?.diagnostics).some(d => d.level === 'error' || d.level === 'warning') ? [] : getBlockReasons(s, gate);
      if (blockReasons.length && s.envelope.status === 'draft' && !s.dirty && !s.busy) {
        notes.push(h('div', { class: 'dd-reason' },
          h('strong', {}, '待核对'),
          h('ul', {}, blockReasons.map(r => h('li', {}, r)))
        ));
      }
      messages.replaceChildren(...notes);

      const buttons = [];
      const parent=s.envelope?.followup?.draft_id || s.parents[s.selectedId];
      if (parent && s.envelope?.status!=='draft') buttons.push(h('button',{type:'button',class:'dd-small',onclick:()=>originalDraft(parent)},'返回原案'));
      if (s.envelope && !held) {
        buttons.push(
          h('button', { type: 'button', class: 'dd-small', disabled: s.busy, onclick: () => controller.compose() }, '另拟新稿'),
          h('button', { type: 'button', class: 'dd-small', hidden: !s.dirty && !s.remoteChanged, disabled: s.busy, onclick: () => controller.loadDraft(s.selectedId) }, '重读草案'),
          h('button', { type: 'button', class: 'dd-btn primary', disabled: !gate.canSave, hidden: !s.dirty, onclick: () => controller.saveDraft() }, '保存草案新版本'),
          h('button', { type: 'button', class: 'dd-btn primary', hidden: !gate.canConfirm, disabled: !gate.canConfirm, onclick: () => controller.confirm() },
            s.envelope?.draft?.intent_only || s.envelope?.intent_only
              ? (s.paused ? '按原意排队（交 Jev 判断）' : '按原意签发（交 Jev 判断）')
              : (s.paused ? '确认签发并排队' : '按已保存版本确认签发'))
        );
      }
      if (gate.canRetry) {
        buttons.push(h('button', { type: 'button', class: 'dd-btn', onclick: () => controller.retry() }, '重试'));
      }
      const actionKey = JSON.stringify([held,s.selectedId,s.paused,s.busy,s.dirty,s.envelope?.status,gate]);
      if (previousActions !== actionKey) { actions.replaceChildren(...buttons); previousActions = actionKey; }

      const signature = JSON.stringify([s.list, s.busy]);
      if (signature !== recordsSignature) {
        recordsSignature = signature;
        const listArr = array(s.list);
        records.replaceChildren(
          h('h4', {}, '历次草案与政令'),
          listArr.length
            ? h('ul', { class: 'dd-list' }, [...listArr].reverse().map(decree => h('li', { class: 'dd-record' },
                h('button', {
                  type: 'button',
                  disabled: s.busy,
                  onclick: () => controller.loadDraft(String(decree.id))
                }, `${reference(decree.id)}${decree.draft_revision ? ` · 第 ${decree.draft_revision} 稿` : ''}　${decree.raw_text || ''}`),
                h('span', { class: 'dd-pill' }, `${STATUS[decree.status] || decree.status}${decree.version ? ` · 第 ${decree.version} 版` : ''}${decree.error ? ` · ${decree.error}` : ''}`)
              )))
            : h('p', { class: 'dd-n' }, '尚无政令记录。')
        );
      }
    }
    global.addEventListener('game-state', event => controller.receiveState(event.detail));
    render(controller.getState()); refresh();
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { createDecreeController, normalizeInterpretation };
  if (global.document) {
    if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', () => mount(global.document));
    else mount(global.document);
  }
})(typeof window !== 'undefined' ? window : globalThis);
