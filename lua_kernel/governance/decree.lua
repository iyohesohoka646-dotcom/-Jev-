-- governance/decree.lua
-- 自然语言政令生命周期管理（DRAFT -> PENDING_CONFIRM -> ACTIVE -> EXPIRED / REPEALED）
-- 负责向 Jev 暴露已注册实体/目标/约束词典，并在玩家确认后激活新版本政令

local M = {}
local V = require("governance.validation")
local function notify(world, decree, event_type)
  local recipients = {}
  local scope = decree.scope or {}
  for _,id in ipairs(world.agent_order) do
    local hit = #(scope.agents or {})==0 and #(scope.regions or {})==0
    for _,a in ipairs(scope.agents or {}) do if a==id then hit=true end end
    for _,r in ipairs(scope.regions or {}) do
      for _,ar in ipairs(world.agents[id].jurisdiction or {}) do if ar==r then hit=true end end
    end
    if hit then
      recipients[#recipients+1]=id
      require('world.events').wake(world,id)
      local inbox=world.agents[id].inbox
      inbox[#inbox+1]={sender=decree.issuer,receiver=id,type=event_type,decree_id=decree.id,
        decree_version=decree.version,expiry_tick=decree.expiry_tick,
        payload={raw_text=decree.raw_text,scope=V.copy(scope),goals=V.copy(decree.goals),hard_constraints=V.copy(decree.hard_constraints),soft_priorities=V.copy(decree.soft_priorities)}}
    end
  end
  return recipients
end

local function recipients_union(world,a,b)
  local seen,out={},{}
  for _,id in ipairs(a or {}) do seen[id]=true end
  for _,id in ipairs(b or {}) do seen[id]=true end
  for _,id in ipairs(world.agent_order) do if seen[id] then out[#out+1]=id end end
  return out
end

-- Replacing a decree may change its scope. The old recipients must receive a
-- stream event as well as an inbox notice, even when absent from the new scope.
local function retire_target(world,new_decree)
  local id=new_decree.replaces_decree_id or new_decree.repeals_decree_id
  local old=id and world.decrees.by_id[id]
  if not old or old.status~='ACTIVE' then return {} end
  local expired=old.expiry_tick and world.tick>old.expiry_tick
  old.status=expired and 'EXPIRED' or 'REPEALED'
  local kind=expired and 'decree_expired' or 'decree_repealed'
  local recipients=notify(world,old,kind)
  world.events[#world.events+1]={id=string.format('evt_%03d_%03d',world.tick,#world.events+1),
    tick=world.tick,date=world.date,type=kind,sender=new_decree.issuer,receivers=recipients,
    decree_id=old.id,decree_version=old.version,
    replaced_by_decree_id=not expired and new_decree.id or nil,
    summary=(expired and '政令到期：' or '原政令已撤销：')..old.raw_text}
  return recipients
end

function M.new_store()
  return {
    seq = 0,
    version = 0,
    list = {},    -- 有序数组，保证确定性遍历
    by_id = {}
  }
end

-- 输出已注册实体与规则词典（供外部 Jev 解释自然语言时映射到合法白名单）
function M.get_registered_dictionary(world)
  local agent_ids = {}
  for _, id in ipairs(world.agent_order) do
    local a = world.agents[id]
    agent_ids[#agent_ids + 1] = {
      id = a.id,
      name = a.name,
      system_group = a.system_group,
      active = a.active
    }
  end

  local region_ids = {}
  for _, rid in ipairs(world.region_order) do
    local r = world.regions[rid]
    region_ids[#region_ids + 1] = { id = r.id, name = r.name }
  end

  return {
    regions = region_ids,
    agents = agent_ids,
    resources = { "money", "survival_goods", "production_goods" },
    goal_types = { "boost_industrial_output", "ensure_food_supply", "stabilize_finance", "raise_employment" },
    hard_constraint_types = { "max_tax_rate", "max_fiscal_spend", "min_food_budget", "forbid_action" },
    soft_priority_types = { "industrial_priority", "food_security_priority", "fiscal_discipline", "social_stability" },
    action_types = { "produce_invest", "resource_transfer", "budget_allocation", "contract_org", "admin_execution", "info_report", "loan", "loan_repayment", "plan_review" }
  }
end

-- 01 原文输入 -> 创建政令草案并附带已注册词典供 Jev 解释
function M.submit_decree(world, raw_text, issuer)
  if type(raw_text) ~= "string" or raw_text:match("^%s*$") then
    return {
      status = "unsupported",
      reason = "empty_decree_text"
    }
  end

  if issuer and issuer ~= "player_leader" then return {status="unsupported",reason="unauthorized_issuer"} end
  local store = world.decrees
  store.seq = store.seq + 1
  local decree_id = string.format("decree_%03d", store.seq)

  local draft = {
    id = decree_id,
    version = 0,
    raw_text = raw_text,
    issuer = issuer or "player_leader",
    status = "PENDING_CONFIRM",
    scope = { regions = {}, agents = {} },
    authorization = { issuer = issuer or "player_leader" },
    goals = {},
    hard_constraints = {},
    soft_priorities = {},
    effective_tick = world.tick,
    expiry_tick = nil,
    replaces_decree_id = nil
  }

  store.list[#store.list + 1] = draft
  store.by_id[decree_id] = draft

  return {
    status = "pending_interpretation",
    decree = draft,
    registered_dictionary = M.get_registered_dictionary(world)
  }
end

-- 04-06 玩家确认解释 -> 校验硬约束结构与范围 -> 正式发布并递增全局政令版本
local function prepare_draft(world, decree_id, interp)
  local store = world.decrees
  local decree = store.by_id[decree_id]
  if not decree then
    return { ok = false, reason = "unknown_decree:" .. tostring(decree_id) }
  end
  if decree.status ~= "PENDING_CONFIRM" and decree.status ~= "DRAFT" then
    return { ok = false, reason = "decree_not_confirmable:" .. tostring(decree.status) }
  end
  if type(interp) ~= "table" then
    return { ok = false, reason = "invalid_interpretation_payload" }
  end

  local valid, reason = V.interpretation(world, interp, M.get_registered_dictionary(world))
  if not valid then return {ok=false,reason=reason} end
  interp = V.copy(interp)
  local modes=0
  for _,key in ipairs({'replaces_decree_id','amends_decree_id','repeals_decree_id'}) do if interp[key]~=nil then modes=modes+1 end end
  if modes>1 then return {ok=false,reason='conflicting_revision_modes'} end
  local revision=interp.amends_decree_id or interp.repeals_decree_id
  if revision then
    local old=store.by_id[revision]
    if not old or old.status~='ACTIVE' or revision==decree_id then return {ok=false,reason='invalid_revision_target'} end
    if old.expiry_tick and world.tick>old.expiry_tick then return {ok=false,reason='revision_target_expired'} end
    if interp.amends_decree_id then
      for _,key in ipairs({'scope','goals','hard_constraints','soft_priorities','authorization','kind','expiry_tick'}) do
        if interp[key]==nil then interp[key]=V.copy(old[key]) end
      end
      interp.replaces_decree_id=revision
    end
  end
  valid, reason = V.interpretation(world, interp, M.get_registered_dictionary(world))
  if not valid then return {ok=false,reason=reason} end
  -- 先验证所有日期输入；失败时草案、旧令及全局版本均保持不变。
  local function valid_day(value)
    return type(value) == "number" and value >= 0 and value < math.huge
      and value == math.floor(value)
  end
  local effective_tick = interp.effective_tick
  if effective_tick == nil then effective_tick = world.tick end
  if not valid_day(effective_tick) then
    return { ok = false, reason = "invalid_effective_tick: expected a non-negative finite integer" }
  end
  local expiry_tick = interp.expiry_tick
  if expiry_tick ~= nil then
    if not valid_day(expiry_tick) then
      return { ok = false, reason = "invalid_expiry_tick: expected a non-negative finite integer" }
    end
    if expiry_tick < effective_tick then
      return { ok = false, reason = "expiry_tick_before_effective_tick" }
    end
  end
  if interp.duration_ticks ~= nil then
    if not valid_day(interp.duration_ticks) then
      return { ok = false, reason = "invalid_duration_ticks: expected a non-negative finite integer" }
    end
    -- 保留期限优先及到期日包含在有效期内的既有语义。
    expiry_tick = effective_tick + interp.duration_ticks
    if not valid_day(expiry_tick) or expiry_tick < effective_tick then
      return { ok = false, reason = "invalid_expiry_tick: duration overflow" }
    end
  end

  -- 替代令必须引用已确认的其他政令，且有效窗口尚未结束。
  if interp.replaces_decree_id ~= nil then
    if interp.replaces_decree_id == decree_id then
      return { ok = false, reason = "replacement_self_reference" }
    end
    local target = store.by_id[interp.replaces_decree_id]
    if not target then
      return { ok = false, reason = "unknown_replacement_target" }
    end
    if target.status ~= "ACTIVE" then
      return { ok = false, reason = "replacement_target_not_confirmed" }
    end
    if target.expiry_tick and world.tick > target.expiry_tick then
      return { ok = false, reason = "replacement_target_expired" }
    end
    if expiry_tick ~= nil and expiry_tick < world.tick then
      return { ok = false, reason = "replacement_window_ended" }
    end
  end

  -- 校验硬约束类型是否全部在白名单内
  local allowed_hc = {
    max_tax_rate = true,
    max_fiscal_spend = true,
    min_food_budget = true,
    forbid_action = true
  }
  for _, hc in ipairs(interp.hard_constraints or {}) do
    if not allowed_hc[hc.type] then
      return { ok = false, reason = "unsupported_hard_constraint:" .. tostring(hc.type) }
    end
  end

  if expiry_tick and expiry_tick < world.tick then return {ok=false,reason='decree_window_ended'} end
  if interp.authorization then
    for _,g in ipairs(interp.authorization.grants or {}) do
      if g.expires_tick and (g.expires_tick < effective_tick or (expiry_tick and g.expires_tick > expiry_tick)) then
        return {ok=false,reason='grant_outside_decree_window'}
      end
    end
  end
  return {ok=true,decree_id=decree_id,interpretation=interp,effective_tick=effective_tick,expiry_tick=expiry_tick}
end

-- Pure preflight for editable previews. It shares the exact confirmation checks
-- and does not change drafts, versions, notices, wakeups or replacement targets.
function M.validate_draft(world,decree_id,interpretation)
  local result=prepare_draft(world,decree_id,interpretation)
  if result.ok and result.interpretation.amends_decree_id then
    -- prepare_draft derives the replacement relation internally; keep this
    -- public normalized interpretation valid as a future confirmation input.
    result.interpretation.replaces_decree_id=nil
  end
  return result
end

function M.confirm_decree(world,decree_id,interpretation)
  local checked=prepare_draft(world,decree_id,interpretation)
  if not checked.ok then return checked end
  local store=world.decrees
  local decree=store.by_id[decree_id]
  local interp=checked.interpretation
  local effective_tick,expiry_tick=checked.effective_tick,checked.expiry_tick
  store.version = store.version + 1
  decree.version = store.version
  decree.status = "ACTIVE"
  decree.kind = interp.kind or 'decree'
  decree.authorization = interp.authorization or decree.authorization
  decree.amends_decree_id = interp.amends_decree_id
  decree.repeals_decree_id = interp.repeals_decree_id
  decree.scope = interp.scope or decree.scope
  decree.goals = interp.goals or {}
  decree.hard_constraints = interp.hard_constraints or {}
  decree.soft_priorities = interp.soft_priorities or {}
  decree.effective_tick = effective_tick
  decree.expiry_tick = expiry_tick
  local recipients = notify(world, decree, "decree_registered")
  decree.replaces_decree_id = interp.replaces_decree_id

  if decree.effective_tick <= world.tick then
    decree.pending_activation = false
    recipients=recipients_union(world,recipients,retire_target(world,decree))
  else
    -- 未来生效的替代令：在到达 effective_tick 之前不提前撤销旧令
    decree.pending_activation = true
  end

  -- 登记政令发布事件，供定向通知与唤醒中央办公厅/财经委/财政部等
  world.events[#world.events + 1] = {
    id = string.format("evt_%03d_%03d", world.tick, #world.events + 1),
    tick = world.tick,
    sender = decree.issuer, receivers = recipients, payload = { raw_text = decree.raw_text },
    type = "decree_activated",
    decree_id = decree.id,
    decree_version = decree.version,
    effective_tick = decree.effective_tick,
    summary = (decree.pending_activation and "政令已登记（待生效）：" or "政令正式生效：") .. decree.raw_text
  }

  return {
    ok = true,
    decree_id = decree.id,
    decree_version = decree.version,
    effective_tick = decree.effective_tick,
    expiry_tick = decree.expiry_tick
  }
end

-- 到达未来政令的 effective_tick 时：撤销被替代旧令、发出正式生效事件并唤醒相关主体
function M.activate_scheduled_decrees(world, tick_events)
  local activated = {}
  local store = world.decrees
  for _, decree in ipairs(store.list) do
    if decree.status == "ACTIVE" and decree.pending_activation and world.tick >= decree.effective_tick then
      decree.pending_activation = false
      local missed_window=decree.expiry_tick and world.tick>decree.expiry_tick
      if missed_window then decree.status='EXPIRED' end
      local old_recipients=not missed_window and retire_target(world,decree) or {}
      local recipients=notify(world,decree,missed_window and 'decree_expired' or 'decree_effective')
      local ev = {
        id = string.format("evt_%03d_%03d", world.tick, #world.events + #tick_events + 1),
        tick = world.tick,
        date = world.date,
        type = missed_window and 'decree_expired' or 'decree_effective',
        sender = decree.issuer,
        receivers = recipients_union(world,recipients,old_recipients),
        decree_id = decree.id,
        decree_version = decree.version,
        replaces_decree_id = decree.replaces_decree_id,
        summary = (missed_window and '预约政令已过有效期：' or '预约政令正式生效：') .. decree.raw_text
      }
      tick_events[#tick_events + 1] = ev
      if not missed_window then activated[#activated + 1] = decree.id end
    end
  end
  return activated
end

-- 检查并过期到期政令
function M.expire_decrees(world)
  local expired = {}
  for _, decree in ipairs(world.decrees.list) do
    if decree.status == "ACTIVE" and decree.expiry_tick and world.tick > decree.expiry_tick then
      decree.status = "EXPIRED"
      local recipients=notify(world, decree, "decree_expired")
      expired[#expired + 1] = decree.id
      world.events[#world.events + 1] = {
        id = string.format("evt_%03d_%03d", world.tick, #world.events + 1),
        tick = world.tick,
        type = "decree_expired",
        sender = decree.issuer,
        receivers = recipients,
        decree_id = decree.id,
        summary = "政令到期：" .. decree.raw_text
      }
    end
  end
  return expired
end

function M.get_active_decrees(world)
  local res = {}
  for _, decree in ipairs(world.decrees.list) do
    if decree.status == "ACTIVE" and world.tick >= decree.effective_tick
      and (not decree.expiry_tick or world.tick <= decree.expiry_tick) then
      res[#res + 1] = {
        id = decree.id,
        version = decree.version,
        raw_text = decree.raw_text,
        scope = decree.scope, authorization = decree.authorization, kind = decree.kind,
        goals = decree.goals,
        hard_constraints = decree.hard_constraints,
        soft_priorities = decree.soft_priorities,
        effective_tick = decree.effective_tick,
        expiry_tick = decree.expiry_tick
      }
    end
  end
  return res
end

return M
