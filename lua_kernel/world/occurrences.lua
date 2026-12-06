-- Independent, bounded event state. The host owns dispatch and public history.
local L = require('ledger.ledger')
local A = require('agents.actions')
local H = require('governance.authority')
local M = {}
local families = {'bumper_harvest','factory_breakdown','domestic_order'}
local function copy(t)
  if type(t)~='table' then return t end
  local out={}; for k,v in pairs(t) do out[k]=copy(v) end; return out
end
local function floor2(n) return math.floor(math.max(0,n)*100+1e-8)/100 end
local function round(n) return math.floor(n*100+0.5)/100 end
local function avail(w,a,r) return L.get_available_balance(w,a,r) end
local function deny(s) return {ok=false,reason=s} end
function M.init(w)
  local seed=tonumber(w.seed) or 1
  local rng=math.floor(seed)%2147483646+1
  local function draw(n) rng=(rng*48271)%2147483647; return rng%n end
  w.occurrences={serial=0,cases={},factory_phase=draw(47),order_phase=draw(23)}
end
local function publish(w,c,stage,text,emit,entry)
  local row=emit({kind='occurrences_'..c.family..'_'..stage,family=c.family,
    summary=text,incident_id=c.id,effect_id=c.id,ledger_id=entry and entry.id,
    cause_event_id=c.cause or c.weather_cause, causes=c.weather_causes, crop_year=c.crop_year, region=c.region}, {c.actor})
  if not c.cause then c.cause=row.id end
end
local function newcase(w,family,actor,days)
  local s=w.occurrences; s.serial=s.serial+1
  local c={id='occurrences:'..family..':'..s.serial,family=family,actor=actor,
    opened=w.tick,due=w.tick+days,status='OPEN'}
  s.cases[family]=c; return c
end
local function candidate(c)
  local harvest=c.family=='bumper_harvest'
  local repair=c.family=='factory_breakdown'
  return {candidate_id='cand_'..c.id,action_type=repair and 'produce_invest' or 'resource_transfer',
    label=harvest and '将本次丰收余粮提前分配给农民（五日后默认发放）' or
      (repair and '消耗维修材料，提前恢复设备（否则八日后自然恢复）' or '提前履行商业补货订单（四日后默认结算）'),
    params={world_event_module='occurrences',effect_id=c.id,receiver=harvest and 'class_farmers' or c.actor,
      facility_id=c.facility,resource=harvest and 'survival_goods' or 'production_goods',amount=c.amount}}
end
local function legal(w,c)
  if not w.agents[c.actor] then return false,'unknown_actor' end
  local cand=candidate(c)
  local ok,why=A.check(w,w.agents[c.actor],cand); if not ok then return ok,why end
  local p=copy(cand.params); p.actor_id=c.actor; p.target_id=p.receiver; p.action_type=cand.action_type
  ok,why=H.check_hard_constraints(w,p); if not ok then return ok,why end
  if c.family=='domestic_order' then
    -- Commercial pool is the existing autonomous market account, not an agent.
    -- Check scoped decrees on both real parties as well as operator self scope.
    p.target_id='admin_commercial_pool'; p.from=c.actor; p.to=p.target_id
    p.fiscal_spend=c.cost; p.resource='money'; p.amount=c.cost
    return H.check_hard_constraints(w,p)
  end
  return true,why
end
local function execute(w,c,request,source,emit)
  if w.paused then return deny('world_paused') end
  if c.status~='OPEN' then return deny('case_closed') end
  local ok,why=legal(w,c); if not ok then return deny(why) end
  local transfers,changes={},{}
  if c.family=='bumper_harvest' then
    if avail(w,c.actor,'survival_goods')<c.amount then return deny('unavailable_surplus') end
    transfers={{from=c.actor,to='class_farmers',resource='survival_goods',amount=c.amount}}
  elseif c.family=='factory_breakdown' then
    local f=w.facilities[c.facility]
    if not f or f.owner_id~=c.actor or f.capacity<=0 then return deny('facility_changed') end
    if avail(w,c.actor,'production_goods')<c.amount then return deny('unavailable_repair_materials') end
    changes={{account=c.actor,resource='production_goods',delta=-c.amount,reason='occurrences_equipment_maintenance'}}
  else
    local f=w.facilities.fac_commercial_hub
    if not f or f.owner_id~='admin_commercial_pool' or f.capacity<=0 or f.input_production_goods<=0 then return deny('buyer_inactive') end
    if w.accounts.admin_commercial_pool.production_goods+c.amount>12 then return deny('buyer_stock_full') end
    if avail(w,c.actor,'production_goods')<c.amount or avail(w,'admin_commercial_pool','money')<c.cost then return deny('order_unfunded') end
    transfers={{from=c.actor,to='admin_commercial_pool',resource='production_goods',amount=c.amount},
      {from='admin_commercial_pool',to=c.actor,resource='money',amount=c.cost}}
  end
  local cand=candidate(c)
  local result=L.commit_atomic(w,{request_id=request,actor=c.actor,target=cand.params.receiver,
    type=cand.action_type,source=source,cause_event_id=c.cause,effect_id=c.id,parent_event_id=c.cause,
    transfers=transfers,mints_burns=changes,authority_ref=why,visibility='private',scope={c.actor},
    conditions={family=c.family},
    summary=cand.label})
  if result.ok and not result.idempotent_hit then
    c.status='SETTLED'
    if c.family=='domestic_order' then
      local rev=w.monthly_acc.revenue_by_account; rev[c.actor]=round((rev[c.actor] or 0)+c.cost)
    end
    publish(w,c,'settled',c.family=='factory_breakdown' and '国企已消耗实际维修材料，设备恢复正常。' or
      (c.family=='bumper_harvest' and '丰收余粮已交付农民。' or '商业补货已完成，货款与货物同步交割。'),emit,result.ledger_entry)
  end
  return result
end
function M.act(w,request,actor,cand,emit)
  if w.paused then return deny('world_paused') end
  if type(request)~='string' or #request==0 or #request>128 or request:find('%c') or request:sub(1,4)=='evt:' then return deny('invalid_request_id') end
  if type(cand)~='table' or type(cand.params)~='table' or cand.params.world_event_module~='occurrences' then return deny('invalid_candidate') end
  local id=cand.params.effect_id
  local old=w.ledger.by_request_id[request]
  if old then
    if old.actor~=actor or old.effect_id~=id or not old.source or old.source.kind~='decision' or cand.candidate_id~='cand_'..tostring(id) then return deny('request_id_conflict') end
    return L.commit_atomic(w,{request_id=request,actor=actor})
  end
  for _,family in ipairs(families) do
    local c=w.occurrences.cases[family]
    if c and c.id==id then
      local expected=candidate(c)
      if actor~=c.actor or cand.candidate_id~=expected.candidate_id or cand.action_type~=expected.action_type then return deny('candidate_mismatch') end
      if w.tick<c.opened or w.tick>=c.due then return deny('outside_response_window') end
      return execute(w,c,request,{kind='decision',id=request},emit)
    end
  end
  return deny('unknown_case')
end
function M.candidates(w,actor,list)
  if w.paused or not w.occurrences then return end
  for _,family in ipairs(families) do
    local c=w.occurrences.cases[family]
    if c and c.actor==actor and c.status=='OPEN' and w.tick>=c.opened and w.tick<c.due and legal(w,c) then list[#list+1]=candidate(c) end
  end
end
function M.factor(w,id)
  local c=w.occurrences and w.occurrences.cases.factory_breakdown
  if c and c.status=='OPEN' and c.facility==id and w.tick>=c.opened and w.tick<c.due then return 0.5 end
  return 1
end
function M.view(w,viewer)
  local out={}
  if not w.occurrences then return out end
  for _,family in ipairs(families) do
    local c=w.occurrences.cases[family]
    if c and (viewer==c.actor or viewer=='player_leader') then out[#out+1]=copy(c) end
  end
  return out
end
-- Complete days only; missing days contribute zero. Canonical production
-- receipts must also be present in the committed ledger, not just its index.
function M.harvest_production(w,f,day)
  local total,used,ids=0,0,{}
  if not f or f.region_id~='agricultural' or f.output_resource~='survival_goods' then return 0,0,ids end
  local entries={}; for _,e in ipairs(w.ledger.entries) do entries[e]=true end
  for tick=day-60,day-1 do
    local e=w.ledger.by_request_id['production_'..f.id..tick]
    if e and entries[e] and e.request_id=='production_'..f.id..tick and e.status=='COMMITTED' and e.tick==tick
      and e.actor==f.owner_id and e.target==f.region_id and e.type=='produce_invest'
      and e.authority_ref=='facility_operation' then
      local output=0
      for _,mb in ipairs(e.mints_burns or {}) do
        if mb.account==f.owner_id and mb.reason=='facility_output' and mb.resource=='survival_goods' and mb.delta>0 then output=output+mb.delta end
        if mb.account==f.owner_id and mb.reason=='facility_input' and mb.resource=='production_goods' and mb.delta<0 then used=used-mb.delta end
      end
      if output>0 then total=total+output; ids[#ids+1]=e.id end
    end
  end
  return round(total),round(used),ids
end
function M.step(w,emit)
  if w.paused then return end
  local s=w.occurrences
  if not s or s.last_tick==w.tick then return end
  s.last_tick=w.tick
  for _,family in ipairs(families) do
    local c=s.cases[family]
    if c and c.status=='OPEN' and w.tick>=c.due then
      if family=='factory_breakdown' then
        c.status='RECOVERED'; publish(w,c,'recovered','设备停机检查期结束，恢复正常产能。',emit)
      else
        local request='evt:occurrences:settle:'..c.id
        local result=execute(w,c,request,{kind='event',id=request},emit)
        if not result.ok then c.status='FAILED'; publish(w,c,'failed','订单到期未通过权限、库存或资金复核，已终止。',emit) end
      end
    end
  end
  local f=w.facilities.fac_agri_farm
  local crop=require('world.seasons').harvest(w)
  -- Only one real autumn crop per agricultural region and crop year. Weather
  -- selects the outcome before the inventory and actual-production checks.
  if crop and crop.region=='agricultural' and crop.day==w.tick and crop.outcome=='bumper' and not crop.drought and not crop.heavy_flood and f and f.owner_id=='ministry_agriculture' and f.output_resource=='survival_goods' and f.capacity>0 then
    local request='evt:occurrences:harvest:'..crop.year..':'..f.id
    if w.ledger.by_request_id[request] then return end
    local produced,used,production_ids=M.harvest_production(w,f,crop.day)
    local amount=math.min(round(produced*0.15),floor2(f.output_base*120-w.accounts[f.owner_id].survival_goods))
    if produced>0 and amount>0 then
      local c=newcase(w,'bumper_harvest',f.owner_id,5); c.amount=amount; c.facility=f.id
      c.production=produced; c.input_used=used
      c.crop_year=crop.year; c.region=crop.region; c.weather_cause=crop.cause_event_id; c.weather_causes=copy(crop.causes or {})
      local r=L.commit_atomic(w,{request_id=request,actor=c.actor,target=c.actor,type='produce_invest',
        source={kind='event',id=request},effect_id=c.id,cause_event_id=crop.cause_event_id or c.id,
        conditions={crop_year=crop.year,facility_id=f.id,production_days=60,production_total=produced,production_ledger_ids=production_ids},
        mints_burns={{account=c.actor,resource='survival_goods',delta=amount,reason='occurrences_bumper_crop'}},
        summary='收获日前完整60日真实生产入账的15%作为季节性额外实收，受物理仓容限制。'})
      if r.ok then
        w.monthly_acc.agricultural_output=round(w.monthly_acc.agricultural_output+amount)
        w.macro.agricultural_output=round(w.macro.agricultural_output+amount)
        publish(w,c,'opened','粮食丰收，额外实收 '..amount..' 单位；五日内可提前分配给农民。',emit,r.ledger_entry)
      else s.cases.bumper_harvest=nil end
    else
      emit({kind='harvest_capacity_limited',family='harvest_capacity_limited',region=crop.region,
        crop_year=crop.year,cause_event_id=crop.cause_event_id,causes=crop.causes,
        summary='秋季长势有利，但此前60日缺少真实生产入账或物理剩余仓容，本次没有额外入库。'}, {f.owner_id})
    end
  end
  f=w.facilities.fac_state_factory
  if w.tick%47==s.factory_phase and f and f.owner_id=='soe_enterprise' and f.capacity>0 and f.utilization>0 and f.input_production_goods>0 and f.output_base>0 and avail(w,f.owner_id,'production_goods')>0 then
    local c=newcase(w,'factory_breakdown',f.owner_id,8); c.facility=f.id
    c.amount=math.max(0.01,floor2(math.min(6,f.input_production_goods*math.min(4,f.capacity/60))))
    publish(w,c,'opened','国企设备故障，产能暂降至五成；可消耗 '..c.amount..' 单位生产资料提前维修，八日后自动恢复。',emit)
  end
  f=w.facilities.fac_commercial_hub
  if w.tick%23==s.order_phase and f and f.owner_id=='admin_commercial_pool' and f.capacity>0 and f.input_production_goods>0 then
    local price=round(math.max(0.6,math.min(2.4,1.2*w.macro.price_index)))
    local qty=floor2(math.min(3,12-w.accounts.admin_commercial_pool.production_goods,
      avail(w,'soe_enterprise','production_goods'),avail(w,'admin_commercial_pool','money')/price))
    if qty>0 and round(qty*price)>0 then
      local c=newcase(w,'domestic_order','soe_enterprise',4); c.amount=qty; c.price=price; c.cost=round(qty*price)
      publish(w,c,'opened','商业流通池订购 '..qty..' 单位生产资料，总价 '..c.cost..'；四日后默认交割，可提前履约。',emit)
    end
  end
end
return M
