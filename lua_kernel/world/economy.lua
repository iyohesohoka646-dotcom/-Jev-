-- world/economy.lua
-- 即时固定时间步推演 step_tick()（1 Tick = 1 游戏日）+ 月报/年度预算日历事件
-- 每日：跨天预留分期核销推进项目进度、商业/农业原料市场采购、设施按日生产、人口按日消费
-- 每 30 天：monthly_report 日历事件（发月工资、征月税回流国库、月度统计报告）
-- 每 360 天：annual_budget 日历事件

local World = require("world.world")
local Decree = require("governance.decree")
local Ledger = require("ledger.ledger")
local Contracts = require("ledger.contracts")

local Rules = require("world.economic_rules")
local M = {}

local function round2(x)
  return math.floor(x * 100 + 0.5) / 100
end

-- 1. 推进已获批多日专项计划：从国库 LOCKED 预留单分期核销划款，按日推进建设进度
local advance_active_plans = require('world.projects').advance

local run_raw_material_market = Rules.raw_market
local run_facilities = Rules.produce
local run_consumption = Rules.consume_goods

-- 5. 日历事件：每 30 天触发 monthly_report（发月工资 + 征月税 + 月报），每 360 天触发 annual_budget
local function run_calendar_events(world, tick_events)
  if world.tick > 0 and (world.tick % world.days_per_month == 0) then
    -- 5a. 发放月工资
    local wage_transfers = {}
    local wages_paid = 0
    local wage_pairs = {
      { from = "soe_enterprise", to = "class_workers", amount = 12.0 },
      { from = "ministry_agriculture", to = "class_farmers", amount = 8.0 }
    }
    for _, wp in ipairs(wage_pairs) do
      local avail = Ledger.get_available_balance(world, wp.from, "money")
      local pay = round2(math.min(avail, wp.amount))
      if pay > 0 then
        wage_transfers[#wage_transfers + 1] = { from = wp.from, to = wp.to, resource = "money", amount = pay }
        wages_paid = round2(wages_paid + pay)
      end
    end
    if #wage_transfers > 0 then
      Ledger.commit_atomic(world, {
        request_id = string.format("monthly_wages_t%d", world.tick),
        actor = "soe_enterprise",
        target = "social_classes",
        type = "resource_transfer",
        transfers = wage_transfers,
        method = "authorized_admin",
        visibility = "public",
        authority_ref = "monthly_payroll",
        summary = string.format("月度工资发放合计 %.2f", wages_paid)
      })
    end

    for _, wp in ipairs(wage_pairs) do
      local paid = 0
      for _, tr in ipairs(wage_transfers) do if tr.to == wp.to then paid = tr.amount end end
      world.accounts[wp.to].income_ratio = paid / wp.amount
    end

    -- 5b. 征收月度税收回流国库
    local tax_transfers = {}
    local tax_total = 0
    local taxpayers = { "soe_enterprise", "ministry_agriculture", "admin_commercial_pool" }
    for _, acc_id in ipairs(taxpayers) do
      local rev = world.monthly_acc.revenue_by_account[acc_id] or 0
      local due = round2(rev * world.macro.tax_rate)
      local avail = Ledger.get_available_balance(world, acc_id, "money")
      local pay = round2(math.min(due, avail))
      if pay > 0 then
        tax_transfers[#tax_transfers + 1] = { from = acc_id, to = "national_treasury", resource = "money", amount = pay }
        tax_total = round2(tax_total + pay)
      end
      world.monthly_acc.revenue_by_account[acc_id] = 0
    end
    if #tax_transfers > 0 then
      local tax_res = Ledger.commit_atomic(world, {
        request_id = string.format("monthly_tax_t%d", world.tick),
        actor = "ministry_finance",
        target = "national_treasury",
        type = "resource_transfer",
        transfers = tax_transfers,
        method = "authorized_admin",
        visibility = "ministry",
        scope = { "ministry_finance", "central_finance_comm" },
        authority_ref = "monthly_tax_collection",
        summary = string.format("月度税收征缴回流国库 %.2f（税率 %.0f%%）", tax_total, world.macro.tax_rate * 100)
      })
      if tax_res.ok then
        Ledger.record_link(world, {
          from = "soe_enterprise",
          to = "national_treasury",
          link_type = "funding",
          label = string.format("月税回流 %.1f", tax_total),
          ledger_id = tax_res.ledger_entry.id
        })
      end
    end

    -- 5c. 生成 monthly_report 日历事件
    local monthly_gdp = round2(
      world.monthly_acc.industrial_output * 1.5
      + world.monthly_acc.agricultural_output * 1.2
      + world.monthly_acc.commercial_output
    )
    tick_events[#tick_events + 1] = {
      tick = world.tick,
      date = world.date,
      type = "monthly_report",
      month_index = math.floor(world.tick / world.days_per_month),
      metrics = {
        monthly_gdp = monthly_gdp,
        monthly_industrial = world.monthly_acc.industrial_output,
        monthly_agricultural = world.monthly_acc.agricultural_output,
        wages_paid = wages_paid,
        tax_collected = tax_total,
        treasury_balance = world.accounts.national_treasury.money
      },
      summary = string.format(
        "【月报】第 %d 月结：月度 GDP %.1f，发薪 %.1f，税收回流 %.1f，国库余额 %.1f",
        math.floor(world.tick / world.days_per_month), monthly_gdp, wages_paid, tax_total, world.accounts.national_treasury.money
      )
    }

    world.monthly_acc.industrial_output = 0
    world.monthly_acc.agricultural_output = 0
    world.monthly_acc.commercial_output = 0
  end

  if world.tick > 0 and (world.tick % world.days_per_year == 0) then
    tick_events[#tick_events + 1] = {
      tick = world.tick,
      date = world.date,
      type = "annual_budget",
      year_index = math.floor(world.tick / world.days_per_year),
      summary = string.format("【年度预算】第 %d 年预算审议窗口开启", math.floor(world.tick / world.days_per_year))
    }
  end
end

-- 检测低频唤醒条件
local function detect_woken_agents(world)
  local woken = {}
  local pending_budget = #Contracts.get_pending_proposals(world, "ministry_finance", "budget_request")

  for _, aid in ipairs(world.agent_order) do
    local ag = world.agents[aid]
    if world.pending_wakeups[aid] then ag.active = true end
    if ag.active then
      local should_wake = world.pending_wakeups[aid]
      for _, cond in ipairs(ag.wakeup_conditions or {}) do
        if cond.metric == "pending_budget_proposals" and pending_budget > (cond.value or 0) then
          should_wake = true
        elseif cond.metric == "food_shortage" and world.macro.food_shortage > (cond.value or 0) then
          should_wake = true
        elseif cond.metric == "region_shortage" and cond.region and world.regions[cond.region].food_shortage > (cond.value or 0) then
          should_wake = true
        elseif cond.metric == "satisfaction_below" then
          local hr = ag.action_tree.home_region
          if hr and world.regions[hr].satisfaction < (cond.value or 55) then
            should_wake = true
          end
        end
      end
      if should_wake then
        woken[#woken + 1] = aid
      end
    end
  end
  world.pending_wakeups = {}
  return woken
end

-- 固定时间步推进（1 Tick = 1 游戏日）
function M.step_tick(world)
  if world.paused then
    return {
      paused = true,
      snapshot = World.build_snapshot(world),
      events = {},
      administrative_receipts = require('world.reports').administrative_receipts(world,{}),
      woken_agents = {}
    }
  end

  local receipt_start = world.administrative_receipt_cursor or 0
  world.tick = world.tick + 1
  Contracts.expire_proposals(world)
  world.date = World.format_date(world.tick)
  local tick_events = {}

  -- 0. 预约政令到期生效（替代旧令并发出正式生效事件与一次性唤醒）
  Decree.activate_scheduled_decrees(world, tick_events)

  -- 1. 推进多日专项计划（分期核销国库预留单）
  require('world.events').step(world, tick_events)
  advance_active_plans(world, tick_events)

  -- 2. 原料市场采购流通
  run_raw_material_market(world)

  -- 3. 设施按日生产
  local ind_out, agri_out, comm_out = run_facilities(world, tick_events)

  -- 4. 人口按日消费
  local shortage, avg_sat = run_consumption(world, tick_events)

  -- 5. 日历事件（每 30 天月报/发薪/征税，每 360 天年度预算）
  -- Settle the harvested crop and voluntary trades before the monthly accounts
  -- close; the arrears detector needs the actual payroll entries just written.
  world.macro.industrial_output=round2(ind_out)
  world.macro.agricultural_output=round2(agri_out)
  world.macro.food_shortage=shortage
  require('world.events').after_day(world,tick_events,'operating')
  agri_out=world.macro.agricultural_output
  run_calendar_events(world, tick_events)
  avg_sat = Rules.settle_welfare(world)
  -- Pressure detection requires settled welfare and actual calendar receipts.
  -- Drain its outbox before wake detection and the daily chronicle.
  require('world.events').after_day(world,tick_events,'payroll')

  -- 6. 宏观指标汇总（折算年化/日度实时指标）
  world.macro.treasury_balance = round2(world.accounts.national_treasury.money)
  world.macro.industrial_output = round2(ind_out)
  world.macro.agricultural_output = round2(agri_out)
  world.macro.gdp = round2((ind_out * 1.5 + agri_out * 1.2 + comm_out) * 30)
  world.macro.food_shortage = shortage
  world.macro.avg_satisfaction = avg_sat
  Rules.metrics(world)

  -- 7. 政令到期检查
  Decree.expire_decrees(world)

  -- 8. 低频唤醒检测
  local woken = detect_woken_agents(world)

  require('world.chronicle').settle(world, tick_events)

  local receipt_events={}
  for i=receipt_start+1,#world.events do receipt_events[#receipt_events+1]=world.events[i] end
  world.administrative_receipt_cursor=#world.events
  local receipts=require('world.reports').administrative_receipts(world,receipt_events)
  return {
    administrative_receipts = receipts,
    paused = false,
    snapshot = World.build_snapshot(world),
    events = require('world.national_briefing').filter(world,tick_events,'player_leader'),
    woken_agents = woken
  }
end

return M
