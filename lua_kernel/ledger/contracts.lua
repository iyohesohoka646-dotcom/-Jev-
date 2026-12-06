-- ledger/contracts.lua
-- 跨主体提案状态机：PENDING -> COUNTERED（最多还价 1 次）-> APPROVED / ESCALATED_CENTRAL -> RESOLVED / REJECTED

local M = {}
local V=require('governance.validation')
local function event(world,prop,kind,sender,receiver)
 world.events[#world.events+1]={id='proposal_event_'..(#world.events+1),tick=world.tick,
   type=kind,sender=sender,receiver=receiver,proposal_id=prop.id,decree_id=prop.decree_id,
   expiry_tick=prop.expiry_tick,payload={status=prop.status,amount=prop.payload.amount,counter_amount=prop.payload.counter_amount}}
 require('world.events').wake(world,receiver)
end
local function amount(v) return V.number(v) and math.abs(v*100-math.floor(v*100+0.5))<0.000001 end

function M.new_store()
  return {
    prop_seq = 0,
    proposals = {},   -- 有序提案数组
    prop_by_id = {},
    contracts = {}    -- 有序生效协议数组
  }
end

-- 提交预算/项目提案
function M.submit_proposal(world, opts)
  if type(opts)~='table' or not world.agents[opts.sender] or not world.agents[opts.receiver] or opts.sender==opts.receiver then return {ok=false,reason='invalid_proposal_parties'} end
  if opts.type and opts.type~='budget_request' then return {ok=false,reason='unsupported_proposal_type'} end
  if type(opts.payload)~='table' or not amount(opts.payload.amount) then return {ok=false,reason='invalid_proposal_amount'} end
  if opts.expiry_tick~=nil and (not V.day(opts.expiry_tick) or opts.expiry_tick<world.tick) then return {ok=false,reason='invalid_proposal_expiry'} end
  local permitted,reason=require('governance.authority').check_permission(world,opts.sender,'contract_org',opts.receiver)
  if not permitted then return {ok=false,reason=reason} end
  local store = world.contracts
  store.prop_seq = store.prop_seq + 1
  local pid = string.format("prop_%04d_%03d", world.tick, store.prop_seq)
  local prop = {
    id = pid,
    sender = opts.sender,
    receiver = opts.receiver,
    type = opts.type or "budget_request",
    decree_id = opts.decree_id,
    payload = V.copy(opts.payload or {}),
    status = "PENDING", -- PENDING / COUNTERED / ESCALATED_CENTRAL / APPROVED / RESOLVED / REJECTED / EXPIRED
    counter_count = 0,
    counter_history = {},
    arbiter_id = nil,
    approved_amount = nil,
    created_tick = world.tick,
    expiry_tick = opts.expiry_tick or (world.tick + 30)
  }
  store.proposals[#store.proposals + 1] = prop
  store.prop_by_id[pid] = prop
  event(world,prop,"application",prop.sender,prop.receiver)
  return prop
end

-- 检索待处理提案（包含 PENDING 与 COUNTERED）
function M.expire_proposals(world)
  for _, prop in ipairs(world.contracts.proposals) do
    if world.tick > prop.expiry_tick and (prop.status == "PENDING" or prop.status == "COUNTERED" or prop.status == "ESCALATED_CENTRAL") then
      prop.status = "EXPIRED"
      event(world,prop,"proposal_expired",prop.receiver,prop.sender)
    end
  end
end

function M.get_pending_proposals(world, receiver_id, prop_type)
  M.expire_proposals(world)
  local res = {}
  for _, prop in ipairs(world.contracts.proposals) do
    local is_open = (prop.status == "PENDING" or prop.status == "COUNTERED")
    if is_open
      and (receiver_id == nil or prop.receiver == receiver_id)
      and (prop_type == nil or prop.type == prop_type) then
      res[#res + 1] = prop
    end
  end
  return res
end

function M.mark_proposal(world, prop_id, status, approved_amount)
  local prop = world.contracts.prop_by_id[prop_id]
  if not prop then return false end
  prop.status = status
  if approved_amount ~= nil then
    prop.approved_amount = approved_amount
  end
  return true
end

-- 提案还价（原型最多允许 1 次还价；第 2 次协商不一致自动升级至 ESCALATED_CENTRAL 提交中央裁决）
function M.apply_counter(world, prop_id, actor_id, new_amount)
  M.expire_proposals(world)
  local prop = world.contracts.prop_by_id[prop_id]
  if not prop then
    return { ok = false, reason = "unknown_proposal:" .. tostring(prop_id) }
  end
  if prop.status ~= "PENDING" and prop.status ~= "COUNTERED" then
    return { ok = false, reason = "proposal_not_negotiable:" .. tostring(prop.status) }
  end
  if actor_id~=prop.sender and actor_id~=prop.receiver then return {ok=false,reason='actor_not_party_to_proposal'} end
  if not amount(new_amount) then return {ok=false,reason='invalid_counter_amount'} end
  if prop.counter_count >= 1 then
    -- 超过 1 次还价，按方案约定升级至中央裁决
    prop.status = "ESCALATED_CENTRAL"
    event(world,prop,"request_arbitration",actor_id,"central_finance_comm")
    prop.counter_history[#prop.counter_history + 1] = {
      tick = world.tick,
      actor = actor_id,
      proposed_amount = new_amount,
      result = "escalated_to_central"
    }
    return {
      ok = true,
      escalated = true,
      status = prop.status,
      proposal = prop,
      reason = "max_counter_reached_escalated_central"
    }
  end

  prop.counter_count = prop.counter_count + 1
  prop.status = "COUNTERED"
  prop.payload.counter_amount = new_amount
  event(world,prop,"counter",actor_id,actor_id==prop.sender and prop.receiver or prop.sender)
  prop.counter_history[#prop.counter_history + 1] = {
    tick = world.tick,
    actor = actor_id,
    proposed_amount = new_amount,
    result = "countered"
  }
  return {
    ok = true,
    escalated = false,
    status = prop.status,
    proposal = prop
  }
end

-- 中央裁决升级后的提案
function M.apply_arbitration(world, prop_id, arbiter_id, approved_amount)
  M.expire_proposals(world)
  local prop = world.contracts.prop_by_id[prop_id]
  if not prop then
    return { ok = false, reason = "unknown_proposal:" .. tostring(prop_id) }
  end
  if prop.status ~= "ESCALATED_CENTRAL" and prop.status ~= "COUNTERED" and prop.status ~= "PENDING" then
    return { ok = false, reason = "proposal_not_arbitratable:" .. tostring(prop.status) }
  end
  if not amount(approved_amount) then return {ok=false,reason='invalid_approved_amount'} end
  local ok,reason=require('governance.authority').check_permission(world,arbiter_id,'central_arbitration',prop.receiver)
  if not ok then return {ok=false,reason=reason} end
  prop.status = "RESOLVED"
  prop.arbiter_id = arbiter_id
  prop.approved_amount = approved_amount
  prop.payload.amount = approved_amount
  event(world,prop,"approval",arbiter_id,prop.sender)
  return { ok = true, proposal = prop }
end

function M.add_contract(world, contract)
  world.contracts.contracts[#world.contracts.contracts + 1] = contract
  return contract
end

return M
