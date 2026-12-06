-- First-version economics. Quantities are hundredths; one day per step.
-- Region inventory is a display mirror, never a second spendable account.
local L = require('ledger.ledger')
local M = {}
local function r(x) return math.floor(x*100+0.5)/100 end
local function floor2(x) return math.floor(math.max(0,x)*100+1e-8)/100 end
local function clamp(x,a,b) return math.max(a,math.min(b,x)) end
local households = {'class_workers','class_farmers','admin_commercial_pool'}
local function available(w,a,g) return L.get_available_balance(w,a,g) end
local function trade(w,id,buyer,seller,good,qty,price)
  qty = floor2(math.min(qty, available(w,seller,good), available(w,buyer,'money')/price))
  local cost = r(qty*price)
  if qty <= 0 or cost <= 0 then return 0 end
  local result = L.commit_atomic(w,{request_id=id..w.tick,actor=buyer,target=seller,type='resource_transfer',
    method='voluntary_trade',authority_ref='market_trade',transfers={
      {from=seller,to=buyer,resource=good,amount=qty},
      {from=buyer,to=seller,resource='money',amount=cost}}})
  if not result.ok or result.idempotent_hit then return 0 end
  local rev=w.monthly_acc.revenue_by_account
  rev[seller]=r((rev[seller] or 0)+cost)
  return qty
end
function M.raw_market(w)
  local price = r(1.2 * w.macro.price_index)
  for _, buyer in ipairs({'ministry_agriculture','admin_commercial_pool'}) do
    trade(w,'raw_'..buyer,buyer,'soe_enterprise','production_goods',
      math.min(require('world.national_rail').cargo_limit(w,buyer,'soe_enterprise','production_goods',0.8),math.max(0,12-available(w,buyer,'production_goods'))),price)
  end
end
function M.produce(w)
  local outputs={0,0,0}
  for i,fid in ipairs(w.facility_order) do
    local f=w.facilities[fid]
    local reg=w.regions[f.region_id]
    local scale=clamp(f.capacity/60,0,4)*require("world.event_runtime").factor(w,fid,true)
    local need=math.max(0,f.input_production_goods)*scale
    local ratio=clamp(reg.labor_effort or 1,0,1)*clamp(reg.economic_labor or 1,0,1)
    if need>0 then ratio=math.min(ratio,available(w,f.owner_id,'production_goods')/need) end
    local qty=r(math.max(0,f.output_base)*scale*ratio)
    local used=r(need*ratio)
    local transfers, changes={},{}
    if f.output_resource=='money' then
      -- Legacy recipe field denotes service capacity, NOT permission to issue money.
      local paid=0
      for _,buyer in ipairs({'class_workers','class_farmers'}) do
        local cost=floor2(math.min(qty/2,available(w,buyer,'money')*0.002))
        if cost>0 then transfers[#transfers+1]={from=buyer,to=f.owner_id,resource='money',amount=cost} end
        paid=paid+cost
        w.accounts[buyer].service_coverage=qty>0 and clamp(cost/(qty/2),0,1) or 0
      end
      local fulfilled=qty>0 and paid/qty or 0
      used=r(used*fulfilled); ratio=ratio*fulfilled; qty=r(paid)
    elseif qty>0 then
      -- Saturate stores at 120 operating days; excess capacity is idled, not minted.
      local full_output=math.max(0,f.output_base)*scale
      local on_hand=w.accounts[f.owner_id][f.output_resource] or 0
      local headroom=math.max(0,r(f.output_base*120-on_hand))
      local same_resource=f.output_resource=='production_goods'
      -- Solve the rounded recipe in integer output hundredths. Input burned in
      -- this transaction frees space when input and output share an account.
      local net_recipe=full_output-(same_resource and need or 0)
      if net_recipe>0 then ratio=math.min(ratio,headroom/net_recipe) end
      qty=floor2(full_output*ratio)
      used=r(full_output>0 and need*qty/full_output or 0)
      while qty>0 and (qty-(same_resource and used or 0)>headroom+1e-8
          or used>available(w,f.owner_id,'production_goods')+1e-8) do
        qty=r(qty-0.01)
        used=r(full_output>0 and need*qty/full_output or 0)
      end
      ratio=full_output>0 and qty/full_output or 0
      changes[#changes+1]={account=f.owner_id,resource=f.output_resource,delta=qty,reason='facility_output'}
    end
    if used>0 then changes[#changes+1]={account=f.owner_id,resource='production_goods',delta=-used,reason='facility_input'} end
    f.utilization=r(ratio)
    local result=L.commit_atomic(w,{request_id='production_'..fid..w.tick,actor=f.owner_id,target=f.region_id,
      type='produce_invest',time_cost=1,authority_ref='facility_operation',transfers=transfers,mints_burns=changes})
    if not result.ok then f.utilization=0 end
    if result.ok and not result.idempotent_hit then
      outputs[i]=qty
      local key=({'industrial_output','agricultural_output','commercial_output'})[i]
      w.monthly_acc[key]=r(w.monthly_acc[key]+qty)
      if f.output_resource=='money' then
        local rev=w.monthly_acc.revenue_by_account; rev[f.owner_id]=r((rev[f.owner_id] or 0)+qty)
        reg.service_coverage=qty>0 and 1 or 0
      end
    end
  end
  return outputs[1],outputs[2],outputs[3]
end
function M.consume_goods(w,events)
  local shortage,sat,pop=0,0,0
  for i,rid in ipairs(w.region_order) do
    local reg=w.regions[rid]; local acc=households[i]
    local need=r(math.max(0,reg.population)*0.003*require("world.event_runtime").demand(w,rid))
    reg.daily_food_requirement=need
    trade(w,'food_'..acc,acc,'ministry_agriculture','survival_goods',
      math.min(math.max(0,need*3-available(w,acc,'survival_goods')),
        require('world.national_rail').cargo_limit(w,acc,'ministry_agriculture','survival_goods',acc=='class_farmers' and math.huge or 2.4)),r(0.3*w.macro.price_index))
    local ate=r(math.min(need,available(w,acc,'survival_goods')))
    if ate>0 then L.commit_atomic(w,{request_id='consume_'..rid..w.tick,actor=acc,target=rid,type='produce_invest',
      mints_burns={{account=acc,resource='survival_goods',delta=-ate,reason='population_consumption'}}}) end
    reg.food_shortage=r(need-ate); reg.food_coverage=need>0 and ate/need or 1
    reg.shortage_days=clamp((reg.shortage_days or 0)+(1-reg.food_coverage)-reg.food_coverage*0.1,0,3600)
    reg.inventory.survival_goods=w.accounts[acc].survival_goods
    reg.inventory.production_goods=w.accounts[w.facilities[w.facility_order[i]].owner_id].production_goods
    shortage=shortage+reg.food_shortage; sat=sat+reg.satisfaction*reg.population; pop=pop+reg.population
    if reg.food_shortage>0 then events[#events+1]={tick=w.tick,type='food_shortage',region=rid,summary='Unmet population food demand'} end
  end
  return r(shortage),pop>0 and r(sat/pop) or 100
end
-- Daily realized operating cash surplus, in existing ledger money units (not
-- per-person income or accrual profit). Only known operating sources qualify;
-- loans/principal, equity, grants/project funding, unclassified transfers,
-- reservations, inventories and unrealized valuation changes are excluded.
-- The cursor visits each new record once. Finite operating responses submitted
-- between closes enter the next observation. Unrelated older records are never
-- backfilled as today's income. A settled tick is immutable, including on reads.
function M.settle_welfare(w)
  if w.paused or w.welfare_settled_tick==w.tick then return end
  local first=(w.welfare_ledger_cursor or 0)+1
  local last=#w.ledger.entries
  local flows={}
  for _,acc in ipairs(households) do flows[acc]={inflow=0,outflow=0,entry_count=0} end
  for index=first,last do
    local e=w.ledger.entries[index]
    local family=(e.conditions or {}).family
    local event_operating=e.source and e.effect_id and (
      (e.type=='resource_transfer' and (family=='domestic_order' or family=='wage_arrears'
        or family=='regional_market_fair'))
      or false)
    local operating=e.type~='loan' and e.type~='loan_repayment' and not e.loan_delta and
      (event_operating or (e.type=='resource_transfer' and (e.authority_ref=='market_trade' or
        e.authority_ref=='monthly_payroll' or e.authority_ref=='monthly_tax_collection')) or
       (e.type=='produce_invest' and e.authority_ref=='facility_operation'))
    -- Finite responses submitted after a day closes enter the next settlement once.
    if e.status=='COMMITTED' and (e.tick==w.tick or (event_operating and e.tick==w.tick-1)) and operating then
      local touched={}
      for _,tr in ipairs(e.transfers or {}) do
        if tr.resource=='money' and tr.from~=tr.to and tr.amount>0 then
          if flows[tr.from] then
            flows[tr.from].outflow=flows[tr.from].outflow+tr.amount; touched[tr.from]=true
          end
          if flows[tr.to] then
            flows[tr.to].inflow=flows[tr.to].inflow+tr.amount; touched[tr.to]=true
          end
        end
      end
      for acc in pairs(touched) do flows[acc].entry_count=flows[acc].entry_count+1 end
    end
  end
  local sat,pop=0,0
  for i,rid in ipairs(w.region_order) do
    local reg=w.regions[rid]; local acc=households[i]; local flow=flows[acc]
    flow.inflow=r(flow.inflow); flow.outflow=r(flow.outflow)
    flow.net=r(flow.inflow-flow.outflow)
    flow.source_tick=w.tick; flow.ledger_start=first; flow.ledger_end=last
    flow.records_scanned=math.max(0,last-first+1)
    flow.units='ledger_money_per_day'
    -- One day's food requirement at today's purchase price; 0.01 floor for
    -- empty regions. No wage smoothing or invented historical observations.
    flow.denominator=math.max(0.01,(reg.daily_food_requirement or r(math.max(0,reg.population)*0.003))*r(0.3*w.macro.price_index))
    flow.normalized=clamp(flow.net/flow.denominator,-1,1)
    flow.welfare_points=10*flow.normalized
    local income=clamp(w.accounts[acc].income_ratio or 1,0,1)
    local employed=w.facilities[w.facility_order[i]].utilization
    local service=clamp(w.accounts[acc].service_coverage or reg.service_coverage or 0,0,1)
    local food=reg.food_coverage or 1
    -- Retain the four original drivers; reserve 10 points of headroom so a
    -- positive surplus remains material even when all four are fully met.
    local base=90*(0.55*food+0.2*income+0.15*employed+0.1*service)
    local target=clamp(base+flow.welfare_points,0,100)
    reg.satisfaction=r(clamp(reg.satisfaction+(target-reg.satisfaction)*0.03,0,100))
    reg.economic_labor=clamp(0.2+0.5*food+0.2*income+0.1*service,0.2,1)
    reg.living_standard=r(target)
    reg.economy={representation='regional_spending_account',representative_account=acc,
      food_coverage=food,income_ratio=income,employment=employed,paid_service=service,
      base_welfare_points=base,net_benefit=flow,living_standard=reg.living_standard,
      satisfaction=reg.satisfaction}
    local agent=w.agents[acc]
    if agent then agent.observations.economy=require('world.reports').copy(reg.economy) end
    sat=sat+reg.satisfaction*reg.population; pop=pop+reg.population
  end
  w.welfare_ledger_cursor=last; w.welfare_settled_tick=w.tick
  return pop>0 and r(sat/pop) or 100
end

function M.consume(w,events)
  local shortage=M.consume_goods(w,events)
  return shortage,M.settle_welfare(w)
end
function M.metrics(w)
  local pop,employment,need,stock=0,0,0,0
  for i,rid in ipairs(w.region_order) do
    local n=math.max(0,w.regions[rid].population)
    pop=pop+n; need=need+(w.regions[rid].daily_food_requirement or n*0.003)
    employment=employment+n*w.facilities[w.facility_order[i]].utilization
    stock=stock+available(w,households[i],'survival_goods')
  end
  stock=stock+available(w,'ministry_agriculture','survival_goods')
  local target=need>0 and clamp(1+(need*30-stock)/(need*30)*0.5,0.5,2) or 0.5
  w.macro.price_index=r(clamp(w.macro.price_index+(target-w.macro.price_index)*0.1,0.5,2))
  w.macro.employment_rate=pop>0 and r(employment/pop) or 0
end
return M
