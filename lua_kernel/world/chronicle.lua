-- Authoritative end-of-day observations, bounded to the first ten game years.
-- No daily snapshots and no writes from report/trace reads.
local M = {}
local Ledger = require('ledger.ledger')
local function copy(v)
  if type(v) ~= 'table' then return v end
  local out = {}; for k,x in pairs(v) do out[k]=copy(x) end; return out
end
local function goals(w)
  local out={}
  for _,d in ipairs(w.decrees.list) do
    if d.status=='ACTIVE' and not d.pending_activation and w.tick>=d.effective_tick
      and (not d.expiry_tick or w.tick<=d.expiry_tick) then
      for _,g in ipairs(d.goals or {}) do
        out[#out+1]={goal=g,decree_id=d.id,decree_version=d.version}
      end
    end
  end
  return out
end
function M.settle(w, events)
  -- Decree handlers can already have stored events. Preserve those objects/IDs.
  local ids, objects={},{}
  for i=#w.events,1,-1 do
    local e=w.events[i]
    if e.tick<w.tick then break end
    if e.id then ids[e.id]=true end; objects[e]=true
  end
  for i,e in ipairs(events) do
    if not objects[e] then
      if not e.id or ids[e.id] then e.id=string.format('day_event_%d_%d',w.tick,i) end
      ids[e.id]=true; w.events[#w.events+1]=e; objects[e]=true
    end
  end
  local horizon=10*w.days_per_year
  if w.tick>horizon then return end
  local h=w.chronicle
  if not h then
    h={version=1,target_days=horizon,months={},years={},sample_count=0,ledger_cursor=0}; w.chronicle=h
  end
  if w.tick<1 or (h.last_tick and w.tick<=h.last_tick) then return end
  local s={food_consumed=0,food_shortage=0,treasury_inflow=0,treasury_outflow=0,ledger_count=0}
  for _,rid in ipairs(w.region_order) do s.food_shortage=s.food_shortage+w.regions[rid].food_shortage end
  -- The ledger is append-only. Opening stocks/equity belong to accounting_totals.initial
  -- (world.new_world), not operating entries. Include even pre-first-step commands.
  -- Entries appended after a close belong to the NEXT daily sample/month/year,
  -- regardless of their tick; never reopen a closed period or the ten-year horizon.
  -- Only settled committed burns count as fulfilled demand.
  local ledger_end=#w.ledger.entries
  for i=(h.ledger_cursor or 0)+1,ledger_end do
    local e=w.ledger.entries[i]
    if e.status=='COMMITTED' then
      s.first_ledger_id=s.first_ledger_id or e.id; s.last_ledger_id=e.id; s.ledger_count=s.ledger_count+1
      for _,b in ipairs(e.mints_burns or {}) do
        if b.reason=='population_consumption' and b.resource=='survival_goods' then s.food_consumed=s.food_consumed-b.delta end
      end
      local money=((e.resource_delta or {}).national_treasury or {}).money or 0
      s.treasury_inflow=s.treasury_inflow+math.max(0,money)
      s.treasury_outflow=s.treasury_outflow+math.max(0,-money)
    end
  end
  s.food_demand=s.food_consumed+s.food_shortage
  s.days_short=s.food_shortage>0 and 1 or 0
  s.employment_rate=w.macro.employment_rate; s.price_index=w.macro.price_index
  s.treasury_balance=w.accounts.national_treasury.money
  s.treasury_available=Ledger.get_available_balance(w,'national_treasury','money')
  local active=goals(w)
  local function aggregate(periods,kind,days)
    local n=math.floor((w.tick-1)/days)+1
    local a=periods[n]
    if not a then
      a={source_id='chronicle:'..kind..':'..n,period_index=n,from_tick=w.tick,to_tick=w.tick,
        sample_count=0,sums={},first_active_goals=copy(active),first_ledger_id=s.first_ledger_id}
      periods[n]=a
    end
    a.to_tick=w.tick; a.sample_count=a.sample_count+1
    a.first_ledger_id=a.first_ledger_id or s.first_ledger_id
    a.last_ledger_id=s.last_ledger_id or a.last_ledger_id
    a.last_active_goals=copy(active)
    for k,v in pairs(s) do if type(v)=='number' then a.sums[k]=(a.sums[k] or 0)+v end end
    a.food_fulfillment_ratio=a.sums.food_demand>0 and a.sums.food_consumed/a.sums.food_demand or nil
    a.means={}
    for _,k in ipairs({'employment_rate','price_index','treasury_balance','treasury_available'}) do a.means[k]=a.sums[k]/a.sample_count end
    a.complete=a.sample_count==days
  end
  aggregate(h.months,'month',w.days_per_month); aggregate(h.years,'year',w.days_per_year)
  h.sample_count=h.sample_count+1; h.last_tick=w.tick; h.ledger_cursor=ledger_end
end
function M.report(w)
  local h=copy(w.chronicle or {version=1,target_days=10*w.days_per_year,sample_count=0,months={},years={}})
  h.method='Settled daily samples: demand = committed population consumption + settled regional shortage; ratio = summed consumption / summed demand. Means are day-weighted stock/rate samples, fiscal flows are net treasury deltas per committed entry. Append-only ledger cursor counts each entry once; post-close entries enter the next sample and period, even when stamped with the previous tick. Opening stocks/equity are the initial accounting baseline, not operating flows. Samples close at days 1..3600 (ten game years); later entries do not reopen them. Goal references are period endpoints, not causal attribution.'
  return h
end
return M
