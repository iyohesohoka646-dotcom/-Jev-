-- Resource pressure episodes. No RNG, mirrors, budget issuance or reservation release.
local L = require('ledger.ledger')
local A = require('governance.authority')
local Actions = require('agents.actions')
local copy = require('governance.validation').copy
local M = {}
local households = {'class_workers','class_farmers','admin_commercial_pool'}
local names = {food_shortfall='地区口粮短缺',wage_arrears='月薪欠付',input_competition='工农业投入紧张'}
local labels = {opened='立案',escalated='持续恶化',recovered='实际恢复',expired='处置期限已过',
  settled='完成资源交付',cleared='工业优先安排结束'}
local function r(x) return math.floor(x*100+0.5)/100 end
local function available(w,a,g) return L.get_available_balance(w,a,g) end
local function aid(a) return type(a)=='table' and a.id or a end
function M.init(w)
  w.pressures={serial=0,last_tick=w.tick,slots={},food={},input={bad=0,good=0,cooldown=0}}
end
local function publish(w,c,kind,emit,receipt)
  -- Whitelist: wage amounts and bilateral terms remain in scoped views/ledger.
  local row=emit({family=c.family,kind='pressures_'..kind,incident_id=c.id,effect_id=c.effect_id,
    region=c.region,cause_event_id=c.cause_event_id,summary=names[c.family]..'：'..labels[kind],ledger_id=receipt and receipt.id},
    {c.payer,c.receiver})
  if kind=='opened' then c.cause_event_id=row and row.id or c.id end
end
local function open(w,key,family,payer,receiver,resource,amount,region,emit)
  local s=w.pressures; s.serial=s.serial+1
  local id='pressures_'..s.serial
  local c={id=id,effect_id=id..':remedy',family=family,payer=payer,receiver=receiver,
    resource=resource,amount=r(amount),region=region,opened_tick=w.tick,due_tick=w.tick+7,
    status='OPEN',effect_status='OPEN'}
  if family=='wage_arrears' then c.due_tick=w.tick+w.days_per_month-1 end
  s.slots[key]=c; publish(w,c,'opened',emit); return c
end
local function priority(w)
  for _,d in ipairs(w.decrees.list) do
    if A.decree_applies(w,d,{actor_id='soe_enterprise',target_id='industrial'})
      and ((d.soft_priorities or {}).industrial_priority or 0)>0 then return d.id end
  end
  for _,id in ipairs(w.agent_order) do
    for _,p in ipairs(w.agents[id].active_plans or {}) do
      local f=w.facilities[p.target_facility]
      if p.status=='ACTIVE' and (p.remaining_ticks or 0)>0 and f and f.region_id=='industrial' then return p.plan_id end
    end
  end
end
local function input_bad(w)
  local f=w.facilities.fac_agri_farm
  local need=r(f.input_production_goods*math.min(4,math.max(0,f.capacity/60)))
  return priority(w), need>0 and available(w,f.owner_id,'production_goods')<need*2, need
end
local function unmet(w,rid,acc)
  local need=w.regions[rid].daily_food_requirement or r(math.max(0,w.regions[rid].population)*0.003)
  local e=w.ledger.by_request_id['consume_'..rid..w.tick]; local ate=0
  if e and e.status=='COMMITTED' and e.tick==w.tick then
    for _,b in ipairs(e.mints_burns or {}) do
      if b.account==acc and b.resource=='survival_goods' and b.reason=='population_consumption' then ate=ate-b.delta end
    end
  end
  return r(math.max(0,need-ate)),need
end
local function candidate(c)
  return {candidate_id='cand_'..c.effect_id,action_type='resource_transfer',
    label=names[c.family]..'：一次性交付 '..c.amount..'（仅使用本账户可用资源）',
    params={world_event_module='pressures',effect_id=c.effect_id,receiver=c.receiver,
      from=c.payer,to=c.receiver,resource=c.resource,amount=c.amount,
      fiscal_spend=c.resource=='money' and c.amount or 0,region_id=c.region}}
end
local function legal(w,c)
  if not w.agents[c.payer] then return false,'unknown_actor' end
  local cand=candidate(c)
  local ok,ref=Actions.check(w,w.agents[c.payer],cand)
  if not ok then return false,ref end
  local p=copy(cand.params); p.actor_id=c.payer; p.target_id=c.receiver; p.action_type=cand.action_type
  local allowed,why=A.check_hard_constraints(w,p)
  if not allowed then return false,why end
  return true,ref
end
local function current(w,c)
  if w.welfare_settled_tick~=w.tick then return false,'economy_not_settled' end
  if c.status~='OPEN' or c.effect_status~='OPEN' then return false,'episode_closed' end
  if w.tick>=c.due_tick then return false,'remedy_due' end
  if c.family=='food_shortfall' then
    local short=unmet(w,c.region,c.receiver)
    if short<=0 then return false,'food_recovered' end
  elseif c.family=='input_competition' then
    local p,b=input_bad(w); if not p or not b then return false,'input_recovered' end
  end
  return legal(w,c)
end
function M.step(w,emit)
  local s=w.pressures
  if w.paused or not s or w.tick<=s.last_tick or w.welfare_settled_tick~=w.tick then return end
  local consecutive=w.tick==s.last_tick+1; s.last_tick=w.tick
  for i,rid in ipairs(w.region_order) do
    local acc=households[i]; local short,need=unmet(w,rid,acc)
    local t=s.food[rid] or {bad=0,good=0,cooldown=0}; s.food[rid]=t
    t.bad=short>=math.max(0.01,need*0.1) and ((consecutive and t.bad or 0)+1) or 0
    t.good=short==0 and ((consecutive and t.good or 0)+1) or 0
    local c=s.slots[rid]
    if c and c.status=='OPEN' then
      if t.good>=3 then
        c.status='RECOVERED'; c.effect_status='CLOSED'; t.cooldown=w.tick+7; publish(w,c,'recovered',emit)
      elseif t.bad>=7 and not c.escalated then c.escalated=true; publish(w,c,'escalated',emit) end
    elseif t.bad>=3 and w.tick>=t.cooldown then
      open(w,rid,'food_shortfall','ministry_agriculture',acc,'survival_goods',need*3,rid,emit)
    end
  end
  if w.tick>0 and w.tick%w.days_per_month==0 then
    local e=w.ledger.by_request_id['monthly_wages_t'..w.tick]
    for i,payer in ipairs({'soe_enterprise','ministry_agriculture'}) do
      local receiver=households[i]; local due=({12,8})[i]; local paid=0
      if e and e.status=='COMMITTED' and e.authority_ref=='monthly_payroll' and e.tick==w.tick then
        for _,tr in ipairs(e.transfers or {}) do
          if tr.from==payer and tr.to==receiver and tr.resource=='money' then paid=paid+tr.amount end
        end
      end
      if paid<due-0.001 then
        local c=open(w,'wage'..i,'wage_arrears',payer,receiver,'money',due-paid,w.region_order[i],emit)
        c.payroll_tick=w.tick; c.payroll_ledger_id=e and e.id; c.scheduled=due; c.paid=r(paid)
      end
    end
  end
  local p,b,need=input_bad(w); local t=s.input
  t.bad=p and b and ((consecutive and t.bad or 0)+1) or 0
  t.good=not b and ((consecutive and t.good or 0)+1) or 0
  local c=s.slots.input
  if c and c.status=='OPEN' then
    if not p or t.good>=3 then
      c.status='RECOVERED'; c.effect_status='CLOSED'; t.cooldown=w.tick+10
      publish(w,c,p and 'recovered' or 'cleared',emit)
    elseif t.bad>=7 and not c.escalated then c.escalated=true; publish(w,c,'escalated',emit) end
  elseif t.bad>=3 and w.tick>=t.cooldown then
    c=open(w,'input','input_competition','soe_enterprise','ministry_agriculture','production_goods',
      math.min(6,need*5),'agricultural',emit); c.priority_ref=p
  end
  for _,key in ipairs({'industrial','agricultural','admin_commercial','wage1','wage2','input'}) do
    c=s.slots[key]
    if c and c.status=='OPEN' and c.effect_status=='OPEN' and w.tick>=c.due_tick then
      c.effect_status='EXPIRED'
      if c.family=='wage_arrears' then c.status='EXPIRED' end
      publish(w,c,'expired',emit)
    end
  end
end
function M.candidates(w,actor,list)
  if w.paused or not w.pressures then return end
  actor=aid(actor)
  for _,key in ipairs({'industrial','agricultural','admin_commercial','wage1','wage2','input'}) do
    local c=w.pressures.slots[key]
    if c and c.payer==actor and current(w,c) and available(w,actor,c.resource)>=c.amount then
      list[#list+1]=candidate(c)
    end
  end
end
function M.act(w,request,actor,cand,emit)
  actor=aid(actor)
  local function deny(reason) return {ok=false,reason=reason} end
  if w.paused then return deny('world_paused') end
  if type(request)~='string' or #request<1 or #request>128 or request:find('%c') or request:sub(1,4)=='evt:' then return deny('invalid_request_id') end
  if type(cand)~='table' or type(cand.params)~='table' or cand.params.world_event_module~='pressures'
    or cand.action_type~='resource_transfer' then return deny('invalid_candidate') end
  local old=w.ledger.by_request_id[request]
  if old then
    if old.actor~=actor or old.effect_id~=cand.params.effect_id or not old.source or old.source.kind~='decision' then return deny('request_id_conflict') end
    return L.commit_atomic(w,{request_id=request,actor=actor})
  end
  local c
  for _,v in pairs((w.pressures or {}).slots or {}) do if v.effect_id==cand.params.effect_id then c=v end end
  if not c or c.payer~=actor or cand.candidate_id~='cand_'..c.effect_id then return deny('unknown_effect_or_actor') end
  local ok,ref=current(w,c); if not ok then return deny(ref) end
  if available(w,actor,c.resource)<c.amount then return deny('insufficient_available_resources') end
  local result=L.commit_atomic(w,{request_id=request,actor=actor,target=c.receiver,type='resource_transfer',
    source={kind='decision',id=request},cause_event_id=c.cause_event_id,effect_id=c.effect_id,
    transfers={{from=actor,to=c.receiver,resource=c.resource,amount=c.amount}},
    authority_ref=ref,visibility='private',scope={actor,c.receiver},
    conditions={family=c.family,payroll_tick=c.payroll_tick,payroll_ledger_id=c.payroll_ledger_id},
    summary=names[c.family]..'：按核定额度一次交付'})
  if result.ok then
    c.effect_status='SETTLED'; c.ledger_id=result.ledger_entry.id
    if c.family=='wage_arrears' then c.status='RESOLVED'; c.outstanding=0 end
    publish(w,c,'settled',emit,result.ledger_entry)
  end
  return result
end
function M.view(w,viewer)
  local out={episodes={}}; viewer=aid(viewer)
  for _,key in ipairs({'industrial','agricultural','admin_commercial','wage1','wage2','input'}) do
    local c=((w.pressures or {}).slots or {})[key]
    if c and (viewer=='player_leader' or viewer==c.payer or viewer==c.receiver) then
      local v=copy(c); v.summary=names[c.family]; v.outstanding=c.outstanding or c.amount
      v.legally_covered=legal(w,c); out.episodes[#out.episodes+1]=v
    end
  end
  return out
end
return M
