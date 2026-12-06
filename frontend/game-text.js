/* Presentation-only names. The identifiers sent to the kernel stay unchanged. */
(() => {
  const labels = {
    'rules-v1':'本局规则解释',manual:'玩家修订',unavailable:'解释暂未取得',local_rules:'本地策略',lua_rules:'规则校验',Jev:'Jev',Lua:'内核',
    application:'提出申请', request_arbitration:'申请裁决', approval:'裁决结果', proposal_expired:'提案过期', PENDING:'待受理', EXPIRED:'已过期',
    loan:'贷款发放',loan_repayment:'贷款还款',credit_proposed:'贷款申请',credit_rejected:'贷款申请被拒',loan_issued:'贷款发放',loan_repaid:'还款入账',
    case_closed_or_expired:'该案已办结或已过期',invalid_choice:'该选项现已不可用',leader_required:'需要领导人批示',
    paused_retry_after_resume:'恢复运行后可重试',project_reservation_unavailable:'本项目暂无法预留所需资源',request_id_conflict:'同一请求已用于其他事项',
    plan_created:'项目立项',plan_blocked:'项目受阻',plan_unblocked:'恢复推进',plan_review:'项目复核',plan_review_required:'项目待复核',plan_decision:'项目决定',
    decree_effective:'政令生效',decree_repealed:'政令撤销',decree_replaced:'政令替换',system:'制度规则',monthly_payroll:'每月薪酬结算',monthly_tax_collection:'月度税收结算',
    local_utility:'本地策略',market_trade:'市场交易',multi_ministry:'相关部委',target:'经办对象',
    central_political:'中央政治', administrative:'行政管理', supervision_stats:'监督统计', local_gov:'地方治理', economic_org:'经济组织', social_class:'社会阶层',
    central:'中央', ministry:'部委', local:'地方', entity:'机构', public:'公共',
    IDLE:'待命', DECIDING:'研判中', WAITING_APPROVAL:'等候审批', PENDING_EXECUTION:'等待执行', EXECUTING:'执行中',
    draft:'待签发', queued:'待恢复生效', active:'生效中', expired:'已期满', repealed:'已废止', RESOLVED:'已裁决', COMMITTED:'已入账', REJECTED:'未通过', DEVIATED:'执行有偏差', DUPLICATE_IDEMPOTENT:'已处理', LOCKED:'已预留', ACTIVE:'执行中', COMPLETED:'已完成',
    treasury_available:'可用财政', industrial_output:'工业日产出', employment_rate:'就业率', treasury_balance:'财政账面', treasury_locked:'已预留资金', gdp:'国内生产总值', GDP:'国内生产总值', agricultural_output:'农业日产出', tax_rate:'税率', price_index:'物价指数', food_shortage:'生活物资缺口', avg_satisfaction:'平均满意度',
    available_money:'可用资金', available_production_goods:'可用生产物资', available_survival_goods:'可用生活物资', production_goods:'生产物资', survival_goods:'生活物资', money:'资金', national_treasury:'国库', admin_commercial_pool:'行政商业区统筹账户',
    industrial:'工业区', agricultural:'农业区', admin_commercial:'行政商业区', industry:'工业', agriculture:'农业', player_leader:'最高领导人', fac_state_factory:'国有重工联合厂', fac_agri_farm:'国家粮食生产基地', fac_commercial_hub:'行政商业流通枢纽',
    plan_completed:'项目竣工', facility_downgrade:'设施减产', monthly_report:'月度结算', annual_budget:'年度预算', budget_reserved:'财政预留', local_report:'地方呈报', decree_activated:'政令生效', decree_expired:'政令期满',
    produce_invest:'生产与投资', resource_transfer:'资源调拨', budget_allocation:'财政分配', contract_org:'提案协商', admin_execution:'行政执行', info_report:'信息呈报',
    boost_industrial_output:'提高工业产出', ensure_food_supply:'保障生活物资供应', stabilize_finance:'稳定财政', raise_employment:'促进就业', max_tax_rate:'税率上限', max_fiscal_spend:'财政支出上限', min_food_budget:'基本供应预算下限', forbid_action:'禁止特定行动',
    industrial_priority:'工业优先', food_security_priority:'基本供应优先', fiscal_discipline:'财政纪律', social_stability:'社会稳定',
    decree:'政令下达', proposal:'提案', counter:'协商还价', arbitration:'裁决', funding:'资金划拨', trade:'交易', message:'公文往来',
    ledger_id:'账目', proposal_id:'提案', reservation_id:'预留单', approval_ledger_id:'核定账目', plan_id:'计划', decree_id:'政令',
    unknown_decree:'找不到政令', decree_not_confirmable:'政令当前无法确认', invalid_interpretation_payload:'政令解释格式无效', unsupported_hard_constraint:'约束类型未登记', empty_decree_text:'请输入政令原文', network_error:'无法连接游戏服务',
    ok:'办理成功', pending:'待处理', OPEN:'受理中', PENDING_CONFIRM:'待确认', APPROVED:'已批准', COUNTERED:'协商中', ESCALATED:'已递交上级', ESCALATED_CENTRAL:'待中央裁决'
  };
  const names = new Map();
  const patterns = [
      [/^proposal_event_(\d+)$/, (m) => `提案往来#${m[1]}`],
      [/^world_event_(\d+)$/, (m) => `世界动态#${m[1]}`],
      [/^event_(\d+)$/, (m) => `业务事件#${m[1]}`],
      [/^evt_(\d+)_(\d+)$/, (m) => `通用事件#${m[1]}-${m[2]}`],
      [/^led_(\d+)_(\d+)$/, (m) => `账目#${m[1]}-${m[2]}`],
      [/^plan_prop_(\d+)_(\d+)$/, (m) => `项目#${m[1]}-${m[2]}`],
      [/^prop_(\d+)_(\d+)$/, (m) => `提案#${m[1]}-${m[2]}`],
      [/^res_(\d+)_(\d+)$/, (m) => `财政预留#${m[1]}-${m[2]}`],
      [/^decree_(\d+)$/, (m) => `政令#${m[1]}`],
      [/^credit_(\d+)$/, (m) => `贷款申请#${m[1]}`],
      [/^chronicle:(month|year):(\d+)$/, (m) => `${m[1] === 'month' ? '月度统计档' : '年度统计档'}#${m[2]}`],
  ];
  function knownReference(s) {
    for (const [re, fmt] of patterns) {
      const match = s.match(re);
      if (match) return fmt(match);
    }
    return '';
  }

  function reference(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return '';
    const known = knownReference(s);
    if (known) return known;
    let hash = 0x811c9dc5;
    for (let i = 0; i < s.length; i += 1) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return '记录#' + (hash >>> 0);
  }
  function label(value, fallback = '其他事项') {
    const raw = String(value ?? '');
    return names.get(raw) || (Object.hasOwn(labels, raw) ? labels[raw] : '') || knownReference(raw) || fallback;
  }
  function narrative(value) {
    const raw = String(value ?? '');
    if (raw === 'Scoped committed transaction') return '已入账，部分明细不可见';
    const result = raw.replace(/violates_decree_(decree_\d+):v(\d+):(tax_rate_exceeds|fiscal_spend_exceeds|food_budget_below)_([\d.]+)/g,
      (_,id,version,reason,limit) => label(id) + '第' + version + '版，' + ({tax_rate_exceeds:'税率超过上限 ',fiscal_spend_exceeds:'支出超过上限 ',food_budget_below:'基本供应低于下限 '})[reason] + limit)
      .replace(/\bv(\d+)\b/g,'第$1版')
      .replace(/chronicle:(?:month|year):\d+|[A-Za-z][A-Za-z0-9_]*/g, word => label(word, word.includes('_') ? '相关事项' : word));
    return /[\u3400-\u9fff]/.test(result) || !/[a-z]/i.test(result) || result === 'Jev' ? result : '暂无中文说明';
  }
  window.GameText = {
    label, reference, narrative,
    register(snapshot) {
      names.clear();
      for (const entry of [...(snapshot.agents_status || []), ...(snapshot.regions || [])]) names.set(entry.id, entry.name);
    }
  };
})();
