-- agents/decision_tree.lua
-- 配置驱动的离散候选行为树生成器 + 局部依赖过期复核 + 跨时间步预算预留 + 一次还价与中央裁决

local Authority = require("governance.authority")
local Ledger = require("ledger.ledger")
local Contracts = require("ledger.contracts")

local Actions = require("agents.actions")
local Projects = require("world.projects")
local Credit = require("world.credit")
local Events = require("world.events")
local M = {}

local function copy(value)
  if type(value) ~= "table" then return value end
  local result = {}
  for key, item in pairs(value) do result[key] = copy(item) end
  return result
end

local function queue_ai(world, item)
  world.ledger.ai_queue[#world.ledger.ai_queue + 1] = copy(item)
  return {
    ok = true,
    queued = true,
    queue = "ai_queue",
    reason = "world_paused_queued_for_resume"
  }
end

local function display_amount(amount)
  if amount == math.floor(amount) then return string.format("%.0f", amount) end
  return string.format("%.2f", amount)
end

local function valid_amount(amount)
  if type(amount) ~= "number" or not (amount >= 0 and amount < math.huge) then
    return false
  end
  local cents = amount * 100
  return cents < math.huge and math.abs(cents - math.floor(cents + 0.5)) <= 1e-6
end

local function originating_decree(world, action)
  for index = #world.decrees.list, 1, -1 do
    local decree = world.decrees.list[index]
    if Authority.decree_applies(world, decree, action) then return decree end
  end
end

local function check_candidate(world, candidate, agent_id)
  local payload = copy(candidate.params)
  payload.actor_id = agent_id
  payload.target_id = payload.receiver
  payload.action_type = candidate.action_type
  if candidate.action_type=='budget_allocation' and not payload.world_event_module and (payload.fiscal_spend or 0)<=0 then return false,'no_available_budget' end
  local ok, reason = Actions.check(world, world.agents[agent_id], candidate)
  if not ok then return false, reason end
  if payload.material_purchase then
    if agent_id ~= "private_enterprise" or payload.receiver ~= "soe_enterprise" then
      return false, "invalid_material_purchase"
    end
    local facility = world.facilities[payload.facility_id]
    if not facility or facility.owner_id ~= agent_id then return false, "invalid_investment_facility" end
    local price = math.floor(1.2 * world.macro.price_index * 100 + 0.5) / 100
    if not valid_amount(price) or price <= 0 or payload.unit_price ~= price then return false, "stale_material_price" end
    if not valid_amount(payload.quantity) or payload.quantity <= 0 or payload.quantity > 9
      or payload.cost ~= math.floor(payload.quantity * price * 100 + 0.5) / 100 or payload.cost <= 0 then
      return false, "invalid_material_terms"
    end
    -- Both directions require actual authorization; buying is not authority to seize stock.
    local allowed, why = Authority.check_permission(world, payload.receiver, "resource_transfer", agent_id)
    if not allowed then return false, why end
    payload.from=agent_id; payload.to=payload.receiver; payload.resource="money"
    payload.amount=payload.cost; payload.fiscal_spend=payload.cost; payload.region=facility.region_id
    allowed, why = Authority.check_hard_constraints(world, {
      actor_id=payload.receiver, target_id=agent_id, receiver=agent_id, action_type="resource_transfer",
      from=payload.receiver,to=agent_id,resource="production_goods",amount=payload.quantity,region="industrial"})
    if not allowed then return false, why end
    if Ledger.get_available_balance(world, payload.receiver, "production_goods") + 1e-6 < payload.quantity then
      return false, "insufficient_material_stock"
    end
    if Ledger.get_available_balance(world, agent_id, "money") + 1e-6 < payload.cost then
      return false, "insufficient_purchase_funds"
    end
  end
  if candidate.action_type == "produce_invest" and payload.mode == "expand" then
    local investment = payload.invest_money
    if not valid_amount(investment) or investment <= 0 then return false, "invalid_expansion_amount" end
    local materials = Projects.materials_for(investment)
    if Ledger.get_available_balance(world, agent_id, "production_goods") + 1e-6 < materials then
      return false, "insufficient_materials_for_expansion"
    end
  end
  return Authority.check_hard_constraints(world, payload)
end

local function build_budget_candidates(world, agent)
  local tree = agent.action_tree
  local funding_acc = tree.funding_account or "national_treasury"
  local avail = Ledger.get_available_balance(world, funding_acc, "money")
  local pending = Contracts.get_pending_proposals(world, agent.id, "budget_request")

  if #pending == 0 then
    return {
      {
        candidate_id = "cand_hold_fiscal",
        action_type = "info_report",
        label = "维持当前财政结余并上报",
        params = { funding_account = funding_acc, available_money = avail },
        hard_check_ok = true
      }
    }, {}
  end

  local total_req = 0
  local prop_ids = {}
  for _, p in ipairs(pending) do
    local req_amt = p.payload.counter_amount or p.payload.amount or 0
    total_req = total_req + req_amt
    prop_ids[#prop_ids + 1] = p.id
  end

  local candidates = {}

  local function allocation()
    return { funding_account = funding_acc, proposal_ids = prop_ids, allocations = {}, proposal_allocations = {}, fiscal_spend = 0 }
  end
  local function assign(plan, proposal, grant)
    plan.proposal_allocations[proposal.id] = (plan.proposal_allocations[proposal.id] or 0) + grant
    plan.allocations[proposal.sender] = (plan.allocations[proposal.sender] or 0) + grant
    plan.fiscal_spend = plan.fiscal_spend + grant
  end
  local full = allocation()
  for _, proposal in ipairs(pending) do assign(full, proposal, proposal.payload.counter_amount or proposal.payload.amount) end
  if total_req <= avail then
    candidates[#candidates + 1] = {
      candidate_id = "cand_approve_full",
      action_type = "budget_allocation",
      label = "全额核定并预留全部预算申请",
      params = full
    }
  else
    -- 方案 A：优先工业（60/40 预留分配）
    local alloc_prio = allocation()
    local rem = avail
    local food_floor = 0
    full.actor_id = agent.id
    for _, decree in ipairs(world.decrees.list) do
      if Authority.decree_applies(world, decree, full) then
        for _, constraint in ipairs(decree.hard_constraints) do
          if constraint.type == "min_food_budget" then food_floor = math.max(food_floor, constraint.limit) end
        end
      end
    end
    for _, proposal in ipairs(pending) do
      if food_floor > 0 and proposal.sender == "ministry_agriculture" then
        local amount = math.min(food_floor, rem, proposal.payload.counter_amount or proposal.payload.amount)
        assign(alloc_prio, proposal, amount)
        rem, food_floor = rem - amount, food_floor - amount
      end
    end
    for _, p in ipairs(pending) do
      if p.sender == "ministry_industry" then
        local grant = math.min(p.payload.counter_amount or p.payload.amount, rem)
        assign(alloc_prio, p, grant)
        rem = rem - grant
      end
    end
    for _, p in ipairs(pending) do
      if p.sender ~= "ministry_industry" then
        local prior = alloc_prio.proposal_allocations[p.id] or 0
        local grant = math.min((p.payload.counter_amount or p.payload.amount) - prior, rem)
        assign(alloc_prio, p, grant)
        rem = rem - grant
      end
    end
    candidates[#candidates + 1] = {
      candidate_id = "cand_alloc_60_40",
      action_type = "budget_allocation",
      label = "优先保障工业项目（60/40 预留分配，按日分期核销）",
      params = alloc_prio
    }

    -- 方案 B：均衡分配（50/50）
    local alloc_even = allocation()
    local share = math.floor(avail / #pending)
    for _, p in ipairs(pending) do
      local grant = math.min(p.payload.counter_amount or p.payload.amount, share)
      assign(alloc_even, p, grant)
    end
    candidates[#candidates + 1] = {
      candidate_id = "cand_alloc_50_50",
      action_type = "budget_allocation",
      label = "工农均衡折中分配（50/50 预留分配）",
      params = alloc_even
    }

    -- 税率变化不会在本回合产生可预留资金，不提供超出余额的全额方案。
  end

  -- Construct a feasible partial allocation even when cash covers the requests.
  -- Upper bounds are intersected before ranking; food minima are seeded first.
  local constrained = allocation()
  local function upper_bounds_ok(plan)
    local payload=copy(plan); payload.actor_id=agent.id; payload.action_type='budget_allocation'
    for _,d in ipairs(world.decrees.list) do
      if Authority.decree_applies(world,d,payload) then
        for _,h in ipairs(d.hard_constraints or {}) do
          if h.type=='max_fiscal_spend' and Authority.scoped_fiscal_spend(world,d.scope,payload)>h.limit+1e-6 then return false end
        end
      end
    end
    return true
  end
  local function add_feasible(p,requested)
    local prior=constrained.proposal_allocations[p.id] or 0
    local cap=math.max(0,math.min(requested,(p.payload.counter_amount or p.payload.amount)-prior,avail-constrained.fiscal_spend))
    local lo,hi=0,math.floor(cap*100+1e-6)
    while lo<hi do
      local mid=math.floor((lo+hi+1)/2); local test=copy(constrained); assign(test,p,mid/100)
      if upper_bounds_ok(test) then lo=mid else hi=mid-1 end
    end
    assign(constrained,p,lo/100); return lo/100
  end
  local food_floor=0; local all=copy(full); all.actor_id=agent.id; all.action_type='budget_allocation'
  for _,d in ipairs(world.decrees.list) do
    if Authority.decree_applies(world,d,all) then for _,h in ipairs(d.hard_constraints or {}) do
      if h.type=='min_food_budget' then food_floor=math.max(food_floor,h.limit) end
    end end
  end
  for _,p in ipairs(pending) do if p.sender=='ministry_agriculture' and food_floor>0 then
    food_floor=food_floor-add_feasible(p,food_floor)
  end end
  for _,p in ipairs(pending) do if p.sender=='ministry_industry' then add_feasible(p,p.payload.counter_amount or p.payload.amount) end end
  for _,p in ipairs(pending) do if p.sender~='ministry_industry' then add_feasible(p,p.payload.counter_amount or p.payload.amount) end end
  local duplicate=false
  for _,c in ipairs(candidates) do
    local same=true
    for _,p in ipairs(pending) do
      if math.abs(((c.params.proposal_allocations or {})[p.id] or 0)-(constrained.proposal_allocations[p.id] or 0))>1e-6 then same=false end
    end
    if same then duplicate=true end
  end
  if constrained.fiscal_spend>0 and not duplicate then
    candidates[#candidates+1]={candidate_id='cand_alloc_constrained',action_type='budget_allocation',
      label='按当前财政上限和保供底线核定可行预算',params=constrained}
  end
  local feasible=false
  for _,c in ipairs(candidates) do if check_candidate(world,c,agent.id) then feasible=true end end
  if not feasible then
    candidates[#candidates+1]={candidate_id='cand_defer_budget',action_type='info_report',
      label='暂缓审批并报告当前预算约束',params={role_report=true,budget_deferred=true}}
  end
  return candidates, prop_ids
end

local function build_ministry_requester_candidates(world, agent)
  local tree = agent.action_tree
  if Projects.open(world,agent.id,tree.target_facility) then
    return {{candidate_id='cand_wait_project_'..agent.id,action_type='info_report',
      label='已有待批或未完工项目，汇报进展并等待',params={role_report=true,waiting_existing_project=true}}}
  end
  local amt = tree.default_request_amount or 50
  return {
    {
      candidate_id = "cand_req_full_" .. agent.id,
      action_type = "contract_org",
      label = string.format("向财政部申请专项预算 %.0f（用于%s）", amt, tree.target_sector or "专项"),
      params = { receiver = "ministry_finance", amount = amt, sector = tree.target_sector, target_facility = tree.target_facility },
      hard_check_ok = true
    },
    {
      candidate_id = "cand_req_modest_" .. agent.id,
      action_type = "contract_org",
      label = string.format("向财政部申请保守预算 %.0f", math.floor(amt * 0.7)),
      params = { receiver = "ministry_finance", amount = math.floor(amt * 0.7), sector = tree.target_sector, target_facility = tree.target_facility },
      hard_check_ok = true
    }
  }
end

local function build_generic_candidates(world, agent)
  local arch = agent.action_tree.archetype
  if agent.id == "class_capitalists" then
    local list = {Actions.report_candidate(world, agent)}
    local amount = math.min(10, Ledger.get_available_balance(world, agent.id, "money"))
    if amount > 0 then table.insert(list, 1, {candidate_id="cand_subscribe_private", action_type="resource_transfer",
      label="Subscribe private enterprise capital", params={receiver="private_enterprise", subscription=amount}}) end
    return list
  end
  if arch == "enterprise_operator" then
    local avail = Ledger.get_available_balance(world, agent.id, "money")
    local list = {}
    local facility = world.facilities[agent.action_tree.facility_id]
    if not facility or facility.owner_id ~= agent.id then
      for _, id in ipairs(world.facility_order) do
        if world.facilities[id].owner_id == agent.id then facility = world.facilities[id]; break end
      end
    end
    if not facility or facility.owner_id ~= agent.id then return {Actions.report_candidate(world, agent)} end
    local facility_id = facility.id
    if agent.id == "private_enterprise" then
      local need = math.ceil(math.min(20, avail) * 0.45 * 100 - 1e-8) / 100
      local missing = math.ceil((need - Ledger.get_available_balance(world, agent.id, "production_goods")) * 100 - 1e-8) / 100
      local price = math.floor(1.2 * world.macro.price_index * 100 + 0.5) / 100
      if missing > 0 then
        list[#list + 1] = {candidate_id="cand_buy_private_materials", action_type="resource_transfer",
          label="按原料市场价格采购扩产缺料", params={material_purchase=true,
            receiver="soe_enterprise", facility_id=facility_id, quantity=missing,
            unit_price=price, cost=math.floor(missing * price * 100 + 0.5) / 100}}
      end
    end
    local material_balance=Ledger.get_available_balance(world,agent.id,'production_goods')
    local feasible=math.floor(math.min(20,avail,material_balance/0.45)*100+1e-6)/100
    if feasible >= 0.01 then
      list[#list + 1] = {
        candidate_id = "cand_expand_output_" .. agent.id,
        action_type = "produce_invest",
        label = "按当前资金与原料全力扩产",
        params = { facility_id = facility_id, invest_money = feasible, materials_required = Projects.materials_for(feasible), mode = "expand" },
        hard_check_ok = true
      }
    end
    list[#list + 1] = {
      candidate_id = "cand_maintain_" .. agent.id,
      action_type = "produce_invest",
      label = "维持基准运转率",
      params = { facility_id = facility_id, invest_money = 0, mode = "maintain" },
      hard_check_ok = true
    }
    return list
  elseif arch == "social_class_responder" then
    return {
      {
        candidate_id = "cand_labor_normal_" .. agent.id,
        action_type = "produce_invest",
        label = "保持正常劳动供给",
        params = { labor_effort = 1.0, home_region = agent.action_tree.home_region },
        hard_check_ok = true
      },
      {
        candidate_id = "cand_labor_petition_" .. agent.id,
        action_type = "info_report",
        label = "提交保障诉求报告并降低加班投入",
        params = { labor_effort = 0.85, home_region = agent.action_tree.home_region },
        hard_check_ok = true
      }
    }
  else
    return {
      {
        candidate_id = "cand_report_status_" .. agent.id,
        action_type = "info_report",
        label = Actions.duties[agent.id][1],
        params = { role_report = agent.action_tree.archetype ~= "local_governor",
          receiver = agent.action_tree.archetype == "local_governor" and "ministry_finance" or nil },
        evidence = Actions.report(world, agent),
        hard_check_ok = true
      }
    }
  end
end

-- 生成候选包 + 局部依赖 version_guard（绝不绑定全局 tick，红线 4）
function M.generate_candidates(world, agent_id, build_agent_view_fn)
  local agent = world.agents[agent_id]
  if not agent then
    return { ok = false, reason = "unknown_agent:" .. tostring(agent_id) }
  end

  local arch = agent.action_tree.archetype
  local candidates = {}
  local watched_proposals = {}
  local watched_account = agent.id

  if arch == "budget_allocator" then
    watched_account = agent.action_tree.funding_account or "national_treasury"
    candidates, watched_proposals = build_budget_candidates(world, agent)
  elseif arch == "ministry_requester" then
    candidates = build_ministry_requester_candidates(world, agent)
  else
    candidates = build_generic_candidates(world, agent)
  end

  require("world.events").append_candidates(world, agent_id, candidates)
  require("world.event_runtime").candidates(world,agent_id,candidates)
  local plan_candidates=Projects.candidates(world,agent_id)
  local review_required=false
  for _,c in ipairs(plan_candidates) do if c.params.decision=='continue' or c.params.decision=='stop' then review_required=true end end
  if review_required then candidates=plan_candidates
  else for _,c in ipairs(plan_candidates) do candidates[#candidates+1]=c end end
  local credit_candidates=Credit.decision_candidates(world,agent_id)
  if #credit_candidates>0 then
    for _,c in ipairs(candidates) do credit_candidates[#credit_candidates+1]=c end
    candidates=credit_candidates
  end
  world.candidate_batch_seq = (world.candidate_batch_seq or 0) + 1
  local batch_id = world.candidate_batch_seq
  local batch = { candidates = {}, rejected = {} }
  local legal = {}
  for _, candidate in ipairs(candidates) do
    Actions.describe(agent, candidate)
    local ok, reason = check_candidate(world, candidate, agent_id)
    if ok then
      legal[#legal + 1] = candidate
      batch.candidates[candidate.candidate_id] = copy(candidate)
    else
      batch.rejected[candidate.candidate_id] = reason
    end
  end
  local statuses = {}
  for _, pid in ipairs(watched_proposals) do statuses[pid] = world.contracts.prop_by_id[pid].status end
  local version_guard = {
    candidate_batch_id = batch_id,
    proposal_statuses = statuses,
    decree_version = world.decrees.version,
    watched_account = watched_account,
    min_available_money = 0, -- Each selected action rechecks its actual cash/material needs.
    pending_proposal_ids = watched_proposals
  }

  -- Watch pertinent decree identities; new constraints are always rechecked at execution.
  version_guard.relevant_decrees = {}
  version_guard.action_scopes = {}
  for _, c in ipairs(legal) do
    local payload = copy(c.params)
    payload.actor_id, payload.target_id = agent_id, payload.receiver
    version_guard.action_scopes[#version_guard.action_scopes + 1] = payload
  end
  for _, decree in ipairs(world.decrees.list) do
    for _, c in ipairs(legal) do
      local payload = copy(c.params)
      payload.actor_id, payload.target_id = agent_id, payload.receiver
      if Authority.decree_applies(world, decree, payload) then
        version_guard.relevant_decrees[decree.id] = decree.version
      end
    end
  end
  batch.guard = copy(version_guard)
  local context = agent.jev_context
  context.batches = context.batches or {}
  context.batches[batch_id] = batch
  context.batch_order = context.batch_order or {}
  context.batch_order[#context.batch_order + 1] = batch_id
  if #context.batch_order > 8 then context.batches[table.remove(context.batch_order, 1)] = nil end

  return {
    ok = true,
    agent_id = agent_id,
    activation = { pathway = "generate_candidates(agent_id)", mode = "on_demand", wake_hook = "agents.actions.wake" },
    view = build_agent_view_fn(world, agent_id),
    candidates = legal,
    rejected_candidates = copy(batch.rejected),
    version_guard = version_guard
  }
end

-- 局部依赖过期复核（红线 4：全局 tick 前进但局部依赖未变时依然合法放行）
function M.validate_version_guard(world, guard)
  if not guard then return true, "no_guard" end

  if guard.relevant_decrees then
    for _, d in ipairs(world.decrees.list) do
      for _, payload in ipairs(guard.action_scopes or {}) do
        if Authority.decree_applies(world, d, payload) and guard.relevant_decrees[d.id] ~= d.version then
          return false, "stale_decree_version:" .. d.id
        end
      end
    end
    for id, version in pairs(guard.relevant_decrees) do
      local d = world.decrees.by_id[id]
      if not d or d.version ~= version or d.status ~= "ACTIVE" then return false, "stale_decree_version:" .. id end
    end
  elseif guard.decree_version ~= nil and guard.decree_version ~= world.decrees.version then
    return false, string.format("stale_decree_version:expected=%d,actual=%d", guard.decree_version, world.decrees.version)
  end

  if guard.watched_account and guard.min_available_money then
    local cur_avail = Ledger.get_available_balance(world, guard.watched_account, "money")
    if cur_avail + 1e-6 < guard.min_available_money then
      return false, string.format("stale_balance:%s(expected>=%.2f,actual=%.2f)", guard.watched_account, guard.min_available_money, cur_avail)
    end
  end

  for _, pid in ipairs(guard.pending_proposal_ids or {}) do
    local p = world.contracts.prop_by_id[pid]
    if p and world.tick > p.expiry_tick then return false, "expired_proposal:" .. pid end
    if not p or (guard.proposal_statuses and p.status ~= guard.proposal_statuses[pid]) or (p.status ~= "PENDING" and p.status ~= "COUNTERED") then
      return false, "stale_proposal_status:" .. tostring(pid)
    end
  end

  return true, "ok"
end

-- 执行候选方案：权限检查 -> 局部过期复核 -> 硬约束检查 -> 跨时间步预留锁定 -> 原子提交
local function attach_plan(world, proposal, amount, reservation_id, approval)
  local owner = world.agents[proposal.sender]
  local decree = world.decrees.by_id[proposal.decree_id]
  local facility = world.facilities[proposal.payload.target_facility]
  local days = math.min(30, math.floor(amount * 100 + 0.5))
  local plan = {
    plan_id = "plan_" .. proposal.id, proposal_id = proposal.id,
    parent_event_id = approval.id, approval_ledger_id = approval.id, reservation_id = reservation_id,
    decree_id = proposal.decree_id or false, decree_version = decree and decree.version or 0,
    sector = proposal.payload.sector, target_facility = facility.id,
    budget_total = amount, budget_remaining = amount, total_ticks = days, remaining_ticks = days,
    progress_pct = 0, status = "ACTIVE"
  }
  owner.active_plans[#owner.active_plans + 1] = plan
  Events.emit(world,{type='plan_created',sender='ministry_finance',receivers={owner.id,facility.owner_id},
    plan_id=plan.plan_id,proposal_id=proposal.id,summary='专项预算已锁定，项目等待开工'})
  return plan
end

function M.execute_candidate(world, request_id, agent_id, candidate_id, version_guard)
  if world.paused then
    return queue_ai(world, {
      type = "apply", request_id = request_id, agent_id = agent_id,
      candidate_id = candidate_id, version_guard = version_guard
    })
  end

  local agent = world.agents[agent_id]
  if not agent then
    return { ok = false, reason = "unknown_agent:" .. tostring(agent_id) }
  end

  local batches = agent.jev_context.batches or {}
  local batch = version_guard and batches[version_guard.candidate_batch_id]
  if not batch then return { ok = false, reason = "unknown_candidate_batch" } end
  if batch.rejected[candidate_id] then return { ok = false, reason = batch.rejected[candidate_id] } end
  local cand = batch.candidates[candidate_id]
  if not cand then
    return { ok = false, reason = "unknown_or_expired_candidate:" .. tostring(candidate_id) }
  end

  local ok_hc, hc_reason = check_candidate(world, cand, agent_id)
  if not ok_hc then
    Ledger.record_execution_result(world, agent_id, {
      request_id = request_id,
      status = "REJECTED",
      reason = hc_reason,
      summary = "违反政令硬约束：" .. hc_reason
    })
    return { ok = false, reason = hc_reason }
  end

  local ok_guard, guard_reason = M.validate_version_guard(world, batch.guard)
  if not ok_guard then
    Ledger.record_execution_result(world, agent_id, {
      request_id = request_id,
      status = "REJECTED",
      reason = guard_reason,
      summary = "局部依赖过期，需重新规划：" .. guard_reason
    })
    return { ok = false, reason = guard_reason }
  end

  if cand.action_type=='plan_review' then return Projects.execute(world,request_id,agent_id,cand.params) end
  if cand.params.credit_operation then return Credit.execute_candidate(world,request_id,agent_id,cand) end
  if cand.params.world_event_module then
    return require("world.events").act(world,request_id,agent_id,cand)
  end
  if cand.params.event_response == "deliver_now" then
    return require("world.events").respond(world, request_id, agent_id, cand.params.event_id)
  end

  if cand.params.role_report or cand.params.subscription then
    return Actions.execute(world, request_id, agent, cand)
  end

  if cand.params.material_purchase then
    local p = cand.params
    local _, buyer_ref = Authority.check_permission(world, agent_id, "resource_transfer", p.receiver)
    local _, seller_ref = Authority.check_permission(world, p.receiver, "resource_transfer", agent_id)
    local result = Ledger.commit_atomic(world, {request_id=request_id, actor=agent_id, target=p.receiver,
      type="resource_transfer", plan_id=candidate_id, method="voluntary_trade",
      authority_ref=buyer_ref .. "," .. seller_ref, conditions=copy(p), time_cost=1,
      transfers={{from=p.receiver, to=agent_id, resource="production_goods", amount=p.quantity},
        {from=agent_id, to=p.receiver, resource="money", amount=p.cost}}, summary=cand.label})
    if result.ok and not result.idempotent_hit then
      local revenue = world.monthly_acc.revenue_by_account
      revenue[p.receiver] = math.floor(((revenue[p.receiver] or 0) + p.cost) * 100 + 0.5) / 100
    end
    return result
  end

  -- A. 预算分配：创建跨时间步 LOCKED 预留单（可用余额立刻锁减，账面余额随 30 天项目进度分期核销）
  if cand.action_type == "budget_allocation" then
    local funding_acc = cand.params.funding_account or "national_treasury"
    local allocs = cand.params.allocations or {}
    local targets = {}
    for k, _ in pairs(allocs) do targets[#targets + 1] = k end
    table.sort(targets)

    local total = 0
    for _, pid in ipairs(cand.params.proposal_ids) do
      local p = world.contracts.prop_by_id[pid]
      local grant = cand.params.proposal_allocations[pid] or 0
      if not p or not world.facilities[p.payload.target_facility] or not world.agents[p.sender] then
        return {ok=false, reason="invalid_project_recipient_or_facility"}
      end
      local allowed, why = Authority.check_permission(world, agent_id, "budget_allocation", p.sender)
      if not allowed then return {ok=false, reason=why} end
      if grant < 0 or grant > (p.payload.counter_amount or p.payload.amount) then return {ok=false, reason="invalid_grant"} end
      total = total + grant
    end
    if total > Ledger.get_available_balance(world, funding_acc, "money") + 1e-6 then return {ok=false, reason="insufficient_budget"} end
    local created_res_by_proposal = {}
    local created_res_ids = {}
    local auth_refs = {}

    for _, pid in ipairs(cand.params.proposal_ids) do
      local target_id = world.contracts.prop_by_id[pid].sender
      local amt = cand.params.proposal_allocations[pid]
      if amt > 0 then
        local ok_perm, ref_or_err = Authority.check_permission(world, agent_id, "budget_allocation", target_id)
        if not ok_perm then
          for _, rid in ipairs(created_res_ids) do Ledger.release_reservation(world, rid) end
          return { ok = false, reason = ref_or_err }
        end
        local res, res_err = Ledger.create_reservation(world, {
          account_id = funding_acc,
          resource = "money",
          amount = amt,
          purpose = "multi_day_project_budget:" .. pid,
          owner_id = agent_id,
          target_id = target_id,
          request_id = request_id
        })
        if not res then
          for _, rid in ipairs(created_res_ids) do Ledger.release_reservation(world, rid) end
          return { ok = false, reason = res_err }
        end
        created_res_ids[#created_res_ids + 1] = res.id
        created_res_by_proposal[pid] = res.id
        auth_refs[#auth_refs + 1] = ref_or_err
      end
    end

    local latest_decree = originating_decree(world, { actor_id = agent_id, target_id = cand.params.receiver, allocations = cand.params.allocations })
    local commit_res = Ledger.commit_atomic(world, {
      request_id = request_id,
      parent_event_id = latest_decree and latest_decree.id or nil,
      actor = agent_id,
      target = "multi_ministry",
      type = "budget_allocation",
      decree_id = latest_decree and latest_decree.id or nil,
      decree_version = latest_decree and latest_decree.version or 0,
      plan_id = candidate_id,
      transfers = {}, -- 资金处于 LOCKED 跨天预留中，将在 30 天建设期内分期核销划款
      time_cost = 1,
      method = "authorized_admin",
      visibility = "ministry",
      scope = targets,
      authority_ref = table.concat(auth_refs, ","),
      summary = cand.label .. "（已锁定国库预留单 " .. table.concat(created_res_ids, ",") .. "）"
    })

    if not commit_res.ok then
      for _, rid in ipairs(created_res_ids) do Ledger.release_reservation(world, rid) end
      return commit_res
    end

    for _, pid in ipairs(cand.params.proposal_ids or {}) do
      local p = world.contracts.prop_by_id[pid]
      if p then
        local granted = cand.params.proposal_allocations[pid]
        Contracts.mark_proposal(world, pid, granted > 0 and "APPROVED" or "REJECTED", granted)
        local rec_agent = world.agents[p.sender]
        if rec_agent and granted > 0 then
          attach_plan(world, p, granted, created_res_by_proposal[pid], commit_res.ledger_entry)
          Ledger.record_link(world, {
            from = agent_id,
            to = p.sender,
            link_type = "funding",
            label = string.format("核定预留 %.0f", granted),
            ledger_id = commit_res.ledger_entry.id
          })
        end
      end
    end

    world.events[#world.events + 1] = {
      id = string.format("evt_%04d_%03d", world.tick, #world.events + 1),
      tick = world.tick,
      date = world.date,
      type = "budget_reserved",
      actor = agent_id,
      ledger_id = commit_res.ledger_entry.id,
      reservation_ids = created_res_ids,
      summary = "财政预算预留已锁定：" .. cand.label
    }

    commit_res.reservation_ids = created_res_ids
    return commit_res

  -- B. 提交预算提案
  elseif cand.action_type == "contract_org" then
    if Projects.open(world,agent_id,cand.params.target_facility) then return {ok=false,reason='project_already_pending_or_active'} end
    local ok_perm, ref_or_err = Authority.check_permission(world, agent_id, "contract_org", cand.params.receiver)
    if not ok_perm then return { ok = false, reason = ref_or_err } end

    local latest_decree = originating_decree(world, { actor_id = agent_id, target_id = cand.params.receiver, allocations = cand.params.allocations })
    local prop = Contracts.submit_proposal(world, {
      sender = agent_id,
      receiver = cand.params.receiver,
      type = "budget_request",
      expiry_tick = world.tick + 3,
      decree_id = latest_decree and latest_decree.id or nil,
      payload = {
        amount = cand.params.amount,
        sector = cand.params.sector,
        target_facility = cand.params.target_facility
      }
    })
    local res = Ledger.commit_atomic(world, {
      request_id = request_id,
      parent_event_id = latest_decree and latest_decree.id or nil,
      actor = agent_id,
      target = cand.params.receiver,
      type = "contract_org",
      plan_id = candidate_id,
      time_cost = 1,
      method = "authorized_admin",
      visibility = "ministry",
      scope = { agent_id, cand.params.receiver },
      authority_ref = ref_or_err,
      summary = string.format("%s 提交预算申请 %.0f（提案 %s）", agent.name, cand.params.amount, prop.id)
    })
    if res.ok then
      res.proposal_id = prop.id
      Ledger.record_link(world, {
        from = agent_id,
        to = cand.params.receiver,
        link_type = "proposal",
        label = string.format("申请 %.0f", cand.params.amount),
        ledger_id = res.ledger_entry.id
      })
    end
    return res

  -- C. 通用动作（报告/生产/劳动响应等）
  else
    local ok_perm, ref_or_err = Authority.check_permission(world, agent_id, cand.action_type, cand.params.receiver or agent_id)
    if not ok_perm then return { ok = false, reason = ref_or_err } end

    local facility, investment
    if cand.action_type == "produce_invest" and cand.params.mode == "expand" then
      local want_invest = cand.params.invest_money or 0
      local cur_avail = Ledger.get_available_balance(world, agent_id, "money")
      if want_invest <= 0 or cur_avail + 1e-6 < want_invest then
        Ledger.record_execution_result(world, agent_id, {
          request_id = request_id,
          status = "REJECTED",
          reason = "insufficient_funds_for_expansion",
          summary = "企业可用资金不足，无法执行扩产投资"
        })
        return { ok = false, reason = "insufficient_funds_for_expansion" }
      end
      facility = world.facilities[cand.params.facility_id]
      if not facility or facility.owner_id ~= agent_id then return { ok = false, reason = "invalid_investment_facility" } end
      investment = math.floor(want_invest * 100 + 1e-6) / 100
      if Ledger.get_available_balance(world,agent_id,'production_goods')+1e-6<Projects.materials_for(investment) then
        return {ok=false,reason='insufficient_materials_for_expansion'}
      end
    end
    local report, summary
    if agent.action_tree.archetype == "local_governor" and cand.action_type == "info_report" then
      local region = world.regions[agent.action_tree.home_region]
      local capacity, utilized = 0, 0
      for _, id in ipairs(world.facility_order) do
        local item = world.facilities[id]
        if item.region_id == region.id then
          capacity = capacity + item.capacity
          utilized = utilized + item.capacity * item.utilization
        end
      end
      local stock,free,held = require("world.world").project_region_inventory(world,region.id)
      report = { region_id=region.id,inventory=stock,inventory_available=free,inventory_reserved=held,food_shortage=region.food_shortage,
        utilization = capacity > 0 and utilized / capacity or 0 }
      summary = string.format("%s：生活物资 %.2f，生产物资 %.2f，产能利用率 %.2f%%，短缺 %.2f", agent.name,
        report.inventory.survival_goods, report.inventory.production_goods, report.utilization * 100, report.food_shortage)
    end
    -- Contractors receive payment; construction consumes actual owned materials.
    local contractor = agent_id == "private_enterprise" and "soe_enterprise" or "private_enterprise"
    local materials = investment and Projects.materials_for(investment)
    local res = Ledger.commit_atomic(world, {
      transfers = investment and {{from=agent_id, to=contractor, resource="money", amount=investment}},
      mints_burns = investment and {{account=agent_id, resource="production_goods", delta=-materials, reason="construction_material_consumption"}},
      conditions = report or investment and { facility_id = facility.id, capacity_gain = investment * 0.15, contractor = contractor, materials_consumed = materials },
      request_id = request_id,
      actor = agent_id,
      target = cand.params.receiver or agent_id,
      type = cand.action_type,
      plan_id = candidate_id,
      time_cost = 1,
      method = "authorized_admin",
      visibility = "public",
      authority_ref = ref_or_err,
      summary = summary or agent.name .. "：" .. cand.label
    })
    if res.ok and report then
      world.events[#world.events + 1] = { type = "local_report", tick = world.tick, date = world.date,
        actor = agent_id, ledger_id = res.ledger_entry.id, summary = summary, metrics = report }
    end
    if res.ok and cand.params.labor_effort then
      world.regions[cand.params.home_region].labor_effort = cand.params.labor_effort
    end
    if res.ok and not res.idempotent_hit and facility then facility.capacity = facility.capacity + investment * 0.15 end
    return res
  end
end

-- 跨主体提案还价（最多还价 1 次；第 2 次自动升级至中央裁决）
function M.counter_proposal(world, request_id, actor_id, proposal_id, new_amount)
  if world.paused then
    return queue_ai(world, {
      type = "counter", request_id = request_id, actor_id = actor_id,
      proposal_id = proposal_id, new_amount = new_amount
    })
  end
  local prop = world.contracts.prop_by_id[proposal_id]
  if not prop then return { ok = false, reason = "unknown_proposal:" .. tostring(proposal_id) } end
  if actor_id ~= prop.sender and actor_id ~= prop.receiver then
    return { ok = false, reason = "actor_not_party_to_proposal:" .. tostring(actor_id) }
  end
  if not valid_amount(new_amount) then
    return { ok = false, reason = "invalid_counter_amount" }
  end
  local ok_hc, hc_reason = Authority.check_hard_constraints(world, {
    action_type = "contract_org",
    actor_id = actor_id,
    target_id = (actor_id == prop.sender) and prop.receiver or prop.sender,
    receiver = prop.receiver,
    amount = new_amount
  })
  if not ok_hc then
    Ledger.record_execution_result(world, actor_id, {
      request_id = request_id,
      status = "REJECTED",
      reason = hc_reason,
      summary = "提案还价违反政令硬约束：" .. hc_reason
    })
    return { ok = false, reason = hc_reason }
  end

  local amount_text = display_amount(new_amount)
  local res_c = Contracts.apply_counter(world, proposal_id, actor_id, new_amount)
  if not res_c.ok then return res_c end

  local other = (actor_id == prop.sender) and prop.receiver or prop.sender
  local summary = res_c.escalated
    and string.format("提案 %s 超过一次还价上限，自动升级至中央裁决（当前争议额 %s）", proposal_id, amount_text)
    or string.format("%s 对提案 %s 提出还价 %s（状态：COUNTERED）", world.agents[actor_id].name, proposal_id, amount_text)

  local led = Ledger.commit_atomic(world, {
    request_id = request_id,
    parent_event_id = proposal_id,
    actor = actor_id,
    target = res_c.escalated and "central_finance_comm" or other,
    type = "contract_org",
    time_cost = 1,
    method = "authorized_admin",
    visibility = "ministry",
    scope = { prop.sender, prop.receiver, "central_finance_comm" },
    authority_ref = "negotiation_protocol",
    summary = summary
  })
  if led.ok then
    Ledger.record_link(world, {
      from = actor_id,
      to = res_c.escalated and "central_finance_comm" or other,
      link_type = res_c.escalated and "arbitration" or "counter",
      label = res_c.escalated and ("升级中央裁决 " .. amount_text) or ("还价 " .. amount_text),
      ledger_id = led.ledger_entry.id
    })
  end
  return {
    ok = true,
    proposal_id = proposal_id,
    status = res_c.status,
    escalated = res_c.escalated,
    ledger_entry = led.ledger_entry
  }
end

-- 中央裁决升级后的提案（仅具备中央裁决权限的主体可执行）
function M.arbitrate_proposal(world, request_id, arbiter_id, proposal_id, approved_amount)
  if world.paused then
    local item = {
      type = "arbitrate", request_id = request_id, arbiter_id = arbiter_id,
      proposal_id = proposal_id, approved_amount = approved_amount
    }
    if arbiter_id == "player_leader" then
      world.ledger.player_queue[#world.ledger.player_queue + 1] = copy(item)
      return {
        ok = true,
        queued = true,
        queue = "player_queue",
        reason = "world_paused_queued_for_resume"
      }
    end
    return queue_ai(world, item)
  end
  local ok_perm, ref_or_err = Authority.check_permission(world, arbiter_id, "central_arbitration", "ministry_finance")
  if not ok_perm then
    return { ok = false, reason = "arbiter_lacks_central_authority:" .. tostring(ref_or_err) }
  end

  Contracts.expire_proposals(world)
  local prop = world.contracts.prop_by_id[proposal_id]
  if not prop then return { ok = false, reason = "unknown_proposal:" .. tostring(proposal_id) } end
  if not ({ ESCALATED_CENTRAL = true, COUNTERED = true, PENDING = true })[prop.status] then
    return { ok = false, reason = "proposal_not_arbitratable:" .. prop.status }
  end
  if not valid_amount(approved_amount) then
    return { ok = false, reason = "invalid_approved_amount" }
  end
  local ok_hc, hc_reason = Authority.check_hard_constraints(world, {
    action_type = "admin_execution",
    actor_id = arbiter_id,
    target_id = prop.sender,
    target_facility = prop.payload and prop.payload.target_facility or nil,
    sector = prop.payload and prop.payload.sector or nil,
    allocations = approved_amount > 0 and { [prop.sender] = approved_amount } or nil,
    fiscal_spend = approved_amount
  })
  if not ok_hc then
    Ledger.record_execution_result(world, arbiter_id, {
      request_id = request_id,
      status = "REJECTED",
      reason = hc_reason,
      summary = "中央裁决违反政令硬约束：" .. hc_reason
    })
    return { ok = false, reason = hc_reason }
  end
  local arbiter = world.agents[arbiter_id]
  local arbiter_name = arbiter_id == "player_leader" and "最高玩家" or (arbiter and arbiter.name)
  if type(arbiter_name) ~= "string" then
    return { ok = false, reason = "invalid_arbiter_display_name:" .. tostring(arbiter_id) }
  end
  local amount_text = display_amount(approved_amount)
  local arbitration_summary = string.format("%s 裁决提案 %s：核定金额 %s（状态：RESOLVED）", arbiter_name, proposal_id, amount_text)
  local reservation, reason
  if approved_amount > 0 then
    if not prop.payload or not world.facilities[prop.payload.target_facility] or not world.agents[prop.sender] then
      return { ok = false, reason = "invalid_project_recipient_or_facility" }
    end
    reservation, reason = Ledger.create_reservation(world, {
      account_id = "national_treasury", resource = "money", amount = approved_amount,
      owner_id = arbiter_id, target_id = prop.sender, request_id = request_id,
      purpose = "multi_day_project_budget:" .. proposal_id
    })
    if not reservation then return { ok = false, reason = "national_treasury:" .. reason } end
  end
  local led = Ledger.commit_atomic(world, {
    request_id = request_id,
    parent_event_id = proposal_id,
    actor = arbiter_id,
    target = prop.sender,
    decree_id = prop.decree_id, decree_version = prop.decree_id and world.decrees.by_id[prop.decree_id].version or 0,
    proposal_id = proposal_id,
    reservation_id = reservation and reservation.id,
    type = "admin_execution",
    time_cost = 1,
    method = "authorized_admin",
    visibility = "ministry",
    scope = { arbiter_id, prop.sender, prop.receiver },
    authority_ref = ref_or_err,
    summary = arbitration_summary
  })
  if not led.ok then
    if reservation then Ledger.release_reservation(world, reservation.id) end
    return led
  end
  Contracts.apply_arbitration(world, proposal_id, arbiter_id, approved_amount)
  if reservation then attach_plan(world, prop, approved_amount, reservation.id, led.ledger_entry) end
  Ledger.record_link(world, {
      from = arbiter_id,
      to = prop.sender,
      link_type = "arbitration",
      label = "中央裁决 " .. amount_text,
      ledger_id = led.ledger_entry.id
    })
  return {
    ok = true,
    proposal_id = proposal_id,
    status = prop.status,
    reservation_id = reservation and reservation.id,
    approved_amount = approved_amount,
    ledger_entry = led.ledger_entry
  }
end

-- Bind each successful public decision to its stable intent, independent of batches,
-- prerequisites and tick. Keep the complete receipt for operations with extra fields.
-- Failed and queued attempts do not claim a key; resumed commands use this same gate.
local function bind_request(operation, execute, describe)
  return function(world, request_id, actor, ...)
    -- Reject before decisions create proposals, reservations or queued work.
    local reason = Ledger.external_request_error(world, request_id)
    if reason then return {ok=false, reason=reason} end
    local intent = describe(...)
    intent.operation, intent.actor = operation, actor
    local store = world.ledger
    store.decision_requests = store.decision_requests or {}
    if request_id and (store.decision_requests[request_id] or store.by_request_id[request_id]) then
      local saved = store.decision_requests[request_id]
      local same = saved ~= nil
      if same then
        for key, value in pairs(intent) do
          if saved.intent[key] ~= value then same = false end
        end
        for key, value in pairs(saved.intent) do
          if intent[key] ~= value then same = false end
        end
      end
      if not same then return {ok=false, reason="request_id_conflict"} end
      local result = copy(saved.result)
      result.idempotent_hit = true
      return result
    end
    local result = execute(world, request_id, actor, ...)
    if operation=='candidate' then
      result.request_id=request_id; result.agent_id=actor; result.candidate_id=intent.candidate_id
      if result.ok and not result.queued then result.applied=true end
      if result.ledger_entry then result.ledger_id=result.ledger_entry.id end
    end
    if request_id and result.ok and not result.queued then
      store.decision_requests[request_id] = {intent=copy(intent), result=copy(result)}
    end
    return result
  end
end

M.execute_candidate = bind_request("candidate", M.execute_candidate, function(candidate_id)
  return {candidate_id=candidate_id}
end)
M.counter_proposal = bind_request("counter", M.counter_proposal, function(proposal_id, amount)
  return {proposal_id=proposal_id, amount=amount}
end)
M.arbitrate_proposal = bind_request("arbitration", M.arbitrate_proposal, function(proposal_id, amount)
  return {proposal_id=proposal_id, amount=amount}
end)

return M
