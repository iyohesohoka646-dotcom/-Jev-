# 国家治理模拟器的 Lua 内核

一个 `step_tick()` 推进一个游戏日。每月 30 天，每年 360 天。世界状态、政令、权限、账户、工程与有效回执由 Lua 保存。可通过 Python 与 lupa 无界面运行。游戏默认离线，无需开放模型接口。

## 从哪里接入

| 文件 | 职责 |
| --- | --- |
| `main.lua` | JSON 接口、局内初始化与自测 |
| `world/world.lua`、`world/economy.lua`、`world/economic_rules.lua` | 三区、设施、人口权重、每日生产消费、买卖服务、月度工资与税费，以及居民经营净收支对生活水平和满意度的反馈 |
| `world/projects.lua` | 分期工程、材料阻塞、既有承诺复核、停工、恢复与剩余预算释放 |
| `world/events.lua` | 稳定事件 ID、增量游标、定向唤醒 |
| `world/credit.lua`、`world/loans.lua` | 有限信贷的申请、双边确认、还款与债权债务。见 [信贷接口](CREDIT.md) |
| `governance/` | 政令登记、作用域、授权与期限、权限图、职务调任 |
| `agents/` | 29 个主体的配置、可见证据、离散候选和提交依据。9 个主体构成首批闭环，其余可以按需生成候选。部分职能只提供职责范围内的报告 |
| `ledger/` | 两阶段预留、原子结算、提案、一次还价、升级裁决与重复提交保护 |
| `world/reports.lua`、`world/chronicle.lua` | 主体视野、玩家报告、账本查询和首个十年按月与按年累积的实际观测 |

## 一次预算怎样落地

1. `submit_decree(raw_text)` 保存原文与可识别词典。`confirm_decree(id, interpretation)` 校验经确认的条款。`amend_decree`、`repeal_decree` 和 `get_decree_registry` 处理修订、废止与版本查询。
2. `generate_candidates(agent_id)` 返回该主体的视野、候选和 `version_guard`。B 交回候选 ID；`apply_decision(request_id, agent_id, candidate_id, version_guard)` 重验权限、条件和资源。同一已提交请求重试返回原回执，跨主体或改选复用请求号会被拒绝。
3. 工业申请 60、农业申请 50、国库可用 100 时，财政可以批准 60/40 或 50/50。正额批准先锁款，项目随后分期付款。`counter_proposal` 最多容许一次还价，再有分歧交给 `arbitrate_proposal` 复核裁决权。
4. `set_paused(true)` 冻结时间、资源与项目。恢复时先处理玩家命令，再复核组织和企业的排队行动。原条件改变的选择可以失败。
5. `get_agent_view` 返回主体有权读取的信息。`get_snapshot` 用于调试，`get_player_report` 用于查看有来源的玩家指标。`get_trace` 可按 `ledger_id`、`plan_id`、`proposal_id`、`decree_id`、`event_id` 或 `source_id` 取相关记录。日历事件可以没有父事件；同一时期发生并不能证明因果关系。

财政候选同时考虑可用余额、适用支出上限和粮食预算底线。原有 `cand_approve_full`、`cand_alloc_60_40`、`cand_alloc_50_50` 保留；必要时增加 `cand_alloc_constrained`。所有分配都不可行时提供报告/延期候选。部门已有同设施待批申请或未完成项目时，提供进展报告和项目管理候选，不自动重复申请。

## 工程阻塞与新禁令

工程状态包括 `ACTIVE`、`BLOCKED`、`REVIEW_REQUIRED`、`SUSPENDED`、`COMPLETED`、`CANCELLED`。材料不足的项目进入 `BLOCKED`，保留 `blocked_reason`、`blocked_kind`、`blocked_since`，不会虚增产能。资源恢复后可以继续分期执行；取消仅释放预留单未支付的余额，已经支付的金额和已建成产能保留。

新投资必须遵守当前硬约束。已经实际支付过分期建设款的既有工程，遇到新 `produce_invest` 禁令时冻结为 `REVIEW_REQUIRED`，由负责主体自主选择继续或停工。Lua 不抽签，也不替智能体决定：

- `generate_candidates(owner)` 提供一组 `action_type="plan_review"` 候选，`params.decision` 为 `continue` 或 `stop`。
- `params` 包含 `plan_id`、`review_id`、`decree_versions`、`plan_status`；`decision_hints` 提供 `stop_probability` 与 `influence_factors`（合规倾向、完成比例、已投入和剩余预算）。决策器可以使用这些结构化因素做选择。
- `continue` 仅登记该计划对所列政令版本的既有承诺豁免，不能用于新工程，不能免除材料、现金或权限检查；新版本或另一条新禁令将再次触发复核。
- `stop` 进入 `SUSPENDED` 并保留剩余锁款。`wait` 保持状态；`resume` 在禁令和下一期资源条件允许时恢复；`cancel` 取消并释放剩余锁款。
- `BLOCKED` 的管理候选包含 `blocked_kind`、`blocked_reason`、`blocked_since_tick` 和 `blocked_ticks`，供决策器区分短期等待与持续阻塞。Lua 不因第一天缺料自动取消。
- 多个工程同时存在时，先提供一个需要复核工程的完整继续/停工组合，避免其他工程的管理动作混入该次选择。

成功的通用 `apply_decision` 回执包含 `ok`、`applied`、`request_id`、`agent_id`、`candidate_id`，并按动作附加真实 `ledger_entry` / `ledger_id` / `proposal_id`。没有账本资金变更的提议也有权威提交回执；不会为匹配请求而改写账本内部请求号。

## 主体激活、增量事件与完整分页

| 接口 | 契约 |
| --- | --- |
| `wake_agent(agent_id)` | 激活已注册主体并登记待唤醒信号。政令、提案和信贷通知也会激活目标主体；日结返回 `woken_agents`。 |
| `get_events(cursor=0, limit=200)` | 返回 `{ok, events, next_cursor, has_more}`。游标是已消费事件数；每条事件有稳定 `id` / `event_cursor` 及 `receivers`。包含政令、提案、工程、信贷和月结事件。 |
| `get_agent_ledger_page(agent_id, tick, cursor=0, limit=100)` | 返回 `{ok, entries, next_cursor, has_more, total_entries}`。游标是已扫描账本位置；逐页保持主体权限过滤，可完整读取某日超过 200 笔的记录。 |
| `get_snapshot()` 的 `revision` | 同一游戏日的实际命令变化也递增版本。前端缓存应使用局次、主体、`tick` 和 `revision`，不应只按日期缓存。 |

重置新局后两个游标均从 0 开始。恢复暂停时先处理玩家命令，再重新校验 AI 队列。玩家回执保留 `command_id`、`decree_id` / `request_id`，包括失败项；AI 回执保留请求、主体、候选关联和 `ai_result_index`。

## 人物与职务

`get_governance_network()` 返回人物、职务、机构及带类型的有向关系。`check_authorization(actor_id, action_type, target_id)` 查询具体行动权限。`assign_office(request_id, person_id, office_id)` 是玩家任命入口。调任保留人物记忆与两家机构的资源，并更新旧职、新职及其主体视图。复杂机构重组留待后续。

## 在团队仓库中运行

在仓库根目录运行 `npm start`，默认由 Node 服务启动 Lua 内核。命令行环境需要 Lua 5.3/5.4 或 texlua。服务启动参数、浏览器入口见[项目首页](../README.md)。Lua 内核只使用标准库。

八类重大事件按实际地区结算。罢工只影响工业生产，两条干线铁路独立建设。各事件的地区、资源和接口见 [事件目录](EVENTS.md)，开局资产和可调条件见 [资源清单](RESOURCES.md)。
