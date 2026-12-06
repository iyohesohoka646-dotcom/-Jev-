-- Regional public projection; legacy section/command names remain stable.
local M = {}
local Authority = require('governance.authority')
local Evidence = require('world.national_evidence')
local function copy(v)
  if type(v)~='table' then return v end
  local r={}; for k,x in pairs(v) do r[k]=copy(x) end; return r
end
local function array(t)
  if #t==0 then setmetatable(t,{__index={__is_array=true}}) end
  return t
end
local function state(w)
  w.national_briefing=w.national_briefing or {enabled=true,disabled_families={},seen={},accepted={},recipients={},last_incident={},cooldown_ticks=30}
  local s=w.national_briefing
  s.admitted=s.admitted or {}; s.public_rows=s.public_rows or {}; s.resolutions=s.resolutions or {}
  return s
end
local function stamp(w,row)
  if type(row)~='table' then return row end
  local out=copy(row)
  local rec=out.id and state(w).resolutions[out.id]
  if rec then out.resolved=true; out.resolution=copy(rec); out.resolved_tick=rec.tick end
  return out
end
-- Organization jurisdiction is authoritative; row actor/region/wakes grant nothing.
function M.in_scope(w,e,viewer)
  if viewer=='player_leader' then return true end
  if not (w.agents or {})[viewer] then return false end
  local p=Authority.get_visibility_profile(w,viewer)
  if p.macro_clearance=='central' then return true end
  for _,rid in ipairs(p.regions or {}) do
    for _,affected in ipairs(e.affected_regions or {}) do if rid==affected then return true end end
  end
  return false
end
function M.wakes(w,e,ids)
  local out,seen={},{}
  for _,id in ipairs(ids or {}) do
    if not seen[id] and M.in_scope(w,e,id) then out[#out+1]=id; seen[id]=true end
  end
  return out
end
local governance={monthly_report=true,annual_budget=true,decree_activated=true,decree_effective=true,decree_expired=true}
function M.governance(w,e)
  if not governance[e.type or e.kind] or e.family or e.cursor then return false end
  if e.decree_id then
    local d=w.decrees.by_id[e.decree_id]
    return d and d.version>0
  end
  return e.type=='monthly_report' or e.type=='annual_budget'
end
-- Proof is created only by the runtime's source-bound emitter, never by row labels.
function M.register(w,e,wake_ids,token)
  local s=state(w)
  if not Evidence.is_public(e.family) then s.recipients[e.id]=copy(wake_ids or {}); return end
  local proof=token and Evidence.consume(token,w,e)
  if not proof or w.paused or not s.enabled or s.disabled_families[e.family] then return end
  local key=e.family..'\0'..e.incident_id
  local seen=s.seen[key] or {}
  s.public_rows[e.id]=key
  if seen[proof.stage] then return end
  seen[proof.stage]=true; s.seen[key]=seen
  local out={}
  for _,k in ipairs({'id','cursor','type','kind','family','title','incident_id','tick','date','summary',
    'audience','affected_regions','scope','region_id'}) do out[k]=copy(e[k]) end
  out.status=proof.status; out.severity=proof.severity
  out.evidence=copy(proof.evidence); out.assessment=proof.assessment
  if e.cause_event_id and s.accepted[e.cause_event_id]
    and s.accepted[e.cause_event_id].incident_id==e.incident_id then out.cause_event_id=e.cause_event_id end
  if e.ledger_id then
    for _,r in ipairs(w.ledger.entries) do
      if r.id==e.ledger_id and r.status=='COMMITTED' and r.visibility=='public' then out.ledger_id=r.id; break end
    end
  end
  s.accepted[e.id]=out
  s.admitted[e.incident_id]=s.admitted[e.incident_id] or {}
  s.admitted[e.incident_id][e.family]=true
end
function M.project(w,e,viewer)
  local s=state(w)
  if Evidence.is_public(e.family) or s.public_rows[e.id] or s.accepted[e.id] then
    local public=s.accepted[e.id]
    if public and s.enabled and not s.disabled_families[public.family] and M.in_scope(w,public,viewer) then
      return stamp(w,public)
    end
    return nil
  end
  if viewer=='player_leader' then
    if M.governance(w,e) then return stamp(w,e) end
    local accepted=s.enabled and not s.disabled_families[e.family] and s.accepted[e.id] or nil
    return accepted and stamp(w,accepted) or nil
  end
  if not w.agents[viewer] then return nil end
  local p=Authority.get_visibility_profile(w,viewer)
  local party=e.actor==viewer or e.target==viewer or e.from==viewer or e.to==viewer
  for _,id in ipairs(s.recipients[e.id] or {}) do if id==viewer then party=true end end
  if e.visibility=='private' and not party then return nil end
  if e.family=='warehouse_reporting' and not party then return nil end
  if party then return stamp(w,e) end
  if e.ledger_id then
    for _,receipt in ipairs(w.ledger.entries) do
      if receipt.id==e.ledger_id and receipt.visibility=='private' then return nil end
    end
  end
  if M.governance(w,e) then
    if not e.decree_id or require('world.reports').decree_visible(w,w.decrees.by_id[e.decree_id],viewer) then return stamp(w,e) end
  end
  for _,rid in ipairs(p.regions) do
    if e.region==rid or e.region=='all' then return stamp(w,e) end
    for _,affected in ipairs(e.affected_regions or {}) do if rid==affected then return stamp(w,e) end end
  end
  return nil
end
function M.filter(w,events,viewer)
  local out={}
  for _,e in ipairs(events) do local row=M.project(w,e,viewer); if row then out[#out+1]=row end end
  return array(out)
end
-- Record a player response without inventing a module-specific decision. The
-- original event row is stamped for the UI, and the resolution remains part of
-- the same session so later refreshes cannot silently reopen it.
function M.resolve(w,event_id,resolution)
  if type(event_id)~='string' or event_id=='' or #event_id>128 then return {ok=false,reason='invalid_event_id'} end
  local s=state(w)
  local row=s.accepted[event_id]
  if not row then
    for _,e in ipairs(w.world_events.feed or {}) do if e.id==event_id then row=e; break end end
  end
  if not row then return {ok=false,reason='unknown_event'} end
  local old=s.resolutions[event_id]
  if old then return {ok=true,idempotent_hit=true,event_id=event_id,resolution=copy(old)} end
  resolution=type(resolution)=='table' and resolution or {}
  local rec={tick=w.tick,
    decree_id=type(resolution.decree_id)=='string' and resolution.decree_id or nil,
    text=type(resolution.text)=='string' and resolution.text or '玩家标记处置完成',
    source=type(resolution.source)=='string' and resolution.source or 'player'}
  s.resolutions[event_id]=rec
  w.events[#w.events+1]={id=string.format('evt_%03d_%03d',w.tick,#w.events+1),
    tick=w.tick,date=w.date,type='world_event_resolved',sender='player_leader',
    event_id=event_id,decree_id=rec.decree_id,
    summary='事件已处置：'..tostring(row.title or row.summary or event_id)}
  return {ok=true,event_id=event_id,resolution=copy(rec)}
end
function M.report(w)
  local news=M.filter(w,w.world_events.feed,'player_leader')
  local recent={}; for i=math.max(1,#news-49),#news do recent[#recent+1]=news[i] end
  local items={}; local runtime=require('world.event_runtime')
  local resolved_cases={}
  local state_now=state(w)
  for event_id in pairs(state_now.resolutions) do
    local row=state_now.accepted[event_id]
    if row and row.incident_id then resolved_cases[row.incident_id]=true end
  end
  -- Runtime owns fixed choices and legality. Only accepted incidents enter this view.
  if type(runtime.national_views)=='function' then
    local views=runtime.national_views(w) or {}
    for _,item in ipairs(views.action_items or {}) do
      local admitted=false
      local s=state(w)
      for family in pairs(s.admitted[item.case_id] or {}) do
        if s.enabled and not s.disabled_families[family] then admitted=true end
      end
      if admitted and not resolved_cases[item.case_id] and type(item.choices)=='table' then
        local choices={}
        for _,c in ipairs(item.choices) do
          if type(c.choice_id)=='string' and type(c.label)=='string' then choices[#choices+1]={choice_id=c.choice_id,label=c.label} end
        end
        items[#items+1]={case_id=item.case_id,choices=array(choices)}
      end
    end
  end
  local calendar={}
  for i=#w.events,1,-1 do local e=w.events[i]
    if (e.type=='monthly_report' or e.type=='annual_budget') and not e.family then
      table.insert(calendar,1,copy(e)); if #calendar>=26 then break end
    end
  end
  return {news=array(recent),governance_calendar=array(calendar),action_items=array(items),tick=w.tick,
    decision_runtime_available=type(runtime.national_command)=='function',
    evidence_note='observed 为已核验的当期地区聚合；expected 为有据预期，不代表效果已经实现。签报及付费核查仍走原有专门入口。'}
end
function M.validate_command(c)
  local allowed={type=true,case_id=true,choice_id=true,request_id=true}
  if type(c)~='table' or c.type~='national_event_decision' then return false end
  for k in pairs(c) do if not allowed[k] then return false end end
  for _,k in ipairs({'case_id','choice_id','request_id'}) do
    if type(c[k])~='string' or #c[k]<1 or #c[k]>128 or c[k]:find('%c') then return false end
  end
  return c.request_id:sub(1,4)~='evt:'
end
return M
