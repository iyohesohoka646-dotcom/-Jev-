-- world/world.lua
-- 全局 WorldState（单一权威状态源，1 Tick = 1 游戏日，30天/月，360天/年）
-- 权限裁剪局部视野 build_agent_view(agent_id) + 面向前端 C 的 29 主体状态与消息连线快照

local Authority = require("governance.authority")
local Decree = require("governance.decree")
local Ledger = require("ledger.ledger")
local Contracts = require("ledger.contracts")
local Agent = require("agents.agent")

local M = {}

-- 固定时间步 -> 游戏日期（1 Tick = 1 游戏日，每月 30 天，每年 360 天，10 年 = 3600 Ticks）
local function format_date(tick)
  local year = 2026 + math.floor(tick / 360)
  local month = (math.floor(tick / 30) % 12) + 1
  local day = (tick % 30) + 1
  return string.format("%04d-%02d-%02d", year, month, day)
end

-- 创建确定性初始世界状态（财政可用余额 100，三区、三设施、29 注册主体）
function M.new_world(seed)
  local world = {
    seed = seed or 20261205,
    tick = 0,
    revision = 0,
    date = format_date(0),
    paused = false,
    pending_wakeups = {},
    tick_unit = "day",
    days_per_month = 30,
    days_per_year = 360,
    monthly_acc = {
      revenue_by_account = { soe_enterprise = 0, ministry_agriculture = 0, admin_commercial_pool = 0 },
      industrial_output = 0,
      agricultural_output = 0,
      commercial_output = 0,
      tax_collected = 0,
      wages_paid = 0
    },
    macro = {
      treasury_balance = 100,
      tax_rate = 0.15,
      gdp = 0,
      industrial_output = 0,
      agricultural_output = 0,
      price_index = 1.0,
      employment_rate = 0.92,
      food_shortage = 0,
      avg_satisfaction = 72
    },
    region_order = { "industrial", "agricultural", "admin_commercial" },
    regions = {
      industrial = {
        id = "industrial",
        name = "工业区",
        population = 400,
        transport_capacity = 120,
        satisfaction = 70,
        food_shortage = 0,
        inventory = { survival_goods = 65, production_goods = 70 }
      },
      agricultural = {
        id = "agricultural",
        name = "农业区",
        population = 350,
        transport_capacity = 90,
        satisfaction = 74,
        food_shortage = 0,
        inventory = { survival_goods = 80, production_goods = 35 }
      },
      admin_commercial = {
        id = "admin_commercial",
        name = "行政商业区",
        population = 250,
        transport_capacity = 150,
        satisfaction = 75,
        food_shortage = 0,
        inventory = { survival_goods = 55, production_goods = 30 }
      }
    },
    facility_order = { "fac_state_factory", "fac_agri_farm", "fac_commercial_hub" },
    facilities = {
      fac_state_factory = {
        id = "fac_state_factory",
        name = "国有重工联合厂",
        owner_id = "soe_enterprise",
        region_id = "industrial",
        capacity = 60,
        utilization = 1.0,
        input_production_goods = 2.0,
        output_resource = "production_goods",
        output_base = 3.8,
        money_output_base = 1.6
      },
      fac_agri_farm = {
        id = "fac_agri_farm",
        name = "国家粮食生产基地",
        owner_id = "ministry_agriculture",
        region_id = "agricultural",
        capacity = 55,
        utilization = 1.0,
        input_production_goods = 0.6,
        output_resource = "survival_goods",
        output_base = 3.2,
        money_output_base = 0.7
      },
      fac_commercial_hub = {
        id = "fac_commercial_hub",
        name = "行政商业流通枢纽",
        owner_id = "admin_commercial_pool",
        region_id = "admin_commercial",
        capacity = 40,
        utilization = 1.0,
        input_production_goods = 0.5,
        output_resource = "money",
        output_base = 1.5,
        money_output_base = 0
      }
    },
    account_order = { "national_treasury", "admin_commercial_pool" },
    accounts = {
      national_treasury = { money = 100, survival_goods = 20, production_goods = 20 },
      admin_commercial_pool = { money = 60, survival_goods = 55, production_goods = 30 }
    },
    accounting_totals = {
      initial = { money = 0, survival_goods = 0, production_goods = 0 },
      minted = { money = 0, survival_goods = 0, production_goods = 0 },
      burned = { money = 0, survival_goods = 0, production_goods = 0 }
    },
    agent_order = {},
    agents = {},
    authority = Authority.new_registry(),
    decrees = Decree.new_store(),
    ledger = Ledger.new_store(),
    contracts = Contracts.new_store(),
    events = {}
  }

  -- 注册 29 个主体、职务、组织与权限边
  Agent.register_all(world)

  -- 为核心实体初始化业务启动库存
  world.accounts["soe_enterprise"] = { money = 40, survival_goods = 0, production_goods = 50 }
  world.accounts["ministry_agriculture"] = { money = 20, survival_goods = 60, production_goods = 25 }
  world.accounts["class_workers"] = { money = 30, survival_goods = 65, production_goods = 0 }
  world.accounts["class_farmers"] = { money = 25, survival_goods = 80, production_goods = 0 }

  -- Inventories are account mirrors, not additional national resources.
  local household_accounts = { "class_workers", "class_farmers", "admin_commercial_pool" }
  for i, rid in ipairs(world.region_order) do
    local owner = world.facilities[world.facility_order[i]].owner_id
    world.regions[rid].inventory.survival_goods = world.accounts[household_accounts[i]].survival_goods
    world.regions[rid].inventory.production_goods = world.accounts[owner].production_goods
  end

  -- 记录初始会计总量基线
  require('world.credit').initialize(world)
  for _, acc_id in ipairs(world.account_order) do
    local acc = world.accounts[acc_id]
    world.accounting_totals.initial.money = world.accounting_totals.initial.money + acc.money
    world.accounting_totals.initial.survival_goods = world.accounting_totals.initial.survival_goods + acc.survival_goods
    world.accounting_totals.initial.production_goods = world.accounting_totals.initial.production_goods + acc.production_goods
  end

  require('world.events').initialize(world)
  return world
end

M.format_date = format_date

-- 计算单个主体的实时运行状态（供前端 C 区分执行中/正在决策/等待审批/待执行/空闲）
local function compute_agent_state(world, ag)
  -- Queue schemas are explicit; registration/activation alone is not work.
  for _, queue in ipairs({world.ledger.player_queue, world.ledger.ai_queue}) do
    for _, item in ipairs(queue) do
      local actor
      if item.type == "apply" then actor = item.agent_id
      elseif item.type == "counter" or item.type == "credit" then actor = item.actor_id
      elseif item.type == "arbitrate" then actor = item.arbiter_id or "player_leader"
      elseif item.type == "confirm_decree" or item.type == "submit_decree" then actor = "player_leader" end
      if actor == ag.id then return "PENDING_EXECUTION" end
    end
  end
  local awaiting_response = false
  for _, p in ipairs(world.contracts.proposals) do
    local pending = p.status == "PENDING" or p.status == "COUNTERED"
    if p.sender == ag.id and (pending or p.status == "ESCALATED_CENTRAL") then
      return "WAITING_APPROVAL"
    end
    if p.receiver == ag.id and pending then awaiting_response = true end
  end
  for _, p in pairs((world.credit or {}).proposals or {}) do
    if p.borrower == ag.id and p.status == "PENDING" then return "WAITING_APPROVAL" end
  end
  if awaiting_response then return "DECIDING" end
  for _, actor in pairs(world.decisions_in_flight or {}) do
    if actor == ag.id then return "DECIDING" end
  end
  if not world.paused then
    for _, plan in ipairs(ag.active_plans or {}) do
      if plan.status == "REVIEW_REQUIRED" then return "DECIDING" end
      if plan.status == "BLOCKED" or plan.status == "SUSPENDED" then return "BLOCKED" end
      if plan.status == "ACTIVE" then return "EXECUTING" end
    end
    -- Only a committed production receipt from this day demonstrates production.
    for i = #world.ledger.entries, 1, -1 do
      local entry = world.ledger.entries[i]
      if entry.tick < world.tick then break end
      if entry.actor == ag.id and entry.status == "COMMITTED" and entry.authority_ref == "facility_operation" then
        for _, change in ipairs(entry.mints_burns or {}) do
          if change.reason == "facility_output" and change.delta > 0 then return "EXECUTING" end
        end
      end
    end
  end
  return "IDLE"
end

-- 判定某条已提交账本记录是否对该主体可见（红线 2：仅 COMMITTED，绝不含 LOCKED）
local function is_entry_visible(entry, agent_id, profile)
  if entry.status ~= "COMMITTED" then return false end
  if entry.actor == agent_id or entry.target == agent_id then return true end
  if entry.visibility == "public" then return true end
  if profile.macro_clearance == "central" then return true end
  for _, scoped_id in ipairs(entry.scope or {}) do
    if scoped_id == agent_id then return true end
  end
  if entry.visibility == "ministry" and profile.macro_clearance == "ministry" then
    return true
  end
  return false
end

-- Pure regional projection: household food and facility-owner production only.
-- No account enumeration, private crop lots, or third-party holdings.
function M.project_region_inventory(world, region_id)
  local households = {"class_workers", "class_farmers", "admin_commercial_pool"}
  for i, rid in ipairs(world.region_order) do
    if rid == region_id then
      local owners = {survival_goods=households[i],
        production_goods=world.facilities[world.facility_order[i]].owner_id}
      local out, free, held = {}, {}, {}
      for resource, account in pairs(owners) do
        local physical = world.accounts[account][resource] or 0
        local available = Ledger.get_available_balance(world, account, resource)
        out[resource] = physical
        free[resource] = available
        held[resource] = math.floor((physical-available)*100+0.5)/100
      end
      return out,free,held
    end
  end
end

-- 严格权限视野过滤生成器（红线 2）
function M.build_agent_view(world, agent_id, history_limit)
  local Reports = require('world.reports')
  history_limit = Reports.limit(history_limit)
  local agent = world.agents[agent_id]
  if not agent then
    return { error = "unknown_agent:" .. tostring(agent_id) }
  end

  local profile = Authority.get_visibility_profile(world, agent_id)

  -- 1. visible_state（可用余额严格扣除 LOCKED 预留剩余额）
  local visible_accounts = {}
  for _, acc_id in ipairs(profile.accounts) do
    local acc = world.accounts[acc_id]
    if acc then
      visible_accounts[acc_id] = {
        available_money = Ledger.get_available_balance(world, acc_id, "money"),
        available_survival_goods = Ledger.get_available_balance(world, acc_id, "survival_goods"),
        available_production_goods = Ledger.get_available_balance(world, acc_id, "production_goods")
      }
    end
  end

  local visible_regions = {}
  for _, rid in ipairs(profile.regions) do
    local r = world.regions[rid]
    if r then
      local inventory,free,held=M.project_region_inventory(world,rid)
      visible_regions[rid] = {
        name = r.name,
        population = r.population,
        satisfaction = r.satisfaction,
        economy = Reports.copy(r.economy),
        food_shortage = r.food_shortage,
        inventory = inventory, inventory_available = free, inventory_reserved = held
      }
    end
  end

  local visible_macro = { tax_rate = world.macro.tax_rate, price_index = world.macro.price_index }
  if profile.macro_clearance == "central" or profile.macro_clearance == "ministry" then
    visible_macro.treasury_available = Ledger.get_available_balance(world, "national_treasury", "money")
    visible_macro.gdp = world.macro.gdp
    visible_macro.industrial_output = world.macro.industrial_output
    visible_macro.agricultural_output = world.macro.agricultural_output
    visible_macro.food_shortage = world.macro.food_shortage
    visible_macro.employment_rate = world.macro.employment_rate
  end

  -- 2. confirmed_deltas（仅已 COMMITTED 且对该主体可见的账本变更，绝不泄露 LOCKED 预留）
  local confirmed_deltas, total = Reports.recent(world, agent_id, history_limit)
  local execution_results = Reports.tail(world.ledger.execution_logs[agent_id] or {}, history_limit)
  local decrees = {}
  for _, d in ipairs(Decree.get_active_decrees(world)) do
    if Reports.decree_visible(world, world.decrees.by_id[d.id], agent_id) then
      d.scope = Reports.copy(world.decrees.by_id[d.id].scope)
      decrees[#decrees+1] = Reports.copy(d)
    end
  end
  local context = {}
  for _, key in ipairs({'identity','type','organization','offices','responsibilities','objectives','authority','jurisdiction','personality'}) do
    context[key] = Reports.copy(agent[key])
  end
  context.memory = Reports.tail(agent.memory or {}, history_limit)
  context.inbox = Reports.tail(agent.inbox or {}, history_limit)

  return {
    agent_id = agent.id,
    agent_name = agent.name,
    context = context,
    clearance = profile.macro_clearance,
    event_context = require("world.event_runtime").views(world,agent_id),
    tick = world.tick,
    date = world.date,
    visible_state = {
      accounts = visible_accounts,
      regions = visible_regions,
      macro = visible_macro,
      active_decrees = Reports.tail(decrees, history_limit),
      active_plans = Reports.tail(agent.active_plans or {}, history_limit),
      credit_positions = (agent_id=='commercial_bank' or agent_id=='private_enterprise') and require('world.credit').positions(world,agent_id) or nil
    },
    confirmed_deltas = confirmed_deltas,
    total_confirmed_deltas = total,
    execution_results = execution_results
  }
end

-- 生成全局快照（含 29 主体实时状态、消息连线、预留摘要与会计守恒校验）
function M.build_snapshot(world)
  local regions_out = {}
  for _, rid in ipairs(world.region_order) do
    local r = world.regions[rid]
    local inventory,free,held=M.project_region_inventory(world,rid)
    regions_out[#regions_out + 1] = {
      id = r.id,
      name = r.name,
      population = r.population,
      satisfaction = r.satisfaction,
      food_shortage = r.food_shortage,
      daily_food_requirement = r.daily_food_requirement,
      inventory = inventory, inventory_available = free, inventory_reserved = held
    }
  end

  local agents_status = {}
  for _, aid in ipairs(world.agent_order) do
    local ag = world.agents[aid]
    agents_status[#agents_status + 1] = {
      id = ag.id,
      name = ag.name,
      system_group = ag.system_group,
      active = ag.active,
      state = compute_agent_state(world, ag)
    }
  end

  local locked_count = 0
  local locked_money = 0
  for _, res in ipairs(world.ledger.reservations) do
    if res.status == "LOCKED" then
      locked_count = locked_count + 1
      if res.account_id == "national_treasury" and res.resource == "money" then
        locked_money = locked_money + res.remaining_amount
      end
    end
  end

  return {
    tick = world.tick,
    revision = world.revision or 0,
    date = world.date,
    tick_unit = world.tick_unit,
    paused = world.paused,
    decree_version = world.decrees.version,
    macro = {
      treasury_balance = world.accounts.national_treasury.money,
      treasury_available = Ledger.get_available_balance(world, "national_treasury", "money"),
      treasury_locked = locked_money,
      tax_rate = world.macro.tax_rate,
      gdp = world.macro.gdp,
      industrial_output = world.macro.industrial_output,
      agricultural_output = world.macro.agricultural_output,
      food_shortage = world.macro.food_shortage,
      price_index = world.macro.price_index,
      employment_rate = world.macro.employment_rate,
      avg_satisfaction = world.macro.avg_satisfaction
    },
    regions = regions_out,
    agents_status = agents_status,
    message_links = world.ledger.message_links,
    reservations_summary = {
      locked_count = locked_count,
      treasury_locked_money = locked_money
    },
    accounting = Ledger.verify_accounting(world)
  }
end

return M
