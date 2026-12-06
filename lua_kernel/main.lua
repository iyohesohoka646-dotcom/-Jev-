-- main.lua
-- 国家治理模拟器 Lua 模拟内核（角色 A：即时固定时间步、日历事件、行为树与账本结算）
-- 暴露 6 个核心 JSON 接口 + 2 个提案协商/裁决接口，并内置 35 天无界面端到端自测

local JSON = require("lib.json")
local World = require("world.world")
local Economy = require("world.economy")
local Decree = require("governance.decree")
local DecisionTree = require("agents.decision_tree")
local Ledger = require("ledger.ledger")
local Credit = require("world.credit")

local Kernel = {}
local W = World.new_world(20261205)

local function as_table(v)
  if type(v) == "string" then
    return JSON.decode(v)
  end
  return v
end

function Kernel.reset(seed)
  W = World.new_world(seed or 20261205)
  return JSON.encode({ ok = true, snapshot = World.build_snapshot(W) })
end

-- Host scheduler lifecycle only; candidate/view reads never start a decision.
function Kernel.begin_decision(request_id, agent_id)
  if agent_id ~= "player_leader" and not W.agents[agent_id] then return JSON.encode({ok=false,reason="unknown_agent"}) end
  W.decisions_in_flight = W.decisions_in_flight or {}
  if W.decisions_in_flight[request_id] then return JSON.encode({ok=false,reason="decision_in_flight"}) end
  W.decisions_in_flight[request_id] = agent_id
  return JSON.encode({ok=true})
end
function Kernel.end_decision(request_id)
  if W.decisions_in_flight then W.decisions_in_flight[request_id] = nil end
  return JSON.encode({ok=true})
end

-- 接口 1：submit_decree(raw_text)
function Kernel.submit_decree(raw_text)
  return JSON.encode(Decree.submit_decree(W, raw_text, "player_leader"))
end

-- Pure preview validation. Does not activate, enqueue, or advance world revision.
function Kernel.validate_decree(decree_id, interpretation)
  return JSON.encode(Decree.validate_draft(W, decree_id, interpretation))
end

-- 接口 2：confirm_decree(decree_id, confirmed_interpretation)
function Kernel.confirm_decree(decree_id, confirmed_interpretation)
  local interp = as_table(confirmed_interpretation)
  if W.paused then
    local command_id='confirm:'..tostring(decree_id)
    W.ledger.player_queue[#W.ledger.player_queue + 1] = { type = "confirm_decree", decree_id = decree_id, interpretation = interp,command_id=command_id }
    return JSON.encode({ ok = true, queued = true, queue = "player_queue", decree_id=decree_id,command_id=command_id,decree_version = W.decrees.version })
  end
  local res = Decree.confirm_decree(W, decree_id, interp)
  res.decree_id=res.decree_id or decree_id
  if res.ok then
    Ledger.record_link(W, {
      from = "player_leader",
      to = "central_general_office",
      link_type = "decree",
      label = "政令 v" .. tostring(res.decree_version)
    })
  end
  return JSON.encode(res)
end

-- 接口 3：generate_candidates(agent_id)
function Kernel.generate_candidates(agent_id)
  return JSON.encode(DecisionTree.generate_candidates(W, agent_id, World.build_agent_view))
end

-- 接口 4：apply_decision(request_id, agent_id, candidate_id, version_guard)
function Kernel.apply_decision(request_id, agent_id, candidate_id, version_guard)
  local guard = as_table(version_guard)
  local res = DecisionTree.execute_candidate(W, request_id, agent_id, candidate_id, guard)
  return JSON.encode(res)
end

-- 扩展接口：一次还价（超次自动升级中央裁决）
function Kernel.counter_proposal(request_id, actor_id, proposal_id, new_amount)
  return JSON.encode(DecisionTree.counter_proposal(W, request_id, actor_id, proposal_id, new_amount))
end

-- 扩展接口：中央裁决
function Kernel.arbitrate_proposal(request_id, arbiter_id, proposal_id, approved_amount)
  return JSON.encode(DecisionTree.arbitrate_proposal(W, request_id, arbiter_id, proposal_id, approved_amount))
end

-- Additive commercial credit API; actor_id is the host-authorized game actor.
function Kernel.credit_candidates(actor_id)
  return JSON.encode(Credit.candidates(W, actor_id))
end

function Kernel.credit_positions(actor_id)
  return JSON.encode(Credit.positions(W, actor_id))
end

function Kernel.propose_credit(request_id, actor_id, candidate_id)
  return JSON.encode(Credit.command(W, 'propose', request_id, actor_id, candidate_id))
end

function Kernel.confirm_credit(request_id, actor_id, proposal_id)
  return JSON.encode(Credit.command(W, 'confirm', request_id, actor_id, proposal_id))
end

function Kernel.repay_credit(request_id, actor_id, proposal_id, amount)
  return JSON.encode(Credit.command(W, 'repay', request_id, actor_id, proposal_id, amount))
end

local function protected(fn, ...)
  local ok, res = pcall(fn, ...)
  if not ok then return { ok = false, reason = "execution_error", detail = tostring(res) } end
  if type(res) ~= "table" then return { ok = false, reason = "invalid_result" } end
  return res
end

local function run_player_cmd(cmd)
  if type(cmd) ~= "table" or type(cmd.type) ~= "string" then
    return { ok = false, reason = "invalid_player_command" }
  end
  if cmd.type == "request_warehouse_audit" or cmd.type == "request_batch_delivery" or cmd.type == "national_event_decision" then
    return require("world.events").player_command(W,cmd)
  end
  if cmd.type == "assign_office" then
    return require('governance.public').assign(W, cmd.request_id, cmd.person_id, cmd.office_id)
  end
  if cmd.type == 'credit' then
    return { ok = false, reason = "credit_not_player_command" }
  end
  if cmd.type == "confirm_decree" then
    return JSON.decode(Kernel.confirm_decree(cmd.decree_id, cmd.interpretation))
  elseif cmd.type == "submit_decree" then
    return Decree.submit_decree(W, cmd.raw_text, "player_leader")
  elseif cmd.type == "arbitrate" then
    if cmd.arbiter_id ~= nil and cmd.arbiter_id ~= "player_leader" then
      return { ok = false, reason = "invalid_player_arbiter" }
    end
    return DecisionTree.arbitrate_proposal(W, cmd.request_id, "player_leader", cmd.proposal_id, cmd.approved_amount)
  else
    return { ok = false, reason = "unknown_player_cmd:" .. tostring(cmd.type) }
  end
end

-- 接口 5a：enqueue_player_command(cmd)
function Kernel.enqueue_player_command(cmd)
  local ok, parsed = pcall(as_table, cmd)
  if not ok or type(parsed) ~= "table" or type(parsed.type) ~= "string" then
    return JSON.encode({ ok = false, reason = "invalid_player_command" })
  end
  if parsed.type == "credit" then
    return JSON.encode({ ok = false, reason = "credit_not_player_command" })
  end
  if parsed.type=='national_event_decision' then
    if not require('world.national_briefing').validate_command(parsed) then
      return JSON.encode({ok=false,reason='invalid_national_command'})
    end
    -- Copy before queueing: callers cannot mutate an already validated command.
    parsed={type=parsed.type,case_id=parsed.case_id,choice_id=parsed.choice_id,request_id=parsed.request_id}
  end
  if parsed.type == "assign_office" then
    local result=run_player_cmd(parsed)
    result.command_id=parsed.command_id or parsed.request_id; result.command_type=parsed.type
    return JSON.encode(result)
  end
  if parsed.type == "arbitrate" and parsed.arbiter_id ~= nil and parsed.arbiter_id ~= "player_leader" then
    return JSON.encode({ ok = false, reason = "invalid_player_arbiter" })
  end
  if parsed.type == "arbitrate" or parsed.type == "request_warehouse_audit"
    or parsed.type == "request_batch_delivery" or parsed.type == "national_event_decision" then
    local reason = Ledger.external_request_error(W, parsed.request_id)
    if reason then
      if reason == "reserved_event_request_id" and parsed.type ~= "arbitrate" then reason = "invalid_case_request" end
      return JSON.encode({ok=false, reason=reason})
    end
  end
  if W.paused then
    W.ledger.player_queue[#W.ledger.player_queue + 1] = parsed
    return JSON.encode({
      ok = true,
      queued = true,
      queue = "player_queue",
      command_type = parsed.type,
      command_id = parsed.command_id or parsed.request_id,
      request_id = parsed.request_id,
      case_id = parsed.case_id,
      choice_id = parsed.choice_id,
      pending_count = #W.ledger.player_queue
    })
  end
  local result=run_player_cmd(parsed)
  result.command_id=parsed.command_id or parsed.request_id
  result.request_id=parsed.request_id or result.request_id
  result.decree_id=parsed.decree_id or result.decree_id
  result.command_type=parsed.type
  return JSON.encode(result)
end

-- 接口 5b：set_paused(bool) -> 暂停冻结；恢复瞬间严格“先玩家、后 AI”排空队列
function Kernel.set_paused(flag)
  local was_paused = W.paused
  W.paused = (flag == true)

  local drained = { player_results = {}, ai_results = {}, decision_receipts = {} }
  if was_paused and not W.paused then
    for _, cmd in ipairs(W.ledger.player_queue) do
      local result=protected(run_player_cmd, cmd)
      result.command_id=cmd.command_id or cmd.request_id or (cmd.decree_id and 'confirm:'..cmd.decree_id)
      result.request_id=cmd.request_id or result.request_id
      result.decree_id=cmd.decree_id or result.decree_id
      result.command_type=cmd.type
      result.case_id=cmd.case_id or result.case_id
      result.choice_id=cmd.choice_id or result.choice_id
      drained.player_results[#drained.player_results + 1] = result
    end
    W.ledger.player_queue = {}

    for _, queued in ipairs(W.ledger.ai_queue) do
      local item = type(queued) == "table" and queued or { type = "invalid_queue_item" }
      local result
      if item.type == "counter" then
        result = protected(DecisionTree.counter_proposal, W, item.request_id, item.actor_id, item.proposal_id, item.new_amount)
      elseif item.type == "credit" then
        result = protected(Credit.run_queued, W, item)
      elseif item.type == "assign_office" or item.type == "submit_decree" or item.type == "confirm_decree" or item.type == "national_event_decision" then
        result = { ok = false, reason = "player_command_in_ai_queue" }
      elseif item.type == "invalid_queue_item" then
        result = { ok = false, reason = "invalid_queue_item" }
      elseif item.type == "arbitrate" then
        result = protected(DecisionTree.arbitrate_proposal, W, item.request_id, item.arbiter_id, item.proposal_id, item.approved_amount)
      else
        result = protected(DecisionTree.execute_candidate, W, item.request_id, item.agent_id, item.candidate_id, item.version_guard)
        drained.decision_receipts[#drained.decision_receipts + 1] = {
          request_id = item.request_id, agent_id = item.agent_id,
          candidate_id = item.candidate_id, ai_result_index = #drained.ai_results + 1
        }
      end
      result.request_id=item.request_id or result.request_id
      result.agent_id=item.agent_id or item.actor_id or item.arbiter_id or result.agent_id
      result.candidate_id=item.candidate_id or result.candidate_id
      result.ai_result_index=#drained.ai_results+1
      drained.ai_results[#drained.ai_results + 1] = result
    end
    W.ledger.ai_queue = {}
  end

  return JSON.encode({
    ok = true,
    paused = W.paused,
    tick = W.tick,
    date = W.date,
    drained = drained
  })
end

-- 接口 6：step_tick() -> 推进 1 个游戏日（固定时间步）
function Kernel.step_tick()
  return JSON.encode(Economy.step_tick(W))
end

function Kernel.get_agent_view(agent_id, history_limit)
  return JSON.encode(World.build_agent_view(W, agent_id, history_limit), { indent = true })
end

function Kernel.get_snapshot()
  return JSON.encode(World.build_snapshot(W))
end

-- ============================================================================
-- 端到端无界面闭环自测（35 个游戏日，覆盖日历月报、跨天预留、还价裁决与全部 6 条红线）
-- ============================================================================
function Kernel.run_demo_test()
  local out = {}
  local function log(line) out[#out + 1] = line end

  Kernel.reset(20261205)
  log("=== [1] 玩家提交并确认 90 天期政令 ===")
  local sub = JSON.decode(Kernel.submit_decree("未来三个月优先发展工业，不得提高税率，同时保证粮食供应"))
  local conf = JSON.decode(Kernel.confirm_decree(sub.decree.id, {
    goals = { "boost_industrial_output", "ensure_food_supply" },
    hard_constraints = {
      { type = "max_tax_rate", limit = 0.15 },
      { type = "min_food_budget", limit = 35 }
    },
    soft_priorities = { industrial_priority = 0.85, food_security_priority = 0.75 },
    duration_ticks = 90
  }))
  log(string.format("政令生效: id=%s, version=%d, 有效期=Day %d..%d", conf.decree_id, conf.decree_version, conf.effective_tick, conf.expiry_tick))

  log("\n=== [2] 工信申请 60、农业申请 50，验证一次还价与中央裁决 ===")
  local ind_cands = JSON.decode(Kernel.generate_candidates("ministry_industry"))
  local ind_res = JSON.decode(Kernel.apply_decision("req_ind_001", "ministry_industry", ind_cands.candidates[1].candidate_id, ind_cands.version_guard))
  local agri_cands = JSON.decode(Kernel.generate_candidates("ministry_agriculture"))
  local agri_res = JSON.decode(Kernel.apply_decision("req_agri_001", "ministry_agriculture", agri_cands.candidates[1].candidate_id, agri_cands.version_guard))
  log("工信提案: " .. ind_res.proposal_id .. " | 农业提案: " .. agri_res.proposal_id)

  -- 额外演示一笔独立提案的一轮还价 -> 二次还价自动升级 -> 中央财经委裁决
  local neg_prop = JSON.decode(Kernel.apply_decision("req_ind_neg", "ministry_industry", ind_cands.candidates[2].candidate_id, ind_cands.version_guard))
  local c1 = JSON.decode(Kernel.counter_proposal("req_cnt_1", "ministry_finance", neg_prop.proposal_id, 30))
  local c2 = JSON.decode(Kernel.counter_proposal("req_cnt_2", "ministry_industry", neg_prop.proposal_id, 38))
  local arb = JSON.decode(Kernel.arbitrate_proposal("req_arb_1", "central_finance_comm", neg_prop.proposal_id, 35))
  log(string.format("协商状态流: 第1次还价=%s -> 第2次自动升级=%s(escalated=%s) -> 中央裁决=%s(核定%.0f)",
    c1.status, c2.status, tostring(c2.escalated), arb.status, arb.approved_amount))

  log("\n=== [3] 财政部生成合法候选（硬约束自动过滤加税方案）===")
  local fin_pack = JSON.decode(Kernel.generate_candidates("ministry_finance"))
  for _, c in ipairs(fin_pack.candidates) do
    log("  - " .. c.candidate_id .. ": " .. c.label)
  end

  log("\n=== [4] 暂停冻结 + 恢复先玩家后 AI + 局部过期拦截 ===")
  Kernel.set_paused(true)
  local frozen = JSON.decode(Kernel.step_tick())
  local sub2 = JSON.decode(Kernel.submit_decree("补充要求：保持工业与粮食协同稳定"))
  Kernel.apply_decision("req_fin_stale", "ministry_finance", "cand_alloc_60_40", fin_pack.version_guard)
  Kernel.enqueue_player_command({
    type = "confirm_decree",
    decree_id = sub2.decree.id,
    interpretation = {
      goals = { "boost_industrial_output", "ensure_food_supply" },
      hard_constraints = { { type = "max_tax_rate", limit = 0.15 }, { type = "min_food_budget", limit = 35 } },
      duration_ticks = 90
    }
  })
  local resumed = JSON.decode(Kernel.set_paused(false))
  log(string.format("暂停冻结 tick=%d | 恢复先玩家 v=%d | 后AI驳回=%s",
    frozen.snapshot.tick, resumed.drained.player_results[1].decree_version, resumed.drained.ai_results[1].reason))

  log("\n=== [5] 验证红线 4 正向：全局推进 2 个游戏日，但局部依赖未变 -> 合法 AI 决策照常放行 ===")
  local fin_pack2 = JSON.decode(Kernel.generate_candidates("ministry_finance"))
  Kernel.step_tick() -- Day 1
  Kernel.step_tick() -- Day 2（此时 tick 已变，但 decree_version/国库余额/提案状态均未变）
  local fin_commit = JSON.decode(Kernel.apply_decision("req_fin_001", "ministry_finance", "cand_alloc_60_40", fin_pack2.version_guard))
  local snap_after_lock = JSON.decode(Kernel.get_snapshot())
  log(string.format("Day %d 延迟提交成功: ok=%s, 国库账面=%.1f, 锁定预留=%.1f, 可用余额=%.1f",
    snap_after_lock.tick, tostring(fin_commit.ok),
    snap_after_lock.macro.treasury_balance, snap_after_lock.macro.treasury_locked, snap_after_lock.macro.treasury_available))

  local fin_dup = JSON.decode(Kernel.apply_decision("req_fin_001", "ministry_finance", "cand_alloc_60_40", fin_pack2.version_guard))
  log(string.format("重复提交幂等拦截: idempotent_hit=%s, 锁定预留仍为=%.1f",
    tostring(fin_dup.idempotent_hit), JSON.decode(Kernel.get_snapshot()).macro.treasury_locked))

  log("\n=== [6] 连续推进至第 35 个游戏日（跨过第 30 天月报与预留全部核销）===")
  local monthly_seen = false
  for d = 3, 35 do
    local tr = JSON.decode(Kernel.step_tick())
    for _, ev in ipairs(tr.events) do
      if ev.type == "monthly_report" then
        monthly_seen = true
        log("  >> " .. ev.summary)
      elseif ev.type == "plan_completed" then
        log("  >> " .. ev.summary)
      end
    end
    if d == 10 or d == 20 or d == 30 or d == 35 then
      local m = tr.snapshot.macro
      local acc = tr.snapshot.accounting
      log(string.format("Day %02d (%s): 年化GDP=%.1f, 国库账面=%.1f(锁定=%.1f/可用=%.1f), 缺粮=%.1f, 会计守恒=%s(err=%.2e)",
        tr.snapshot.tick, tr.snapshot.date, m.gdp, m.treasury_balance, m.treasury_locked, m.treasury_available,
        m.food_shortage, tostring(acc.ok), acc.max_error))
    end
  end
  log("月报日历事件已触发=" .. tostring(monthly_seen))

  local final_snap = JSON.decode(Kernel.get_snapshot())
  log(string.format("29 主体状态快照数量=%d | 近期消息连线数=%d", #final_snap.agents_status, #final_snap.message_links))

  return table.concat(out, "\n")
end

if arg and arg[0] and arg[0]:match("main%.lua$") then
  print(Kernel.run_demo_test())
end

-- Additive governance interfaces; existing command/receipt queues stay authoritative.
function Kernel.get_governance_network()
  return JSON.encode(require('governance.public').network(W))
end
function Kernel.check_authorization(actor_id, action_type, target_id)
  local ok, reason = require('governance.authority').check_permission(W, actor_id, action_type, target_id)
  return JSON.encode({ok=ok,reason=reason})
end
function Kernel.assign_office(request_id, person_id, office_id)
  return JSON.encode(require('governance.public').assign(W,request_id,person_id,office_id))
end
function Kernel.get_decree_registry()
  return JSON.encode({version=W.decrees.version,decrees=W.decrees.list,dictionary=Decree.get_registered_dictionary(W)})
end
function Kernel.amend_decree(decree_id, draft_id, patch)
  local p=as_table(patch)
  if type(p)~='table' then return JSON.encode({ok=false,reason='invalid_amendment'}) end
  p=require('governance.validation').copy(p); p.amends_decree_id=decree_id
  return Kernel.confirm_decree(draft_id,p)
end
function Kernel.repeal_decree(decree_id, draft_id, effective_tick)
  return Kernel.confirm_decree(draft_id,{repeals_decree_id=decree_id,effective_tick=effective_tick})
end


-- Additive read interfaces; eagerly load while the host sets the kernel cwd.
local Reports = require('world.reports')
function Kernel.get_player_report(options)
  local report=Reports.player_report(W, as_table(options))
  report.casework=require("world.event_runtime").player(W)
  return JSON.encode(report)
end

-- Player-facing event closure. It records the response and never invents a
-- module-specific execution result; module choices keep their own command path.
function Kernel.resolve_world_event(event_id, resolution)
  return JSON.encode(require('world.national_briefing').resolve(W,event_id,as_table(resolution)))
end

function Kernel.get_trace(query, agent_id)
  return JSON.encode(Reports.trace(W, as_table(query), agent_id))
end

function Kernel.wake_agent(agent_id)
  local agent=W.agents[agent_id]
  if not agent then return JSON.encode({ok=false,reason='unknown_agent'}) end
  if agent.active and W.pending_wakeups[agent_id] then return JSON.encode({ok=true,agent_id=agent_id,idempotent_hit=true}) end
  return JSON.encode(require('agents.actions').wake(W,agent_id))
end
function Kernel.get_events(cursor,limit)
  return JSON.encode(require('world.events').page(W,cursor,limit))
end
function Kernel.get_world_events(viewer_id,after_cursor,limit)
  return JSON.encode(require('world.events').read(W,viewer_id,after_cursor,limit))
end
function Kernel.get_duty_receipts(after_cursor,limit)
  return JSON.encode(require('agents.duty_router').completed(W,after_cursor,limit))
end
function Kernel.get_agent_ledger_page(agent_id,tick,cursor,limit)
  return JSON.encode(Reports.agent_ledger_page(W,agent_id,tick,cursor,limit))
end

-- A monotonic same-day view version. Internal candidate-cache bookkeeping is not
-- a gameplay mutation; retries of committed requests retain the same revision.
local mutating={'reset','begin_decision','end_decision','submit_decree','confirm_decree',
  'apply_decision','counter_proposal','arbitrate_proposal','propose_credit','confirm_credit',
  'repay_credit','enqueue_player_command','set_paused','step_tick','assign_office',
  'resolve_world_event','amend_decree','repeal_decree','wake_agent','generate_candidates'}
for _,name in ipairs(mutating) do
  local key,original=name,Kernel[name]
  Kernel[key]=function(...)
    local old_paused=W.paused; local old_tick=W.tick; local event_count=#W.events
    local args={...}
    local inflight=key=='end_decision' and W.decisions_in_flight and W.decisions_in_flight[args[1]]
    local result=JSON.decode(original(...))
    local changed=(result.ok==true and not result.idempotent_hit)
      or (key=='submit_decree' and result.status=='pending_interpretation')
    if key=='set_paused' then changed=old_paused~=W.paused
    elseif key=='step_tick' then changed=old_tick~=W.tick
    elseif key=='end_decision' then changed=inflight~=nil
    elseif key=='generate_candidates' then changed=false end
    -- Confirmations apply policy to open commitments before any AI queue runs.
    if changed or key=='generate_candidates' then require('world.projects').refresh_all(W) end
    if #W.events~=event_count then changed=true end
    require('world.events').normalize(W)
    if changed then W.revision=(W.revision or 0)+1 end
    result.revision=W.revision or 0
    if result.snapshot then result.snapshot=World.build_snapshot(W) end
    return JSON.encode(result)
  end
end

return Kernel
