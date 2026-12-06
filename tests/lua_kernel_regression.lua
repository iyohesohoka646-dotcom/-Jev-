package.path='./lua_kernel/?.lua;./lua_kernel/?/init.lua;./?.lua;'..package.path
local W=require('world.world')
local L=require('ledger.ledger')
local E=require('world.economy')
local D=require('agents.decision_tree')
local C=require('ledger.contracts')
local Dec=require('governance.decree')
local P=require('world.projects')
local Credit=require('world.credit')
local Events=require('world.events')
local Reports=require('world.reports')
local J=require('lib.json')
local passed=0
local function near(a,b) assert(math.abs(a-b)<0.00001,tostring(a)..' ~= '..tostring(b)) end
local function check(w) assert(L.verify_accounting(w).ok,'accounting invariant failed') end
local function gen(w,id) return D.generate_candidates(w,id,W.build_agent_view) end
local function choose(w,id,predicate,request)
 local g=gen(w,id)
 for _,c in ipairs(g.candidates) do if predicate(c) then
   local r=D.execute_candidate(w,request,id,c.candidate_id,g.version_guard)
   assert(r.ok,r.reason); return r,c,g
 end end
 error('candidate missing for '..id)
end
local function law(w,scope,hc)
 local draft=Dec.submit_decree(w,'regression policy','player_leader')
 local r=Dec.confirm_decree(w,draft.decree.id,{scope=scope,hard_constraints=hc})
 assert(r.ok,r.reason); return draft.decree.id
end
local function approve(w,amount)
 local p=C.submit_proposal(w,{sender='ministry_industry',receiver='ministry_finance',payload={amount=amount,sector='industrial',target_facility='fac_state_factory'}})
 assert(p.id)
 choose(w,'ministry_finance',function(c) return c.candidate_id=='cand_approve_full' end,'approve')
 return w.agents.ministry_industry.active_plans[1]
end
local function transfer(w,id,from,to,resource,amount)
 assert(L.commit_atomic(w,{request_id=id,actor='player_leader',transfers={{from=from,to=to,resource=resource,amount=amount}}}).ok)
end
local function drain(w)
 transfer(w,'drain_'..w.tick,'soe_enterprise','national_treasury','production_goods',w.accounts.soe_enterprise.production_goods)
end
local function scenario(name,fn) fn(); passed=passed+1; print('PASS '..name) end
scenario('fiscal cap produces executable partial allocation',function()
 local w=W.new_world(1)
 C.submit_proposal(w,{sender='ministry_industry',receiver='ministry_finance',payload={amount=60,target_facility='fac_state_factory'}})
 law(w,{agents={'ministry_finance'}},{{type='max_fiscal_spend',limit=30}})
 local r,c=choose(w,'ministry_finance',function(c) return c.candidate_id=='cand_alloc_constrained' end,'limited')
 near(c.params.fiscal_spend,30); near(L.get_locked_amount(w,'national_treasury','money'),30); assert(r.applied)
 check(w)
end)
scenario('legacy allocations remain and combined fiscal food limits are feasible',function()
 local w=W.new_world(13)
 C.submit_proposal(w,{sender='ministry_industry',receiver='ministry_finance',payload={amount=60,target_facility='fac_state_factory'}})
 C.submit_proposal(w,{sender='ministry_agriculture',receiver='ministry_finance',payload={amount=50,target_facility='fac_agri_farm'}})
 near(#gen(w,'ministry_finance').candidates,2)
 law(w,{},{{type='max_fiscal_spend',limit=70},{type='min_food_budget',limit=30}})
 local r,c=choose(w,'ministry_finance',function(c) return c.candidate_id=='cand_alloc_constrained' end,'combined_cap')
 near(c.params.fiscal_spend,70); near(c.params.allocations.ministry_agriculture,30); near(c.params.allocations.ministry_industry,40)
 check(w)
end)
scenario('expansion needs full materials at generation and commit',function()
 local w=W.new_world(2); local g=gen(w,'soe_enterprise'); drain(w)
 local r=D.execute_candidate(w,'empty_expand','soe_enterprise','cand_expand_output_soe_enterprise',g.version_guard)
 assert(not r.ok and r.reason=='insufficient_materials_for_expansion'); near(w.facilities.fac_state_factory.capacity,60); near(w.accounts.soe_enterprise.money,40)
 for _,c in ipairs(gen(w,'soe_enterprise').candidates) do assert(c.params.mode~='expand') end
 check(w)
end)
scenario('blocked cancellation releases remaining funds exactly once',function()
 local w=W.new_world(3); local p=approve(w,60); E.step_tick(w); drain(w); E.step_tick(w)
 assert(p.status=='BLOCKED' and p.blocked_kind=='resource'); near(p.budget_remaining,58)
 local g=gen(w,'ministry_industry'); local saw_wait=false
 for _,c in ipairs(g.candidates) do if c.params.decision=='wait' then saw_wait=true; near(c.params.blocked_ticks,0) end end
 assert(saw_wait)
 local r,c,batch=choose(w,'ministry_industry',function(c) return c.params.decision=='cancel' end,'cancel')
 near(r.released_amount,58); near(w.accounts.national_treasury.money,98); near(L.get_locked_amount(w,'national_treasury','money'),0)
 near(w.accounts.private_enterprise.money,2); assert(p.status=='CANCELLED')
 local again=D.execute_candidate(w,'cancel','ministry_industry',c.candidate_id,batch.version_guard)
 assert(again.idempotent_hit); near(again.released_amount,58); check(w)
end)
scenario('material blocking recovers without refunding spent funds',function()
 local w=W.new_world(4); local p=approve(w,60); drain(w); E.step_tick(w); assert(p.status=='BLOCKED')
 transfer(w,'restore','national_treasury','soe_enterprise','production_goods',10)
 E.step_tick(w); assert(p.status=='ACTIVE'); near(p.budget_remaining,58); near(w.accounts.private_enterprise.money,2); check(w)
end)
scenario('started commitment freezes then agent chooses bounded exemption',function()
 local w=W.new_world(5); local p=approve(w,60); E.step_tick(w)
 local id=law(w,{agents={'ministry_industry','soe_enterprise'}},{{type='forbid_action',action_type='produce_invest'}})
 local review=gen(w,'ministry_industry'); assert(p.status=='REVIEW_REQUIRED'); near(#review.candidates,2)
 for _,c in ipairs(review.candidates) do assert(c.decision_hints.stop_probability>0 and c.decision_hints.stop_probability<1) end
 E.step_tick(w); near(p.budget_remaining,58)
 choose(w,'ministry_industry',function(c) return c.params.decision=='continue' end,'continue')
 assert(p.commitment_exemptions[id]==w.decrees.by_id[id].version)
 for _,c in ipairs(gen(w,'soe_enterprise').candidates) do assert(c.action_type~='produce_invest') end
 E.step_tick(w); near(p.budget_remaining,56)
 law(w,{agents={'ministry_industry'}},{{type='forbid_action',action_type='produce_invest'}})
 gen(w,'ministry_industry'); assert(p.status=='REVIEW_REQUIRED')
 choose(w,'ministry_industry',function(c) return c.params.decision=='stop' end,'stop')
 E.step_tick(w); assert(p.status=='SUSPENDED'); near(p.budget_remaining,56); check(w)
end)
scenario('unstarted banned project cannot request commitment exemption',function()
 local w=W.new_world(6); local p=approve(w,60)
 law(w,{agents={'ministry_industry'}},{{type='forbid_action',action_type='produce_invest'}})
 local g=gen(w,'ministry_industry'); assert(p.status=='BLOCKED')
 for _,c in ipairs(g.candidates) do assert(c.params.decision~='continue') end
 E.step_tick(w); near(p.budget_remaining,60); check(w)
end)
scenario('same project cannot create repeated requests while pending or active',function()
 local w=W.new_world(7)
 local r,c,g=choose(w,'ministry_industry',function(c) return c.action_type=='contract_org' end,'request_one')
 local again=D.execute_candidate(w,'request_two','ministry_industry',c.candidate_id,g.version_guard)
 assert(not again.ok and again.reason=='project_already_pending_or_active'); near(#w.contracts.proposals,1)
 for _,x in ipairs(gen(w,'ministry_industry').candidates) do assert(x.action_type~='contract_org') end
 check(w)
end)
scenario('credit joins generic candidates and keeps namespaced ledger receipts',function()
 local w=W.new_world(8)
 local r,c,g=choose(w,'private_enterprise',function(c) return c.params.credit_operation=='propose' and c.params.reference=='credit_5' end,'credit_request')
 assert(r.applied and r.request_id=='credit_request' and r.agent_id=='private_enterprise' and r.candidate_id==c.candidate_id)
 local again=D.execute_candidate(w,'credit_request','private_enterprise',c.candidate_id,g.version_guard)
 assert(again.idempotent_hit); near(w.credit.seq,1); assert(w.agents.commercial_bank.active)
 local funded=choose(w,'commercial_bank',function(c) return c.params.credit_operation=='confirm' end,'credit_confirm')
 assert(funded.ledger_entry.request_id=='credit:confirm:credit_confirm'); near(w.accounts.private_enterprise.debt,5)
 law(w,{agents={'commercial_bank','private_enterprise'}},{{type='forbid_action',action_type='loan'}})
 local repayment=choose(w,'private_enterprise',function(c) return c.action_type=='loan_repayment' end,'credit_repay')
 assert(repayment.applied); near(w.accounts.private_enterprise.debt,0); near(w.accounts.commercial_bank.loan_assets,0)
 assert(not Credit.command(w,'propose','forbidden','private_enterprise','credit_5').ok)
 check(w)
end)
scenario('new loan prohibition is checked at confirmation',function()
 local w=W.new_world(9); local r=Credit.command(w,'propose','propose','private_enterprise','credit_10'); assert(r.ok)
 law(w,{agents={'commercial_bank'}},{{type='forbid_action',action_type='loan'}})
 local denied=Credit.command(w,'confirm','denied','commercial_bank',r.proposal_id)
 assert(not denied.ok); near(w.accounts.commercial_bank.money,10); near(w.accounts.private_enterprise.money,0); check(w)
end)
scenario('inactive decree recipient is retained and awakened',function()
 local w=W.new_world(10); assert(not w.agents.pboc.active)
 law(w,{agents={'pboc'}},{})
 local result=E.step_tick(w); local found=false
 for _,id in ipairs(result.woken_agents) do if id=='pboc' then found=true end end
 assert(found and w.agents.pboc.active)
end)
scenario('incremental events have stable IDs and full ledger pagination',function()
 local w=W.new_world(11)
 for i=1,3 do Events.emit(w,{type='probe',sender='ministry_finance',receiver='ministry_industry'}) end
 local first=Events.page(w,0,2); local second=Events.page(w,first.next_cursor,2)
 assert(#first.events==2 and #second.events==1 and not second.has_more)
 assert(first.events[1].id==Events.page(w,0,2).events[1].id)
 for i=1,230 do assert(L.commit_atomic(w,{request_id='page_'..i,actor='ministry_finance',target='ministry_finance',type='info_report'}).ok) end
 local cursor,count,ids=0,0,{}
 repeat
   local page=Reports.agent_ledger_page(w,'ministry_finance',0,cursor,37); assert(page.ok and page.total_entries==230)
   assert(page.next_cursor>cursor or not page.has_more)
   for _,e in ipairs(page.entries) do assert(not ids[e.id]); ids[e.id]=true; count=count+1 end
   cursor=page.next_cursor
   if not page.has_more then break end
 until false
 near(count,230)
end)
scenario('public revision, paused receipts and calendar events stay coherent',function()
 local K=require('main'); local function call(name,...) return J.decode(K[name](...)) end
 call('reset',12); local before=call('get_snapshot').revision
 local draft=call('submit_decree','observe'); assert(call('get_snapshot').revision>before)
 local id=draft.decree.id
 call('set_paused',true)
 local queued=call('enqueue_player_command',{type='confirm_decree',decree_id=id,interpretation={goals={'stabilize_finance'}},command_id='cmd_custom'})
 assert(queued.queued)
 local resumed=call('set_paused',false); local receipt=resumed.drained.player_results[1]
 assert(receipt.command_id=='cmd_custom' and receipt.decree_id==id and receipt.ok)
 local r0=call('get_snapshot').revision
 call('get_agent_view','ministry_finance'); near(call('get_snapshot').revision,r0)
 for i=1,30 do call('step_tick') end
 local cursor=0; local monthly=false
 repeat
   local page=call('get_events',cursor,5)
   for _,e in ipairs(page.events) do if e.type=='monthly_report' then monthly=true end end
   cursor=page.next_cursor
   if not page.has_more then break end
 until false
 assert(monthly)
end)
scenario('resume applies player loan prohibition before queued agent request',function()
 local K=require('main'); local function call(name,...) return J.decode(K[name](...)) end
 call('reset',14)
 local g=call('generate_candidates','private_enterprise'); local candidate
 for _,c in ipairs(g.candidates) do if c.params.credit_operation=='propose' then candidate=c; break end end
 assert(candidate and candidate.params.principal>0)
 call('set_paused',true)
 local q=call('apply_decision','paused_credit','private_enterprise',candidate.candidate_id,g.version_guard)
 assert(q.queued)
 local draft=call('submit_decree','stop new loans')
 call('enqueue_player_command',{type='confirm_decree',decree_id=draft.decree.id,command_id='ban_first',
   interpretation={scope={agents={'private_enterprise','commercial_bank'}},hard_constraints={{type='forbid_action',action_type='loan'}}}})
 local r=call('set_paused',false)
 assert(r.drained.player_results[1].command_id=='ban_first' and r.drained.player_results[1].ok)
 local ai=r.drained.ai_results[1]
 assert(not ai.ok and ai.reason:match('action_forbidden_loan'))
 assert(ai.request_id=='paused_credit' and ai.agent_id=='private_enterprise' and ai.candidate_id==candidate.candidate_id and ai.ai_result_index==1)
 local positions=call('credit_positions','private_enterprise'); near(positions.debt,0); near(#positions.positions,0)
end)
scenario('treasury arrears payment resolves a strike with a real transfer',function()
 local w=W.new_world(42)
 local S=require('world.national_strike'); S.init(w)
 local c={id='strike_pay_test',status='ACTIVE',
   debts={{amount=3.6,effect_id='wage_test',payroll_tick=0,receiver='class_workers'}},good=0,ends=w.national_strike.clock+12}
 w.national_strike.case=c; w.national_strike.cases[c.id]=c
 local views=require('world.event_runtime').national_views(w)
 local item; for _,row in ipairs(views.action_items or {}) do if row.case_id==c.id then item=row end end
 assert(item,'strike case must be offered to the player')
 local offered=false; for _,ch in ipairs(item.choices or {}) do if ch.choice_id=='pay_arrears' then offered=true end end
 assert(offered,'treasury payment must be a visible hard intervention')
 local before=L.get_available_balance(w,'national_treasury','money')
 local worker_before=w.accounts.class_workers.money
 local r=S.command(w,{type='national_event_decision',case_id=c.id,choice_id='pay_arrears',request_id='pay_arrears_test'},function() end)
 assert(r.ok,r.reason); near(w.accounts.class_workers.money,worker_before+3.6)
 near(L.get_available_balance(w,'national_treasury','money'),before-3.6)
 assert(c.status=='RECOVERED' and c.paid_by_treasury==3.6); check(w)
end)
print('PASS '..passed..' targeted Lua regression scenarios')
