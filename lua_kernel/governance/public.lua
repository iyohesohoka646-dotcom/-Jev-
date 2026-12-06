local M = {}
local V = require('governance.validation')
local A = require('governance.authority')
function M.network(world)
  local edges=V.copy(world.authority.edges)
  for _,d in ipairs(world.decrees.list) do
    for i,g in ipairs((d.authorization or {}).grants or {}) do
      local edge=V.copy(g)
      edge.id=d.id..':grant:'..i; edge.decree_id=d.id
      edge.effective_tick=d.effective_tick
      edge.expires_tick=math.min(g.expires_tick or math.huge,d.expiry_tick or math.huge)
      if edge.expires_tick==math.huge then edge.expires_tick=nil end
      edge.active=A.decree_applies(world,d,{actor_id=g.from_id,target_id=g.to_id}) and (not edge.expires_tick or world.tick<=edge.expires_tick)
      edges[#edges+1]=edge
    end
  end
  for _,e in ipairs(edges) do if e.active==nil then e.active=not e.expires_tick or world.tick<=e.expires_tick end end
  return {relationship_types=A.relation_actions,edges=edges,persons=world.authority.persons,
    offices=world.authority.offices,organizations=world.authority.organizations}
end
-- Point each affected institution's identity at the current occupant of its offices.
-- Only the reference changes; persons, accounts, plans and memories are untouched.
local function sync_identity(world,org_id)
  for _,agent in pairs(world.agents or {}) do
    if type(agent)=='table' and agent.organization==org_id and type(agent.offices)=='table' then
      local occupant
      for _,oid in ipairs(agent.offices) do
        local o=world.authority.offices[oid]
        if o and o.person_id then occupant=o.person_id; break end
      end
      local identity={}
      if type(agent.identity)=='table' then for k,v in pairs(agent.identity) do identity[k]=v end end
      identity.person_id=occupant
      agent.identity=identity
    end
  end
end
function M.assign(world,request_id,person_id,office_id)
  if type(request_id)~='string' or request_id=='' then return {ok=false,reason='invalid_request_id'} end
  local receipts=world.governance_receipts or {}
  local prior=receipts[request_id]
  if prior then
    if prior.person_id~=person_id or prior.office_id~=office_id then return {ok=false,reason='request_conflict'} end
    return prior
  end
  if world.paused then
    if not world.authority.persons[person_id] or not world.authority.offices[office_id] then
      return {ok=false,reason='unknown_person_or_office'}
    end
    local queue=world.ledger.player_queue
    for _,item in ipairs(queue) do
      if type(item)=='table' and item.type=='assign_office' and item.request_id==request_id then
        if item.person_id~=person_id or item.office_id~=office_id then return {ok=false,reason='request_conflict'} end
        return {ok=true,queued=true,queue='player_queue',request_id=request_id,idempotent_hit=true}
      end
    end
    queue[#queue+1]={type='assign_office',request_id=request_id,person_id=person_id,office_id=office_id}
    return {ok=true,queued=true,queue='player_queue',request_id=request_id}
  end
  local person=world.authority.persons[person_id]
  local office=world.authority.offices[office_id]
  if not person or not office then return {ok=false,reason='unknown_person_or_office'} end
  local ledger=require('ledger.ledger').commit_atomic(world,{request_id='governance:'..request_id,
    actor='player_leader',target=office.org_id,type='admin_execution',authority_ref='supreme_authority',
    scope={person_id=person_id,office_id=office_id},summary='Office assignment'})
  if not ledger.ok then return ledger end
  -- Institutions retain their agents, accounts, plans and memories; office occupancy
  -- is a separate relation. No copy/reset of a person's persistent record occurs.
  local affected={}
  if office.org_id then affected[office.org_id]=true end
  for _,o in pairs(world.authority.offices) do
    if o.person_id==person_id then
      if o.org_id then affected[o.org_id]=true end
      o.person_id=nil
    end
  end
  office.person_id=person_id
  for org_id in pairs(affected) do sync_identity(world,org_id) end
  local result={ok=true,person_id=person_id,office_id=office_id,request_id=request_id,ledger_entry=ledger.ledger_entry}
  world.governance_receipts=receipts; receipts[request_id]=result
  local ev={id='assignment:'..request_id,tick=world.tick,type='office_assignment',sender='player_leader',
    receiver=office.org_id,payload=V.copy(result),authority_ref='supreme_authority'}
  world.events[#world.events+1]=ev
  return result
end
return M
