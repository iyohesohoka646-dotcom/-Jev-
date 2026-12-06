-- Regional weather observations. No extra production settlement or relief debit.
local M={}
local S=require('world.seasons')
local copy=require('governance.validation').copy
local names={industrial='工业区',agricultural='农业区',admin_commercial='行政商业区'}
local families={summer_flood='basin_flood',cold_wave='national_cold_wave'}
function M.init(w) w.regional_weather={cases={},order={},last_tick=-1} end
function M.owns(w,id) return w.regional_weather and w.regional_weather.cases[id]~=nil or false end
local function receipt(w,fid,tick)
  local f=w.facilities[fid]; if not f then return end
  local key='production_'..fid..tick
  local r=w.ledger.by_request_id[key]
  if not r or r.status~='COMMITTED' or r.request_id~=key or r.tick~=tick
    or r.type~='produce_invest' or r.time_cost~=1 or r.actor~=f.owner_id or r.target~=f.region_id or r.authority_ref~='facility_operation' then return end
  local found=false; for _,e in ipairs(w.ledger.entries) do if e==r then found=true;break end end
  if not found then return end
  local qty=0
  for _,b in ipairs(r.mints_burns or {}) do
    if b.reason=='facility_output' and b.account==f.owner_id and b.resource==f.output_resource and b.delta>0 then qty=qty+b.delta end
  end
  if f.output_resource=='money' then
    for _,tr in ipairs(r.transfers or {}) do
      if tr.to==f.owner_id and tr.from~=f.owner_id and tr.resource=='money' and tr.amount>0 then qty=qty+tr.amount end
    end
  end
  if qty<=0 then return end
  return r,qty
end
local function effect(w,key)
  return w.seasons and w.seasons.archive and w.seasons.archive[key]
end
-- Replay only the deterministic production recipe against the pre-shift inputs.
-- Comparing both recipes prevents input-starved or demand-capped activity from
-- being called a realized weather loss merely because a factor was present.
local function output(p,factor)
  local function round(x) return math.floor(x*100+0.5)/100 end
  local function floor(x) return math.floor(math.max(0,x)*100+1e-8)/100 end
  local scale=math.max(0,math.min(4,p.capacity/60))*factor*p.other_factor
  local need=math.max(0,p.input)*scale
  local ratio=p.labor
  if need>0 then ratio=math.min(ratio,p.input_available/need) end
  local qty=round(math.max(0,p.output_base)*scale*ratio)
  if p.resource=='money' then
    return floor(math.min(qty/2,p.buyers[1]*0.002))+floor(math.min(qty/2,p.buyers[2]*0.002))
  end
  local full=math.max(0,p.output_base)*scale
  local headroom=math.max(0,round(p.output_base*120-p.stock))
  local same=p.resource=='production_goods'
  local net=full-(same and need or 0)
  if net>0 then ratio=math.min(ratio,headroom/net) end
  qty=floor(full*ratio)
  local used=round(full>0 and need*qty/full or 0)
  while qty>0 and (qty-(same and used or 0)>headroom+1e-8 or used>p.input_available+1e-8) do
    qty=round(qty-0.01);used=round(full>0 and need*qty/full or 0)
  end
  return qty
end
local function qualifies(w,e,rid,tick,proofs)
  if not e or not families[e.family] or tick<=e.start or tick>e.finish then return end
  local hit=false;for _,r in ipairs(S.footprint(w,e)) do if r==rid then hit=true end end
  if not hit then return end
  local total,loss=0,0
  local seen={}
  for _,p in ipairs(proofs or {}) do
    if seen[p.facility_id] then return end;seen[p.facility_id]=true
    local f=w.facilities[p.facility_id]
    local r,q=receipt(w,p.facility_id,tick)
    if not f or f.region_id~=rid or not r or r.id~=p.ledger_id or q~=p.output
      or p.source~=e.cause.id or p.factor~=(e.family=='summer_flood' and 0.65 or 0.85)
      then return end
    if e.response and tick>e.response.tick then return end
    local shift=p.shift
    if not shift or shift.tick~=tick or shift.sources[e.cause.id]~=p.factor or shift.factor~=p.total_factor
      or math.abs(output(shift,shift.factor)-q)>0.011 then return end
    total=total+q;loss=loss+math.max(0,output(shift,math.max(0.4,math.min(1.3,shift.raw_factor/p.factor)))-q)
  end
  -- Require a material positive shift, not a zero voucher or a region label.
  if total<0.1 or loss<0.1 or loss/(total+loss)<0.10 then return end
  return {realized_output=total,weather_factor=e.family=='summer_flood' and 0.65 or 0.85,
    observed_tick=tick,estimated_weather_output_gap=loss,output_gap_assessment='expected'}
end
local function ended(w,c,e)
  if not e then return false end
  if w.tick>e.finish then return true end
  if c.region~='admin_commercial' or e.family~='summer_flood' or not e.response or w.tick<=e.response.tick then return false end
  local agriculture=false
  for _,rid in ipairs(S.footprint(w,e)) do if rid=='agricultural' then agriculture=true end end
  if not agriculture then return false end
  for _,r in ipairs(w.ledger.entries) do
    if r.id==e.response.ledger_id and r.status=='COMMITTED' and r.effect_id==e.cause.id
      and r.tick==e.response.tick and r.actor=='ministry_agriculture' and r.target=='agricultural'
      and r.type=='produce_invest' and r.source and r.source.kind=='decision'
      and r.source.id==r.request_id and w.ledger.by_request_id[r.request_id]==r
      and (r.conditions or {}).world_event_module=='seasons' then
      local burned=0
      for _,b in ipairs(r.mints_burns or {}) do
        if b.account=='ministry_agriculture' and b.resource=='production_goods' and b.reason=='drainage_materials' then burned=burned-b.delta end
      end
      return burned==2
    end
  end
  return false
end
local function post(w,c,kind,emit)
  local ended=kind=='recovered'
  c.status=ended and 'RECOVERED' or 'ACTIVE';c.stage=c.id..':'..kind
  c.row={kind=kind,family=c.family,incident_id=c.id,audience='leadership',
    affected_regions={c.region},region=c.region,cause_event_id=ended and (c.open_event or c.source) or c.source,
    tick=w.tick,status=c.status,
    summary=names[c.region]..(ended and '：本轮天气临时影响已结束，此前损失不追补，不追加结算。'
      or (c.family=='basin_flood' and '：流域洪灾已影响实际生产，当班作业系数为0.65。' or '：严重寒潮已影响实际生产，当班作业系数为0.85，口粮需求系数为1.22。'))}
  c.row.evidence={regions={[c.region]=copy(c.aggregate)},temporary_effect_ended=ended}
  local published=emit(copy(c.row),{'player_leader'})
  if not ended and published and published.id then c.open_event=published.id end
end
function M.step(w,emit)
  local s=assert(w.regional_weather,'regional_weather.init required')
  if w.paused or w.tick<=s.last_tick then return end
  assert(type(emit)=='function','public emitter required')
  s.last_tick=w.tick
  for _,e in ipairs(w.seasons and w.seasons.effects or {}) do
    local source=e.cause and e.cause.id
    if source and families[e.family] and w.tick>e.start and w.tick<=e.finish then
      -- Retain manual scripts with an explicitly declared region too.
      w.seasons.archive=w.seasons.archive or {};w.seasons.archive[source]=e
      for _,rid in ipairs(S.footprint(w,e)) do
        local id='evt:regional_weather:'..source..':'..rid
        if not s.cases[id] then
          local proofs={}
          for _,fid in ipairs(w.facility_order or {}) do
            local shift=(w.seasons.shifts or {})[fid]
            local r,q=receipt(w,fid,w.tick)
            if w.facilities[fid].region_id==rid and shift and shift.tick==w.tick and r and shift.sources[source] then
              proofs[#proofs+1]={facility_id=fid,ledger_id=r.id,output=q,source=source,
                factor=shift.sources[source],total_factor=shift.factor,shift=copy(shift)}
            end
          end
          local aggregate=qualifies(w,e,rid,w.tick,proofs)
          if aggregate then
            local c={id=id,family=families[e.family],region=rid,source=source,
              observed_tick=w.tick,proofs=proofs,aggregate=aggregate,finish=e.finish}
            s.cases[id]=c;s.order[#s.order+1]=id;post(w,c,'opened',emit)
          end
        end
      end
    end
  end
  for _,id in ipairs(s.order) do local c=s.cases[id]
    if c.status=='ACTIVE' and ended(w,c,effect(w,c.source)) then post(w,c,'recovered',emit) end
  end
end
local function equal(a,b)
  if type(a)~=type(b) then return false end
  if type(a)~='table' then return a==b end
  for k,v in pairs(a) do if not equal(v,b[k]) then return false end end
  for k in pairs(b) do if a[k]==nil then return false end end
  return true
end
function M.public_evidence(w,row)
  if type(row)~='table' or not M.owns(w,row.incident_id) then return end
  local c=w.regional_weather.cases[row.incident_id];local expected=c.row
  for _,k in ipairs({'family','audience','kind','summary','cause_event_id','region','status','tick'}) do
    if row[k]~=expected[k] then return end
  end
  if c.status~=expected.status or c.stage~=c.id..':'..expected.kind
    or not equal(row.affected_regions,{c.region}) or not equal(row.evidence,expected.evidence) then return end
  local e=effect(w,c.source)
  local a=qualifies(w,e,c.region,c.observed_tick,c.proofs)
  if not a or families[e.family]~=c.family or e.finish~=c.finish then return end
  if c.status=='RECOVERED' then if not ended(w,c,e) then return end
  elseif w.tick~=c.observed_tick or w.tick>e.finish then return end
  return {status=c.status,stage=c.stage,assessment='observed',severity='major',
    evidence={regions={[c.region]=a},temporary_effect_ended=c.status=='RECOVERED'}}
end
function M.candidates(w,actor,list) return list or {} end
function M.act() return {ok=false,reason='no_weather_decision'} end
function M.command(w,cmd)
  if type(cmd)=='table' and cmd.type=='national_event_decision' and M.owns(w,cmd.case_id) then
    return {ok=false,reason=w.paused and 'world_paused' or 'no_weather_decision'}
  end
end
function M.view(w)
  local out={cases={},candidates={}}
  for _,id in ipairs(w.regional_weather and w.regional_weather.order or {}) do
    local c=w.regional_weather.cases[id]
    out.cases[#out.cases+1]={id=id,family=c.family,status=c.status,affected_regions={c.region},summary=c.row.summary,choices={}}
  end
  return out
end
function M.factor() return 1 end
function M.cargo_limit(w,buyer,seller,resource,base) return base end
return M
