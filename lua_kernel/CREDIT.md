# 首版信贷

这条链路可独立验收，不会在每局自动放贷。借款方是民营企业 `private_enterprise`，贷款方是商业银行 `commercial_bank`。为便于复核，原型提供固定本金 5 或 10、零利息的两档合同。开局时行政商业资金池 `admin_commercial_pool` 出资 10，并在持有人与银行两端登记实缴资本。国库初始 100，农户不为银行出资。和其他开局资产一样，资本注入属于初态。

| Lua 入口 | 执行结果 |
| --- | --- |
| `credit_candidates(actor_id)` | 借款方查看 `credit_5` 与 `credit_10` 两个候选 |
| `propose_credit(request_id, borrower, candidate_id)` | 建立待银行确认的要约，本步没有资金转移 |
| `confirm_credit(request_id, bank, proposal_id)` | 银行按可用现金放款，登记双方现金、贷款资产和债务 |
| `repay_credit(request_id, borrower, proposal_id, amount)` | 按分校验还款额及可用金额，同步冲减债权和债务 |
| `credit_positions(actor_id)` | 协议相关方查询已确认的头寸和余款 |

暂停时两家机构的信贷进入 AI 队列，恢复后在玩家命令之后重新校验。相同已执行请求返回原回执；复用同一请求号修改合同或金额会被拒绝。单笔融资未结清时不可继续开新合同。本版未建模存款创造、违约处置或央行利率传导。

## 通用主体决策接口

信贷也接入 `generate_candidates(agent_id)` / `apply_decision(...)`。民营企业可申请贷款或偿还已借本金；银行可确认或拒绝待处理申请。原有显式信贷接口保持兼容。

- 放贷相关行为正式注册为 `loan`；偿还本金注册为 `loan_repayment`。两者具有独立职务权限、主体间合同权限边、政令词典项和执行前复核。
- 通用候选使用 `params.credit_operation`（`propose`、`confirm`、`repay`、`decline`）、`reference`。`params.principal` / `credit_amount` 提供实际申请、放款或本次还款金额；`params.amount` 仅用于原本需要还款额的 `repay` 调用。
- 新的 `forbid_action: loan` 会阻止新申请或未执行的确认，但不阻止偿还既有贷款。只有明确针对 `loan_repayment` 的独立约束才限制还款。
- 放款和还款均在 Lua 内核中重验权限、当前条款、合同状态和真实可用现金。银行资金有限，贷款不增发货币；两端本金债权债务同步变动。
- 信贷事件进入统一 `get_events` 流并唤醒接收主体。主体视图的 `visible_state.credit_positions` 仅提供本协议参与方的头寸。
- 通用执行回显受信任的请求/主体/候选 ID；真实账本的请求号保留 `credit:confirm:...` 或 `credit:repay:...` 命名空间，不伪装成外部请求号。
