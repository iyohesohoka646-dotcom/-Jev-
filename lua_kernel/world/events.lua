-- Fixed world occurrences. Only this module constructs material effect terms.
local Ledger = require('ledger.ledger')
local Authority = require('governance.authority')
local Actions = require('agents.actions')
-- One append-only event stream. Cursors count stored events, never display rows.
local V = require('governance.validation')
local M = {}
function M.wake(w, id)
  local a=w.agents[id]
  if a then a.active=true; w.pending_wakeups[id]=true end
end
function M.normalize(w)
  w.event_ids=w.event_ids or {}
  for i=(w.event_indexed or 0)+1,#w.events do
    local e=w.events[i]
    if not e.id or w.event_ids[e.id] then e.id='event_'..i end
    while w.event_ids[e.id] do e.id=e.id..'_'..i end
    w.event_ids[e.id]=true
    e.event_cursor=i; e.tick=e.tick or w.tick; e.date=e.date or w.date
    if not e.receivers then
      e.receivers=e.recipients or (e.receiver and {e.receiver}) or {}
    end
  end
  w.event_indexed=#w.events
end
function M.emit(w, event)
  w.events[#w.events+1]=event
  M.normalize(w)
  for _,id in ipairs(event.receivers or {}) do M.wake(w,id) end
  return event
end
function M.page(w,cursor,limit)
  cursor=tonumber(cursor) or 0; limit=tonumber(limit) or 200
  if cursor~=cursor or cursor<0 or cursor%1~=0 or cursor>#w.events then return {ok=false,reason='invalid_event_cursor'} end
  if limit~=limit then limit=200 end
  limit=math.floor(math.max(1,math.min(1000,limit)))
  M.normalize(w)
  local last=math.min(#w.events,cursor+limit); local events={}
  for i=cursor+1,last do
    local e=w.events[i]
    if e.cursor then
      local row=require('world.national_briefing').project(w,e,'player_leader')
      if row then row.event_cursor=i; events[#events+1]=row end
    else events[#events+1]=V.copy(e) end
  end
  if #events==0 then setmetatable(events,{__index={__is_array=true}}) end
  return {ok=true,events=events,next_cursor=last,has_more=last<#w.events}
end

local FROM, TO, RESOURCE = 'ministry_agriculture', 'class_farmers', 'survival_goods'
local function copy(t)
  if type(t) ~= 'table' then return t end
  local r = {}; for k,v in pairs(t) do r[k] = copy(v) end; return r
end
local function integer(n, max)
  return type(n)=='number' and n==n and n>=0 and n<=max and n==math.floor(n)
end
local function draw(s, n)
  s.rng = (s.rng * 48271) % 2147483647
  return s.rng % n
end
function M.initialize(w)
  local seed = w.seed
  if not integer(seed, 9007199254740991) then seed = 20261205 end
  local s = {rng=seed % 2147483646 + 1, feed={}, pending={}, receipt_index={}, serial=0}
  s.next_tick = 1 + draw(s,20)
  w.world_events = s
  require("world.event_runtime").init(w)
end
-- Only trusted Lua producers may append; HTTP and Jev have no write path.
local function emit_regional(w, row, wake_ids)
  if w.paused then return nil end
  local s=w.world_events
  local e=copy(row)
  e.cursor=#s.feed+1; e.id='world_event_'..e.cursor
  e.type=e.kind; e.date=w.date; e.tick=w.tick; e.visibility=e.visibility or 'public'
  s.feed[e.cursor]=e; s.pending[#s.pending+1]=e
  if e.ledger_id then s.receipt_index[e.ledger_id]=e end
  require('world.national_briefing').register(w,e,wake_ids)
  for _,actor in ipairs(wake_ids or {}) do Actions.wake(w,actor) end
  return e
end
local function emitter(w) return function(row,ids) return emit_regional(w,row,ids) end end
function M.after_day(w,events,phase)
  if w.paused then return end
  require('world.event_runtime').step(w,emitter(w),phase)
  for _,e in ipairs(w.world_events.pending) do events[#events+1]=copy(e) end
  w.world_events.pending={}
end
function M.act(w,r,a,c)
  local reason = Ledger.external_request_error(w,r)
  if reason then
    return {ok=false,reason=reason == "reserved_event_request_id" and "invalid_event_request_id" or reason}
  end
  return require('world.event_runtime').act(w,r,a,c,emitter(w))
end
function M.player_command(w,c)
  if w.paused then return {ok=false,reason='world_paused'} end
  local national=c.type=='national_event_decision'
  if national and not require('world.national_briefing').validate_command(c) then
    return {ok=false,reason='invalid_national_command'}
  end
  if type(c.case_id)~='string' or #c.case_id>128 or type(c.request_id)~='string' or #c.request_id<1 or #c.request_id>128
    or c.request_id:find('%c') or c.request_id:sub(1,4)=='evt:' then return {ok=false,reason='invalid_case_request'} end
  local reason = Ledger.external_request_error(w,c.request_id)
  if reason then return {ok=false,reason=reason} end
  if c.actor_id and c.actor_id~='player_leader' then return {ok=false,reason='invalid_player_actor'} end
  local s=w.world_events; s.player_orders=s.player_orders or {}
  local cached=s.player_orders[c.request_id]
  if cached then
    if cached.cmd~=c.type or cached.case_id~=c.case_id or cached.choice_id~=c.choice_id then return {ok=false,reason='request_id_conflict'} end
    local res=copy(cached.result);res.idempotent_hit=true;return res
  end
  local runtime=require('world.event_runtime')
  if national and type(runtime.national_command)~='function' then return {ok=false,reason='national_runtime_unavailable'} end
  -- Runtime rechecks fixed choice, case state, active decrees and available funds
  -- at execution (including resume), and commits atomically before publishing.
  local r=(national and runtime.national_command or runtime.command)(w,c,emitter(w))
  if not r.ok then return r end
  -- The player gets proof of the order. The underlying private batch and its
  -- reservation are only exposed by the issuer / a completed audit.
  local e=r.ledger_entry or (national and w.ledger.by_request_id[c.request_id])
  local out={ok=true,case_id=c.case_id,request_id=c.request_id,command=c.type,ledger_id=e and e.id,
    choice_id=c.choice_id,
    idempotent_hit=r.idempotent_hit or false}
  if e then out.ledger_entry={id=e.id,tick=e.tick,type=e.type,source=copy(e.source),status=e.status} end
  s.player_orders[c.request_id]={cmd=c.type,case_id=c.case_id,choice_id=c.choice_id,result=copy(out)}
  return out
end
local function publish(w, kind, terms, receipt, reason)
  local s = w.world_events
  local e = copy(terms)
  e.cursor = #s.feed + 1; e.id = 'world_event_' .. e.cursor
  e.kind, e.type, e.tick, e.date = kind, kind, w.tick, w.date
  e.visibility = 'public'
  e.reason = reason
  local labels = {grain_storage_loss='粮仓实际损耗', reserve_delivery_opened='救济运单已开立，默认按期发运',
    reserve_delivery_settled='救济运单已交付', reserve_delivery_failed='救济运单到期未交付'}
  e.summary = (labels[kind] or kind) .. '：' .. (e.shipment_id or e.incident_id) .. '，生活物资 ' .. tostring(e.amount)
  if reason then e.summary = e.summary .. '（' .. reason .. '）' end
  if receipt then
    e.ledger_id, e.source = receipt.id, copy(receipt.source)
    e.request_id, e.cause_event_id = receipt.request_id, receipt.cause_event_id
    e.resource_delta = copy(receipt.resource_delta)
  end
  e.family='grain_storage'
  return emit_regional(w,e,kind=='grain_storage_loss' and {FROM} or {FROM,TO})
end
-- Shared, private authoritative executor for physical loss and fixed delivery.
local function effect(w, terms, request, source, damage)
  if w.paused then return {ok=false,reason='world_paused'} end
  if w.ledger.by_request_id[request] then return {ok=false,reason='request_id_conflict'} end
  local ref = 'physical_storage_loss'
  if not damage then
    local ok; ok, ref = Authority.check_permission(w, FROM, 'resource_transfer', TO)
    if not ok then return {ok=false,reason=ref} end
    local allowed, why = Authority.check_hard_constraints(w, {
      action_type='resource_transfer', actor_id=FROM, target_id=TO, receiver=TO,
      resource=RESOURCE, amount=terms.amount, from=FROM, to=TO})
    if not allowed then return {ok=false,reason=why} end
  end
  if Ledger.get_available_balance(w, FROM, RESOURCE) + 0.000001 < terms.amount then
    return {ok=false,reason='unfunded_available_stock'}
  end
  return Ledger.commit_atomic(w, {
    request_id=request, actor=FROM, target=damage and FROM or TO,
    type=damage and 'grain_storage_loss' or 'resource_transfer',
    source=source, cause_event_id=terms.cause_event_id or terms.incident_id,
    parent_event_id=terms.cause_event_id or terms.incident_id,
    effect_id=terms.shipment_id or terms.incident_id,
    transfers=not damage and {{from=FROM,to=TO,resource=RESOURCE,amount=terms.amount}} or nil,
    mints_burns=damage and {{account=FROM,resource=RESOURCE,delta=-terms.amount,reason='grain_storage_loss'}} or nil,
    visibility='public', authority_ref=ref, conditions=copy(terms),
    summary=damage and '粮仓损耗，核销农业部实际可用库存' or '执行固定救济运单，农业部向农民交付生活物资'})
end
local function deliver(w, shipment, request, source)
  if not shipment or shipment.status~='OPEN' then return {ok=false,reason='shipment_not_open'} end
  local result = effect(w, shipment.terms, request, source, false)
  if result.ok then
    shipment.status, shipment.receipt = 'SETTLED', copy(result)
    publish(w,'reserve_delivery_settled',shipment.terms,result.ledger_entry)
  end
  return result
end
function M.respond(w, request, actor, event_id)
  if actor~=FROM then return {ok=false,reason='shipment_actor_mismatch'} end
  if type(request)~='string' or #request<1 or #request>128 or request:find('%c') or request:sub(1,4)=='evt:' then
    return {ok=false,reason='invalid_event_request_id'}
  end
  local reason = Ledger.external_request_error(w,request)
  if reason then return {ok=false,reason=reason} end
  local sh = w.world_events.shipment
  if not sh or sh.terms.event_id~=event_id then return {ok=false,reason='unknown_shipment'} end
  if w.tick>=sh.terms.due_tick then return {ok=false,reason='shipment_response_late'} end
  return deliver(w,sh,request,{kind='decision',id=request})
end
function M.append_candidates(w, actor, list)
  local sh = w.world_events.shipment
  if actor==FROM and sh and sh.status=='OPEN' and w.tick<sh.terms.due_tick then
    local p = copy(sh.terms); p.event_response='deliver_now'; p.receiver=TO
    list[#list+1] = {candidate_id='cand_deliver_' .. p.shipment_id,action_type='resource_transfer',
      label='提前交付本张救济运单（不选择则默认按期发运）',params=p}
  end
end
function M.step(w, tick_events)
  if w.paused then return end
  local s = w.world_events
  local sh = s.shipment
  if sh and sh.status=='OPEN' and w.tick>=sh.terms.due_tick then
    local result = deliver(w,sh,'evt:delivery:' .. sh.terms.shipment_id,{kind='event',id=sh.terms.event_id})
    if not result.ok then
      sh.status='FAILED'
      publish(w,'reserve_delivery_failed',sh.terms,nil,result.reason)
    end
  end
  if w.tick>=s.next_tick then
    s.next_tick = w.tick + 60 + draw(s,61)
    s.serial = s.serial + 1
    local incident = 'grain_incident_' .. s.serial
    local available = Ledger.get_available_balance(w,FROM,RESOURCE)
    local amount = math.floor(math.min(8, available * 0.1)*100 + 0.000001)/100
    if amount>0 then
      local terms = {incident_id=incident,amount=amount,from=FROM,resource=RESOURCE}
      local result = effect(w,terms,'evt:loss:' .. incident,{kind='event',id=incident},true)
      if result.ok then
        local loss = publish(w,'grain_storage_loss',terms,result.ledger_entry)
        local qty = math.floor(math.min(6,Ledger.get_available_balance(w,FROM,RESOURCE))*100+0.000001)/100
        if qty>0 then
          local t = {shipment_id='relief_' .. s.serial,incident_id=incident,cause_event_id=loss.id,
            amount=qty,from=FROM,to=TO,resource=RESOURCE,due_tick=w.tick+5,
            authority='existing resource_transfer rights; active confirmed decrees; available stock rechecked',
            limitation='no reservation; no partial delivery; terminal failure at due date'}
          t.event_id = 'world_event_' .. (#s.feed+1)
          s.shipment = {terms=t,status='OPEN'}
          publish(w,'reserve_delivery_opened',t)
        end
      end
    end
  end
  -- Outbox drains once into daily chronicle; feed reads never consume it.
  for _, e in ipairs(s.pending) do tick_events[#tick_events+1]=copy(e) end
  s.pending = {}
end
function M.read(w, viewer, cursor, limit)
  if type(viewer)~='string' or (viewer~='player_leader' and not w.agents[viewer]) then
    return {ok=false,reason='unknown_viewer'}
  end
  if cursor == nil then cursor = 0 end
  if limit == nil then limit = 50 end
  local feed = w.world_events.feed
  if not integer(cursor,#feed) then return {ok=false,reason='invalid_cursor'} end
  if not integer(limit,100) or limit<1 then return {ok=false,reason='invalid_limit'} end
  -- Cursor is a scanned raw-feed position, not a count of visible rows.
  -- Scan hidden rows too, so clients never guess local event IDs.
  local out = {}; local last = cursor
  for i=cursor+1,#feed do
    last=i
    local row=require('world.national_briefing').project(w,feed[i],viewer)
    if row then out[#out+1]=row end
    if #out>=limit then break end
  end
  if #out==0 then setmetatable(out,{__index={__is_array=true}}) end
  return {ok=true,events=out,next_cursor=last,has_more=last<#feed}
end
return M
