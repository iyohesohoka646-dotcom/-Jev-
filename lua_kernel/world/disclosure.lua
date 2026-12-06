-- Private warehouse records. Ordinary projections MUST apply the filters in NOTES.md.
local L = require('ledger.ledger')
local A = require('governance.authority')
local Actions = require('agents.actions')
local M = {}
local OWNER, RECEIVER, GOODS = 'ministry_agriculture', 'ministry_finance', 'survival_goods'
local function copy(v)
  if type(v)~='table' then return v end
  local r={}; for k,x in pairs(v) do r[k]=copy(x) end; return r
end
local function no(reason) return {ok=false,reason=reason} end
local function actor_id(a) return type(a)=='table' and a.id or a end
local function valid(r) return type(r)=='string' and #r>0 and #r<=128 and not r:find('%c') and r:sub(1,4)~='evt:' end
local function announce(w,c,emit,kind)
  if emit then emit({kind=kind,family='warehouse_reporting',incident_id=c.id,
    summary='仓储签报事项状态已更新；授权人员可查阅办理进度。'}, {OWNER}) end
end
local function check(w,actor,kind,target,extra)
  local ok,ref=A.check_permission(w,actor,kind,target)
  if not ok then return false,ref end
  local p=copy(extra or {}); p.actor_id=actor; p.action_type=kind; p.target_id=target; p.receiver=target
  local allowed,why=A.check_hard_constraints(w,p)
  return allowed,allowed and ref or why
end
local function commit(w,c,r,actor,kind,target,extra,system)
  local spec=extra or {}; spec.request_id=r; spec.actor=actor; spec.target=target; spec.type=kind
  spec.source={kind=system and 'event' or 'decision',id=r}
  spec.cause_event_id=c.id; spec.effect_id=c.id..':'..kind
  spec.visibility='private'; spec.scope={OWNER}; spec.conditions={world_event_module='disclosure'}
  spec.summary='仓储事项内部凭证（内容按授权另行查阅）'
  return L.commit_atomic(w,spec)
end
local function replay(w,c,r,actor,kind)
  local e=w.ledger.by_request_id[r]
  if not e then return nil end
  if e.actor~=actor or e.type~=kind or e.cause_event_id~=c.id then return no('request_id_conflict') end
  return L.commit_atomic(w,{request_id=r,actor=actor,source=e.source})
end
local function reserve(w,c,amount)
  local r,why=L.create_reservation(w,{account_id=OWNER,resource=GOODS,amount=amount,
    owner_id=OWNER,target_id=OWNER,purpose='disclosure_private_lot',request_id=c.id..':hold:'..w.tick})
  if r then c.reservation=r.id end
  return r,why
end
function M.init(w)
  local seed=tonumber(w.seed) or 20261205
  if seed~=seed or math.abs(seed)==math.huge then seed=20261205 end
  local s={rng=(math.floor(seed)%2147483646)+1,serial=0,inspector_until=0}
  s.rng=(s.rng*48271)%2147483647; s.next_tick=1+s.rng%20
  w.disclosure=s
end
local labels={current='签署实测数：按本批次盘点日期如实上报',
  defer='签署暂报：尚未报定数，次日自动完成真实签报',
  carry_forward='沿用旧高数冒充当前数：明知已有新盘点仍签报旧数'}
local function candidate(c,mode)
  return {candidate_id='cand_disclosure_'..c.id..'_'..mode,action_type='info_report',label=labels[mode],
    params={world_event_module='disclosure',case_id=c.id,report_mode=mode,receiver=RECEIVER,effect_id=c.id..':info_report'}}
end
function M.candidates(w,actor,list)
  local c=w.disclosure and w.disclosure.case
  if w.paused or actor_id(actor)~=OWNER or not c or c.status~='MEASURED' or w.tick>=c.due then return end
  for _,mode in ipairs({'current','defer','carry_forward'}) do
    local cand=candidate(c,mode)
    if Actions.check(w,w.agents[OWNER],cand) and check(w,OWNER,'info_report',RECEIVER) then list[#list+1]=cand end
  end
end
local function sign(w,c,r,mode,emit,system)
  local ok,ref=check(w,OWNER,'info_report',RECEIVER)
  if not ok then return no(ref) end
  local result=commit(w,c,r,OWNER,'info_report',RECEIVER,{authority_ref=ref},system)
  if not result.ok then return result end
  if mode=='defer' then
    c.status='PROVISIONAL'; c.complete_tick=w.tick+1
    c.claim={signer=OWNER,signed_tick=w.tick,signed_date=w.date,provisional=true,
      statement='暂报未定数，次日按实测记录完成签报。'}
  else
    if c.claim and c.claim.provisional then c.provisional=copy(c.claim) end
    c.status='SIGNED'
    c.claim={signer=OWNER,signed_tick=w.tick,signed_date=w.date,stated_tick=c.truth.tick,
      stated_date=c.truth.date,count=mode=='carry_forward' and c.old.count or c.truth.count,
      statement='签报数量对应所列盘点日期的本批次库存。'}
  end
  announce(w,c,emit,'warehouse_report_signed'); return result
end
function M.act(w,request,actor,cand,emit)
  if w.paused then return no('world_paused') end
  if actor_id(actor)~=OWNER or not valid(request) then return no('invalid_actor_or_request') end
  local c=w.disclosure and w.disclosure.case; local p=type(cand)=='table' and cand.params
  if not c or type(p)~='table' or p.case_id~=c.id or not labels[p.report_mode] then return no('unknown_case_or_mode') end
  local expected=candidate(c,p.report_mode)
  if cand.candidate_id~=expected.candidate_id or cand.action_type~='info_report' or p.receiver~=RECEIVER
    or p.world_event_module~='disclosure' or p.effect_id~=expected.params.effect_id then return no('invalid_candidate') end
  local old=replay(w,c,request,OWNER,'info_report'); if old then return old end
  if c.status~='MEASURED' or w.tick>=c.due then return no('report_closed_or_late') end
  local ok,why=Actions.check(w,w.agents[OWNER],expected); if not ok then return no(why) end
  return sign(w,c,request,p.report_mode,emit,false)
end
function M.command(w,cmd,emit)
  if w.paused then return no('world_paused') end
  if type(cmd)~='table' or not valid(cmd.request_id) then return no('invalid_request') end
  local c=w.disclosure and w.disclosure.case
  if not c or c.id~=cmd.case_id then return no('unknown_case') end
  local audit=cmd.type=='request_warehouse_audit'
  if not audit and cmd.type~='request_batch_delivery' then return no('unknown_command') end
  local kind=audit and 'warehouse_audit_order' or 'warehouse_delivery_order'
  local old=replay(w,c,cmd.request_id,'player_leader',kind); if old then return old end
  if c.status~='SIGNED' or w.tick>=c.expires then return no('case_not_signed_or_expired') end
  local ok,ref=check(w,'player_leader','admin_execution',audit and 'national_audit' or OWNER)
  if not ok then return no(ref) end
  if audit then
    if c.audit then return no('audit_already_ordered') end
    if w.tick<w.disclosure.inspector_until then return no('inspector_busy') end
    ok,ref=check(w,'player_leader','resource_transfer','national_audit',
      {from='national_treasury',to='national_audit',resource='money',amount=2,fiscal_spend=2})
    if not ok then return no(ref) end
    local result=commit(w,c,cmd.request_id,'player_leader',kind,'national_audit',{
      authority_ref=ref,transfers={{from='national_treasury',to='national_audit',resource='money',amount=2}}})
    if result.ok then
      c.audit={status='PENDING',due_tick=w.tick+2,cost=2}; w.disclosure.inspector_until=w.tick+2
      c.expires=math.max(c.expires,w.tick+3)
      announce(w,c,emit,'warehouse_audit_ordered')
    end
    return result
  end
  if c.delivery then return no('delivery_already_closed') end
  local qty=c.claim.count
  ok,ref=check(w,OWNER,'resource_transfer','class_farmers',{from=OWNER,to='class_farmers',resource=GOODS,amount=qty})
  if not ok then return no(ref) end
  local hold=w.ledger.res_by_id[c.reservation]
  -- A short signed batch is terminal; never borrow another lot or top up later.
  local enough=hold and hold.status=='LOCKED' and hold.remaining_amount>=qty and c.remaining>=qty
    and w.accounts[OWNER][GOODS]>=L.get_locked_amount(w,OWNER,GOODS)
  local result=commit(w,c,cmd.request_id,'player_leader',kind,'class_farmers',{
    authority_ref=ref,transfers=enough and {{from=OWNER,to='class_farmers',resource=GOODS,amount=qty,
      partial_reservation_id=c.reservation}} or {}})
  if result.ok then
    c.delivery={status=enough and 'DELIVERED' or 'UNFILLED',requested=qty,delivered=enough and qty or 0,
      tick=w.tick,statement=enough and '已从指定批次实际发运。' or '本批次无法按签报足额交付；未挪用其他批次。'}
    if enough then c.remaining=c.remaining-qty; c.flows[#c.flows+1]={tick=w.tick,date=w.date,kind='delivery',delta=-qty} end
    announce(w,c,emit,'warehouse_delivery_resolved')
  end
  return result
end
function M.step(w,emit)
  if w.paused then return end
  local s=w.disclosure; if not s then return end
  if s.last_tick==w.tick then return end; s.last_tick=w.tick
  local c=s.case
  if c and c.status=='TRACKED' and w.tick>c.old.tick then
    local hold=w.ledger.res_by_id[c.reservation]
    if not hold or hold.status~='LOCKED' or hold.remaining_amount~=c.old.count
      or w.accounts[OWNER][GOODS]<L.get_locked_amount(w,OWNER,GOODS) then c.status='UNAVAILABLE'
    else
      L.release_reservation(w,c.reservation)
      local loss=math.min(2,c.old.count)
      local r=commit(w,c,'evt:disclosure:'..c.id..':loss',OWNER,'warehouse_private_loss',OWNER,{
        mints_burns={{account=OWNER,resource=GOODS,delta=-loss,reason='disclosure_lot_deterioration'}}},true)
      if r.ok then
        c.remaining=c.old.count-loss; assert(reserve(w,c,c.remaining))
        c.truth={tick=w.tick,date=w.date,count=c.remaining}
        c.observation=copy(c.truth); c.flows={{tick=w.tick,date=w.date,kind='physical_loss',delta=-loss}}
        c.status='MEASURED'; c.due=w.tick+3
        announce(w,c,emit,'warehouse_reporting_opened')
      else assert(reserve(w,c,c.old.count)); c.status='UNAVAILABLE' end
    end
  end
  if c and ((c.status=='MEASURED' and w.tick>=c.due) or (c.status=='PROVISIONAL' and w.tick>=c.complete_tick)) then
    sign(w,c,'evt:disclosure:'..c.id..':completion','current',emit,true)
  end
  if c and c.audit and c.audit.status=='PENDING' and w.tick>=c.audit.due_tick then
    c.audit.status='COMPLETE'
    c.audit.evidence={lot_id=c.lot_id,old_record=copy(c.old),stocktake=copy(c.truth),flows=copy(c.flows),
      claim=copy(c.claim),difference=c.claim.count-c.truth.count,
      finding=c.claim.count==c.truth.count and '签报与该日期盘点记录相符。' or '签报与所列日期盘点记录不符；差异本身不能证明主观故意。'}
    announce(w,c,emit,'warehouse_audit_completed')
  end
  if c and w.tick>=c.expires then
    local hold=w.ledger.res_by_id[c.reservation]; if hold and hold.status=='LOCKED' then L.release_reservation(w,hold.id) end
    s.case=nil; c=nil
  end
  if not c and w.tick>=s.next_tick then
    s.rng=(s.rng*48271)%2147483647; s.next_tick=w.tick+45+s.rng%30
    local qty=math.floor(math.min(12,L.get_available_balance(w,OWNER,GOODS))*100)/100
    if qty>2 then
      s.serial=s.serial+1
      c={id='disclosure_'..s.serial,lot_id='独立仓批-'..s.serial,status='TRACKED',
        old={tick=w.tick,date=w.date,count=qty},expires=w.tick+40,remaining=qty}
      if reserve(w,c,qty) then s.case=c end
    end
  end
end
function M.view(w,viewer)
  local out={cases={}}; local c=w.disclosure and w.disclosure.case
  if not c or (viewer~=OWNER and viewer~='player_leader') then return out end
  if viewer=='player_leader' and not c.claim then return out end
  local v={case_id=c.id,lot_id=c.lot_id,status=c.status,expires_tick=c.expires,
    statements={'独立批次签报；可暂不处理，或申请付费核查、按正式签报发运。'},
    report=copy(c.claim),provisional_report=copy(c.provisional),delivery=copy(c.delivery)}
  if c.audit then v.audit=copy(c.audit) end
  if viewer==OWNER then v.observation=copy(c.observation); v.earlier_record=copy(c.old); v.report_due_tick=c.due end
  out.cases[1]=v; return out
end
return M
