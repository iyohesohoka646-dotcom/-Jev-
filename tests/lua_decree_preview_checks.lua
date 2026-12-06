-- Focused checks for editable decree previews; no model, server or broad simulation.
package.path='./lua_kernel/?.lua;./?.lua;'..package.path
local W=require('world.world')
local D=require('governance.decree')
local A=require('governance.authority')
local J=require('lib.json')
local total=0
local function test(name,fn) fn(); total=total+1; print('PASS '..name) end
local function draft(w) return D.submit_decree(w,'preview check','player_leader').decree.id end
local function confirm(w,p)
 local id=draft(w); local result=D.confirm_decree(w,id,p); assert(result.ok,result.reason); return id
end
local function includes(a,id) for _,v in ipairs(a or {}) do if v==id then return true end end return false end
local limits={{type='max_fiscal_spend',limit=20},{type='min_food_budget',limit=30}}
test('agent and region scopes form a union, empty scopes are nationwide',function()
 local w=W.new_world(1)
 local id=confirm(w,{scope={agents={'class_workers'},regions={'agricultural'}}})
 local d=w.decrees.by_id[id]
 assert(A.decree_applies(w,d,{actor_id='class_workers'}))
 assert(A.decree_applies(w,d,{actor_id='class_farmers'}))
 assert(not A.decree_applies(w,d,{actor_id='commercial_bank'}))
 local global=confirm(w,{scope={agents={},regions={}}})
 assert(A.decree_applies(w,w.decrees.by_id[global],{actor_id='commercial_bank'}))
end)
test('unknown malformed and duplicate scope cannot become nationwide',function()
 local w=W.new_world(2)
 for _,scope in ipairs({false,'industrial',{agents={'not_registered'},regions={}},{agents={},regions={'not_registered'}},{agents={'pboc','pboc'},regions={}}}) do
   local id=draft(w); local before=J.encode(w)
   local r=D.validate_draft(w,id,{scope=scope})
   assert(not r.ok); assert(J.encode(w)==before,'preflight mutated world')
   assert(not D.confirm_decree(w,id,{scope=scope}).ok)
   assert(J.encode(w)==before,'failed confirm mutated world')
 end
end)
test('finite nonnegative budget and unit tax limits are enforced',function()
 local w=W.new_world(3); local id=draft(w)
 for _,n in ipairs({-1,math.huge,0/0}) do
   local r=D.validate_draft(w,id,{hard_constraints={{type='max_fiscal_spend',limit=n}}})
   assert(not r.ok and r.reason=='invalid_constraint_limit')
 end
 assert(not D.validate_draft(w,id,{hard_constraints={{type='max_tax_rate',limit=1.1}}}).ok)
 assert(D.validate_draft(w,id,{hard_constraints={{type='max_tax_rate',limit=0}}}).ok)
 assert(D.validate_draft(w,id,{hard_constraints={{type='max_tax_rate',limit=1}}}).ok)
end)
test('budget contradiction follows the actual scoped fiscal calculation',function()
 local w=W.new_world(4); local id=draft(w)
 for _,scope in ipairs({{}, {agents={'ministry_finance'}}, {agents={'ministry_agriculture'}}, {regions={'agricultural'}}}) do
   local r=D.validate_draft(w,id,{scope=scope,hard_constraints=limits})
   assert(not r.ok and r.reason=='contradictory_budget_constraints')
 end
 for _,scope in ipairs({{agents={'ministry_industry'}},{regions={'industrial'}}}) do
   local p={scope=scope,hard_constraints=limits}; assert(D.validate_draft(w,id,p).ok)
   local installed=confirm(w,p)
   local ok=A.check_hard_constraints(w,{actor_id='ministry_finance',action_type='budget_allocation',
     allocations={ministry_industry=20,ministry_agriculture=30},fiscal_spend=50})
   assert(ok,'valid industrial cap plus separate food allocation rejected')
 end
end)
test('preflight is pure and copies editable interpretations',function()
 local w=W.new_world(5); local id=draft(w)
 local p={scope={agents={'ministry_finance'},regions={}},duration_ticks=30,
   hard_constraints={{type='max_fiscal_spend',limit=30}},goals={'stabilize_finance'}}
 local before=J.encode(w); local r=D.validate_draft(w,id,p)
 assert(r.ok and r.effective_tick==0 and r.expiry_tick==30)
 assert(J.encode(w)==before and w.decrees.version==0)
 r.interpretation.hard_constraints[1].limit=10
 assert(p.hard_constraints[1].limit==30 and #w.agents.ministry_finance.inbox==0)
end)
test('amendment preview uses inherited scope and remains confirmable',function()
 local w=W.new_world(6)
 local old=confirm(w,{scope={agents={'ministry_industry'}}})
 local id=draft(w)
 local r=D.validate_draft(w,id,{amends_decree_id=old,hard_constraints=limits})
 assert(r.ok,r.reason); assert(r.interpretation.replaces_decree_id==nil)
 local done=D.confirm_decree(w,id,r.interpretation); assert(done.ok,done.reason)
end)
test('expired or already-replaced target is rejected at actual confirmation',function()
 local w=W.new_world(7)
 local old=confirm(w,{duration_ticks=1}); local id=draft(w)
 w.tick=2 -- target date expires before its cached ACTIVE status is synchronized
 local before=J.encode(w)
 local r=D.confirm_decree(w,id,{replaces_decree_id=old,scope={agents={'pboc'}}})
 assert(not r.ok and r.reason=='replacement_target_expired'); assert(J.encode(w)==before)
 local other=W.new_world(8); local target=confirm(other,{})
 local first=draft(other); local second=draft(other)
 assert(D.confirm_decree(other,first,{replaces_decree_id=target}).ok)
 local failed=D.confirm_decree(other,second,{replaces_decree_id=target})
 assert(not failed.ok and failed.reason=='replacement_target_not_confirmed')
 assert(other.decrees.by_id[second].status=='PENDING_CONFIRM')
end)
test('immediate cross-scope replacement notifies both old and new recipients',function()
 local w=W.new_world(9)
 local old=confirm(w,{scope={agents={'ministry_agriculture'}}})
 local id=confirm(w,{scope={agents={'ministry_industry'}},replaces_decree_id=old})
 local revoked,activated
 for _,e in ipairs(w.events) do
   if e.type=='decree_repealed' and e.decree_id==old then revoked=e end
   if e.type=='decree_activated' and e.decree_id==id then activated=e end
 end
 assert(revoked and includes(revoked.receivers,'ministry_agriculture'))
 assert(activated and includes(activated.receivers,'ministry_agriculture') and includes(activated.receivers,'ministry_industry'))
 assert(w.pending_wakeups.ministry_agriculture and w.pending_wakeups.ministry_industry)
end)
test('scheduled replacement and expiry retain routed event recipients',function()
 local w=W.new_world(10)
 local old=confirm(w,{scope={agents={'ministry_agriculture'}}})
 local id=confirm(w,{scope={agents={'ministry_industry'}},replaces_decree_id=old,effective_tick=2,duration_ticks=1})
 assert(w.decrees.by_id[old].status=='ACTIVE')
 w.tick=2; local events={}; D.activate_scheduled_decrees(w,events)
 assert(w.decrees.by_id[old].status=='REPEALED')
 assert(#events==1 and events[1].type=='decree_effective')
 assert(includes(events[1].receivers,'ministry_agriculture') and includes(events[1].receivers,'ministry_industry'))
 w.tick=4; D.expire_decrees(w)
 local ev=w.events[#w.events]; assert(ev.type=='decree_expired' and ev.decree_id==id and includes(ev.receivers,'ministry_industry'))
end)
test('missed scheduled window is not falsely announced as effective',function()
 local w=W.new_world(11)
 local old=confirm(w,{scope={agents={'ministry_agriculture'}}})
 local id=confirm(w,{scope={agents={'ministry_industry'}},replaces_decree_id=old,effective_tick=2,duration_ticks=1})
 w.tick=4; local events={}; local activated=D.activate_scheduled_decrees(w,events)
 assert(#activated==0 and events[1].type=='decree_expired')
 assert(w.decrees.by_id[id].status=='EXPIRED' and w.decrees.by_id[old].status=='ACTIVE')
end)
print('PASS '..total..' targeted decree preview checks')
