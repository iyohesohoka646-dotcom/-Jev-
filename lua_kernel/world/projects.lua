-- Multi-day commitments: resource blocking, bounded policy review and cancellation.
-- Lua presents choices. Only the external agent chooses whether to retain a commitment.
local L=require('ledger.ledger')
local A=require('governance.authority')
local V=require('governance.validation')
local Events=require('world.events')
local M={}
local function round(x) return math.floor(x*100+0.5)/100 end
local function clamp(x,a,b) return math.max(a,math.min(b,x)) end
function M.materials_for(amount) return math.ceil(amount*0.45*100-1e-8)/100 end
function M.find(w,actor,id)
  local a=w.agents[actor]
  for _,p in ipairs(a and a.active_plans or {}) do if p.plan_id==id then return p end end
end
function M.open(w,actor,facility)
  for _,p in ipairs((w.agents[actor] or {}).active_plans or {}) do
    if p.status~='COMPLETED' and p.status~='CANCELLED' and (not facility or p.target_facility==facility) then return true end
  end
  for _,p in ipairs(w.contracts.proposals) do
    if p.sender==actor and (p.status=='PENDING' or p.status=='COUNTERED' or p.status=='ESCALATED_CENTRAL')
      and (not facility or p.payload.target_facility==facility) and (not p.expiry_tick or w.tick<=p.expiry_tick) then return true end
  end
  return false
end
local function started(p) return (p.budget_total-p.budget_remaining)>0.000001 end
local function action(w,actor,p)
  local f=w.facilities[p.target_facility]
  return {actor_id=actor,target_id=f and f.owner_id,action_type='produce_invest',target_facility=p.target_facility}
end
local function conflicts(w,actor,p)
  local out={}; local payload=action(w,actor,p)
  for _,d in ipairs(w.decrees.list) do
    if A.decree_applies(w,d,payload) then
      for _,h in ipairs(d.hard_constraints or {}) do
        if h.type=='forbid_action' and h.action_type=='produce_invest'
          and (p.commitment_exemptions or {})[d.id]~=d.version then
          out[#out+1]={decree_id=d.id,version=d.version}; break
        end
      end
    end
  end
  return out
end
local function signature(list)
  local parts={}; for _,d in ipairs(list) do parts[#parts+1]=d.decree_id..':'..d.version end
  table.sort(parts); return table.concat(parts,'|')
end
local function event(w,actor,p,kind,reason,extra)
  local e={type=kind,tick=w.tick,actor=actor,sender=actor,receivers={actor,'ministry_finance'},
    plan_id=p.plan_id,proposal_id=p.proposal_id,reservation_id=p.reservation_id,
    status=p.status,reason=reason,summary=reason or kind,payload=extra}
  return Events.emit(w,e)
end
local function block(w,actor,p,reason,kind)
  if p.status~='BLOCKED' or p.blocked_reason~=reason then
    p.status='BLOCKED'; p.blocked_reason=reason; p.blocked_kind=kind; p.blocked_since=w.tick
    L.record_execution_result(w,actor,{status='BLOCKED',reason=reason,summary='项目阻塞：'..reason})
    event(w,actor,p,'plan_blocked',reason)
  end
end
function M.refresh(w,actor,p)
  if p.status=='COMPLETED' or p.status=='CANCELLED' then return end
  local list=conflicts(w,actor,p); local key=signature(list)
  if #list>0 then
    if not started(p) then block(w,actor,p,'new_investment_forbidden:'..key,'policy'); return end
    -- A stopped commitment remains stopped until a permitted resume or cancellation.
    if p.status=='SUSPENDED' and p.review and p.review.signature==key then return end
    if not p.review or p.review.signature~=key then
      p.review_seq=(p.review_seq or 0)+1
      local completion=clamp(1-p.budget_remaining/p.budget_total,0,1)
      local compliance=(w.agents[actor].personality or {}).compliance or 0.8
      p.review={id=p.plan_id..':review:'..p.review_seq,signature=key,decree_versions=list,
        stop_probability=round(clamp(0.35+0.4*compliance-0.3*completion,0.1,0.9)),
        influence_factors={compliance=compliance,completion_ratio=completion,
          sunk_budget=round(p.budget_total-p.budget_remaining),remaining_budget=p.budget_remaining}}
      p.status='REVIEW_REQUIRED'; p.blocked_reason='new_decree_requires_agent_review'; p.blocked_kind='policy_review'
      event(w,actor,p,'plan_review_required',p.blocked_reason,V.copy(p.review))
    elseif p.status~='SUSPENDED' then p.status='REVIEW_REQUIRED' end
    return
  end
  if p.status=='REVIEW_REQUIRED' or (p.status=='BLOCKED' and p.blocked_kind=='policy') then
    p.status='ACTIVE'; p.blocked_reason=nil; p.blocked_kind=nil; p.review=nil
    event(w,actor,p,'plan_unblocked','policy_restriction_removed')
  end
end
function M.refresh_all(w)
  for _,id in ipairs(w.agent_order) do for _,p in ipairs(w.agents[id].active_plans or {}) do M.refresh(w,id,p) end end
end
function M.can_resume(w,actor,p)
  if #conflicts(w,actor,p)>0 then return false,'active_policy_restriction' end
  local f=w.facilities[p.target_facility]
  if not f then return false,'missing_facility' end
  local ok,reason=A.check_permission(w,actor,'produce_invest',f.owner_id)
  if not ok then return false,reason end
  local tranche=p.remaining_ticks==1 and p.budget_remaining or round(p.budget_remaining/p.remaining_ticks)
  if tranche<=0 then tranche=math.min(p.budget_remaining,0.01) end
  local materials=round(M.materials_for(p.budget_total-p.budget_remaining+tranche)-(p.materials_consumed or 0))
  if L.get_available_balance(w,f.owner_id,'production_goods')+1e-6<materials then return false,'insufficient_construction_materials' end
  if p.reservation_id then
    local r=w.ledger.res_by_id[p.reservation_id]
    if not r or r.status~='LOCKED' or r.remaining_amount+1e-6<tranche then return false,'reservation_unavailable' end
  end
  return true
end
function M.candidates(w,actor)
  local out={}
  local review_plan
  for _,p in ipairs(w.agents[actor].active_plans or {}) do
    M.refresh(w,actor,p)
    if not review_plan and p.status=='REVIEW_REQUIRED' then review_plan=p end
  end
  for _,p in ipairs(w.agents[actor].active_plans or {}) do
    if (not review_plan or p==review_plan) and p.status~='COMPLETED' and p.status~='CANCELLED' then
      local function add(decision,label)
        out[#out+1]={candidate_id='cand_plan_'..decision..'_'..p.plan_id,action_type='plan_review',label=label,
          params={plan_id=p.plan_id,decision=decision,plan_status=p.status,blocked_kind=p.blocked_kind,blocked_reason=p.blocked_reason,
            blocked_since=p.blocked_since,blocked_since_tick=p.blocked_since,
            blocked_ticks=p.blocked_since and math.max(0,w.tick-p.blocked_since) or 0,review_id=p.review and p.review.id,
            decree_versions=p.review and V.copy(p.review.decree_versions) or {}},
          decision_hints=p.review and {stop_probability=p.review.stop_probability,influence_factors=V.copy(p.review.influence_factors)} or nil}
      end
      if p.status=='REVIEW_REQUIRED' then
        add('continue','继续履行已开工项目承诺（仅豁免本次禁令版本）')
        add('stop','自主停工并保留剩余预算，等待重新评估')
      elseif (p.status=='SUSPENDED' or p.status=='BLOCKED') and M.can_resume(w,actor,p) then
        add('resume','恢复项目；下一次分期仍须满足资源条件')
      end
      if p.status=='BLOCKED' or p.status=='SUSPENDED' or p.status=='ACTIVE' then
        add('wait',p.status=='ACTIVE' and '维持已批准项目计划，等待下一期执行' or '等待资源或政策条件恢复，保留剩余预算')
      end
      -- While a policy review is pending, offer exactly the continue/stop pair.
      -- Cancellation remains available after stopping, or for any blocked/active plan.
      if p.status~='REVIEW_REQUIRED' then add('cancel','取消项目并释放尚未支付的锁定预算') end
    end
  end
  return out
end
function M.check(w,actor,params)
  local p=M.find(w,actor,params.plan_id)
  if not p or p.status=='COMPLETED' or p.status=='CANCELLED' then return false,'plan_not_open' end
  local d=params.decision
  if d=='continue' or d=='stop' then
    if p.status~='REVIEW_REQUIRED' or not started(p) or not p.review or params.review_id~=p.review.id
      or signature(params.decree_versions or {})~=p.review.signature
      or signature(conflicts(w,actor,p))~=p.review.signature then return false,'stale_plan_review' end
  elseif d=='resume' then
    if p.status~='BLOCKED' and p.status~='SUSPENDED' then return false,'plan_not_stopped' end
    return M.can_resume(w,actor,p)
  elseif d=='wait' then
    if p.status~='BLOCKED' and p.status~='SUSPENDED' and p.status~='ACTIVE' then return false,'plan_not_waitable' end
  elseif d~='cancel' then return false,'invalid_plan_decision' end
  return true
end
function M.execute(w,request,actor,params)
  local ok,reason=M.check(w,actor,params); if not ok then return {ok=false,reason=reason} end
  local p=M.find(w,actor,params.plan_id); local d=params.decision
  local release=0; local r=p.reservation_id and w.ledger.res_by_id[p.reservation_id]
  if d=='cancel' and r and r.status=='LOCKED' then release=r.remaining_amount end
  local result=L.commit_atomic(w,{request_id=request,actor=actor,target=actor,type='plan_review',plan_id=p.plan_id,
    proposal_id=p.proposal_id,reservation_id=p.reservation_id,authority_ref='owned_commitment_review',
    conditions={decision=d,review_id=params.review_id,decree_versions=V.copy(params.decree_versions),released_amount=release},
    summary='项目决策：'..d})
  if not result.ok or result.idempotent_hit then return result end
  if d=='continue' then
    p.commitment_exemptions=p.commitment_exemptions or {}
    for _,v in ipairs(p.review.decree_versions) do p.commitment_exemptions[v.decree_id]=v.version end
    p.status='ACTIVE'; p.blocked_reason=nil; p.blocked_kind=nil; p.review=nil
  elseif d=='stop' then p.status='SUSPENDED'; p.blocked_reason='agent_chose_stop'
  elseif d=='resume' then p.status='ACTIVE'; p.blocked_reason=nil; p.blocked_kind=nil; p.review=nil
  elseif d=='cancel' then
    if r and r.status=='LOCKED' then L.release_reservation(w,r.id) end
    p.status='CANCELLED'; p.cancelled_tick=w.tick; p.released_amount=release; p.blocked_reason=nil
  end
  if d~='wait' then event(w,actor,p,'plan_decision',d,{ledger_id=result.ledger_entry.id,released_amount=release}) end
  result.plan_id=p.plan_id; result.plan_status=p.status; result.decision=d; result.released_amount=release
  return result
end
function M.advance(w,tick_events)
  for _,actor in ipairs(w.agent_order) do
    for _,p in ipairs(w.agents[actor].active_plans or {}) do
      M.refresh(w,actor,p)
      if (p.status=='ACTIVE' or (p.status=='BLOCKED' and p.blocked_kind=='resource')) and p.remaining_ticks>0 then
        local f=w.facilities[p.target_facility]
        local permitted,why
        if f then permitted,why=A.check_permission(w,actor,'produce_invest',f.owner_id) end
        if not f or not permitted then block(w,actor,p,why or 'missing_facility','permission')
        else
          local tranche=round(p.budget_remaining/p.remaining_ticks)
          if p.remaining_ticks==1 then tranche=round(p.budget_remaining)
          elseif tranche<=0 then tranche=math.min(p.budget_remaining,0.01) end
          local spent=round(p.budget_total-p.budget_remaining+tranche)
          local materials=round(M.materials_for(spent)-(p.materials_consumed or 0))
          local transfers={}
          if p.reservation_id then
            local reservation=w.ledger.res_by_id[p.reservation_id]
            transfers[#transfers+1]={from=reservation and reservation.account_id or 'national_treasury',to=f.owner_id,
              resource='money',amount=tranche,partial_reservation_id=p.reservation_id}
          elseif f.owner_id~=actor then transfers[#transfers+1]={from=actor,to=f.owner_id,resource='money',amount=tranche} end
          transfers[#transfers+1]={from=f.owner_id,to='private_enterprise',resource='money',amount=tranche}
          local result=L.commit_atomic(w,{request_id='plan_'..p.plan_id..'_t'..w.tick,parent_event_id=p.parent_event_id,
            actor=actor,target=f.owner_id,type='produce_invest',plan_id=p.plan_id,proposal_id=p.proposal_id,
            reservation_id=p.reservation_id,approval_ledger_id=p.approval_ledger_id,decree_id=p.decree_id,decree_version=p.decree_version,
            transfers=transfers,mints_burns={{account=f.owner_id,resource='production_goods',delta=-materials,reason='construction_material_consumption'}},
            time_cost=1,method='authorized_admin',visibility='ministry',scope={actor,f.owner_id,'ministry_finance'},
            authority_ref='approved_plan:'..p.plan_id,conditions={commitment_exemptions=V.copy(p.commitment_exemptions or {})},
            summary=string.format('项目分期支付 %.2f，建设材料 %.2f',tranche,materials)})
          if result.ok and not result.idempotent_hit then
            local was_blocked=p.status=='BLOCKED'
            local gain=round(spent*0.15); f.capacity=round(f.capacity+gain-(p.capacity_added or 0)); p.capacity_added=gain
            p.materials_consumed=round((p.materials_consumed or 0)+materials)
            p.budget_remaining=round(math.max(0,p.budget_remaining-tranche)); p.remaining_ticks=p.remaining_ticks-1
            p.progress_pct=round(((p.total_ticks or 30)-p.remaining_ticks)/(p.total_ticks or 30)*100)
            p.status='ACTIVE'; p.blocked_reason=nil; p.blocked_kind=nil; p.started_tick=p.started_tick or w.tick
            if was_blocked then event(w,actor,p,'plan_unblocked','resources_restored') end
            if p.remaining_ticks<=0 or p.budget_remaining<=1e-6 then
              p.remaining_ticks=0; p.status='COMPLETED'; p.progress_pct=100
              local e=event(w,actor,p,'plan_completed','项目竣工',{ledger_id=result.ledger_entry.id})
              e.ledger_id=result.ledger_entry.id; e.approval_ledger_id=p.approval_ledger_id; tick_events[#tick_events+1]=e
            end
          elseif not result.ok then block(w,actor,p,result.reason,'resource') end
        end
      end
    end
  end
end
return M
