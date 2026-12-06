# B / Jev 接口与本地策略

## 当前默认行为

网页通过 Node 的唯一 Lua 宿主运行，Python worker 负责候选选择及独立的纯规则政令解释。默认 `DECISION_MODE=local` 使用明确标识的本地策略，不需要模型文件或密钥，不发模型网络请求。政令解释使用 `rules-v1`，不依赖 DECISION_MODE，也不调用 Jev；详见 B_DECREE_PIPELINE.md。

主入口见 README.md。独立的 `examples.jev_finance` 继续保留为财政切片示例，它拥有独立测试世界，不会修改网页所在的对局。

## 显式启用现有 Jev 提供方

原工程的 OpenRouter Decisions API 适配仍保留，并扩展到通用主体候选。使用已配置的进程环境提供 OPENROUTER_API_KEY，再设置 DECISION_MODE=jev 并启动网页。不要将密钥写入仓库或前端。

该模式会请求外部服务并可能产生费用。缺少配置、超时、拒绝或非法候选会作为失败回传；不会悄悄切换本地策略并标成 Jev。

只有一个合法候选时直接确定执行，来源仍标为 local_rules。这是明确的本地选择，不是模型调用成功。

## 模型实际接收的内容

Python 从同一次 A generate_candidates 返回构造候选包，保留该主体可见的身份职责、偏好、生效政策、范围、软优先级权重、关键观测和候选效果。

工业优先与粮食优先会进入不同的模型输入，不再使用固定均衡目标覆盖政策。原生 version_guard 留在宿主执行侧；模型只返回一个已提供的 candidate_id。

选出候选不等于已执行。Node 核对局号、请求和批次后提交原候选及 guard；Lua 再决定提交、排队或拒绝。

## 本地模型后续接入点

本地 Jev 推理服务可实现同一 DecisionClient/选择提供方接口。Node→Python 的 JSONL 请求、A 的候选/guard 和 C 的状态入口不必因此更换。当前没有伪造一个已运行的本地 Jev 服务。

## 本地策略的项目复核

已开工项目遇新禁令，Lua 给出绑定项目和政令版本的 continue/stop 候选。local 模式根据提供的概率与因子作稳定抽样，同一复核重复请求不会重新抽签，并记录概率、结果和依据。显式 Jev 模式则由模型在这些候选中自主选择。

资源阻塞与新禁令是不同情形：短时缺料允许等待；持续阻塞才按候选和本地规则选择取消。取消不能返还已经支付的成本。

## 独立财政示例

安装 requirements-b-lua.txt 后，可继续运行 `python -m examples.live_finance` 验证独立 Lua 桥接；`python -m examples.jev_finance --live` 会发真实提供方请求。后者需要显式 --live，默认不调用模型。

跨进程协议、局号与回执语义见 docs/integration-protocol.md。
