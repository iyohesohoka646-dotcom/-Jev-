-- Connect the finite event families to the existing day, candidate and report APIs.
local order = {'seasons','occurrences','health','pressures','disclosure'}
local modules = {
  seasons=require('world.seasons'), occurrences=require('world.occurrences'),
  health=require('world.community'), pressures=require('world.pressures'), disclosure=require('world.disclosure')
}
local national={'national_rail','national_strike','national_food','regional_weather','national_fiscal'}
local public_modules={}
for _,name in ipairs(national) do
  public_modules[name]=true
  if name=='regional_weather' then
    local ok,mod=pcall(require,'world.'..name)
    if ok then modules[name]=mod
    elseif not tostring(mod):find("module 'world.regional_weather' not found",1,true) then error(mod) end
  else modules[name]=require('world.'..name) end
end
local copy=require('governance.validation').copy
local Evidence=require('world.national_evidence')
local function trusted(w,name,emit)
  return function(row,ids)
    if w.paused or type(row)~='table' then return end
    local prepared=Evidence.prepare(row)
    local proof=Evidence.verify(w,name,prepared,row)
    if not proof then return end
    local briefing=require('world.national_briefing')
    local wakes=briefing.wakes(w,prepared,ids)
    local e=emit(prepared,wakes)
    if e then briefing.register(w,e,wakes,proof) end
    return e
  end
end
local function owner(w,id)
  if type(id)~='string' or id=='' then return end
  local found
  for _,name in ipairs(national) do
    local mod=modules[name]
    if mod and ((mod.owns and mod.owns(w,id)) or Evidence.case(w,name,id)) then
      if found then return end
      found=name
    end
  end
  return found
end
local function execute(w,name,cmd,actor,emit,candidate)
  if w.paused then return {ok=false,reason='world_paused'} end
  local s=w.world_events
  s.national_requests=s.national_requests or {}
  local old=s.national_requests[cmd.request_id]
  if old then
    if old.module~=name or old.actor~=actor or old.case_id~=cmd.case_id or old.choice_id~=cmd.choice_id then
      return {ok=false,reason='request_id_conflict'}
    end
    local r=copy(old.result); r.idempotent_hit=true; return r
  end
  if owner(w,cmd.case_id)~=name then return {ok=false,reason='unknown_national_case'} end
  if (s.player_orders or {})[cmd.request_id] then return {ok=false,reason='request_id_conflict'} end
  local mod=modules[name]
  if type(mod[candidate and 'act' or 'command'])~='function' then return {ok=false,reason='unknown_national_case'} end
  if (w.ledger.by_request_id or {})[cmd.request_id] then return {ok=false,reason='request_id_conflict'} end
  local result
  if candidate then
    -- actions.describe adds presentation fields after fixed candidates are built.
    local fixed={candidate_id=candidate.candidate_id,action_type=candidate.action_type,label=candidate.label,params=copy(candidate.params)}
    result=mod.act(w,cmd.request_id,actor,fixed,trusted(w,name,emit))
  else result=mod.command(w,cmd,trusted(w,name,emit)) end
  result=result or {ok=false,reason='unknown_national_case'}
  if result.ok then s.national_requests[cmd.request_id]={module=name,actor=actor,case_id=cmd.case_id,
    choice_id=cmd.choice_id,result=copy(result)} end
  return result
end
local M = {}
function M.init(w) for _,name in ipairs(order) do modules[name].init(w) end; for _,name in ipairs(national) do if modules[name] and modules[name].init then modules[name].init(w) end end end
local before_calendar={'seasons','occurrences','health','disclosure'}
function M.step(w, emit, phase)
  if w.paused then return end
  if phase=='payroll' then modules.pressures.step(w,emit); for _,name in ipairs(national) do if modules[name] and modules[name].step then modules[name].step(w,trusted(w,name,emit)) end end; return end
  for _,name in ipairs(before_calendar) do modules[name].step(w,emit) end
end
function M.candidates(w, actor, list)
  for _,name in ipairs(order) do modules[name].candidates(w,actor,list) end
  for _,name in ipairs(national) do if modules[name] and modules[name].candidates then modules[name].candidates(w,actor,list) end end
end
function M.act(w,request,actor,candidate,emit)
  if type(candidate)~='table' or type(candidate.params)~='table' then return {ok=false,reason='invalid_fixed_candidate'} end
  local key=candidate.params.world_event_module
  local mod=(key=='community') and modules.health or modules[key]
  if not mod then return {ok=false,reason='unknown_world_event_action'} end
  if type(request)~='string' or #request==0 or #request>128 or request:find('%c') or request:sub(1,4)=='evt:' then
    return {ok=false,reason='invalid_event_request_id'}
  end
  if public_modules[key] then
    return execute(w,key,{case_id=candidate.params.case_id,choice_id=candidate.params.choice_id,request_id=request},
      type(actor)=='table' and actor.id or actor,emit,candidate)
  end
  if w.world_events.national_requests and w.world_events.national_requests[request] then return {ok=false,reason='request_id_conflict'} end
  if not mod.act then return {ok=false,reason='unknown_world_event_action'} end
  return mod.act(w,request,actor,candidate,emit)
end
function M.views(w,actor)
  local out={}
  for _,name in ipairs(order) do local mod=modules[name]; if mod.view then out[name=='health' and 'community' or name]=mod.view(w,actor) end end
  return out
end
function M.player(w) return modules.disclosure.view(w,'player_leader') end
function M.command(w,cmd,emit)
  if (w.world_events.national_requests or {})[cmd.request_id] then return {ok=false,reason='request_id_conflict'} end
  return modules.disclosure.command(w,cmd,emit)
end
function M.factor(w,facility,record_shift)
  return modules.seasons.factor(w,facility,record_shift)*modules.occurrences.factor(w,facility)*modules.health.factor(w,facility)*modules.national_strike.factor(w,facility)
end
function M.demand(w,region)
  return modules.seasons.demand(w,region)*(modules.health.demand and modules.health.demand(w,region) or 1)
end
function M.national_command(w,cmd,emit)
  if not require('world.national_briefing').validate_command(cmd) then return {ok=false,reason='invalid_national_command'} end
  local old=(w.world_events.national_requests or {})[cmd.request_id]
  local name=old and old.module or owner(w,cmd.case_id)
  if not name then return {ok=false,reason='unknown_national_case'} end
  return execute(w,name,cmd,'player_leader',emit)
end
-- Isolated lazy tables keep validation writes away from the live world. Cost
-- follows visited tables, rather than copying ten years of feed per choice.
local function isolated(root)
  local cache={}
  local function wrap(base)
    if type(base)~='table' then return base end
    if cache[base] then return cache[base] end
    local proxy,values,present={},{},{}
    cache[base]=proxy
    local function get(k) if present[k] then return values[k] end; return wrap(base[k]) end
    setmetatable(proxy,{__index=function(_,k) return get(k) end,
      __newindex=function(_,k,v) present[k]=true; values[k]=v end,
      __len=function()
        local n=#base
        while n>0 and get(n)==nil do n=n-1 end
        while get(n+1)~=nil do n=n+1 end
        return n
      end,
      __pairs=function()
        local k,extra,base_done=nil,nil,false
        return function()
          if not base_done then
            while true do
              k=next(base,k); if k==nil then base_done=true; break end
              local v=get(k); if v~=nil then return k,v end
            end
          end
          while true do
            extra=next(present,extra); if extra==nil then return end
            if base[extra]==nil and values[extra]~=nil then return extra,values[extra] end
          end
        end
      end})
    return proxy
  end
  return wrap(root)
end
function M.national_views(w)
  local grouped={}
  -- The player may queue a choice while the clock is frozen. Evaluate the
  -- options against a running *copy*, never execute against the paused world.
  local function running_probe()
    local probe=isolated(w)
    probe.paused=false
    return probe
  end
  for _,name in ipairs(national) do
    local mod=modules[name]
    if mod and type(mod.command)=='function' then
      local choices={}
      local function add(c,id)
        if type(c)~='table' or c.enabled==false then return end
        local p=c.params or {}
        local case_id=c.case_id or p.case_id or id
        local choice_id=c.choice_id or p.choice_id
        if type(case_id)=='string' and type(choice_id)=='string' and type(c.label)=='string'
          and owner(w,case_id)==name then
          choices[#choices+1]={case_id=case_id,choice_id=choice_id,label=c.label}
        end
      end
      -- Modules supply current legal choices; no synthetic food-only defer.
      if mod.view then
        local ok,v=pcall(mod.view,running_probe(),'player_leader')
        if ok and type(v)=='table' and v.enabled~=false then
          for _,c in pairs(v.candidates or {}) do add(c) end
          for _,c in pairs(v.choices or {}) do add(c,v.case_id) end
          for id,c in pairs(v.cases or {}) do
            if c.enabled~=false then
              for _,ch in pairs(c.choices or c.candidates or {}) do
                add(ch,c.case_id or c.id or (type(id)=='string' and id or nil))
              end
            end
          end
        end
      elseif mod.candidates then
        local list={}
        local ok,result=pcall(mod.candidates,running_probe(),'player_leader',list)
        if ok then for _,c in pairs(result or list) do add(c) end end
      end
      table.sort(choices,function(a,b)
        if a.case_id~=b.case_id then return a.case_id<b.case_id end
        if a.choice_id~=b.choice_id then return a.choice_id<b.choice_id end
        return a.label<b.label
      end)
      local checked={}
      for _,ch in ipairs(choices) do
        checked[ch.case_id]=checked[ch.case_id] or {}
        if not checked[ch.case_id][ch.choice_id] then
          checked[ch.case_id][ch.choice_id]=true
           local probe=running_probe(); local req='national_view_probe'
          while (probe.ledger.by_request_id or {})[req] or (probe.world_events.national_requests or {})[req]
            or (probe.world_events.player_orders or {})[req] or ((probe[name] or {}).requests or {})[req] do req=req..'x' end
          local ok,r=pcall(mod.command,probe,{type='national_event_decision',case_id=ch.case_id,
            choice_id=ch.choice_id,request_id=req},function() end)
          if ok and r and r.ok then
            local item=grouped[ch.case_id]
            if not item then item={case_id=ch.case_id,choices={}}; grouped[ch.case_id]=item end
            item.choices[#item.choices+1]={choice_id=ch.choice_id,label=ch.label}
          end
        end
      end
    end
  end
  local ids,items={},{}; for id in pairs(grouped) do ids[#ids+1]=id end; table.sort(ids)
  for _,id in ipairs(ids) do
    table.sort(grouped[id].choices,function(a,b) return a.choice_id<b.choice_id end)
    items[#items+1]=grouped[id]
  end
  return {action_items=items}
end
return M
