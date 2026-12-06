-- Read-only projections. Caches are external to authoritative world state.
local Authority = require('governance.authority')
local Ledger = require('ledger.ledger')
local M = {}
local caches = setmetatable({}, {__mode = 'k'})
local function copy(v)
  if type(v) ~= 'table' then return v end
  local r = {}; for k, x in pairs(v) do r[k] = copy(x) end; return r
end
M.copy = copy
function M.limit(n)
  n = tonumber(n) or 50
  if n ~= n then n = 50 end
  return math.floor(math.max(0, math.min(200, n)))
end
function M.tail(a, n)
  local r = {}; for i = math.max(1, #a-n+1), #a do r[#r+1] = copy(a[i]) end; return r
end
function M.decree_visible(w, d, id)
  if id == 'player_leader' then return true end
  local p = Authority.get_visibility_profile(w, id)
  if p.macro_clearance == 'central' then return true end
  local s = d.scope or {}
  if #(s.agents or {}) == 0 and #(s.regions or {}) == 0 then return true end
  for _, a in ipairs(s.agents or {}) do if a == id then return true end end
  for _, r in ipairs(s.regions or {}) do
    for _, own in ipairs(p.regions) do if r == own then return true end end
  end
  return false
end
local function visible(w, e, id)
  if e.status ~= 'COMMITTED' then return false end
  -- The stocktake is private. Signed claims and released audit evidence have
  -- their own scoped view. A guessed ledger ID must never reveal a sealed count.
  if (e.conditions or {}).world_event_module=='disclosure' then return id=='ministry_agriculture' end
  -- The timeline may announce a credit review. Its closing receipt, the
  -- original loan and repayments are bilateral, just like credit_positions.
  -- This check precedes the general central-ledger visibility rule.
  if e.visibility=='private' and (e.type=='loan' or e.type=='loan_repayment' or
      (e.conditions or {}).private_credit_review) then
    if e.actor==id or e.target==id then return true end
    for _,party in ipairs(e.scope or {}) do if party==id then return true end end
    return false
  end
  if id == 'player_leader' then return true end
  local p = Authority.get_visibility_profile(w, id)
  if p.macro_clearance == 'central' or e.actor == id or e.target == id then return true end
  for _, a in ipairs(e.scope or {}) do if a == id then return true end end
  for _, a in ipairs(p.accounts) do if (e.resource_delta or {})[a] then return true end end
  return false
end
function M.entry(w, e, id)
  if not visible(w, e, id) then return nil end
  local r = {}
  for _, k in ipairs({'id','ledger_id','tick','date','actor','target','type','status','plan_id','proposal_id','reservation_id','approval_ledger_id','parent_event_id','decree_id','decree_version','authority_ref','time_cost'}) do r[k] = e[k] end
  -- Only share links on event receipts already visible to this reader.
  local published=w.world_events and w.world_events.receipt_index[e.id]
  if published and e.source and e.cause_event_id and e.effect_id and (e.visibility=='public'
      or (published.family~='grain_storage' and (id==e.actor or id==e.target))) then
    for _,k in ipairs({'source','cause_event_id','effect_id','request_id'}) do r[k]=copy(e[k]) end
  end
  r.resource_delta = {}
  local allowed = {}
  local p = Authority.get_visibility_profile(w, id)
  for _, a in ipairs(p.accounts) do allowed[a] = true end
  -- A project's beneficiary/implementer can inspect its treasury installment,
  -- without gaining access to the treasury's other transactions or balances.
  if e.plan_id and e.approval_ledger_id and (e.actor == id or e.target == id) then
    for a in pairs(e.resource_delta or {}) do allowed[a] = true end
  end
  local full = true
  for a, delta in pairs(e.resource_delta or {}) do
    if allowed[a] or id == 'player_leader' or p.macro_clearance == 'central' then r.resource_delta[a] = copy(delta)
    else full = false end
  end
  r.summary = full and e.summary or 'Scoped committed transaction'
  r.redacted = not full
  -- Measured reports are addressed receipts, not public third-party evidence.
  if e.type == 'info_report' and (id == e.actor or id == e.target or id == 'player_leader' or p.macro_clearance == 'central') then
    r.conditions = copy(e.conditions)
  end
  return r
end
local function index(w)
  local c = caches[w]
  if not c then c = {count=0, events=0, ids={}, plans={}, proposals={}, decrees={}, actors={}, years={}, months={}}; caches[w]=c end
  local function append(map, key, e)
    if key then map[key] = map[key] or {}; map[key][#map[key]+1] = e end
  end
  for i=c.count+1,#w.ledger.entries do
    local e=w.ledger.entries[i]; c.ids[e.id]=e
    append(c.plans,e.plan_id,e); append(c.proposals,e.proposal_id,e); append(c.decrees,e.decree_id,e)
    for _, id in ipairs(w.agent_order) do if visible(w,e,id) then append(c.actors,id,e) end end
    if e.tick > 0 and e.tick <= 3600 and e.status == 'COMMITTED' then
      local y=math.floor((e.tick-1)/360)+1
      local a=c.years[y] or {year=y,from_tick=(y-1)*360+1,to_tick=e.tick,food_consumed=0,treasury_inflow=0,treasury_outflow=0,first_ledger_id=e.id,ledger_count=0}
      c.years[y]=a; a.to_tick=e.tick; a.last_ledger_id=e.id; a.ledger_count=a.ledger_count+1
      for _, mb in ipairs(e.mints_burns or {}) do
        if mb.reason == 'population_consumption' then a.food_consumed=a.food_consumed-mb.delta end
      end
      local money=((e.resource_delta or {}).national_treasury or {}).money or 0
      a.treasury_inflow=a.treasury_inflow+math.max(0,money); a.treasury_outflow=a.treasury_outflow+math.max(0,-money)
    end
  end
  c.count=#w.ledger.entries
  for i=c.events+1,#w.events do
    local e=w.events[i]
    if e.type == 'monthly_report' and e.tick <= 3600 then
      c.months[#c.months+1]={source_id='world.events:'..i,source_event_id=e.id,from_tick=e.tick-29,to_tick=e.tick,metrics=copy(e.metrics)}
    end
  end
  c.events=#w.events
  return c
end
function M.recent(w,id,n)
  local c=index(w); local a=c.actors[id] or {}; local out={}
  for i=math.max(1,#a-n+1),#a do out[#out+1]=M.entry(w,a[i],id) end
  return out,#a
end
-- Cursor is the last scanned authoritative ledger index, not a capped tail size.
-- Filtering is applied on every page, so pagination cannot expand visibility.
function M.agent_ledger_page(w,id,tick,cursor,limit)
  if id~='player_leader' and not w.agents[id] then return {ok=false,reason='unknown_agent'} end
  if type(tick)~='number' or tick~=tick or tick<0 or tick%1~=0 then return {ok=false,reason='invalid_tick'} end
  cursor=tonumber(cursor) or 0; limit=tonumber(limit) or 100
  if cursor~=cursor or cursor<0 or cursor%1~=0 or cursor>#w.ledger.entries then return {ok=false,reason='invalid_ledger_cursor'} end
  if limit~=limit then limit=100 end
  limit=math.floor(math.max(1,math.min(1000,limit)))
  local rows,total,last,has_more={},0,cursor,false
  for i,e in ipairs(w.ledger.entries) do
    local row=e.tick==tick and M.entry(w,e,id) or nil
    if row then total=total+1 end
    if i>cursor then
      if #rows<limit then
        last=i
        if row then rows[#rows+1]=row end
      elseif row then has_more=true end
    end
  end
  if not has_more then last=#w.ledger.entries end
  return {ok=true,agent_id=id,tick=tick,entries=rows,next_cursor=last,has_more=has_more,total_entries=total}
end
function M.player_report(w, opts)
  opts=opts or {}; local c=index(w); local years={}
  for y=1,10 do if c.years[y] then years[#years+1]=copy(c.years[y]) end end
  local goals={}
  for _, d in ipairs(w.decrees.list) do
    if d.version > 0 and d.issuer == 'player_leader' then
      for _, g in ipairs(d.goals or {}) do
        local metric=({boost_industrial_output='industrial_output',ensure_food_supply='food_shortage',stabilize_finance='treasury_balance',raise_employment='employment_rate'})[g]
        goals[#goals+1]={goal=g,decree_id=d.id,decree_version=d.version,status=d.status,effective_tick=d.effective_tick,expiry_tick=d.expiry_tick,metric=metric,value=metric and w.macro[metric],observation_tick=w.tick,source_id='world.macro:'..w.tick,assessment='No confirmed numeric success threshold; observed value only'}
      end
    end
  end
  return {view='player_report',tick=w.tick,date=w.date,coverage={from_tick=0,to_tick=math.min(w.tick,3600),target_days=3600,complete=w.tick>=3600},
    current={source_id='world.state:'..w.tick,from_tick=w.tick,to_tick=w.tick,food_shortage=w.macro.food_shortage,treasury_balance=w.accounts.national_treasury.money,treasury_available=Ledger.get_available_balance(w,'national_treasury','money')},
    annual_observations=years,monthly_observations=copy(c.months),player_goals=M.tail(goals,M.limit(opts.limit)),total_player_goals=#goals,
    historical_samples=require('world.chronicle').report(w),
    national_briefing=require('world.national_briefing').report(w),
    historical_samples_location='historical_samples.months / historical_samples.years; source_id resolves via get_trace. Legacy observations retain their original meaning.',
    evidence_gaps={'Historical samples begin with instrumented settled ticks; no backfilled daily estimates.', 'Fiscal flows and balances do not establish future solvency.', 'Goal references identify observed active decrees, not proven causes or numeric success thresholds.'}}
end
-- Separate administrative channel: only source-linked central approvals and
-- personally issued, confirmed decrees. Never a projection of the local feed.
function M.administrative_receipt(w,e)
  if e.family or e.cursor or e.visibility=='private' then return nil end
  if e.decree_id and (e.type=='decree_activated' or e.type=='decree_effective' or e.type=='decree_expired') then
    local d=w.decrees.by_id[e.decree_id]
    if d and d.version>0 and d.issuer=='player_leader' then return copy(e) end
  end
  if e.type~='plan_completed' then return nil end
  local c=index(w)
  local a=c.ids[e.approval_ledger_id]
  local paid=c.ids[e.ledger_id]
  if a and a.status=='COMMITTED' and
      ((a.actor=='ministry_finance' and a.type=='budget_allocation') or
       (a.actor=='central_finance_comm' and a.type=='admin_execution')) and
      paid and paid.status=='COMMITTED' and paid.plan_id==e.plan_id and
      paid.proposal_id==e.proposal_id and paid.approval_ledger_id==a.id then
    return copy(e)
  end
end
function M.administrative_receipts(w,events)
  local out={}
  for _,e in ipairs(events) do
    local row=M.administrative_receipt(w,e)
    if row then out[#out+1]=row end
  end
  if #out==0 then setmetatable(out,{__index={__is_array=true}}) end
  return out
end
function M.trace(w, query, id)
  query=query or {}; id=id or 'player_leader'
  if id ~= 'player_leader' and not w.agents[id] then return {error='unknown_agent'} end
  local c=index(w); local a
  local events,observations={},{}
  if query.source_id and id=='player_leader' then
    local h=require('world.chronicle').report(w)
    for _,periods in ipairs({h.months,h.years}) do
      for _,p in ipairs(periods) do if p.source_id==query.source_id then observations[1]=p end end
    end
  end
  local function event_visible(e)
    if e.cursor then return require('world.national_briefing').project(w,e,id)~=nil end
    if id=='player_leader' then return true end
    if e.ledger_id then return c.ids[e.ledger_id] and M.entry(w,c.ids[e.ledger_id],id)~=nil end
    if e.decree_id then local d=w.decrees.by_id[e.decree_id]; return d and M.decree_visible(w,d,id) end
    if e.type=='monthly_report' or e.type=='annual_budget' then return true end
    if e.region then
      for _,r in ipairs(Authority.get_visibility_profile(w,id).regions) do if r==e.region then return true end end
    end
    return e.actor==id
  end
  for _,e in ipairs(w.events) do
    if ((query.event_id and e.id==query.event_id)
      or (not query.event_id and ((query.plan_id and e.plan_id==query.plan_id)
      or (query.decree_id and e.decree_id==query.decree_id)
      or (query.proposal_id and e.proposal_id==query.proposal_id)))) and event_visible(e) then
      events[#events+1]=require('world.national_briefing').project(w,e,id) or copy(e)
    end
  end
  -- Commands may emit between ticks; their public trace must work before the
  -- next daily chronicle drain, under exactly the same visibility predicate.
  if query.event_id and #events==0 then
    for _,e in ipairs(w.world_events.feed) do
      if e.id==query.event_id then
        local row=require('world.national_briefing').project(w,e,id)
        if row then events[1]=row end
        break
      end
    end
  end
  if query.event_id then
    local e=events[1]; a=e and c.ids[e.ledger_id] and {c.ids[e.ledger_id]} or {}
  elseif query.source_id then a={}
  elseif query.ledger_id then a=c.ids[query.ledger_id] and {c.ids[query.ledger_id]} or {}
  elseif query.plan_id then a=c.plans[query.plan_id] or {}
  elseif query.proposal_id then a=c.proposals[query.proposal_id] or {}
  elseif query.decree_id then a=c.decrees[query.decree_id] or {}
  else return {error='ledger_id, plan_id, proposal_id, decree_id, event_id or source_id required'} end
  local all, links, seen={}, {}, {}; local sum={}; local first,last
  for _, e in ipairs(a) do
    local r=M.entry(w,e,id)
    if r then
      all[#all+1]=r; first=first or e.tick; last=e.tick
      for acc, ds in pairs(r.resource_delta) do sum[acc]=sum[acc] or {}; for res,n in pairs(ds) do sum[acc][res]=(sum[acc][res] or 0)+n end end
      local parent=c.ids[e.approval_ledger_id or e.parent_event_id]
      if parent and not seen[parent.id] then
        local pr=M.entry(w,parent,id)
        if pr then links[#links+1]=pr; seen[parent.id]=true end
      end
    end
  end
  local n=M.limit(query.limit)
  local decrees,proposals={},{}
  if #all>0 or #events>0 or query.decree_id or query.proposal_id then
    local e=all[#all] or events[#events] or {}; local d=w.decrees.by_id[query.decree_id or e.decree_id]
    if d and d.version > 0 and M.decree_visible(w,d,id) then decrees[1]=copy(d) end
    local p=w.contracts.prop_by_id[query.proposal_id or e.proposal_id]
    if p and (id=='player_leader' or p.sender==id or p.receiver==id or p.arbiter_id==id) then proposals[1]=copy(p) end
  end
  return {view='trace',entries=M.tail(all,n),total_entries=#all,from_tick=first,to_tick=last,resource_delta=sum,approvals=M.tail(links,n),decrees=decrees,proposals=proposals,
    events=M.tail(events,n),total_events=#events,observations=observations,
    evidence_gap='Only recorded relationships are linked; calendar events may have no parent. Aggregate sources retain measured period statistics, not daily snapshots.'}
end
return M
