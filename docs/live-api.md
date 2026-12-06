# 本地游戏接口

玩家入口为 `/studio/`。网页与 HTTP 服务同源，默认端口 4173。Lua 加载内核时创建本局世界；Node 接用此世界、保存唯一时钟，Python 返回主体的候选选择或政令草案的解释。首次读取状态或建立状态流后开始计时。1× 每五秒推进一个游戏日，5× 每秒推进一日。连接、重连或刷新页面都复用当前局，确认重新开局才会在运行中的服务内替换世界。

## 路由

| 调用 | 用途 |
| --- | --- |
| `GET /api/state` | 整局状态，含 `host_id`、`session_id`、`state_sequence`、`snapshot`、`speed`、`events`、`decrees`、`regional_offices` 和 `decision_runtime`。政令字典见 `registered_dictionary`。地区到地方治理主体的映射由 A 的辖区视野生成。 |
| `GET /api/stream` | 每条 SSE `state` 消息都是完整状态。首次连接从宿主队列取得已提交帧；15 秒心跳重发最近一次完整帧。也可以轮询 `/api/state`。 |
| `GET /api/governance` | 当前局号、游戏日、A 登记的人物、职务、机构、带方向和有效状态的制度关系及关系类型。近期实际往来另取自 `snapshot.message_links`。 |
| `GET /api/agents/:id` | 主体有权读取的世界状态、已入账变动、执行回执和近期 `decision_history`，附 `session_id` 和 `revision`。信贷参与者还可读取其可见信用头寸。 |
| `POST /api/agents/:id/wake` | 请求激活或重新评估已注册的主体，返回整局状态。 |
| `GET /api/reports` | 当前局号、`revision`、`days`、`months` 和 `historical_samples`。依次提供服务端国库日样本、月结事件及三区月末读数、Lua 内核形成的月度和年度观测。 |
| `GET /api/reports/observations/:period/:index` | `period` 为 `month` 或 `year`，期数从 1 起。按 `source_id` 回查 A 的原始统计，返回 `session_id` 和 `observations`。进行中的期间可有部分样本，尚无观测返回 404。 |
| `GET /api/reports/:monthIndex/evidence` | 月结时归档的财政部当日可见账目，含局号、游戏日、主体、`available` 与 `entries`。完整归档带 `complete: true`。 |
| `POST /api/pause` | `paused` 为布尔值，返回整局状态。 |
| `POST /api/speed` | `speed` 为 1 至 5 的整数。保留当日进度，暂停期间可预选恢复后的速度。 |
| `POST /api/reset` | 对应玩家确认「重新开局」。取消旧局任务，替换 Lua 世界，重置速度为 1×，返回新局号与状态。 |
| `POST /api/decrees` | `text` 为政令原文。登记后请求 B 规则解释，返回 `decree`、`draft`、`interpretation`、`diagnostics`、`interpreter`、`can_confirm`、`registered_dictionary` 与局号等预览字段。 |
| `GET /api/decrees/:id/draft` | 读取本局服务端草案的当前版本与完整预览。 |
| `POST /api/decrees/:id/draft` | 提交当前 `draft_revision` 和修改后的 `interpretation`。核对警告时发送 `acknowledge_warnings: true`，明确采用当前范围可发送 `scope_confirmed: true`。成功保存后版本加一。 |
| `POST /api/decrees/:id/confirm` | 用 `draft_id` 和 `draft_revision` 确认已保存版本，返回 Lua 的确认或排队回执。直接附带 `interpretation` 会返回 400。 |

所有 POST 使用 `Content-Type: application/json`。新客户端应发送当前 `session_id` 和唯一 `command_id`。重试时沿用原编号和请求内容，同局保留的成功回执可直接重放；同编号不同内容或过期局号返回 409。重开后重发旧局的重开命令也会返回 409。政令创建、修改、确认强制要求这两个字段。其他既有操作兼容省略字段的调用。

## 政令解释

保存草案时，`interpretation` 接受 `scope`、`goals`、`hard_constraints`、`soft_priorities`、`duration_ticks` 和 `replaces_decree_id`，按内核字典校验。`scope.agents` 与 `scope.regions` 取并集，两者都为空表示全国。以下是编辑草案时的字段示例；请求另带本局的 `session_id` 与唯一 `command_id`。

```json
{
  "draft_revision": 1,
  "interpretation": {
    "scope": {"agents": ["commercial_bank"], "regions": []},
    "goals": ["stabilize_finance"],
    "hard_constraints": [{"type": "forbid_action", "action_type": "loan"}],
    "soft_priorities": {"fiscal_discipline": 0.8},
    "duration_ticks": 90
  }
}
```

`loan`（新增贷款）与 `loan_repayment`（偿还旧债）独立受约束。`produce_invest` 新禁令对已开工项目触发主体复核。B 的 `rules-v1` 使用已登记词典和限定中文表达生成草案，玩家核对解释、修正错误或确认警告后保存。`scope_confirmed` 只处理范围提示，其他错误仍需修正，所有条款仍经过 Lua 校验。未来生效日、任职和中央裁决等能力还需通过独立内核接口操作。[政令解释说明](../B_DECREE_PIPELINE.md)

草案修订号 `draft_revision` 从 1 开始，Lua 政令 `version` 在首次确认前为 0。过期的保存或确认请求返回 409，客户端应先重读预览。解释在宿主写入队列外等待；晚到解释不会覆盖新版本，也不会进入重开后的对局。

草案创建、玩家确认、Lua 激活与部门实际执行属于不同阶段。暂停期间确认的政令进入玩家队列，恢复时先处理玩家命令，再复核 AI 队列。政令状态包括 `draft`、`queued`、`active`、`expired`、`repealed`。

## 决策与状态版本

`decision_runtime` 提供 `mode`、`worker_status`、`last_error`、`in_flight`、`pending`、`queued`、`per_agent_tick_limit` 和 `recent_decisions`。默认 `mode=local`。Python 决策服务就绪后才会处理主体候选。每条记录的 `decision_source` 和 `model` 标明实际来源；单一合法候选可由本地直接选定，无合法候选记录为 `lua_rules`／`blocked`。

每主体同时最多一个在途请求，每游戏日最多启动四次，超出频次的唤醒会合并。模型等待按现实时间计算，位于 Lua 写入队列之外。近期记录包括请求、局号、主体、触发原因、游戏日、候选、决策依据及应用状态。判定是否完成交易要看 Lua 的实际回执，如 `queued`、`committed` 或 `rejected`。

浏览器通过 `window.acceptGameState(state)` 或 `game-state-input` 接收外部整局状态，HTTP 与 SSE 回包走同一条校验路径，通过后再发出内部 `game-state` 通知。同一 `host_id` 下，`state_sequence` 随状态变化递增，玩家重开后继续计数；服务重启会生成新的 `host_id`。界面按同一宿主的序号排除迟到的状态。同局发生多次写入时使用 `snapshot.revision` 区分同日变化。主体视野和当期报告的缓存应核对局号、日数与修订号。

## 事件与报告

事实事件通过 `get_events` 的游标采集，涵盖即时政令、决策、项目、信用和日历变化。服务端为慢 SSE 客户端保留最新待发送状态。可追溯的来源编号用于核对同一记录或同一观测期间。

`days` 最多保留 3601 个日期，`months` 最多保留 120 份月报。`historical_samples.months` 和 `.years` 记录开局后十个游戏年内的按日结算观测，包括国库流入、流出合计和余额、可用余额、就业率、物价指数的日均值。用 `sample_count`、`from_tick`、`to_tick` 和 `complete` 区分已结期与当期累计。

月结取证使用 `get_agent_ledger_page`，分页取全采样时刻财政部可见的当日已入账记录，不含采样之后发生的同日交易。成功取证返回 `available: true, complete: true`，`entries: []` 表示该时刻没有可见记录。取证失败返回 `available: false, entries: null`。前端可重试临时 HTTP 错误。所有报告和归档均在本局服务进程内保存。

主体、地区和宏观字段见[内核说明](../lua_kernel/README.md)。项目可能处于 `ACTIVE`、`BLOCKED`、`REVIEW_REQUIRED`、`SUSPENDED`、`COMPLETED` 或 `CANCELLED`；执行回执记录实际缺料、剩余锁款和复核情况。跨层调用见[统合协议](integration-protocol.md)。
