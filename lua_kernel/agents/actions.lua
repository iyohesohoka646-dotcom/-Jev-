local Authority = require("governance.authority")
local Ledger = require("ledger.ledger")
local M = {}
-- Duties select evidence, not fictional effects in unimplemented sectors.
M.duties = {
 central_politburo={"Review national priorities", "macro"},
 central_general_office={"Review implementation receipts", "ledger"},
 central_org_dept={"Report office coverage; appointments require explicit player authorization", "staff"},
 central_finance_comm={"Review fiscal room", "fiscal"},
 state_council={"Review departmental execution", "ledger"},
 ndrc={"Review regional investment capacity", "capacity"},
 ministry_finance={"Allocate available public funds", "fiscal"},
 pboc={"Monitor prices; monetary instruments unsupported", "prices"},
 ministry_industry={"Propose industrial investment", "capacity"},
 ministry_agriculture={"Propose food investment", "food"},
 ministry_commerce={"Review market supply", "inventory"},
 ministry_hrss={"Review employment and living conditions", "employment"},
 ministry_civil_affairs={"Identify unmet basic needs", "food"},
 ministry_natural_resources={"Review facility footprint; land registry unsupported", "capacity"},
 ministry_ecology={"Report measured material inputs; emissions unsupported", "inputs"},
 sasac={"Review state industrial asset performance", "capacity"},
 ccdi_nsc={"Review committed execution evidence", "ledger"},
 national_audit={"Reconcile visible committed resource deltas", "audit"},
 stats_bureau={"Measure population weighted living conditions", "statistics"},
 local_industrial={"Review industrial region", "region"},
 local_agricultural={"Review agricultural region", "region"},
 local_commercial={"Review commercial region", "region"},
 soe_enterprise={"Operate owned productive assets", "capacity"},
 private_enterprise={"Invest in owned assets or report missing resources", "capacity"},
 commercial_bank={"Review liquidity and authorize bounded loans", "liquidity"},
 class_workers={"Choose industrial labor supply", "employment"},
 class_farmers={"Choose agricultural labor supply", "food"},
 class_capitalists={"Subscribe private enterprise capital", "liquidity"},
 class_techs={"Review professional work and training needs", "employment"}
}

function M.report(world, agent)
 local view = require("world.world").build_agent_view(world, agent.id, 64)
 local kind = M.duties[agent.id][2]
 local r = { duty = M.duties[agent.id][1], evidence_kind = kind, observed_tick = world.tick }
 local state = view.visible_state
 if kind == "ledger" or kind == "audit" then
  r.sample_limit, r.total_visible_entries, r.entries, r.net = 64, view.total_confirmed_deltas, {}, {}
  for _, e in ipairs(view.confirmed_deltas) do
   r.entries[#r.entries+1] = e.ledger_id
   for account, delta in pairs(e.resource_delta or {}) do
    r.net[account] = r.net[account] or {}
    for resource, value in pairs(delta) do r.net[account][resource] = (r.net[account][resource] or 0) + value end
   end
  end
 elseif kind == "staff" then
  r.offices, r.staffed = 0, 0
  for _, a in ipairs(world.agent_order) do
   r.offices = r.offices + #world.agents[a].offices
   if world.agents[a].identity.person_id then r.staffed = r.staffed + 1 end
  end
 elseif kind == "capacity" or kind == "inputs" then
  r.facilities, r.capacity, r.input_at_current_utilization = {}, 0, 0
  for _, id in ipairs(world.facility_order) do
   local f = world.facilities[id]
   if state.regions[f.region_id] then
    r.facilities[#r.facilities+1] = {id=id, owner_id=f.owner_id, capacity=f.capacity, utilization=f.utilization,
     input_production_goods=f.input_production_goods, output_resource=f.output_resource}
    r.capacity = r.capacity + f.capacity
    r.input_at_current_utilization = r.input_at_current_utilization + f.input_production_goods * f.utilization
   end
  end
 elseif kind == "liquidity" then r.accounts = state.accounts
 elseif kind == "fiscal" or kind == "macro" or kind == "prices" then r.measurements = state.macro
 else
  r.regions, r.population, r.shortage, r.weighted_satisfaction = state.regions, 0, 0, 0
  for _, region in pairs(state.regions) do
   r.population = r.population + region.population
   r.shortage = r.shortage + region.food_shortage
   r.weighted_satisfaction = r.weighted_satisfaction + region.population * region.satisfaction
  end
  if r.population > 0 then r.weighted_satisfaction = r.weighted_satisfaction / r.population end
  r.employment_rate = state.macro.employment_rate
 end
 return r
end

function M.report_candidate(world, agent, id)
 return {candidate_id=id or "cand_report_status_"..agent.id, action_type="info_report",
  label=M.duties[agent.id][1], params={role_report=true}, evidence=M.report(world, agent)}
end

function M.describe(agent, candidate)
 candidate.goal = M.duties[agent.id][1]
 candidate.strategy = candidate.label
 candidate.action = {type=candidate.action_type, resources=candidate.params,
  duration_days=candidate.action_type == "budget_allocation" and 30 or 1,
  monitor={"permission", "applicable_constraints", "available_resources", "ownership"}}
end

-- Coalesced, bounded by 29 role IDs. Existing JSON generate_candidates is the
-- immediate on-demand pathway; wake() is for local event producers.
function M.wake(world, agent_id)
 local agent = world.agents[agent_id]
 if not agent then return {ok=false, reason="unknown_agent"} end
 agent.active = true
 world.pending_wakeups[agent_id] = true
 return {ok=true, agent_id=agent_id}
end

function M.check(world, agent, cand)
 if cand.action_type=='plan_review' then return require('world.projects').check(world,agent.id,cand.params) end
 if cand.params.credit_operation then return require('world.credit').check_candidate(world,agent.id,cand) end
 local target = cand.params.receiver or agent.id
 local ok, reason = Authority.check_permission(world, agent.id, cand.action_type, target)
 if not ok then return false, reason end
 if cand.action_type == "budget_allocation" then
  local total = 0
  for _, pid in ipairs(cand.params.proposal_ids or {}) do
   local p = world.contracts.prop_by_id[pid]
   local grant = cand.params.proposal_allocations[pid] or 0
   if not p or not world.facilities[p.payload.target_facility] then return false, "invalid_project_recipient_or_facility" end
   local allowed, why = Authority.check_permission(world, agent.id, "budget_allocation", p.sender)
   if not allowed then return false, why end
   if grant < 0 or grant > (p.payload.counter_amount or p.payload.amount) then return false, "invalid_grant" end
   total = total + grant
  end
 end
 if cand.params.mode then
  local f = world.facilities[cand.params.facility_id]
  if not f or f.owner_id ~= agent.id then return false, "invalid_investment_facility" end
 end
 if cand.params.labor_effort then
  local owners = {industrial="class_workers", agricultural="class_farmers"}
  if owners[cand.params.home_region] ~= agent.id then return false, "labor_owner_mismatch" end
 end
 return true
end

function M.execute(world, request_id, agent, cand)
 local ok, ref = M.check(world, agent, cand)
 if not ok then return {ok=false, reason=ref} end
 local report = cand.params.role_report and M.report(world, agent)
 local result = Ledger.commit_atomic(world, {request_id=request_id, actor=agent.id,
  target=cand.params.receiver or agent.id, type=cand.action_type, plan_id=cand.candidate_id,
  transfers=cand.params.subscription and {{from=agent.id, to=cand.params.receiver, resource="money", amount=cand.params.subscription}} or {},
  conditions=report, time_cost=1, visibility="private", scope={agent.id}, authority_ref=ref,
  summary=cand.label})
 if result.ok and not result.idempotent_hit then
  agent.observations.last_report = report
  if cand.params.subscription then require('world.events').wake(world,cand.params.receiver) end
 end
 return result
end
return M
