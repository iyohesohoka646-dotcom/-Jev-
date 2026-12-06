-- Abstract community events. No medical model; all material legs use real accounts.
local L = require('ledger.ledger')
local A = require('agents.actions')
local H = require('governance.authority')
local M = {}
local REGION, SELLER, BUYER = 'agricultural', 'ministry_agriculture', 'class_farmers'
local function copy(x)
  if type(x) ~= 'table' then return x end
  local t = {}; for k,v in pairs(x) do t[k] = copy(v) end; return t
end
local function round(x) return math.floor(x*100+0.5)/100 end
local function draw(s,n) s.rng=(s.rng*48271)%2147483647; return s.rng%n end
local function weather(w)
  -- Public weather observations for this region, shared with the crop calendar.
  return require('world.seasons').health_weather(w,REGION) or {}
end
local function active(w)
  local c=w.community and w.community.illness
  return c and w.tick>=c.start_tick and w.tick<c.recovery_tick
end
local function publish(w,emit,c,kind,summary,receipt)
  local row=emit({kind=kind,summary=summary,family=c.family,region=REGION,
    incident_id=c.id,effect_id=c.id,cause_event_id=c.cause_event_id,
    weather_cause_event_id=c.weather_cause_event_id,
    start_tick=c.start_tick,due_tick=c.due_tick,recovery_tick=c.recovery_tick,
    status=c.status,amount=c.amount,price=c.price,cost=c.cost,
    ledger_id=receipt and receipt.id}, {SELLER,BUYER,'local_agricultural'})
  -- Onset points upstream to weather; subsequent changes/receipts point to onset.
  if kind=='seasonal_illness_onset' or not c.cause_event_id then c.cause_event_id=row.id end
end
function M.init(w)
  local seed=type(w.seed)=='number' and w.seed or 1
  if seed~=seed or math.abs(seed)==math.huge then seed=1 end
  w.community={rng=(math.floor(seed)%2147483646+7919)%2147483646+1,
    serial=0,next_illness=w.tick,next_fair=w.tick,last_step=-1}
end
local function new_case(w,family)
  local s=w.community; s.serial=s.serial+1
  return {id='community_'..family..'_'..s.serial,family=family,
    region=REGION,start_tick=w.tick,status='OPEN'}
end
local function stable(w)
  local r=w.regions[REGION]
  return r and (r.food_shortage or 0)==0 and r.satisfaction>=60
    and (r.economic_labor or 1)>=0.8 and not active(w) and not weather(w).flood
end
local function terms(c)
  return {world_event_module='community',effect_id=c.id,receiver=BUYER,
    region_id=REGION,from=SELLER,to=BUYER,resource='survival_goods',amount=c.amount}
end
local function candidate(c)
  return {candidate_id='cand_'..c.id,action_type='resource_transfer',params=terms(c),
    label=c.family=='seasonal_illness' and '交付本次生活物资救济，缩短临时缺勤期'
      or '参加村镇集市，按公示价格向农户出售生活物资'}
end
local function allowed(w,c)
  local cand=candidate(c)
  local ok,why=A.check(w,w.agents[SELLER],cand)
  if not ok then return false,why end
  local p=terms(c); p.actor_id=SELLER; p.target_id=BUYER; p.action_type='resource_transfer'
  ok,why=H.check_hard_constraints(w,p)
  if not ok then return false,why end
  -- The reciprocal payment must also respect constraints scoped to the household.
  if c.cost then
    ok,why=H.check_hard_constraints(w,{actor_id=BUYER,target_id=SELLER,
      action_type='resource_transfer',region_id=REGION,resource='money',amount=c.cost,
      from=BUYER,to=SELLER})
    if not ok then return false,why end
  end
  return true
end
local function feasible(w,c)
  if L.get_available_balance(w,SELLER,'survival_goods')<c.amount then return false,'insufficient_stock' end
  if c.cost then
    if not stable(w) then return false,'community_disrupted' end
    if L.get_available_balance(w,BUYER,'money')<c.cost then return false,'insufficient_buyer_funds' end
    -- Only surplus stock above thirty household-days may be offered.
    local reserve=round(w.regions[REGION].population*0.003*30)
    if L.get_available_balance(w,SELLER,'survival_goods')-c.amount<reserve then return false,'no_surplus' end
  end
  return allowed(w,c)
end
-- Single executor for early relief and the canonical scheduled delivery.
local function execute(w,c,request,source,emit)
  local ok,why=feasible(w,c); if not ok then return {ok=false,reason=why} end
  local legs={{from=SELLER,to=BUYER,resource='survival_goods',amount=c.amount}}
  if c.cost then legs[2]={from=BUYER,to=SELLER,resource='money',amount=c.cost} end
  local result=L.commit_atomic(w,{request_id=request,actor=SELLER,target=BUYER,
    type='resource_transfer',source=source,cause_event_id=c.cause_event_id,
    parent_event_id=c.cause_event_id,effect_id=c.id,transfers=legs,
    authority_ref=select(2,H.check_permission(w,SELLER,'resource_transfer',BUYER)),
    conditions={family=c.family,amount=c.amount,price=c.price,cost=c.cost,region=REGION,
      weather_cause_event_id=c.weather_cause_event_id},
    summary=c.cost and '村镇集市成交：农户付款，农业部交付生活物资' or '生活物资救济已交付，临时缺勤期缩短'})
  if result.ok then
    c.response='SETTLED'; c.ledger_id=result.ledger_entry.id
    if c.cost then
      c.status='SETTLED'
      local rev=w.monthly_acc.revenue_by_account
      rev[SELLER]=round((rev[SELLER] or 0)+c.cost)
    else c.recovery_tick=math.min(c.recovery_tick,w.tick+4) end
    publish(w,emit,c,c.cost and 'regional_market_fair_settled' or 'seasonal_illness_relief',result.ledger_entry.summary,result.ledger_entry)
  end
  return result
end
function M.step(w,emit)
  if w.paused then return end
  local s=w.community
  if s.last_step>=w.tick then return end
  s.last_step=w.tick
  local c=s.illness
  if c and c.status~='RECOVERED' then
    if w.tick>=c.recovery_tick then
      c.status='RECOVERED'
      publish(w,emit,c,'seasonal_illness_recovery','农业区临时缺勤期结束，出勤恢复正常')
    else
      if c.status=='ONSET' and w.tick>c.start_tick then
        c.status='IMPACT'; publish(w,emit,c,'seasonal_illness_impact','农业区进入临时缺勤期，生产出勤降至八成')
      end
      if c.response=='OPEN' and w.tick>=c.due_tick then
        local id='evt:community:relief:'..c.id
        local result=execute(w,c,id,{kind='event',id=id},emit)
        if not result.ok then
          c.response='FAILED'
          publish(w,emit,c,'seasonal_illness_relief_failed','本次救济未能交付，社区按原定期限自行恢复')
        end
      end
    end
  end
  local month=math.floor(w.tick/30)%12+1
  if w.tick>=s.next_illness and not active(w) then
    s.next_illness=w.tick+15+draw(s,16)
    local h=weather(w)
    if (month==12 or month<=2 or h.cold or h.flood) and draw(s,100)<35 then
      c=new_case(w,'seasonal_illness'); c.status='ONSET'; c.response='OPEN'
      c.amount=4; c.due_tick=w.tick+4; c.recovery_tick=w.tick+12
      c.cause_event_id=(h.cold or h.flood) and h.cause_event_id or nil
      c.weather_cause_event_id=c.cause_event_id
      s.illness=c; s.next_illness=w.tick+75+draw(s,76)
      publish(w,emit,c,'seasonal_illness_onset','农业区出现抽象季节性不适：次日起临时缺勤；四日后尝试交付生活物资救济')
    end
  end
  local f=s.fair
  if f and f.status=='OPEN' then
    if not stable(w) then
      f.status='CANCELLED'; publish(w,emit,f,'regional_market_fair_cancelled','社区状态变化，本届村镇集市取消')
    elseif w.tick>=f.due_tick then
      f.status='CLOSED'; publish(w,emit,f,'regional_market_fair_closed','本届村镇集市结束，未参加则不发生交易')
    end
  end
  if w.tick>=s.next_fair and (not f or f.status~='OPEN') then
    s.next_fair=w.tick+12+draw(s,19)
    if (month==3 or month==6 or month==9) and stable(w) then
      local price=round(0.3*w.macro.price_index)
      if price>0 and price<math.huge then
        local offer={id='prospective',family='regional_market_fair',amount=6,cost=round(6*price),price=price}
        if feasible(w,offer) then
          f=new_case(w,'regional_market_fair'); f.amount=6; f.price=price; f.cost=offer.cost
          f.due_tick=w.tick+5; s.fair=f; s.next_fair=w.tick+60
          publish(w,emit,f,'regional_market_fair_opened','村镇集市开市：可自愿购买六份生活物资，按开市当日市场价成交，五日后闭市')
        end
      end
    end
  end
end
function M.candidates(w,actor,list)
  actor=type(actor)=='table' and actor.id or actor
  if w.paused or actor~=SELLER or not w.community then return end
  for _,key in ipairs({'illness','fair'}) do
    local c=w.community[key]
    if c and (c.response=='OPEN' or c.status=='OPEN') and w.tick<c.due_tick and feasible(w,c) then
      list[#list+1]=candidate(c)
    end
  end
end
function M.act(w,request,actor,cand,emit)
  if w.paused then return {ok=false,reason='world_paused'} end
  actor=type(actor)=='table' and actor.id or actor
  if actor~=SELLER then return {ok=false,reason='wrong_actor'} end
  if type(request)~='string' or #request<1 or #request>128 or request:find('%c') or request:sub(1,4)=='evt:' then
    return {ok=false,reason='invalid_request_id'}
  end
  if type(cand)~='table' or type(cand.params)~='table' or cand.params.world_event_module~='community'
    or cand.action_type~='resource_transfer' then return {ok=false,reason='invalid_candidate'} end
  local id=cand.params.effect_id
  local old=w.ledger.by_request_id[request]
  if old then
    if old.actor~=actor or old.effect_id~=id or not old.source or old.source.kind~='decision' then
      return {ok=false,reason='request_id_conflict'}
    end
    return L.commit_atomic(w,{request_id=request,actor=actor,source={kind='decision',id=request}})
  end
  for _,key in ipairs({'illness','fair'}) do
    local c=w.community and w.community[key]
    if c and c.id==id and cand.candidate_id=='cand_'..c.id then
      if w.tick<c.start_tick or w.tick>=c.due_tick or not (c.response=='OPEN' or c.status=='OPEN') then
        return {ok=false,reason='case_closed'}
      end
      return execute(w,c,request,{kind='decision',id=request},emit)
    end
  end
  return {ok=false,reason='unknown_case'}
end
function M.factor(w,facility_id)
  local f=w.facilities[facility_id]
  if f and f.region_id==REGION and active(w) and w.tick>w.community.illness.start_tick then return 0.8 end
  return 1
end
function M.demand(w,region)
  return region==REGION and active(w) and w.tick>w.community.illness.start_tick and 1.1 or 1
end
function M.view(w,viewer)
  if viewer~='player_leader' and viewer~=SELLER and viewer~=BUYER and viewer~='local_agricultural' then return {} end
  local s=w.community; if not s then return {} end
  -- Copies contain only public regional terms; no private case facts or RNG state.
  local result={region=REGION,observed_tick=w.tick}
  for _,key in ipairs({'illness','fair'}) do
    local c=s[key]; if c then result[key]=copy(c) end
  end
  return result
end
return M
