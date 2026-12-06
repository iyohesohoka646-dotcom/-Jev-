-- Explicit Lua integration API (no JSON API changes):
-- issue(world, {id, request_id, lender, borrower, amount}) -> ledger result
-- repay(world, {id, request_id, amount}) -> ledger result
-- Zero-interest, finite lender funds; no automatic money creation or maturity rollover.
-- world.loans[id].outstanding and accounts[id].loan_assets/debt are matched principal.
local L=require('ledger.ledger')
local M={}
local Authority=require('governance.authority')
local function authorized(w,actor,target,action)
  local ok,reason=Authority.check_permission(w,actor,action,target)
  if not ok then return false,reason end
  return Authority.check_hard_constraints(w,{actor_id=actor,target_id=target,action_type=action})
end
local function amount(n) return type(n)=='number' and n==n and n>0 and n<math.huge and math.abs(n*100-math.floor(n*100+0.5))<1e-6 end
local function balance(n) return n == nil or (type(n)=='number' and n==n and n>=0 and n<math.huge) end
local function reject(reason) return {ok=false,reason=reason} end
function M.issue(w,o)
  if type(o.id)~='string' or type(o.request_id)~='string' or not amount(o.amount)
    or o.lender==o.borrower or not w.accounts[o.lender] or not w.accounts[o.borrower] then return reject('invalid_loan') end
  if not balance(w.accounts[o.lender].loan_assets) or not balance(w.accounts[o.borrower].debt) then return reject('invalid_loan_balances') end
  if (w.loans or {})[o.id] or w.ledger.by_request_id[o.request_id] then return reject('duplicate_loan') end
  local permitted,why=authorized(w,o.lender,o.borrower,'loan'); if not permitted then return reject(why) end
  local result=L.commit_atomic(w,{request_id=o.request_id,actor=o.lender,target=o.borrower,type='loan',
    transfers={{from=o.lender,to=o.borrower,resource='money',amount=o.amount}}})
  if result.ok then
    w.loans=w.loans or {}; w.loans[o.id]={lender=o.lender,borrower=o.borrower,outstanding=o.amount}
    local a,b=w.accounts[o.lender],w.accounts[o.borrower]
    a.loan_assets=(a.loan_assets or 0)+o.amount; b.debt=(b.debt or 0)+o.amount
    result.ledger_entry.loan_delta={id=o.id,lender=o.lender,borrower=o.borrower,principal=o.amount}
  end
  return result
end
function M.repay(w,o)
  local loan=(w.loans or {})[o.id]
  if not loan or not amount(o.amount) or type(o.request_id)~='string' or o.amount>loan.outstanding+1e-6 then return reject('invalid_repayment') end
  if not balance(w.accounts[loan.lender].loan_assets) or not balance(w.accounts[loan.borrower].debt)
    or (w.accounts[loan.lender].loan_assets or 0)<o.amount or (w.accounts[loan.borrower].debt or 0)<o.amount then return reject('invalid_loan_balances') end
  if w.ledger.by_request_id[o.request_id] then return reject('duplicate_repayment') end
  local permitted,why=authorized(w,loan.borrower,loan.lender,'loan_repayment'); if not permitted then return reject(why) end
  local result=L.commit_atomic(w,{request_id=o.request_id,actor=loan.borrower,target=loan.lender,type='loan_repayment',
    transfers={{from=loan.borrower,to=loan.lender,resource='money',amount=o.amount}}})
  if result.ok then
    local function sub(x) return math.floor((x-o.amount)*100+0.5)/100 end
    loan.outstanding=sub(loan.outstanding)
    local a,b=w.accounts[loan.lender],w.accounts[loan.borrower]
    a.loan_assets=sub(a.loan_assets); b.debt=sub(b.debt)
    local p=w.credit and w.credit.proposals[o.id]
    if p then p.repaid=math.floor((p.amount-loan.outstanding)*100+0.5)/100 end
    result.ledger_entry.loan_delta={id=o.id,lender=loan.lender,borrower=loan.borrower,principal=-o.amount}
  end
  return result
end
return M
