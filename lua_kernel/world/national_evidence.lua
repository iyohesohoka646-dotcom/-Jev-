-- Source-bound, single-use admission proofs. No token is stored in world state.
local M={}
local V=require('governance.validation')
local tokens=setmetatable({},{__mode='k'})
local families={national_rail={national_railway=true},national_strike={general_strike=true},
  national_food={national_food_crisis=true,national_harvest=true},
  regional_weather={basin_flood=true,national_cold_wave=true},
  national_fiscal={national_fiscal_crisis=true,national_market_expansion=true}}
local titles={national_railway='干线铁路建设',general_strike='罢工',national_food_crisis='粮食保供危机',
  national_harvest='秋粮丰收',basin_flood='流域洪灾',national_cold_wave='寒潮',
  national_fiscal_crisis='税收持续衰退',national_market_expansion='市场持续扩张'}
function M.is_public(family) return titles[family]~=nil end
local function equal(a,b)
  if type(a)~=type(b) then return false end
  if type(a)~='table' then return a==b end
  for k,v in pairs(a) do if not equal(v,b[k]) then return false end end
  for k in pairs(b) do if a[k]==nil then return false end end
  return true
end
local function public_text(v,seen)
  if type(v)=='string' then return not v:find('全国',1,true) and not v:find('国家级',1,true) end
  if type(v)~='table' then return true end
  seen=seen or {}; if seen[v] then return false end; seen[v]=true
  for _,x in pairs(v) do if not public_text(x,seen) then return false end end
  seen[v]=nil; return true
end
local function regions(w,list)
  if not V.array(list) or #list==0 then return end
  local out={}
  for _,id in ipairs(list) do
    if type(id)~='string' or not w.regions[id] or out[id] then return end
    local real=false; for _,rid in ipairs(w.region_order or {}) do if id==rid then real=true end end
    if not real then return end
    out[id]=true
  end
  return out
end
function M.case(w,source,id)
  local s=w[source] or {}
  if s.case and (s.case.id or s.case.case_id)==id then return s.case end
  local mapped=(s.cases or {})[id]
  if type(mapped)=='table' and (mapped.id==nil or mapped.id==id)
    and (mapped.case_id==nil or mapped.case_id==id) then return mapped end
  for _,c in pairs(s.cases or {}) do if type(c)=='table' and (c.id or c.case_id)==id then return c end end
end
function M.verify(w,source,e,source_row)
  if w.paused or type(e)~='table' or not (families[source] or {})[e.family] or e.audience~='leadership'
    or type(e.summary)~='string' or e.summary:match('^%s*$') or e.summary:find('全国',1,true)
    or e.summary:find('国家级',1,true) or type(e.incident_id)~='string' or e.incident_id==''
    or type(e.kind)~='string' or e.kind=='' then return end
  local rs=regions(w,e.affected_regions); if not rs then return end
  local mod=require('world.'..source)
  local c=M.case(w,source,e.incident_id)
  if not c and not (mod.owns and mod.owns(w,e.incident_id)) then return end
  if c then
    if c.family and c.family~=e.family then return end
    local actual=c.affected_regions or c.regions
    if actual and not equal(rs,regions(w,actual)) then return end
  end
  if type(mod.public_evidence)~='function' then return end
  -- Each producer validates the incident, exact region set and source evidence.
  if source_row and not equal(M.prepare(source_row),e) then return end
  -- Producers validate their unmodified shift, including its original tick and region.
  -- The single-use token below is bound to the sanitized row that the feed will actually append.
  local ok,p=pcall(mod.public_evidence,w,V.copy(source_row or e))
  if not ok or type(p)~='table' or type(p.status)~='string' or type(p.stage)~='string'
    or p.stage=='' or type(p.evidence)~='table' or type(p.severity)~='string'
    or (p.assessment~='observed' and p.assessment~='expected') or not public_text(p) then return end
  local token={}
  tokens[token]={world=w,row=V.copy(e),proof=V.copy(p),tick=w.tick,source=source}
  return token
end
function M.consume(token,w,e)
  local t=tokens[token]; tokens[token]=nil
  if not t or t.world~=w or t.tick~=w.tick then return end
  local row=V.copy(e)
  for _,k in ipairs({'id','cursor','type','date','tick'}) do row[k]=nil end
  if not equal(t.row,row) then return end
  return t.proof
end
function M.prepare(row)
  local e=V.copy(row)
  e.audience='leadership'; e.title=titles[e.family]
  e.visibility='public'; e.scope={regions=V.copy(e.affected_regions)}
  e.region=nil; e.region_id=#(e.affected_regions or {})==1 and e.affected_regions[1] or nil
  for _,k in ipairs({'id','cursor','type','date','tick'}) do e[k]=nil end
  return e
end
return M
