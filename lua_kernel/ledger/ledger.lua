-- ledger/ledger.lua
-- 两阶段资源/预算预留 (LOCKED 支持跨时间步分期核销 -> COMMITTED / RELEASED)
-- 幂等性去重 (request_id) + 统一账本 (ActionLedgerEntry 含 parent_event_id) + 暂停期优先级队列

local M = {}
local resources = { money = true, survival_goods = true, production_goods = true }
local function finite(x) return type(x) == "number" and x == x and math.abs(x) < math.huge end
local function units(x) return finite(x) and math.abs(x * 100 - math.floor(x * 100 + 0.5)) < 1e-6 end
local function valid_account(world, id, resource)
  local a = world.accounts[id]
  return resources[resource] and a and units(a[resource]) and a[resource] >= 0
end

local function round2(x)
  return math.floor(x * 100 + 0.5) / 100
end

-- External consumers share the ledger key space; internal producers keep their IDs.
-- Match only formats owned by actual producers, not public business vocabulary.
function M.external_request_error(world, id)
  if type(id) ~= "string" then return nil end
  if id:sub(1,4) == "evt:" then return "reserved_event_request_id" end
  if id:match("^monthly_wages_t%d+$") or id:match("^monthly_tax_t%d+$")
    or id:match("^plan_plan_prop_%d%d%d%d%d*_%d%d%d%d*_t%d+$")
    or id:match("^credit:confirm:") or id:match("^credit:repay:")
    or id:sub(1,11) == "governance:" then
    return "reserved_system_request_id"
  end
  local function daily(prefix, names)
    for _, name in ipairs(names) do
      local base = prefix .. name
      if id:sub(1,#base) == base and id:sub(#base+1):match("^%d+$") then return true end
    end
  end
  if daily("production_", world.facility_order)
    or daily("consume_", world.region_order)
    or daily("raw_", {"ministry_agriculture", "admin_commercial_pool"})
    or daily("food_", {"class_workers", "class_farmers", "admin_commercial_pool"}) then
    return "reserved_system_request_id"
  end
end

function M.new_store()
  return {
    entry_seq = 0,
    res_seq = 0,
    entries = {},          -- 有序 ActionLedgerEntry 数组
    by_request_id = {},    -- request_id -> ActionLedgerEntry（幂等缓存）
    reservations = {},     -- 有序 Reservation 数组
    res_by_id = {},        -- reservation_id -> Reservation
    execution_logs = {},   -- agent_id -> 有序执行反馈数组（供 build_agent_view）
    message_links = {},    -- 近期跨主体政令/提案/审批/拨款连线（供前端 C 绘制关系网）
    player_queue = {},     -- 暂停期玩家排队指令
    ai_queue = {}          -- 暂停期 AI 排队决策
  }
end

-- 记录跨主体消息/资金连线（供前端关系图展示）
function M.record_link(world, link)
  local list = world.ledger.message_links
  list[#list + 1] = {
    tick = world.tick,
    date = world.date,
    from = link.from,
    to = link.to,
    link_type = link.link_type or "message", -- decree / proposal / counter / arbitration / funding / trade
    label = link.label or "",
    ledger_id = link.ledger_id
  }
  -- 保留最近 40 条，避免快照无限膨胀
  if #list > 40 then
    table.remove(list, 1)
  end
end

-- 计算某账户在某资源上被 LOCKED 预留占用的剩余总额
function M.get_locked_amount(world, account_id, resource)
  local locked = 0
  for _, res in ipairs(world.ledger.reservations) do
    if res.status == "LOCKED" and res.account_id == account_id and res.resource == resource then
      locked = locked + (res.remaining_amount or 0)
    end
  end
  return round2(locked)
end

-- 查询某账户的真实可用余额（账面余额 - 已锁定预留剩余额）
function M.get_available_balance(world, account_id, resource)
  local acc = world.accounts[account_id]
  if not acc then return 0 end
  local raw = acc[resource] or 0
  local locked = M.get_locked_amount(world, account_id, resource)
  local avail = round2(raw - locked)
  return avail > 0 and avail or 0
end

-- 阶段一：创建跨时间步预留单（LOCKED）
function M.create_reservation(world, opts)
  if not valid_account(world, opts.account_id, opts.resource) or not units(opts.amount) then
    return nil, "invalid_reservation"
  end
  for _, old in ipairs(world.ledger.reservations) do
    if opts.request_id and old.request_id == opts.request_id and old.target_id == opts.target_id and old.purpose == (opts.purpose or "budget_lock") then return nil, "duplicate_reservation_request" end
  end
  local avail = M.get_available_balance(world, opts.account_id, opts.resource)
  if opts.amount < 0 then
    return nil, "negative_reservation_amount"
  end
  if avail + 1e-6 < opts.amount then
    return nil, string.format("insufficient_available_%s:need=%.2f,avail=%.2f", opts.resource, opts.amount, avail)
  end

  local store = world.ledger
  store.res_seq = store.res_seq + 1
  local res_id = string.format("res_%04d_%03d", world.tick, store.res_seq)
  local res = {
    id = res_id,
    account_id = opts.account_id,
    resource = opts.resource,
    amount = round2(opts.amount),
    remaining_amount = round2(opts.amount),
    committed_amount = 0,
    purpose = opts.purpose or "budget_lock",
    owner_id = opts.owner_id,
    target_id = opts.target_id,
    request_id = opts.request_id,
    status = "LOCKED",
    created_tick = world.tick
  }
  store.reservations[#store.reservations + 1] = res
  store.res_by_id[res_id] = res
  return res, nil
end

-- 释放预留单未核销余额（RELEASED）
function M.release_reservation(world, res_id)
  local res = world.ledger.res_by_id[res_id]
  if not res then return false, "unknown_reservation" end
  if res.status ~= "LOCKED" then return false, "reservation_not_locked" end
  res.remaining_amount = 0
  res.status = "RELEASED"
  return true, nil
end

-- 记录主体专属执行反馈（仅该主体在 build_agent_view 中可见）
function M.record_execution_result(world, agent_id, result)
  local logs = world.ledger.execution_logs
  if not logs[agent_id] then logs[agent_id] = {} end
  local list = logs[agent_id]
  list[#list + 1] = {
    tick = world.tick,
    date = world.date,
    request_id = result.request_id,
    action_id = result.action_id,
    status = result.status, -- COMMITTED / DEVIATED / REJECTED / DUPLICATE_IDEMPOTENT
    reason = result.reason or "ok",
    summary = result.summary or ""
  }
end

-- 校验并原子提交单笔统一账本条目（红线 1、3）
-- transfers 支持：
--   reservation_id         : 一次性全额核销预留单
--   partial_reservation_id : 从 LOCKED 预留单中分期核销部分金额（剩余为 0 时自动转为 COMMITTED）
function M.commit_atomic(world, spec)
  local store = world.ledger
  if type(spec.request_id) == 'string' and spec.request_id:sub(1,4) == 'evt:'
    and not (type(spec.source) == 'table' and spec.source.kind == 'event') then
    return {ok=false, reason='reserved_event_request_id'}
  end

  -- 1. 幂等性校验：相同 request_id 直接返回原账本结果，绝不重复扣款
  if spec.request_id and store.by_request_id[spec.request_id] then
    local existing = store.by_request_id[spec.request_id]
    if existing.actor ~= spec.actor then return {ok=false, reason="request_id_conflict"} end
    M.record_execution_result(world, spec.actor, {
      request_id = spec.request_id,
      action_id = existing.id,
      status = "DUPLICATE_IDEMPOTENT",
      reason = "idempotent_replay_prevented",
      summary = "重复请求已拦截，返回原账本记录 " .. existing.id
    })
    return {
      ok = true,
      idempotent_hit = true,
      ledger_entry = existing
    }
  end

  local transfers = spec.transfers or {}
  local mints_burns = spec.mints_burns or {}

  -- Validate gross debits, aggregate reservation use and final balances before any mutation.
  local debit, credit, reserved = {}, {}, {}
  local function add(t, id, r, n)
    t[id] = t[id] or {}; t[id][r] = (t[id][r] or 0) + n
  end
  for _, tr in ipairs(transfers) do
    if not valid_account(world, tr.from, tr.resource) or not valid_account(world, tr.to, tr.resource)
      or not units(tr.amount) or tr.amount < 0 then return {ok=false, reason="invalid_transfer"} end
    add(debit, tr.from, tr.resource, tr.amount)
    add(credit, tr.to, tr.resource, tr.amount)
    local rid = tr.partial_reservation_id or tr.reservation_id
    if rid then
      local r = store.res_by_id[rid]
      reserved[rid] = (reserved[rid] or 0) + tr.amount
      if not r or r.status ~= "LOCKED" or r.account_id ~= tr.from or r.resource ~= tr.resource
        or reserved[rid] > r.remaining_amount + 1e-6
        or (tr.reservation_id and tr.amount ~= r.remaining_amount) then
        return {ok=false, reason="invalid_reservation:" .. tostring(rid)}
      end
    end
  end
  for _, mb in ipairs(mints_burns) do
    if not valid_account(world, mb.account, mb.resource) or not units(mb.delta)
      or type(mb.reason) ~= "string" or mb.reason == ""
      or (mb.resource == "money" and mb.delta > 0 and mb.reason ~= "authorized_currency_issuance") then
      return {ok=false, reason="invalid_resource_delta"}
    end
    if mb.delta < 0 then add(debit, mb.account, mb.resource, -mb.delta) end
  end
  for id, rs in pairs(debit) do
    for r, amount in pairs(rs) do
      local released = 0
      for rid, n in pairs(reserved) do
        local reservation = store.res_by_id[rid]
        if reservation.account_id == id and reservation.resource == r then released = released + n end
      end
      -- Same-transaction incoming transfers can fund expenditure; production cannot fund itself.
      if amount > M.get_available_balance(world, id, r) + released + ((credit[id] or {})[r] or 0) + 1e-6 then
        return {ok=false, reason="insufficient_balance:" .. id .. "." .. r}
      end
    end
  end

  -- 3. 原子写入账户与核销预留单
  local resource_delta = {}
  local function record_delta(acc_id, res, d)
    if not resource_delta[acc_id] then resource_delta[acc_id] = {} end
    resource_delta[acc_id][res] = round2((resource_delta[acc_id][res] or 0) + d)
  end

  for _, tr in ipairs(transfers) do
    if tr.partial_reservation_id then
      local res = store.res_by_id[tr.partial_reservation_id]
      res.remaining_amount = round2(math.max(0, res.remaining_amount - tr.amount))
      res.committed_amount = round2(res.committed_amount + tr.amount)
      if res.remaining_amount <= 1e-6 then
        res.remaining_amount = 0
        res.status = "COMMITTED"
      end
    elseif tr.reservation_id then
      local res = store.res_by_id[tr.reservation_id]
      res.remaining_amount = 0
      res.committed_amount = round2(res.committed_amount + tr.amount)
      res.status = "COMMITTED"
    end
    world.accounts[tr.from][tr.resource] = round2(world.accounts[tr.from][tr.resource] - tr.amount)
    world.accounts[tr.to][tr.resource] = round2(world.accounts[tr.to][tr.resource] + tr.amount)
    record_delta(tr.from, tr.resource, -tr.amount)
    record_delta(tr.to, tr.resource, tr.amount)
  end

  for _, mb in ipairs(mints_burns) do
    world.accounts[mb.account][mb.resource] = round2(world.accounts[mb.account][mb.resource] + mb.delta)
    record_delta(mb.account, mb.resource, mb.delta)
    if mb.delta > 0 then
      world.accounting_totals.minted[mb.resource] = round2((world.accounting_totals.minted[mb.resource] or 0) + mb.delta)
    else
      world.accounting_totals.burned[mb.resource] = round2((world.accounting_totals.burned[mb.resource] or 0) + (-mb.delta))
    end
  end

  -- 4. 登记统一账本条目 ActionLedgerEntry（含 parent_event_id 因果链）
  store.entry_seq = store.entry_seq + 1
  local entry_id = string.format("led_%04d_%03d", world.tick, store.entry_seq)
  local entry = {
    id = entry_id,
    request_id = spec.request_id,
    source = spec.source,
    cause_event_id = spec.cause_event_id,
    effect_id = spec.effect_id,
    parent_event_id = spec.parent_event_id,
    tick = world.tick,
    date = world.date,
    actor = spec.actor,
    target = spec.target or "world",
    type = spec.type,
    decree_id = spec.decree_id,
    ledger_id = entry_id,
    decree_version = spec.decree_version,
    proposal_id = spec.proposal_id,
    reservation_id = spec.reservation_id,
    approval_ledger_id = spec.approval_ledger_id,
    plan_id = spec.plan_id,
    resource_delta = resource_delta,
    transfers = spec.transfers,
    mints_burns = spec.mints_burns,
    time_cost = spec.time_cost or 0,
    method = spec.method or "authorized_admin",
    visibility = spec.visibility or "public",
    scope = spec.scope or {},
    authority_ref = spec.authority_ref or "system",
    conditions = spec.conditions or {},
    status = "COMMITTED",
    summary = spec.summary or ""
  }

  store.entries[#store.entries + 1] = entry
  if spec.request_id then
    store.by_request_id[spec.request_id] = entry
  end

  M.record_execution_result(world, spec.actor, {
    request_id = spec.request_id,
    action_id = entry_id,
    status = "COMMITTED",
    reason = "ok",
    summary = entry.summary
  })

  return {
    ok = true,
    idempotent_hit = false,
    ledger_entry = entry
  }
end

-- 会计一致性校验：当前总余额 - 初始总余额 == 累计产出/发行 - 累计消耗/销毁，且所有账户非负
function M.verify_accounting(world)
  local res_names = { "money", "survival_goods", "production_goods" }
  local max_err = 0
  local all_nonneg = true

  for _, rname in ipairs(res_names) do
    local cur = 0
    for _, acc_id in ipairs(world.account_order) do
      local v = world.accounts[acc_id][rname] or 0
      if not finite(v) or v < -1e-6 then all_nonneg = false end
      cur = cur + v
    end
    local init = world.accounting_totals.initial[rname] or 0
    local minted = world.accounting_totals.minted[rname] or 0
    local burned = world.accounting_totals.burned[rname] or 0
    local err = math.abs((cur - init) - (minted - burned))
    if err > max_err then max_err = err end
  end

  return {
    ok = all_nonneg and (max_err < 1e-4),
    all_non_negative = all_nonneg,
    max_error = max_err
  }
end

return M
