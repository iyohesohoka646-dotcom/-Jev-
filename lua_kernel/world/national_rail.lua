-- Independent finite regional capital projects. No runtime wiring or new accounts here.
local L = require('ledger.ledger')
local A = require('governance.authority')
local V = require('governance.validation')
local M = {}
local lines={{id='trunk_railway:industrial-agricultural:v1',regions={'industrial','agricultural'},name='工业区—农业区'},
  {id='trunk_railway:agricultural-admin_commercial:v1',regions={'agricultural','admin_commercial'},name='农业区—行政商业区'}}
local labels = {approve='批准：锁定9国库货币及4自有材料，施工18日',defer='暂缓：不新增支出',resume='复工：继续已批准工程',cancel='撤项：仅解除本项目未支用预留，不退款、不授予运能'}
local function no(s) return {ok=false,reason=s} end
local function actor(a) return type(a)=='table' and a.id or a end
local function enabled(w) return w.national_rail and w.national_rail.enabled~=false end
local function choices(c)
  if c.status=='PROPOSED' then return {'approve','defer'} end
  if c.status=='STOPPED' then return {'resume','defer','cancel'} end
  return {}
end
local function candidate(c,ch)
  return {candidate_id=c.id..':'..ch,action_type='budget_allocation',label=labels[ch],
    params={world_event_module='national_rail',case_id=c.id,choice_id=ch,receiver='ministry_finance'}}
end
local function equal(a,b)
  if type(a)~=type(b) then return false end
  if type(a)~='table' then return a==b end
  for k,v in pairs(a) do if not equal(v,b[k]) then return false end end
  for k in pairs(b) do if a[k]==nil then return false end end
  return true
end
local function policy(w,who,c,choice)
  if who~='player_leader' and who~='ministry_finance' then return false,'unauthorized_actor' end
  -- Existing fiscal office approval edges authorize this finite project only;
  -- no generic transfer permission is granted to its approving actor.
  local ministries=c.regions[1]=='industrial' and {'ministry_industry','ministry_agriculture'} or {'ministry_agriculture'}
  for _,ministry in ipairs(ministries) do
    local ok,why=A.check_permission(w,who,'budget_allocation',ministry)
    if not ok then return false,why end
  end
  -- Releasing this project's holds and deferring spend are not disbursements.
  if choice=='cancel' or choice=='defer' then return true end
  -- Authority infers a payee's home region. Construction scope is the line's
  -- endpoints, not the contractor's registered address. Preserve agent-scoped
  -- restrictions and intersect only explicit geographic scopes with this line.
  local bounded={}
  for _,d in ipairs(w.decrees.list) do
    local scope=d.scope or {}; local rs={}
    for _,rid in ipairs(scope.regions or {}) do
      for _,endpoint in ipairs(c.regions) do if rid==endpoint then rs[#rs+1]=rid end end
    end
    if #(scope.regions or {})==0 or #rs>0 or #(scope.agents or {})>0 then
      local item=V.copy(d); item.scope=V.copy(scope); item.scope.regions=rs; bounded[#bounded+1]=item
    end
  end
  local scoped=setmetatable({decrees={list=bounded}},{__index=w})
  -- Evaluate actual payees and all endpoints with the existing constraint engine.
  for _,target in ipairs({'class_workers','private_enterprise','national_treasury','ministry_finance'}) do
    local ok,why
    for _,rid in ipairs(c.regions) do
      for _,kind in ipairs({'budget_allocation','resource_transfer','produce_invest'}) do
        ok,why=A.check_hard_constraints(scoped,{actor_id=who,action_type=kind,target_id=target,
          receiver=target,region=rid,region_id=rid,from='national_treasury',to=target,
          resource='money',amount=9,fiscal_spend=9})
        if not ok then return false,why end
      end
    end
  end
  return true
end
local function evidence(w,c)
  return {study=V.copy(c.study),status=c.status,completed_days=c.days,
    segments={{from=c.regions[1],to=c.regions[2],days=18,status=c.segments[1].status}},
    project_id=c.line_id or c.id,blocked_days=c.blocked_days or 0,last_blocked_tick=c.last_blocked_tick,
    deferred_reason=c.deferred_reason,deferred_tick=c.deferred_tick,cancelled_tick=c.cancelled_tick,
    budget_total=9,materials_total=4,paid=c.stage*9,materials_consumed=c.stage*4,
    capacity_realized=c.status=='OPEN',expected_raw_limit=c.regions[1]=='industrial' and 1.6 or nil,expected_food_limit=2.4,
    statement='运能为运输约束；实际成交仍由需求、货源和自愿付款共同决定。'}
end
local function announce(w,c,emit,kind,summary,ledger)
  local event={audience='leadership',family='national_railway',kind=kind,incident_id=c.id,
    affected_regions=V.copy(c.regions),summary=summary,evidence=evidence(w,c),ledger_id=ledger,
    cause_event_id=c.last_event}
  event.summary=c.name..'干线：'..summary
  c.revision=(c.revision or 0)+1; c.published_status=c.status
  c.public_row=V.copy(event)
  local result=emit(event,{'player_leader','ministry_finance'})
  if type(result)=='string' then c.last_event=result
  elseif type(result)=='table' then c.last_event=result.id or result.event_id or c.last_event end
end
function M.init(w)
  if not w.national_rail then w.national_rail={enabled=true,clock=0,last_tick=w.tick,requests={},cases={},order={}} end
end
local function study(w,c)
  local pop,transport={},{}
  for _,rid in ipairs(c.regions) do
    local r=w.regions[rid]; if not r or r.population<=0 then return end
    pop[rid]=r.population; transport[rid]=r.transport_capacity
  end
  local supply,outputs={},{}
  local total=0
  for _,rid in ipairs(c.regions) do
    local fid=({industrial='fac_state_factory',agricultural='fac_agri_farm',admin_commercial='fac_commercial_hub'})[rid]
    local f=w.facilities[fid]
    if not f or f.region_id~=rid or f.output_base<=0 then return end
    total=total+pop[rid]; outputs[rid]=f.output_base
    if f.output_resource~='money' then
      supply[rid]=L.get_available_balance(w,f.owner_id,f.output_resource)
      if supply[rid]<=0 then return end
    end
  end
  if total<500 then return end
  return {observed_tick=w.tick,population=pop,existing_transport_capacity=transport,
    facility_output_base=outputs,basis='本线两端地区人口和生产设施支持运输改善预期；实绩以通车与交易凭证核验。'}
end

local function defer(w,c,reason)
  c.status='DEFERRED'; c.deferred_reason=reason; c.deferred_tick=w.tick
end
local function changed(before,after)
  -- Keep the proposal's observation baseline across quiet days. Stocks and time
  -- alone are not grounds for repeatedly reopening a deferred physical line.
  for _,key in ipairs({'population','existing_transport_capacity','facility_output_base'}) do
    for rid,value in pairs(before[key] or {}) do
      local now=after[key][rid]
      if now and now~=value and math.abs(now-value)>=math.abs(value)*0.25 then return true end
    end
  end
  return false
end
local function current(s,line)
  return s.cases[(s.current_cases or {})[line.id] or line.id]
end
local function holds(w,c)
  for _,p in ipairs({{c.money,'money',9-c.stage*9},{c.material,'production_goods',4-c.stage*4}}) do
    local h=w.ledger.res_by_id[p[1]]
    if not h or h.status~='LOCKED' or h.account_id~='national_treasury' or h.resource~=p[2]
      or h.target_id~=c.id or h.purpose~=(p[2]=='money' and 'national_rail_money' or 'national_rail_material')
      or h.remaining_amount~=p[3] or w.accounts.national_treasury[p[2]]<L.get_locked_amount(w,'national_treasury',p[2]) then return false end
  end
  return true
end
local function decide(w,request,who,ch,emit,c)
  local s=w.national_rail
  if w.paused or not enabled(w) then return no('frozen') end
  if who~='player_leader' and who~='ministry_finance' then return no('unauthorized_actor') end
  if type(request)~='string' or #request==0 or #request>128 or request:find('%c')
    or L.external_request_error(w,request) then return no('invalid_request_id') end
  local old=s.requests[request]
  if old then
    if old.actor~=who or old.choice~=ch or old.case_id~=c.id then return no('request_id_conflict') end
    return {ok=true,idempotent_hit=true,status=old.status}
  end
  if w.ledger.by_request_id[request] then return no('request_id_conflict') end
  local found=false; for _,v in ipairs(choices(c)) do if ch==v then found=true end end
  if not found or (c.status=='PROPOSED' and s.clock>=c.deadline) then return no('decision_closed') end
  local permitted,reason=policy(w,who,c,ch); if not permitted then return no(reason) end
  local first,sequence,proposed_money,proposed_material
  -- During this synchronous command only the two just-created, unpublished holds
  -- can follow first. A failed receipt must leave the decision open for retry.
  local function rollback_new_holds()
    if not first then return end
    local l=w.ledger
    for i=#l.reservations,first+1,-1 do
      l.res_by_id[l.reservations[i].id]=nil; l.reservations[i]=nil
    end
    l.res_seq=sequence
  end
  if ch=='cancel' then
    for _,p in ipairs({{c.money,'money','national_rail_money'},{c.material,'production_goods','national_rail_material'}}) do
      local h=w.ledger.res_by_id[p[1]]
      if h and h.status=='LOCKED' and (h.account_id~='national_treasury'
        or h.resource~=p[2] or h.purpose~=p[3] or h.target_id~=c.id) then return no('project_reservation_mismatch') end
    end
  elseif ch=='approve' then
    if L.get_available_balance(w,'national_treasury','money')<9 or
      L.get_available_balance(w,'national_treasury','production_goods')<4 then return no('insufficient_available_project_resources') end
    first,sequence=#w.ledger.reservations,w.ledger.res_seq
    local m,err=L.create_reservation(w,{account_id='national_treasury',resource='money',amount=9,
      purpose='national_rail_money',owner_id=who,target_id=c.id,request_id=c.id})
    if not m then return no(err) end
    local g,e=L.create_reservation(w,{account_id='national_treasury',resource='production_goods',amount=4,
      purpose='national_rail_material',owner_id=who,target_id=c.id,request_id=c.id})
    if not g then rollback_new_holds(); return no(e) end
    proposed_money,proposed_material=m.id,g.id
  elseif ch=='resume' then
    if s.clock<(c.resume_after or 0) then return no('resume_cooldown') end
    if not holds(w,c) then return no('project_reservation_unavailable') end
  end
  local receipt=L.commit_atomic(w,{request_id=request,actor=who,target='ministry_finance',type='budget_allocation',
    source={kind='decision',id=request},effect_id=c.id..':'..ch,authority_ref='trunk_rail_decision',
    conditions={family='national_railway',case_id=c.id,choice_id=ch},transfers={},visibility='public',summary=c.name..'干线：'..labels[ch]})
  if not receipt.ok or receipt.idempotent_hit then rollback_new_holds(); return receipt.ok and no('request_id_conflict') or receipt end
  if ch=='defer' then
    if c.status=='PROPOSED' then defer(w,c,'regional_decision')
    else c.deadline=s.clock+10; c.resume_after=s.clock+10 end
  elseif ch=='cancel' then
    for _,id in ipairs({c.money,c.material}) do
      local h=w.ledger.res_by_id[id]
      if h and h.status=='LOCKED' then L.release_reservation(w,id) end
    end
    c.status='CANCELLED'; c.cancelled_tick=w.tick
    announce(w,c,emit,'railway_cancelled','本段撤项，仅释放未支用的预留款和材料，运力保持原状。')
  elseif ch=='approve' then
    c.money=proposed_money; c.material=proposed_material; c.approver=who; c.status='BUILDING'; c.started_tick=w.tick
  else
    c.status='BUILDING'; c.approver=who
    announce(w,c,emit,'railway_resumed','本段复工，预算和材料预留均已核验；原有进度继续累计，通车后提升运力。')
  end
  s.requests[request]={actor=who,choice=ch,status=c.status,case_id=c.id}
  return {ok=true,status=c.status,case_id=c.id}
end
function M.owns(w,id)
  return w.national_rail and w.national_rail.cases and w.national_rail.cases[id]~=nil or false
end
function M.command(w,cmd,emit)
  if type(cmd)~='table' or cmd.type~='national_event_decision' or not M.owns(w,cmd.case_id) then return nil end
  if not V.keys(cmd,{type=true,case_id=true,choice_id=true,request_id=true}) then return no('unsupported_command_field') end
  return decide(w,cmd.request_id,'player_leader',cmd.choice_id,emit,w.national_rail.cases[cmd.case_id])
end
function M.candidates(w,who,list)
  who=actor(who); local s=w.national_rail
  if not s or not enabled(w) or w.paused then return end
  for _,id in ipairs(s.order) do
    local c=s.cases[id]
    if c.status~='PROPOSED' or s.clock<c.deadline then
      for _,ch in ipairs(choices(c)) do
        if policy(w,who,c,ch) and (ch~='approve' or (L.get_available_balance(w,'national_treasury','money')>=9 and L.get_available_balance(w,'national_treasury','production_goods')>=4))
          and (ch~='resume' or (s.clock>=(c.resume_after or 0) and holds(w,c))) then
          list[#list+1]=candidate(c,ch)
        end
      end
    end
  end
end
function M.act(w,request,who,cand,emit)
  local p=type(cand)=='table' and cand.params
  if type(p)~='table' or not M.owns(w,p.case_id) then return no('invalid_fixed_candidate') end
  local c=w.national_rail.cases[p.case_id]
  if not labels[p.choice_id] or not equal(cand,candidate(c,p.choice_id)) then return no('invalid_fixed_candidate') end
  return decide(w,request,actor(who),p.choice_id,emit,c)
end
local function advance(w,s,c,emit)
  if c.status=='PROPOSED' and s.clock>=c.deadline then
    defer(w,c,'decision_expired')
  end
  if c.status~='BUILDING' then return end
  local ok,why=policy(w,c.approver,c)
  if ok and not holds(w,c) then ok=false; why='project_reservation_unavailable' end
  local result
  if ok then
    local nextday=c.days+1
    if nextday==18 then
      result=L.commit_atomic(w,{request_id='evt:'..c.id..':stage:'..(c.stage+1),actor='ministry_finance',
        source={kind='event',id=c.id},type='produce_invest',target='private_enterprise',
        cause_event_id=c.last_event,authority_ref='national_rail_approval:'..c.id,visibility='public',
        conditions={family='national_railway',project_budget=9,segment=c.stage+1},
        transfers={{from='national_treasury',to='class_workers',resource='money',amount=6,partial_reservation_id=c.money},
          {from='national_treasury',to='private_enterprise',resource='money',amount=3,partial_reservation_id=c.money},
          -- Self-transfer redeems only our material hold; the same atomic entry burns it.
          {from='national_treasury',to='national_treasury',resource='production_goods',amount=4,partial_reservation_id=c.material}},
        mints_burns={{account='national_treasury',resource='production_goods',delta=-4,reason='railway_construction_materials'}},
        summary='区域干线分段验收：实付工人6、工程承包方3，消耗国库材料4。'})
      ok=result.ok and not result.idempotent_hit; why=result.reason or 'stage_receipt_conflict'
      if ok then c.stage=c.stage+1; c.segments[c.stage].status='COMPLETED'; c.segments[c.stage].ledger_id=result.ledger_entry.id end
    end
    if ok then c.days=nextday end
  end
  if not ok then
    c.status='STOPPED'; c.stop_reason=why; c.deadline=s.clock+10; c.resume_after=s.clock+7
    announce(w,c,emit,'railway_stopped','区域干线因本线法令约束、预留核验或结算失败停建；失败结算未扣账，既有预留保留。本线两端预期运能尚未实现；条件恢复且冷却7日后可复工，也可暂缓或撤项释放剩余预留。')
  elseif c.days==18 then
    c.status='OPEN'; c.opened_tick=w.tick
    announce(w,c,emit,'railway_opened','本线通车：9货币和4材料已真实结算；本线原料及粮运上限提升，新增成交仍取决于实际供需与付款。',result.ledger_entry.id)
  end
end
function M.step(w,emit)
  if w.paused or not enabled(w) then return end
  local s=w.national_rail
  if w.tick<=s.last_tick then return end
  s.last_tick=w.tick; s.clock=s.clock+1
  for _,line in ipairs(lines) do
    local c=current(s,line)
    if s.clock>=7 and (not c or c.status=='DEFERRED') then
      local data=study(w,line)
      if data and (not c or changed(c.study,data)) then
        local serial=c and (c.serial or 1)+1 or 1
        local id=serial==1 and line.id or line.id..':case:'..serial
        c={id=id,line_id=line.id,serial=serial,name=line.name,regions=V.copy(line.regions),study=data,status='PROPOSED',
          days=0,stage=0,deadline=s.clock+10,segments={{from=line.regions[1],to=line.regions[2],days=18,status='PENDING'}}}
        s.cases[c.id]=c; s.order[#s.order+1]=c.id
        s.current_cases=s.current_cases or {}; s.current_cases[line.id]=c.id
        announce(w,c,emit,'railway_proposed','两端生产和粮运具备干线建设依据。预计改善本线运输，需9国库货币、4材料和18有效施工日；10日未决定自动暂缓。')
      end
    elseif c then advance(w,s,c,emit) end
  end
end
function M.view(w,viewer)
  local s=w.national_rail; local out={family='national_railway',cases={},candidates={}}
  if not s then return out end
  M.candidates(w,viewer,out.candidates)
  for _,id in ipairs(s.order) do
    local c=s.cases[id]; local options={}
    for _,cand in ipairs(out.candidates) do if cand.params.case_id==id then options[#options+1]={choice_id=cand.params.choice_id,label=cand.label} end end
    out.cases[#out.cases+1]={case_id=id,status=c.status,affected_regions=V.copy(c.regions),evidence=evidence(w,c),choices=options}
  end
  return out
end
function M.cargo_limit(w,buyer,seller,good,base)
  if not enabled(w) then return base end
  local s=w.national_rail
  local a=current(s,lines[1]); local b=current(s,lines[2])
  local first=a and a.status=='OPEN'; local second=b and b.status=='OPEN'
  if good=='production_goods' and seller=='soe_enterprise' then
    if buyer=='ministry_agriculture' then return first and base*2 or base end
    if buyer=='admin_commercial_pool' then return first and second and base*2 or base end
  end
  if good=='survival_goods' and seller=='ministry_agriculture' then
    if buyer=='class_workers' then return math.min(base,first and 2.4 or 1.2) end
    if buyer=='admin_commercial_pool' then return math.min(base,second and 2.4 or 1.2) end
  end
  return base
end
function M.public_evidence(w,row)
  if type(row)~='table' or not M.owns(w,row.incident_id) then return end
  local c=w.national_rail.cases[row.incident_id]; local r=c.public_row
  if not r or c.published_status~=c.status or row.family~='national_railway' or row.audience~='leadership' then return end
  for _,k in ipairs({'kind','summary','affected_regions','ledger_id','cause_event_id','evidence'}) do if not equal(row[k],r[k]) then return end end
  local line
  for _,v in ipairs(lines) do if (c.line_id or c.id)==v.id then line=v end end
  if not line or not equal(c.regions,line.regions) then return end
  for _,rid in ipairs(c.regions) do
    local fid=({industrial='fac_state_factory',agricultural='fac_agri_farm',admin_commercial='fac_commercial_hub'})[rid]
    if not w.regions[rid] or not c.study.population[rid] or not w.facilities[fid] or w.facilities[fid].region_id~=rid then return end
  end
  if c.days<0 or c.days>18 or c.stage<0 or c.stage>1 then return end
  if c.status=='BUILDING' and not holds(w,c) then return end
  if c.status=='OPEN' then
    local e=w.ledger.by_request_id['evt:'..c.id..':stage:1']
    if c.days~=18 or c.stage~=1 or not e or e.status~='COMMITTED' or e.source.id~=c.id
      or e.source.kind~='event' or e.authority_ref~='national_rail_approval:'..c.id or e.conditions.family~='national_railway' or e.id~=c.segments[1].ledger_id then return end
    for _,hold in ipairs({{c.money,'money',9},{c.material,'production_goods',4}}) do
      local h=w.ledger.res_by_id[hold[1]]
      if not h or h.target_id~=c.id or h.account_id~='national_treasury' or h.resource~=hold[2]
        or h.status~='COMMITTED' or h.remaining_amount~=0 or h.committed_amount~=hold[3] then return end
    end
    local workers,contractor,burn=0,0,0
    for _,t in ipairs(e.transfers or {}) do
      if t.from=='national_treasury' and t.resource=='money' then
        if t.to=='class_workers' then workers=workers+t.amount elseif t.to=='private_enterprise' then contractor=contractor+t.amount end
      end
    end
    for _,v in ipairs(e.mints_burns or {}) do if v.account=='national_treasury' and v.resource=='production_goods' then burn=burn+v.delta end end
    if workers~=6 or contractor~=3 or burn~=-4 then return end
  end
  local safe=evidence(w,c)
  safe.study={observed_tick=c.study.observed_tick,population=V.copy(c.study.population),existing_transport_capacity=V.copy(c.study.existing_transport_capacity)}
  safe.segments={{from=c.regions[1],to=c.regions[2],days=18,status=c.segments[1].status}}
  return {status=c.status,stage=c.id..':'..c.status..':'..c.revision,assessment=c.status=='OPEN' and 'observed' or 'expected',severity='development',evidence=safe}
end
return M
