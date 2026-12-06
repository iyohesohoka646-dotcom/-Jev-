# A / B / C 统合协议

## 单一世界与时钟

Node 创建唯一 Lua worker。Python 决策进程不加载另一份世界、不 reset、不推进 tick。`run_id` 取当前宿主的 `session_id`，由宿主在重开时统一更换。

所有 Lua 变更通过宿主的有序队列。模型等待在该队列之外运行；收到选择后，再进入队列核对局号、请求、主体、候选批次与原 guard，由 Lua 最终批准。暂停状态下的选择仍经过 Lua 队列，不提前付款。

## Node → Python JSONL

入口：`python -m services.decision_worker`。每行一个 JSON 对象，stdout 只输出协议，诊断写 stderr。

```json
{
  "type": "decide",
  "run_id": "host-session-id",
  "request_id": "unique-request-id",
  "timeout_ms": 3000,
  "trigger_type": "world_event",
  "mode": "local",
  "source": {
    "ok": true,
    "agent_id": "ministry_finance",
    "view": {},
    "candidates": [],
    "version_guard": {}
  }
}
```

`source` 必须是同次 `generate_candidates` 的实际返回。示例空对象仅展示外层结构，不能作为可执行候选。Python 的 contract.native.packet_from_lua_source() 将其转换为 DecisionPacket，保留主体上下文、生效政策、结构化候选效果与模拟时间。

宿主将原生 guard 保留在请求记录中。模型只选原候选 ID，不生成 Lua、转账金额、权限或新的可执行命令。

## Python → Node JSONL

```json
{
  "type": "decision",
  "run_id": "host-session-id",
  "request_id": "unique-request-id",
  "agent_id": "ministry_finance",
  "candidate_set_id": "lua-12",
  "status": "ok",
  "candidate_id": "candidate-issued-by-lua",
  "model": "local-policy",
  "decision_source": "local_rules",
  "reason": "根据当前政策与候选选择"
}
```

实际 model 名与原因由提供方返回。`candidate_set_id` 为 `lua-` 加原 `candidate_batch_id`。失败使用 error/timeout 状态，不携带可执行选择。这个消息只代表选择完成；是否执行、排队或拒绝，以 Lua 回执为准。

重开发送 `{"type":"cancel_run","run_id":"old-run"}`；Python 回 `type=run_cancelled`。宿主仍检查所有晚到消息的 run_id，不能以取消请求已经发出代替提交时的旧局校验。

## 并发与回执

- 每个主体最多一个进行中的决策，新唤醒合并为后续重新评估。
- 不同主体可以等待模型，Lua 写入仍保持单一顺序。
- 模型超时使用现实时间，游戏暂停不暂停模型超时。
- begin_decision/end_decision 成对，错误、超时、旧局与取消路径也清理状态。
- 混合 AI 暂停队列按 decision_receipts 中的 request ID 和结果索引关联，不能按全部 ai_results 的位置 zip。
- 信贷提议、停工等状态变化可能不产生转账。通用动作返回明确关联的应用回执，不能捏造资金账目来证明执行。

## 政令与政策适配

Lua 原生政令为世界事实：id/version/raw_text/scope/goals/hard_constraints/soft_priorities/effective_tick/expiry_tick。网页先取得 Python 规则解释，再预览或修改，最后按服务端草案版本确认。B 的可确认草案契约是解释产物，不应把原始草案 version=0 当作已经形成正整数解释版本。

contract.native.draft_from_lua() 映射保留主体/地区范围、约束列表、软优先级数值，以及原文/摘要各自含义。Jev 输入至少包含主体可见的结构化政策；不能用固定均衡目标覆盖玩家优先级。无需为了契约统一让网页所有手动操作绕行 Python。

### 政令解释 JSONL

同一 Python worker 另接受 `interpret_decree`：run_id、request_id、timeout_ms、draft_revision、native（含原生 decree）、dictionary（A 注册词典）。响应类型 `decree_interpretation`，带上述关联 ID、status、draft、interpretation、diagnostics 和 interpreter=rules-v1。解释不创建 Lua 世界，不确认政令，不调用 Jev。ready.capabilities 列出 decide、interpret_decree、cancel_run。

status=ok 仅表示形成解释预览；diagnostics 中可能仍含 error。diagnostic 包含 code、level、message、field，约束错误可含 rule_type/action_type。Node 保存结构化内容并再次调用纯 Lua validate_decree；网页以宿主 can_confirm 判断可否签发。

Node 将创建原生草案、保存编辑、最终确认放进唯一队列，Python 解释等待放在队列外。相同创建 command_id 共享解释结果；解释返回时复核 run_id、draft_id 和初始 draft_revision，已手工编辑则保留新版本。

服务端草案版本从 1 开始。保存以当前版本作前提，成功后递增。确认只提交 draft_id 与 draft_revision，加 session_id/command_id；不能携带 interpretation。暂停时冻结确认的解释副本并排入玩家队列，恢复后仍由 Lua 复核。HTTP 细节见 live-api.md 与 ../B_DECREE_PIPELINE.md。

## 事实事件和运行事件

Lua 事件表示已经发生的世界变化；B/宿主事件表示请求开始、选择完成、超时、排队等运行过程。两类事件保留来源与关联 ID，模型选择不能显示成已付款。

get_events(cursor,limit) 返回 events、next_cursor、has_more，cursor 是已消费事件数。宿主在命令、决策、恢复和日结之后收集新增事件，使用稳定 ID 去重。

跨契约模拟时间使用 tick × 86400000 毫秒，一 tick 为一游戏日；模型 timeout 与此无关。

## 月报分页

get_agent_ledger_page(agent_id,tick,cursor,limit) 返回 entries、next_cursor、has_more、total_entries。cursor 表示已扫描的账本位置；读取到 has_more=false。查询保留主体可见范围，只取已提交记录。月报不能因常规主体视野最多显示 200 条而静默截断。

## 前端状态入口

window.acceptGameState(state) 为唯一入站函数；轮询、SSE 和 game-state-input 都先更新根状态，再广播 game-state 给拟办/报告等内部视图。主体详情按局号和状态版本失效，不能只比较 tick：同一天也可能发生政令确认、模型提交、停工和放贷。

界面显示当前决策来源。本地策略是无模型时可用的联调与游戏策略，其结果不标成 Jev 推理。
