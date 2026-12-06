-- Host calls step AFTER resource/payroll settlement. No host wiring here.
local M = {}
local L = require('ledger.ledger')
local H = require('governance.authority')
local S = require('world.seasons')
local regions = {'industrial','agricultural','admin_commercial'}
local names={industrial='工业区',agricultural='农业区',admin_commercial='行政商业区'}
local homes = {industrial='class_workers', agricultural='class_farmers',admin_commercial='admin_commercial_pool'}
local function copy(x)
  if type(x)~='table' then return x end
  local t={}; for k,v in pairs(x) do t[k]=copy(v) end; return t
end
local function floor2(x) return math.floor(math.max(0,x)*100+1e-7)/100 end
local function deny(r) return {ok=false,reason=r} end
local function avail(w,a) return L.get_available_balance(w,a,'survival_goods') end
function M.init(w)
  if w.national_food then return end
  w.national_food={enabled=true,disabled={},last_tick=-1,clock=0,serial=0,
    streak={},cases={},seen={},cooldown={},active={},observations={},history={},requests={}}
end
-- Saved with the world; missing fields use defaults for older saves.
local defaults={harvest_bonus_days=5,harvest_window_days=30,relief_days=6,
  relief_min_days=1,leader_wait_days=3}
local function param(w,k) return defaults[k] end
local function enabled(s,f) return s.enabled and not s.disabled[f] end
local function post(w,c,kind,summary,evidence,emit,ledger)
  local row={audience='leadership',family=c.family,kind=kind,incident_id=c.id,
    affected_regions=copy(c.regions),summary=summary,evidence=copy(evidence),
    cause_event_id=c.cause,ledger_id=ledger}
  local wakes={}; for _,id in ipairs({'player_leader','ministry_agriculture','ministry_finance'}) do
    if w.agents[id] then wakes[#wakes+1]=id end
  end
  c.proofs=c.proofs or {}; c.proofs[kind]={ledger_id=ledger,evidence=copy(evidence)}
  local inserted=emit(row,wakes)
  if not c.cause and inserted then c.cause=inserted.id end
  local hist=w.national_food.history; hist[#hist+1]=copy(row)
  if #hist>32 then table.remove(hist,1) end
end
local function newcase(w,f,rs)
  local s=w.national_food; s.serial=s.serial+1
  local c={id='national_food:'..f..':'..s.serial,family=f,regions=copy(rs),status='OPEN',recovery=0}
  s.cases[c.id]=c; return c
end
local function sample(w)
  local out={}; local population=0
  for _,id in ipairs(regions) do
    local r=w.regions[id]
    if r and w.accounts[homes[id]] then
      local need=r.daily_food_requirement or 0
      local gap=math.min(need,math.max(0,r.food_shortage or 0))
      out[id]={population=r.population,need=need,gap=gap,
        ratio=need>0 and gap/need or 0,stock=avail(w,homes[id])}
      population=population+r.population
    end
  end
  return out,population
end
local function allocation(w,c)
  local data=sample(w); local gaps,total,need={},0,0
  local horizon=param(w,'relief_days')
  for _,id in ipairs(c.regions) do
    local d=data[id]
    -- Severity scales the six-day target; existing unlocked local food offsets
    -- it. Surplus in another region is never treated as public relief stock.
    local n=d and floor2(math.max(0,d.gap*horizon-d.stock)) or 0
    if n>0 then
      gaps[#gaps+1]={region=id,gap=n,need=d.need}; total=total+n; need=need+d.need
    end
  end
  if #gaps~=1 then return nil end
  local budget=floor2(math.min(total,avail(w,'national_treasury')))
  if budget<need*param(w,'relief_min_days') then return nil end
  local transfers,benefits,paid={},{},0
  for _,g in ipairs(gaps) do
    local n=floor2(budget*g.gap/total)
    if n<g.need*0.25 then return nil end
    transfers[#transfers+1]={from='national_treasury',to=homes[g.region],resource='survival_goods',amount=n}
    benefits[g.region]=n; paid=paid+n
  end
  if paid+1e-7<need*param(w,'relief_min_days') then return nil end
  return transfers,benefits,{target_days=horizon,total_delivered=paid,
    region_count=#gaps,effective_gap=total,affected_daily_need=need,
    equivalent_ration_days=paid/need,unit='survival_goods游戏单位'}
end

local function legal(w,actor,transfers)
  if actor~='player_leader' and actor~='ministry_finance' then return false,'wrong_actor' end
  -- A finance office alone is not ownership of the treasury: require an
  -- actual authority edge/grant. Missing authority leaves the case pending.
  local ok,ref=H.check_permission(w,actor,'resource_transfer','national_treasury')
  if not ok then return false,ref end
  for _,tr in ipairs(transfers) do
    ok,ref=H.check_permission(w,actor,'resource_transfer',tr.to)
    if not ok then return false,ref end
    for _,rid in ipairs(regions) do if homes[rid]==tr.to then
      ok,ref=H.check_hard_constraints(w,{actor_id=actor,target_id=tr.to,
        region_id=rid,action_type='resource_transfer',from=tr.from,to=tr.to,
        resource=tr.resource,amount=tr.amount})
      if not ok then return false,ref end
    end end
  end
  return true,ref
end
local function decide(w,actor,cmd,emit,internal)
  local s=w.national_food
  if w.paused then return deny('world_paused') end
  if not s or not enabled(s,'national_food_crisis') then return deny('disabled') end
  if type(cmd)~='table' then return deny('invalid_command') end
  for k in pairs(cmd) do
    if k~='type' and k~='case_id' and k~='choice_id' and k~='request_id' then return deny('unexpected_field') end
  end
  if cmd.type~='national_event_decision' or (cmd.choice_id~='relief' and cmd.choice_id~='defer') then return deny('invalid_choice') end
  local req=cmd.request_id
  if type(req)~='string' or #req==0 or #req>128 or req:find('%c') then return deny('invalid_request_id') end
  if not internal and L.external_request_error(w,req) then return deny('reserved_request_id') end
  local old=s.requests[req]
  if old then
    if old.actor~=actor or old.case_id~=cmd.case_id or old.choice_id~=cmd.choice_id then return deny('request_id_conflict') end
    local result=copy(old.result); result.idempotent_hit=true; return result
  end
  if w.ledger.by_request_id[req] then return deny('request_id_conflict') end
  local c=s.cases[cmd.case_id]
  if not c or c.family~='national_food_crisis' or c.status~='OPEN' or c.decided then return deny('case_closed') end
  if actor~='player_leader' and actor~='ministry_finance' then return deny('wrong_actor') end
  if actor=='ministry_finance' and s.clock<(c.decision_after or math.huge) then return deny('leader_choice_window') end
  local result
  if cmd.choice_id=='defer' then
    if actor~='player_leader' then return deny('wrong_actor') end
    result={ok=true,status='DEFERRED'}
  else
    local transfers,benefits,evidence=allocation(w,c)
    if not transfers then return deny('insufficient_effective_gap_or_stock') end
    local ok,ref=legal(w,actor,transfers); if not ok then return deny(ref) end
    if type(emit)~='function' then return deny('missing_public_emitter') end
    result=L.commit_atomic(w,{request_id=req,actor=actor,type='resource_transfer',
      source={kind=internal and 'event' or 'decision',id=req},effect_id=c.id,
      cause_event_id=c.cause,authority_ref=ref,transfers=transfers,
      visibility='private',scope={actor},summary=names[c.regions[1]]..'粮食保供：按有效缺口拨付国库可用粮。'})
    if not result.ok then return result end
    result={ok=true,ledger_id=result.ledger_entry.id,benefits=benefits}
    c.relief_request=req; c.relief_ledger=result.ledger_id; c.decided='relief'
    evidence.realized=true
    post(w,c,'relief_settled',string.format('%s粮食保供危机：已实交%.2f单位口粮，折合当地%.2f天需求；按六日缺口扣除当地可用存粮核定，本案不重复拨粮。',
      names[c.regions[1]],evidence.total_delivered,evidence.equivalent_ration_days),evidence,emit,result.ledger_id)
  end
  c.decided=cmd.choice_id
  s.requests[req]={actor=actor,case_id=c.id,choice_id=cmd.choice_id,result=copy(result)}
  return result
end
function M.command(w,cmd,emit) return decide(w,'player_leader',cmd,emit,false) end
local function ordered(s)
  local ids={}; for id in pairs(s.cases) do ids[#ids+1]=id end; table.sort(ids); return ids
end
function M.candidates(w,actor,list)
  list=list or {}; actor=type(actor)=='table' and actor.id or actor
  local s=w.national_food
  if w.paused or not s or not enabled(s,'national_food_crisis') then return list end
  for _,id in ipairs(ordered(s)) do local c=s.cases[id]
    if c.family=='national_food_crisis' and c.status=='OPEN' and not c.decided then
      local tr=allocation(w,c)
      if tr and (actor~='ministry_finance' or s.clock>=c.decision_after) and legal(w,actor,tr) then
        list[#list+1]={candidate_id='cand_'..c.id,action_type='resource_transfer',
          label=names[c.regions[1]]..'：按实际缺口拨粮',
          params={world_event_module='national_food',case_id=c.id,choice_id='relief'}}
      end
      if actor=='player_leader' then
        list[#list+1]={candidate_id='cand_'..c.id..':defer',action_type='admin_execution',
          label=names[c.regions[1]]..'：暂缓本案拨粮',
          params={world_event_module='national_food',case_id=c.id,choice_id='defer'}}
      end
    end
  end
  return list
end
function M.act(w,request,actor,cand,emit)
  actor=type(actor)=='table' and actor.id or actor
  if type(cand)~='table' or type(cand.params)~='table' then return deny('invalid_candidate') end
  local p=cand.params
  for k in pairs(p) do if k~='world_event_module' and k~='case_id' and k~='choice_id' then return deny('invalid_candidate') end end
  if p.world_event_module~='national_food' or (p.choice_id~='relief' and p.choice_id~='defer') or type(p.case_id)~='string'
    or cand.candidate_id~='cand_'..p.case_id..(p.choice_id=='defer' and ':defer' or '') or cand.action_type~=(p.choice_id=='defer' and 'admin_execution' or 'resource_transfer') then return deny('invalid_candidate') end
  return decide(w,actor,{type='national_event_decision',case_id=p.case_id,choice_id=p.choice_id,request_id=request},emit,false)
end
function M.view(w,viewer)
  local s=w.national_food; if not s then return {} end
  return {enabled=s.enabled,history=copy(s.history),candidates=M.candidates(w,viewer,{})}
end
local function crisis(w,s,emit)
  local f='national_food_crisis'; if not enabled(s,f) then return end
  s.active=type(s.active)=='table' and s.active or {}; s.observations=s.observations or {}
  local data=sample(w)
  for _,rid in ipairs(regions) do
    local d=data[rid]
    local obs=s.observations[rid] or {}; s.observations[rid]=obs
    if not obs[#obs] or obs[#obs].tick~=w.tick-1 then
      obs={}; s.observations[rid]=obs
      local previous=s.cases[s.active[rid]]; if previous then previous.recovery=0 end
    end
    obs[#obs+1]={tick=w.tick,need=d and d.need or 0,gap=d and d.gap or 0,stock=d and d.stock or 0}
    if #obs>3 then table.remove(obs,1) end
    s.streak[rid]=d and d.ratio>=0.25 and (#obs==1 and 1 or (s.streak[rid] or 0)+1) or 0
    local c=s.cases[s.active[rid]]
    if c and c.status=='OPEN' then
      local recovered=d and d.need>0 and d.gap==0 and d.stock>=2*d.need
      c.recovery=recovered and c.recovery+1 or 0
      if c.recovery>=3 then
        c.status='RECOVERED'; c.recovery_observations=copy(obs); s.cooldown[rid]=s.clock+30
        post(w,c,'recovered',names[rid]..'粮食保供危机解除：连续三日无口粮缺口且可用存粮达到两日需求。',
          {realized=true,recovery_days=3,minimum_reserve_days=2},emit)
      elseif not c.decided and s.clock>=c.decision_after then
        decide(w,'ministry_finance',{type='national_event_decision',case_id=c.id,
          choice_id='relief',request_id='evt:national_food:relief:'..c.id},emit,true)
      end
    elseif s.streak[rid]>=3 and s.clock>=(s.cooldown[rid] or 0) then
      c=newcase(w,f,{rid}); s.active[rid]=c.id; c.opened_observations=copy(obs)
      c.decision_after=s.clock+param(w,'leader_wait_days')
      post(w,c,'opened',names[rid]..'粮食保供危机：当地连续三日实际口粮缺口各达25%；领导可拨粮或暂缓，三日等候期后财政部依法尝试。',
        {realized=true,consecutive_days=3,minimum_shortage_ratio=0.25,leader_wait_days=3,relief_target_days=6},emit)
    end
  end
end
local function committed(w,e)
  if not e or e.status~='COMMITTED' or w.ledger.by_request_id[e.request_id]~=e then return false end
  for _,v in ipairs(w.ledger.entries) do if v==e then return true end end
  return false
end
function M.harvest_evidence(w)
  if not w.national_food then return end
  local h=S.harvest(w)
  if not h or h.region~='agricultural' or h.outcome~='bumper' or h.drought or h.heavy_flood
    or w.tick<h.day or w.tick>h.day+30 then return end
  local f=w.facilities.fac_agri_farm
  if not f or f.region_id~='agricultural' or f.owner_id~='ministry_agriculture'
    or f.output_resource~='survival_goods' or f.capacity<=0 then return end
  local production=require('world.occurrences').harvest_production(w,f,h.day)
  local req='evt:occurrences:harvest:'..h.year..':'..f.id
  local e=w.ledger.by_request_id[req]
  local c=w.occurrences and w.occurrences.cases.bumper_harvest
  if not committed(w,e) or not c or e.effect_id~=c.id or c.crop_year~=h.year or c.facility~=f.id
    or c.region~='agricultural' or e.tick~=h.day or e.actor~=f.owner_id or e.target~=f.owner_id
    or e.type~='produce_invest' or not e.source or e.source.kind~='event' or e.source.id~=req
    or e.conditions.crop_year~=h.year or e.conditions.facility_id~=f.id
    or e.conditions.production_days~=60 or e.conditions.production_total~=production then return end
  local mb=(e.mints_burns or {})[1]
  if #(e.mints_burns or {})~=1 or #(e.transfers or {})~=0 or not mb
    or mb.account~=f.owner_id or mb.resource~='survival_goods' or mb.reason~='occurrences_bumper_crop' then return end
  local bonus=mb.delta
  if type(bonus)~='number' or bonus<=0 or bonus~=c.amount or bonus>math.floor(production*0.15*100+0.5)/100 then return end
  -- Reconstruct the inventory immediately after this receipt from real ledger deltas.
  local stock=w.accounts[f.owner_id].survival_goods; local after=false
  for _,entry in ipairs(w.ledger.entries) do
    if after and entry.status=='COMMITTED' then stock=stock-(((entry.resource_delta or {})[f.owner_id] or {}).survival_goods or 0) end
    if entry==e then after=true end
  end
  if stock+1e-7<bonus or stock>f.output_base*120+1e-7 then return end
  local r=w.regions.agricultural; local daily=r and r.population*0.003 or 0
  if daily<=0 or bonus+1e-7<daily*5 then return end
  return {realized=true,harvest_bonus=bonus,harvest_ration_days=bonus/daily,
    required_harvest_bonus=daily*5,production_total=production,production_window_days=60,
    origin_region='agricultural',region_count=1,harvest_ledger_id=e.id}
end
local function harvest(w,s,emit)
  local f='national_harvest'; if not enabled(s,f) then return end
  local h=S.harvest(w); if not h then return end
  local key='harvest:'..h.year
  if s.seen[key] or s.clock<(s.cooldown[f] or 0) then return end
  local v=M.harvest_evidence(w); if not v then return end
  local c=newcase(w,f,{'agricultural'}); c.status='SETTLED'; c.cause=h.cause_event_id
  c.harvest_ledger=v.harvest_ledger_id
  s.seen[key]=true; s.cooldown[f]=s.clock+90
  post(w,c,'settled',string.format('农业区秋粮丰收：实际额外入库%.2f单位，折合当地%.2f天基础口粮；依据此前60日实产的15%%并受库容限制。后续贸易按实际交易另行记账。',
    v.harvest_bonus,v.harvest_ration_days),v,emit,v.harvest_ledger_id)
end
function M.owns(w,id) return w.national_food and w.national_food.cases[id]~=nil or false end
function M.public_evidence(w,row)
  if type(row)~='table' or row.audience~='leadership' or not M.owns(w,row.incident_id) then return end
  local c=w.national_food.cases[row.incident_id]; local rid=c.regions[1]
  if not w.regions[rid] or #c.regions~=1 or row.family~=c.family or type(row.affected_regions)~='table'
    or #row.affected_regions~=1 or row.affected_regions[1]~=rid then return end
  for k in pairs(row.affected_regions) do if k~=1 then return end end
  local proof=c.proofs and c.proofs[row.kind]
  if not proof or row.ledger_id~=proof.ledger_id then return end
  local v
  if c.family=='national_harvest' and row.kind=='settled' and c.status=='SETTLED' then
    v=M.harvest_evidence(w)
    if not v or v.harvest_ledger_id~=c.harvest_ledger then return end
  elseif c.family=='national_food_crisis' then
    if row.kind=='opened' or row.kind=='recovered' then
      local obs=row.kind=='opened' and c.opened_observations or c.recovery_observations
      if not obs or #obs~=3 or (row.kind=='recovered' and c.status~='RECOVERED') then return end
      for i,d in ipairs(obs) do
        if d.tick>w.tick or d.need<=0 or (i>1 and d.tick~=obs[i-1].tick+1) then return end
        if row.kind=='opened' then if d.gap/d.need<0.25 then return end
        elseif d.gap~=0 or d.stock<2*d.need then return end
      end
      v=row.kind=='opened' and {consecutive_days=3,minimum_shortage_ratio=0.25} or {recovery_days=3,minimum_reserve_days=2}
    elseif row.kind=='relief_settled' and c.decided=='relief' then
      local e=w.ledger.by_request_id[c.relief_request]
      if not committed(w,e) or e.id~=c.relief_ledger or e.effect_id~=c.id or e.type~='resource_transfer'
        or not e.source or e.source.id~=c.relief_request or (e.source.kind~='event' and e.source.kind~='decision')
        or (e.actor~='player_leader' and e.actor~='ministry_finance') or #(e.transfers or {})~=1
        or #(e.mints_burns or {})~=0 then return end
      local tr=e.transfers[1]
      if tr.from~='national_treasury' or tr.to~=homes[rid] or tr.resource~='survival_goods'
        or tr.amount<=0 or tr.amount~=proof.evidence.total_delivered then return end
      v={total_delivered=tr.amount,region_count=1,target_days=6}
    end
  end
  if not v then return end
  return {status=c.status,stage=c.id..':'..row.kind,assessment='observed',
    severity=(row.kind=='opened' or row.kind=='settled') and 'major' or 'development',evidence=v}
end
function M.step(w,emit)
  local s=assert(w.national_food,'national_food.init required')
  if w.paused or not s.enabled or w.tick<=s.last_tick then return end
  assert(type(emit)=='function','public emitter required')
  if s.last_tick>=0 and w.tick~=s.last_tick+1 then s.streak={}; for _,c in pairs(s.cases) do c.recovery=0 end end
  s.last_tick=w.tick; s.clock=s.clock+1
  crisis(w,s,emit); harvest(w,s,emit)
end
return M
