-- agents/agent.lua
-- 统一智能体数据模型（29 个主体共用同一结构，纯配置驱动，红线 6）
-- 首批激活 9 个最小治理闭环核心主体，其余 20 个按完整架构注册并支持按事件按需唤醒

local Authority = require("governance.authority")

local M = {}

-- 统一 Agent 构造器
function M.new_agent(cfg)
  return {
    id = cfg.id,
    name = cfg.name,
    type = cfg.type or "institution",
    system_group = cfg.system_group,
    active = cfg.active == true,
    identity = { person_id = cfg.person_id },
    organization = cfg.org_id,
    offices = cfg.offices or {},
    responsibilities = cfg.responsibilities or {},
    objectives = cfg.objectives or {},
    authority = cfg.permissions or {},
    jurisdiction = cfg.jurisdiction_regions or {},
    personality = cfg.personality or { risk_aversion = 0.5, compliance = 0.8 },
    resources = cfg.account_id or cfg.id, -- 指向 world.accounts 中的权威账户
    relationships = {},
    observations = {},
    memory = {},
    inbox = {},
    active_plans = {},
    action_tree = cfg.action_tree or { archetype = "observer" },
    wakeup_conditions = cfg.wakeup_conditions or {},
    jev_context = { last_decision_tick = 0, batches = {} }
  }
end

-- 完整 29 个注册主体配置表（9 个首批激活 + 20 个按需注册）
local AGENT_CONFIGS = {
  -- 一、中央政治系统（4）
  {
    id = "central_politburo", name = "中央政治局", system_group = "central_political", active = false,
    clearance_level = "central", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" },
    permissions = { "admin_execution", "info_report", "contract_org" },
    action_tree = { archetype = "central_coordinator" },
    responsibilities = { "确定国家战略与政策优先级", "裁决重大争议" }
  },
  {
    id = "central_general_office", name = "中央办公厅", system_group = "central_political", active = true,
    clearance_level = "central", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" },
    permissions = { "admin_execution", "info_report" },
    action_tree = { archetype = "central_coordinator", role = "dispatch" },
    wakeup_conditions = { { metric = "new_decree", op = "==", value = true } },
    responsibilities = { "传达中央决议", "汇总执行异常与督办" }
  },
  {
    id = "central_org_dept", name = "中央组织部", system_group = "central_political", active = false,
    clearance_level = "central", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" },
    permissions = { "admin_execution", "info_report" },
    action_tree = { archetype = "observer" },
    responsibilities = { "干部考察与人事配置统筹" }
  },
  {
    id = "central_finance_comm", name = "中央财经委员会", system_group = "central_political", active = true,
    clearance_level = "central", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" },
    permissions = { "admin_execution", "info_report", "contract_org", "central_arbitration" },
    action_tree = { archetype = "central_coordinator", role = "macro_review" },
    wakeup_conditions = { { metric = "new_decree", op = "==", value = true }, { metric = "food_shortage", op = ">", value = 5 } },
    responsibilities = { "统筹重大经济方针", "协调经济目标与财政约束" }
  },

  -- 二、行政管理系统（12）
  {
    id = "state_council", name = "国务院", system_group = "administrative", active = false,
    clearance_level = "central", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" },
    permissions = { "admin_execution", "info_report", "contract_org" },
    action_tree = { archetype = "central_coordinator" }
  },
  {
    id = "ndrc", name = "国家发展和改革委员会", system_group = "administrative", active = false,
    clearance_level = "ministry", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" },
    permissions = { "admin_execution", "info_report", "contract_org" },
    action_tree = { archetype = "central_coordinator" }
  },
  {
    id = "ministry_finance", name = "财政部", system_group = "administrative", active = true,
    clearance_level = "ministry", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" },
    permissions = { "budget_allocation", "resource_transfer", "admin_execution", "info_report" },
    action_tree = { archetype = "budget_allocator", funding_account = "national_treasury", priority_goal_map = { boost_industrial_output = "ministry_industry", ensure_food_supply = "ministry_agriculture" } },
    wakeup_conditions = { { metric = "pending_budget_proposals", op = ">", value = 0 } },
    responsibilities = { "管理财政收支与预算", "审核跨部门拨款" },
    objectives = { "维护财政可持续", "按政令硬约束分配预算" }
  },
  {
    id = "pboc", name = "中国人民银行", system_group = "administrative", active = false,
    clearance_level = "ministry", jurisdiction_regions = { "admin_commercial" },
    permissions = { "resource_transfer", "info_report" },
    action_tree = { archetype = "observer" }
  },
  {
    id = "ministry_industry", name = "工业和信息化部", system_group = "administrative", active = true,
    clearance_level = "ministry", jurisdiction_regions = { "industrial" },
    permissions = { "produce_invest", "resource_transfer", "contract_org", "info_report" },
    action_tree = { archetype = "ministry_requester", target_sector = "industrial", default_request_amount = 60, target_facility = "fac_state_factory" },
    wakeup_conditions = { { metric = "new_decree", op = "==", value = true } },
    responsibilities = { "统筹工业发展与扩产项目" },
    objectives = { "提高工业产出" }
  },
  {
    id = "ministry_agriculture", name = "农业农村部", system_group = "administrative", active = true,
    clearance_level = "ministry", jurisdiction_regions = { "agricultural" },
    permissions = { "produce_invest", "resource_transfer", "contract_org", "info_report" },
    action_tree = { archetype = "ministry_requester", target_sector = "agricultural", default_request_amount = 50, target_facility = "fac_agri_farm" },
    wakeup_conditions = { { metric = "new_decree", op = "==", value = true }, { metric = "food_shortage", op = ">", value = 0 } },
    responsibilities = { "统筹农业生产与粮食保供" },
    objectives = { "保障基本粮食供应" }
  },
  { id = "ministry_commerce", name = "商务部", system_group = "administrative", active = false, clearance_level = "ministry", jurisdiction_regions = { "admin_commercial" }, permissions = { "info_report" } },
  { id = "ministry_hrss", name = "人力资源和社会保障部", system_group = "administrative", active = false, clearance_level = "ministry", jurisdiction_regions = { "industrial", "admin_commercial" }, permissions = { "info_report" } },
  { id = "ministry_civil_affairs", name = "民政部", system_group = "administrative", active = false, clearance_level = "ministry", jurisdiction_regions = { "agricultural", "admin_commercial" }, permissions = { "info_report" } },
  { id = "ministry_natural_resources", name = "自然资源部", system_group = "administrative", active = false, clearance_level = "ministry", jurisdiction_regions = { "industrial", "agricultural" }, permissions = { "info_report" } },
  { id = "ministry_ecology", name = "生态环境部", system_group = "administrative", active = false, clearance_level = "ministry", jurisdiction_regions = { "industrial", "agricultural" }, permissions = { "info_report" } },
  { id = "sasac", name = "国务院国资委", system_group = "administrative", active = false, clearance_level = "ministry", jurisdiction_regions = { "industrial" }, permissions = { "info_report", "admin_execution" } },

  -- 三、监督统计系统（3）
  { id = "ccdi_nsc", name = "中央纪委国家监委", system_group = "supervision_stats", active = false, clearance_level = "central", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" }, permissions = { "info_report", "admin_execution" } },
  { id = "national_audit", name = "审计署", system_group = "supervision_stats", active = false, clearance_level = "central", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" }, permissions = { "info_report" } },
  { id = "stats_bureau", name = "国家统计局", system_group = "supervision_stats", active = false, clearance_level = "central", jurisdiction_regions = { "industrial", "agricultural", "admin_commercial" }, permissions = { "info_report" } },

  -- 四、地方治理系统（3）
  {
    id = "local_industrial", name = "工业型地区治理智能体", system_group = "local_gov", active = true,
    clearance_level = "local", jurisdiction_regions = { "industrial" },
    permissions = { "produce_invest", "resource_transfer", "info_report" },
    action_tree = { archetype = "local_governor", home_region = "industrial" },
    wakeup_conditions = { { metric = "region_shortage", region = "industrial", op = ">", value = 2 } },
    responsibilities = { "统筹工业区生产、财政与就业" }
  },
  { id = "local_agricultural", name = "农业型地区治理智能体", system_group = "local_gov", active = false, clearance_level = "local", jurisdiction_regions = { "agricultural" }, permissions = { "produce_invest", "info_report" }, action_tree = { archetype = "local_governor", home_region = "agricultural" } },
  { id = "local_commercial", name = "商业型地区治理智能体", system_group = "local_gov", active = false, clearance_level = "local", jurisdiction_regions = { "admin_commercial" }, permissions = { "info_report" }, action_tree = { archetype = "local_governor", home_region = "admin_commercial" } },

  -- 五、经济组织系统（3）
  {
    id = "soe_enterprise", name = "国有企业", system_group = "economic_org", active = true,
    clearance_level = "entity", jurisdiction_regions = { "industrial" },
    permissions = { "produce_invest", "resource_transfer", "info_report" },
    action_tree = { archetype = "enterprise_operator", facility_id = "fac_state_factory" },
    wakeup_conditions = { { metric = "budget_received", op = ">", value = 0 } },
    responsibilities = { "经营国有工业产能", "执行获批公共工业项目" }
  },
  { id = "private_enterprise", name = "民营企业", system_group = "economic_org", active = false, clearance_level = "entity", jurisdiction_regions = { "admin_commercial" }, permissions = { "produce_invest", "resource_transfer" }, action_tree = { archetype = "enterprise_operator" } },
  { id = "commercial_bank", name = "商业银行", system_group = "economic_org", active = false, clearance_level = "entity", jurisdiction_regions = { "admin_commercial" }, permissions = { "resource_transfer", "contract_org" } },

  -- 六、社会阶层系统（4）
  {
    id = "class_workers", name = "工人阶层", system_group = "social_class", active = true,
    clearance_level = "public", jurisdiction_regions = { "industrial" },
    permissions = { "produce_invest", "info_report" },
    action_tree = { archetype = "social_class_responder", home_region = "industrial" },
    wakeup_conditions = { { metric = "satisfaction_below", op = "<", value = 55 } },
    responsibilities = { "提供工业劳动供给并反馈生活保障诉求" }
  },
  {
    id = "class_farmers", name = "农民阶层", system_group = "social_class", active = true,
    clearance_level = "public", jurisdiction_regions = { "agricultural" },
    permissions = { "produce_invest", "info_report" },
    action_tree = { archetype = "social_class_responder", home_region = "agricultural" },
    wakeup_conditions = { { metric = "satisfaction_below", op = "<", value = 55 } },
    responsibilities = { "提供农业劳动供给并反馈种粮收益诉求" }
  },
  { id = "class_capitalists", name = "资本持有者", system_group = "social_class", active = false, clearance_level = "public", jurisdiction_regions = { "admin_commercial" }, permissions = { "resource_transfer" } },
  { id = "class_techs", name = "技术人员", system_group = "social_class", active = false, clearance_level = "public", jurisdiction_regions = { "industrial" }, permissions = { "produce_invest" } }
}

-- 将 29 个主体及其 Person / Office / Organization / AuthorityEdge 注册到世界状态中
function M.register_all(world)
  for idx, cfg in ipairs(AGENT_CONFIGS) do
    -- Every registered role may report its own lawful observations on demand.
    cfg.permissions = cfg.permissions or {}
    local extras = {'plan_review'}
    if cfg.id=='private_enterprise' then extras[#extras+1]='loan'; extras[#extras+1]='loan_repayment' end
    if cfg.id=='commercial_bank' then extras[#extras+1]='loan' end
    for _,extra in ipairs(extras) do
      local found=false; for _,permission in ipairs(cfg.permissions) do if permission==extra then found=true end end
      if not found then cfg.permissions[#cfg.permissions+1]=extra end
    end
    local has_report = false
    for _, permission in ipairs(cfg.permissions or {}) do
      if permission == "info_report" then has_report = true end
    end
    if not has_report then cfg.permissions[#cfg.permissions + 1] = "info_report" end
    local duty = require("agents.actions").duties[cfg.id]
    cfg.responsibilities = cfg.responsibilities or { duty[1] }
    cfg.objectives = cfg.objectives or { duty[1] }
    local person_id = "person_" .. cfg.id
    local org_id = "org_" .. cfg.id
    local office_id = "office_" .. cfg.id

    Authority.register_person(world.authority, {
      id = person_id,
      name = cfg.name .. "负责人",
      capability = 0.85,
      memory_id = "mem_" .. cfg.id
    })

    Authority.register_organization(world.authority, {
      id = org_id,
      name = cfg.name,
      system_group = cfg.system_group,
      jurisdiction_regions = cfg.jurisdiction_regions or {},
      clearance_level = cfg.clearance_level or "public"
    })

    Authority.register_office(world.authority, {
      id = office_id,
      title = cfg.name .. "主官",
      org_id = org_id,
      responsibilities = cfg.responsibilities or {},
      permissions = cfg.permissions or {}
    })

    cfg.person_id = person_id
    cfg.org_id = org_id
    cfg.offices = { office_id }

    local ag = M.new_agent(cfg)
    world.agents[ag.id] = ag
    world.agent_order[idx] = ag.id

    if not world.accounts[ag.id] then
      world.accounts[ag.id] = { money = 0, survival_goods = 0, production_goods = 0 }
      world.account_order[#world.account_order + 1] = ag.id
    end
  end

  -- 注册核心权限有向边（配置驱动）
  local edges = {
    { id = "edge_01", from_id = "central_general_office", to_id = "ministry_finance", relation_type = "political_leadership", scope = { "admin_execution", "info_report" } },
    { id = "edge_02", from_id = "central_general_office", to_id = "ministry_industry", relation_type = "political_leadership", scope = { "admin_execution", "info_report" } },
    { id = "edge_03", from_id = "central_general_office", to_id = "ministry_agriculture", relation_type = "political_leadership", scope = { "admin_execution", "info_report" } },
    { id = "edge_04", from_id = "central_finance_comm", to_id = "ministry_finance", relation_type = "approval", scope = { "admin_execution", "budget_allocation", "info_report", "central_arbitration" } },
    { id = "edge_05", from_id = "ministry_finance", to_id = "ministry_industry", relation_type = "funding", scope = { "budget_allocation", "resource_transfer" } },
    { id = "edge_06", from_id = "ministry_finance", to_id = "ministry_agriculture", relation_type = "funding", scope = { "budget_allocation", "resource_transfer" } },
    { id = "edge_07", from_id = "ministry_finance", to_id = "local_industrial", relation_type = "funding", scope = { "budget_allocation", "resource_transfer" } },
    { id = "edge_08", from_id = "ministry_industry", to_id = "soe_enterprise", relation_type = "administrative", scope = { "produce_invest", "resource_transfer", "contract_org" } },
    { id = "edge_09", from_id = "ministry_industry", to_id = "ministry_finance", relation_type = "reporting", scope = { "contract_org", "info_report" } },
    { id = "edge_10", from_id = "ministry_agriculture", to_id = "ministry_finance", relation_type = "reporting", scope = { "contract_org", "info_report" } },
    { id = "edge_11", from_id = "ministry_agriculture", to_id = "class_farmers", relation_type = "funding", scope = { "produce_invest", "resource_transfer" } },
    { id = "edge_12", from_id = "local_industrial", to_id = "soe_enterprise", relation_type = "administrative", scope = { "produce_invest", "resource_transfer" } },
    { id = "edge_local_ind_report", from_id = "local_industrial", to_id = "ministry_finance", relation_type = "reporting", scope = { "info_report" } },
    { id = "edge_local_agri_report", from_id = "local_agricultural", to_id = "ministry_finance", relation_type = "reporting", scope = { "info_report" } },
    { id = "edge_local_com_report", from_id = "local_commercial", to_id = "ministry_finance", relation_type = "reporting", scope = { "info_report" } }
  }
  edges[#edges + 1] = { id = "capital_subscription", from_id = "class_capitalists",
    to_id = "private_enterprise", relation_type = "contract", scope = { "resource_transfer" } }
  edges[#edges+1]={id='credit_borrower_bank',from_id='private_enterprise',to_id='commercial_bank',relation_type='contract',scope={'loan','loan_repayment'}}
  edges[#edges+1]={id='credit_bank_borrower',from_id='commercial_bank',to_id='private_enterprise',relation_type='contract',scope={'loan'}}
  for _, e in ipairs(edges) do
    Authority.add_edge(world.authority, e)
  end
end

return M
