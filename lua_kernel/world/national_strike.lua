-- Host calls step AFTER payroll/welfare/pressures and multiplies factor next shift.
-- No money issuance, transfers, pressure edits, or production writes here.
local L = require('ledger.ledger')
local A = require('governance.authority')
local copy = require('governance.validation').copy
local M = {}
local sectors = {
  {key='wage1',region='industrial',facility='fac_state_factory',payer='soe_enterprise',receiver='class_workers',due=12}
}
local choices={observe='观察：维持有限停工，等待原通道补薪或期限结束',
  coordinate='工业区劳动协调协议：两班能力降至35%，再两班65%，随后恢复；不自动清欠',
  pay_arrears='行政拨款：由国库专项补发本案欠薪，直接解除罢工'}
local function no(s) return {ok=false,reason=s} end
local function actor(a) return type(a)=='table' and a.id or a end
local function enabled(w) return w.national_strike and w.national_strike.enabled~=false end
local function arrears(c)
  local debt=c and c.debts and c.debts[1]
  return debt and math.max(0,tonumber(debt.amount) or 0) or 0
end
function M.init(w)
  if not w.national_strike then
    w.national_strike={enabled=true,last_tick=w.tick,clock=0,serial=0,bad=0,cooldown=0,used={},cases={}}
  end
end
-- Accumulate genuine supplemental payroll once, even across a new payroll cycle.
-- The cache is updated only by the private simulation state, never by a command.
local function repayment(w,d)
  local state=w.national_strike
  local sums=state.repaid_by_effect or {};state.repaid_by_effect=sums
  local entries=w.ledger.entries
  for i=(state.repayment_cursor or 0)+1,#entries do
    local e=entries[i];local terms=e.conditions or {}
    if e.status=='COMMITTED' and e.effect_id and e.source and e.source.kind=='decision'
      and terms.family=='wage_arrears' and type(terms.payroll_tick)=='number' then
      for _,x in ipairs(sectors) do
        for _,tr in ipairs(e.transfers or {}) do
          if tr.from==x.payer and tr.to==x.receiver and tr.resource=='money' then
            local key=e.effect_id..'|'..terms.payroll_tick..'|'..tostring(terms.payroll_ledger_id)..'|'..x.receiver
            sums[key]=(sums[key] or 0)+tr.amount
          end
        end
      end
    end
  end
  state.repayment_cursor=#entries
  local key=d.effect_id..'|'..d.payroll_tick..'|'..tostring(d.payroll_ledger_id)..'|'..d.receiver
  return math.max(0,d.amount-(sums[key] or 0))
end
-- The calendar writes a genuine monthly report even if no pay could be made.
-- Its observation is evidence, never a fabricated zero-money payroll entry.
function M.zero_payroll_report(w,tick)
  if tick<=0 or tick%w.days_per_month~=0 or w.ledger.by_request_id['monthly_wages_t'..tick] then return end
  for i=#w.events,1,-1 do
    local e=w.events[i]; if e.tick<tick then break end
    if e.tick==tick and e.type=='monthly_report' and e.month_index==tick/w.days_per_month
      and e.metrics and e.metrics.wages_paid==0 and e.id then return e.id end
  end
end
local function proof(w,x,saved)
  local c=saved or ((w.pressures or {}).slots or {})[x.key]
  local f=w.facilities[x.facility]
  if not c or not f or f.region_id~=x.region or f.owner_id~=x.payer or not w.regions[x.region]
    or c.family~='wage_arrears' or c.region~=x.region or c.payer~=x.payer or c.receiver~=x.receiver
    or c.scheduled~=x.due or type(c.effect_id)~='string' or type(c.payroll_tick)~='number'
    or c.payroll_tick<=0 or c.payroll_tick>w.tick or c.payroll_tick%w.days_per_month~=0 then return end
  local e=w.ledger.by_request_id['monthly_wages_t'..c.payroll_tick]
  if not e then
    local report=M.zero_payroll_report(w,c.payroll_tick)
    if report and (not c.payroll_report_id or c.payroll_report_id==report) and not c.payroll_ledger_id and c.paid==0 and c.amount==x.due then
      local out=copy(c);out.payroll_report_id=report;return out
    end
    return
  end
  if e.status~='COMMITTED' or e.authority_ref~='monthly_payroll'
    or e.tick~=c.payroll_tick or e.id~=c.payroll_ledger_id then return end
  local recorded=false; for _,entry in ipairs(w.ledger.entries) do if entry==e then recorded=true end end
  if not recorded then return end
  local paid,total=0,0
  for _,t in ipairs(e.transfers or {}) do
    if t.resource=='money' and ((t.from=='soe_enterprise' and t.to=='class_workers') or (t.from=='ministry_agriculture' and t.to=='class_farmers')) then total=total+t.amount end
    if t.from==x.payer and t.to==x.receiver and t.resource=='money' then paid=paid+t.amount end
  end
  if total<=0 then return end -- A completely unpaid month requires the calendar report.
  if c.paid~=paid or math.abs(c.amount-(x.due-paid))>0.001 or c.amount<=0 then return end
  return copy(c)
end
local function evidence(w,c)
  local debt,pop,output=0,0,{}
  for i,x in ipairs(sectors) do
    debt=debt+repayment(w,c.debts[i]); pop=pop+w.regions[x.region].population
    local e=w.ledger.by_request_id['production_'..x.facility..w.tick]
    if e and (e.status~='COMMITTED' or e.authority_ref~='facility_operation' or e.actor~=x.payer or e.target~=x.region or e.tick~=w.tick) then e=nil end
    local qty=0
    if e and e.status=='COMMITTED' and e.authority_ref=='facility_operation' then
      for _,b in ipairs(e.mints_burns or {}) do if b.reason=='facility_output' and b.delta>0 then qty=qty+b.delta end end
    end
    output[#output+1]={region=x.region,output=e and qty or nil,
      receipt_verified=e~=nil and e.status=='COMMITTED',tick=w.tick}
  end
  return {outstanding_total=debt,scheduled_monthly_total=12,affected_sector_count=1,
    treasury_cost=arrears(c),
    covered_region_population=pop,population_label='涉及地区覆盖人口，非罢工参加人数',
    realized_outputs=output,next_shift_factor=c==w.national_strike.case and M.factor(w,sectors[1].facility) or 1,
    next_shift_assessment='expected',realized_outputs_assessment='observed',
    forecast_label='下一班能力系数为有据预期；实际产出以结算流水为准',
    remaining_shifts=math.max(0,c.ends-w.national_strike.clock),arrears_automatically_cleared=false}
end
local function publish(w,c,kind,summary,emit,ledger)
  local event={audience='leadership',family='general_strike',kind=kind,incident_id=c.id,
    affected_regions={'industrial'},summary=summary,evidence=evidence(w,c),
    cause_event_id=c.cause_event_id,ledger_id=ledger}
  c.published_status=c.status; c.public_row=copy(event)
  local row=emit(event, {'player_leader','soe_enterprise'})
  if not c.cause_event_id then c.cause_event_id=type(row)=='table' and row.id or type(row)=='string' and row or nil end
end
function M.factor(w,fid)
  local s=w.national_strike; local c=s and s.case
  if not enabled(w) or not c or c.status~='ACTIVE' then return 1 end
  local f=w.facilities[fid]
  if fid~=sectors[1].facility or not f or f.region_id~='industrial' or f.owner_id~='soe_enterprise' then return 1 end
  if c.coordinated then return s.clock-c.coordinated<2 and 0.35 or 0.65 end
  return 0.5
end
function M.step(w,emit)
  local s=w.national_strike
  if w.paused or not enabled(w) or w.tick<=s.last_tick or w.welfare_settled_tick~=w.tick
    or not w.pressures or w.pressures.last_tick~=w.tick then return end
  local consecutive=w.tick==s.last_tick+1
  s.last_tick=w.tick; s.clock=s.clock+1
  local c=s.case
  if c and c.status=='ACTIVE' then
    local paid=repayment(w,c.debts[1])<0.001
    c.good=paid and (c.good+1) or 0
    if s.clock>=c.ends or c.good>=2 then
      c.status='RECOVERED'; s.cooldown=s.clock+30; s.bad=0
      publish(w,c,'strike_recovered',c.good>=2 and
        '原补薪通道已实际清偿工业区本案欠薪，连续两期核验后下一班恢复；其他压力仍独立生效。' or
        '有限停工或工业区协调期限已完成，下一班能力恢复；未付工资仍欠付，其他压力独立生效。',emit)
    end
    return
  end
  if s.clock<s.cooldown then return end
  local pending=s.pending_zero; s.pending_zero=nil
  local a=proof(w,sectors[1])
  if not a then
    local d=w.pressures.slots.wage1
    if d and d.payroll_tick==w.tick and w.tick>0 and w.tick%w.days_per_month==0
      and d.paid==0 and d.amount==12 and not w.ledger.by_request_id['monthly_wages_t'..w.tick] then
      -- The calendar report is appended after this module; validate it next day.
      s.pending_zero={tick=w.tick,effect_id=d.effect_id}
    end
    s.bad=0; return
  end
  if w.tick>=a.payroll_tick+w.days_per_month then s.bad=0; return end
  local signature=tostring(a.payroll_tick)..'|'..tostring(a.payroll_ledger_id or a.payroll_report_id)
  if s.used[signature] or repayment(w,a)<3.6-0.000001 then s.bad=0; return end
  local confirmed_previous=consecutive and pending and pending.tick==w.tick-1
    and pending.tick==a.payroll_tick and pending.effect_id==a.effect_id and a.payroll_report_id
  s.bad=consecutive and s.signature==signature and s.bad+1 or (confirmed_previous and 2 or 1); s.signature=signature
  if s.bad<4 then return end
  s.serial=s.serial+1; s.used[signature]=true; s.bad=0
  c={id='strike_'..s.serial,status='ACTIVE',debts={a},good=0,ends=s.clock+12}
  s.case=c; s.cases[c.id]=c
  publish(w,c,'strike_opened',
    '工业区正式月结确认工业应付工资12、实际欠付至少3.6，连续四日未解决，罢工已形成；下一班工业生产设施能力预计降至50%，最长12班。可观察、协调或通过原欠薪通道补薪。',emit)
end
local function exact(t,keys)
  if type(t)~='table' then return false end
  for k in pairs(t) do if not keys[k] then return false end end
  return true
end
function M.command(w,cmd,emit)
  if w.paused or not enabled(w) then return no('paused_or_disabled') end
  if not exact(cmd,{type=true,case_id=true,choice_id=true,request_id=true}) or cmd.type~='national_event_decision'
    or type(cmd.case_id)~='string' or #cmd.case_id>128
    or not choices[cmd.choice_id] or type(cmd.request_id)~='string' then return no('invalid_command') end
  local err=L.external_request_error(w,cmd.request_id); if err then return no(err) end
  if #cmd.request_id<1 or #cmd.request_id>128 or cmd.request_id:find('%c') then return no('invalid_request') end
  local old=w.ledger.by_request_id[cmd.request_id]
  if old then
    if old.actor~='player_leader' or old.effect_id~=cmd.case_id..':'..cmd.choice_id
      or (old.conditions or {}).family~='general_strike' then return no('request_id_conflict') end
    return {ok=true,idempotent_hit=true,ledger_entry=old}
  end
  local s=w.national_strike; local c=s.case
  if not c or c.id~=cmd.case_id or c.status~='ACTIVE' then return no('case_closed_or_unknown') end
  if c.paid_by_treasury or (cmd.choice_id=='coordinate' and c.coordinated)
    or (cmd.choice_id=='observe' and c.observed) then return no('choice_already_applied') end
  if cmd.choice_id=='coordinate' and c.ends-s.clock<=4 then return no('too_late_to_coordinate') end
  if cmd.choice_id=='pay_arrears' then
    local amount=arrears(c)
    if amount<=0 then return no('no_outstanding_arrears') end
    local ok,ref=A.check_permission(w,'player_leader','resource_transfer','national_treasury')
    if not ok then return no(ref) end
    ok,ref=A.check_permission(w,'player_leader','resource_transfer','class_workers')
    if not ok then return no(ref) end
    ok,err=A.check_hard_constraints(w,{actor_id='player_leader',action_type='resource_transfer',
      target_id='class_workers',region='industrial',region_id='industrial',
      from='national_treasury',to='class_workers',resource='money',amount=amount,fiscal_spend=amount})
    if not ok then return no(err) end
    local result=L.commit_atomic(w,{request_id=cmd.request_id,actor='player_leader',target='class_workers',
      type='resource_transfer',source={kind='decision',id=cmd.request_id},authority_ref=ref,
      effect_id=c.id..':pay_arrears',conditions={family='general_strike',choice_id='pay_arrears',amount=amount},
      visibility='public',transfers={{from='national_treasury',to='class_workers',resource='money',amount=amount}},
      summary=string.format('国库专项拨款 %.2f，补发工业区本案欠薪。',amount)})
    if not result.ok then return result end
    c.paid_by_treasury=amount
    c.status='RECOVERED'; s.cooldown=s.clock+30; s.bad=0
    publish(w,c,'strike_recovered',string.format('国库专项拨款 %.2f 已补发工业区欠薪，罢工解除；下一班工业生产恢复；其他压力独立生效。',amount),emit,result.ledger_entry.id)
    return result
  end
  local ok,ref=A.check_permission(w,'player_leader','admin_execution','industrial')
  if not ok then return no(ref) end
  ok,err=A.check_hard_constraints(w,{actor_id='player_leader',action_type='admin_execution',target_id='industrial',region='industrial',region_id='industrial'})
  if not ok then return no(err) end
  local result=L.commit_atomic(w,{request_id=cmd.request_id,actor='player_leader',target='industrial',
    type='admin_execution',source={kind='decision',id=cmd.request_id},authority_ref=ref,
    effect_id=c.id..':'..cmd.choice_id,conditions={family='general_strike',choice_id=cmd.choice_id},
    visibility='public',transfers={},summary=choices[cmd.choice_id]})
  if not result.ok then return result end
  if cmd.choice_id=='coordinate' then c.coordinated=s.clock; c.ends=s.clock+4 else c.observed=true end
  publish(w,c,'strike_decision','工业区罢工处置：'..choices[cmd.choice_id]..'；已登记决定，后续产出按真实结算核验。',emit,result.ledger_entry.id)
  return result
end
local function candidate(c,id,action,label)
  return {candidate_id=c.id..':'..id,action_type=action or 'admin_execution',label=label or choices[id],
    params={world_event_module='national_strike',case_id=c.id,choice_id=id}}
end
function M.candidates(w,a,list)
  local s=w.national_strike; local c=s and s.case
  if actor(a)~='player_leader' or w.paused or not enabled(w) or not c or c.status~='ACTIVE' then return end
  local amount=arrears(c)
  if amount>0 and not c.paid_by_treasury then
    local ok=A.check_hard_constraints(w,{actor_id='player_leader',action_type='resource_transfer',
      target_id='class_workers',region='industrial',region_id='industrial',
      from='national_treasury',to='class_workers',resource='money',amount=amount,fiscal_spend=amount})
    if ok and L.get_available_balance(w,'national_treasury','money')>=amount then
      list[#list+1]=candidate(c,'pay_arrears','resource_transfer',
        string.format('行政拨款：国库专项补发 %.2f 欠薪，直接解除罢工',amount))
    end
  end
  if c.coordinated then return end
  if not A.check_permission(w,'player_leader','admin_execution','industrial') or
    not A.check_hard_constraints(w,{actor_id='player_leader',action_type='admin_execution',target_id='industrial',region='industrial',region_id='industrial'}) then return end
  if not c.observed then list[#list+1]=candidate(c,'observe') end
  if c.ends-s.clock>4 then list[#list+1]=candidate(c,'coordinate') end
end
function M.act(w,request,a,cand,emit)
  if actor(a)~='player_leader' or not exact(cand,{candidate_id=true,action_type=true,label=true,params=true})
    or not exact(cand.params,{world_event_module=true,case_id=true,choice_id=true}) then return no('invalid_candidate') end
  local p=cand.params
  local expected=p.choice_id=='pay_arrears' and 'resource_transfer' or 'admin_execution'
  if type(p.case_id)~='string' or not choices[p.choice_id] or p.world_event_module~='national_strike'
    or cand.action_type~=expected or cand.candidate_id~=p.case_id..':'..p.choice_id then return no('invalid_candidate') end
  return M.command(w,{type='national_event_decision',request_id=request,case_id=p.case_id,choice_id=p.choice_id},emit)
end
function M.view(w,a)
  local s=w.national_strike; local c=s and s.case; local out={family='general_strike',enabled=enabled(w),cases={}}
  if c then
    local options={}; M.candidates(w,a,options)
    out.cases[1]={case_id=c.id,status=c.status,evidence=evidence(w,c),choices=options,
      affected_regions={'industrial'}}
  end
  return out
end
local function same(a,b)
  if type(a)~=type(b) then return false end
  if type(a)~='table' then return a==b end
  for k,v in pairs(a) do if not same(v,b[k]) then return false end end
  for k in pairs(b) do if a[k]==nil then return false end end
  return true
end
function M.owns(w,id)
  return w.national_strike and w.national_strike.cases and w.national_strike.cases[id]~=nil or false
end
function M.public_evidence(w,row)
  if type(row)~='table' or not M.owns(w,row.incident_id) then return end
  local c=w.national_strike.cases[row.incident_id]; local r=c.public_row
  if not r or c.published_status~=c.status or row.family~='general_strike' or row.audience~='leadership' then return end
  for _,k in ipairs({'kind','summary','affected_regions','ledger_id','cause_event_id','evidence'}) do
    if not same(row[k],r[k]) then return end
  end
  if not proof(w,sectors[1],c.debts[1]) or c.debts[1].amount<3.6-0.000001 then return end
  if c.status~='ACTIVE' and c.status~='RECOVERED' then return end
  if row.ledger_id then
    local found=false
    for _,e in ipairs(w.ledger.entries) do
      if e.id==row.ledger_id and e.status=='COMMITTED' and e.effect_id==c.id..':'..(c.coordinated and 'coordinate' or 'observe')
        and (e.conditions or {}).family=='general_strike' then found=true end
    end
    if not found then return end
  end
  return {status=c.status,stage=c.id..':'..c.status..':'..(c.coordinated and 'coordinated' or c.observed and 'observed' or 'opened'),
    assessment='observed',severity='major',evidence=evidence(w,c)}
end
return M
