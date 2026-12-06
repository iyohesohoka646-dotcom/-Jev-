-- Bounded credit shares candidate, permission and decree checks with other actions.
local Loans=require('world.loans')
local Ledger=require('ledger.ledger')
local Authority=require('governance.authority')
local V=require('governance.validation')
local Events=require('world.events')
local M={}
local BANK,BORROWER='commercial_bank','private_enterprise'
local POOL,EQUITY='admin_commercial_pool',10
local choices={credit_5=5,credit_10=10}
local function reject(reason) return {ok=false,reason=reason} end
local function participant(w,id) return (id==BANK or id==BORROWER) and w.agents[id] and w.accounts[id] end
function M.initialize(w)
  if w.credit then return end
  assert(w.accounts[POOL] and w.accounts[POOL].money>=EQUITY,'credit_equity_source_unavailable')
  w.accounts[POOL].money=w.accounts[POOL].money-EQUITY
  w.accounts[BANK].money=w.accounts[BANK].money+EQUITY
  w.credit={seq=0,proposals={},requests={},equity={paid_in={[BANK]={holder=POOL,amount=EQUITY}},
    holdings={[POOL]={issuer=BANK,amount=EQUITY}}},funding={source=POOL,recipient=BANK,amount=EQUITY,kind='initial_paid_in_equity'}}
end
local function shape(w,op,actor,reference,amount)
  if not participant(w,actor) then return false,'not_credit_participant' end
  if type(reference)~='string' then return false,'invalid_request' end
  if op=='propose' then
    if actor~=BORROWER then return false,'invalid_borrower' end
    if not choices[reference] or amount~=nil then return false,'invalid_candidate' end
  elseif op=='confirm' or op=='decline' then
    if actor~=BANK then return false,'invalid_lender' end
    if amount~=nil then return false,'fixed_terms' end
  elseif op=='repay' then
    if actor~=BORROWER then return false,'invalid_borrower' end
    if not V.number(amount) or amount<=0 or amount>10 or math.abs(amount*100-math.floor(amount*100+0.5))>1e-6 then return false,'invalid_amount' end
  else return false,'invalid_credit_operation' end
  return true
end
local function validate(w,op,actor,reference,amount)
  local ok,reason=shape(w,op,actor,reference,amount); if not ok then return false,reason end
  local p
  if op=='propose' then
    for _,other in pairs(w.credit.proposals) do
      if other.status=='PENDING' or ((w.loans or {})[other.id] and w.loans[other.id].outstanding>0) then return false,'existing_credit' end
    end
  else
    p=w.credit.proposals[reference]
    if not p or p.lender~=BANK or p.borrower~=BORROWER then return false,'unknown_agreement' end
    if (op=='confirm' or op=='decline') and p.status~='PENDING' then return false,'agreement_not_pending' end
    if op=='repay' then
      local loan=(w.loans or {})[reference]
      if p.status~='FUNDED' or not loan or loan.outstanding<amount-1e-6 then return false,'invalid_repayment' end
      if Ledger.get_available_balance(w,actor,'money')<amount-1e-6 then return false,'insufficient_repayment_funds' end
    elseif op=='confirm' and Ledger.get_available_balance(w,BANK,'money')<p.amount-1e-6 then return false,'insufficient_lender_funds' end
  end
  local action=op=='repay' and 'loan_repayment' or op=='decline' and 'info_report' or 'loan'
  local target=op=='decline' and actor or actor==BANK and BORROWER or BANK
  ok,reason=Authority.check_permission(w,actor,action,target); if not ok then return false,reason end
  return Authority.check_hard_constraints(w,{actor_id=actor,target_id=target,action_type=action,
    loan_amount=op=='propose' and choices[reference] or amount or p.amount})
end
function M.check_candidate(w,actor,c)
  local p=c.params or {}
  return validate(w,p.credit_operation,actor,p.reference,p.amount)
end
function M.decision_candidates(w,actor)
  if not participant(w,actor) then return {} end
  local out={}
  local function add(op,reference,amount,label)
    local action=op=='repay' and 'loan_repayment' or op=='decline' and 'info_report' or 'loan'
    local proposal=w.credit.proposals[reference]
    local principal=op=='propose' and choices[reference] or amount or (proposal and proposal.amount)
    local c={candidate_id='cand_credit_'..op..'_'..reference..(amount and '_'..tostring(amount) or ''),action_type=action,label=label,
      params={credit_operation=op,reference=reference,amount=amount,principal=principal,credit_amount=principal,
        receiver=op=='decline' and actor or actor==BANK and BORROWER or BANK}}
    if M.check_candidate(w,actor,c) then out[#out+1]=c end
  end
  if actor==BORROWER then
    add('propose','credit_5',nil,'申请零息贷款 5')
    add('propose','credit_10',nil,'申请零息贷款 10')
  end
  for i=1,w.credit.seq do
    local p=w.credit.proposals['credit_'..i]
    if actor==BANK and p.status=='PENDING' then
      add('confirm',p.id,nil,'确认放款 '..p.amount)
      add('decline',p.id,nil,'拒绝本次贷款申请')
    elseif actor==BORROWER and p.status=='FUNDED' then
      local loan=(w.loans or {})[p.id]
      local amount=math.floor(math.min(loan and loan.outstanding or 0,Ledger.get_available_balance(w,actor,'money'))*100+1e-6)/100
      if amount>0 then add('repay',p.id,amount,'偿还贷款本金 '..amount) end
    end
  end
  return out
end
function M.candidates(w,actor)
  if actor~=BORROWER or not participant(w,actor) then return reject('invalid_borrower') end
  local out={}
  for _,id in ipairs({'credit_5','credit_10'}) do
    if validate(w,'propose',actor,id) then out[#out+1]={candidate_id=id,lender=BANK,borrower=BORROWER,amount=choices[id],interest=0} end
  end
  return {ok=true,candidates=out}
end
function M.positions(w,actor)
  if not participant(w,actor) then return reject('not_credit_participant') end
  local rows={}
  for i=1,w.credit.seq do
    local p=w.credit.proposals['credit_'..i]; local row=V.copy(p); local loan=(w.loans or {})[p.id]
    row.outstanding=loan and loan.outstanding or 0; rows[#rows+1]=row
  end
  return {ok=true,actor=actor,positions=rows,available_money=Ledger.get_available_balance(w,actor,'money'),
    debt=w.accounts[actor].debt or 0,receivable=w.accounts[actor].loan_assets or 0}
end
function M.command(w,op,request,actor,reference,amount)
  if type(request)~='string' or #request==0 or #request>128 then return reject('invalid_request') end
  local ok,reason=shape(w,op,actor,reference,amount); if not ok then return reject(reason) end
  local old=w.credit.requests[request]
  if old then
    if old.operation~=op or old.actor~=actor or old.reference~=reference or old.amount~=amount then return reject('request_conflict') end
    local result=V.copy(old.result); result.idempotent_hit=true; return result
  end
  if w.paused then
    w.ledger.ai_queue[#w.ledger.ai_queue+1]={type='credit',operation=op,request_id=request,actor_id=actor,reference=reference,amount=amount}
    return {ok=true,queued=true,queue='ai_queue',request_id=request,agent_id=actor}
  end
  local result
  local existing=w.credit.proposals[reference]
  if op=='confirm' and existing and existing.status=='FUNDED' then
    result=V.copy(existing.confirmation); result.idempotent_hit=true
  else
    ok,reason=validate(w,op,actor,reference,amount); if not ok then return reject(reason) end
    if op=='propose' then
      w.credit.seq=w.credit.seq+1; local id='credit_'..w.credit.seq
      local p={id=id,lender=BANK,borrower=BORROWER,amount=choices[reference],interest=0,status='PENDING'}
      w.credit.proposals[id]=p; result={ok=true,proposal=V.copy(p),proposal_id=id}
      Events.emit(w,{type='credit_proposed',sender=actor,receiver=BANK,proposal_id=id,payload=V.copy(p),summary='民营企业提交贷款申请'})
    elseif op=='decline' then
      existing.status='REJECTED'; result={ok=true,proposal_id=existing.id,status='REJECTED'}
      Events.emit(w,{type='credit_rejected',sender=actor,receiver=BORROWER,proposal_id=existing.id,summary='银行拒绝贷款申请'})
    else
      local ledger_request='credit:'..op..':'..request
      if w.ledger.by_request_id[ledger_request] then return reject('ledger_request_conflict') end
      if op=='confirm' then result=Loans.issue(w,{id=existing.id,request_id=ledger_request,lender=BANK,borrower=BORROWER,amount=existing.amount})
      else result=Loans.repay(w,{id=existing.id,request_id=ledger_request,amount=amount}) end
      if not result.ok then return result end
      result.ledger_entry.visibility='private'; result.ledger_id=result.ledger_entry.id; result.proposal_id=existing.id
      if op=='confirm' then existing.status='FUNDED'; existing.confirmation=V.copy(result) end
      Events.emit(w,{type=op=='confirm' and 'loan_issued' or 'loan_repaid',sender=actor,
        receiver=actor==BANK and BORROWER or BANK,proposal_id=existing.id,ledger_id=result.ledger_id,
        summary=op=='confirm' and '银行已确认贷款并完成放款' or '借款方已偿还贷款本金'})
    end
  end
  w.credit.requests[request]={operation=op,actor=actor,reference=reference,amount=amount,result=V.copy(result)}
  return V.copy(result)
end
function M.execute_candidate(w,request,actor,candidate)
  local p=candidate.params
  return M.command(w,p.credit_operation,request,actor,p.reference,p.amount)
end
function M.run_queued(w,item)
  if type(item)~='table' or item.type~='credit' then return reject('invalid_credit_item') end
  if w.paused then return reject('credit_dispatch_requires_running_clock') end
  return M.command(w,item.operation,item.request_id,item.actor_id,item.reference,item.amount)
end
return M
