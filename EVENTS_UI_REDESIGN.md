# 事件界面重新设计

## 改动概述

重做值班室 CRT 的「事件」频道：统一为项目既有的深绿 CRT 配色与按钮规范，梳理信息层级，复用项目自带的事件简报 / 反应组件（`DistrictFocus.bulletin`、`MinistryInbox`、`IncidentMarkers`），并保持地图与事件视图的双向联动。

## 信息结构

页面自上而下：

1. **页头**：标题（`地区重大事件` / `机构呈报 · N 件待办`）、分段模式切换 `事件`（默认）| `部委来件`、`返回疆域图`
2. **通知条**（仅在有提示时出现，红色虚线）
3. **当前事件详情面板**（仅 `事件` 模式）：标题、摘要、`第 N 日 · 区域 · 状态` 元信息，随后是：
   - **事件决策按钮**（主操作）：来自 `nationalBriefing.action_items` 的选项，琥珀底墨字
   - **接通机构**：跳转地区治理智能体（`.district-call`）
   - **据此拟令**：打开政令拟办台，并以该事件作为政令依据（basis），返回后回到事件频道
   - **地图定位**：切换到地图并聚焦该事件的标记
4. **机构呈报区**（仅 `部委来件` 模式）：`MinistryInbox` 组件——工具栏（显示已处理 / 机构筛选）、来件列表、详情、确认办理、服务回执
5. **事件目录**：`事件目录 · N 条` + `展开/收起`，列表项含路线徽章（工/农/商/农—商…）、日期标题，选中项琥珀高亮

## 视觉规范

- 配色沿用 CRT 变量：`--crt-phosphor` / `--crt-dim` / `--crt-amber` / `--crt-alert`，主按钮为琥珀底（`--px-amber`）+ 墨色文字（`--px-ink`），不再使用纯白按钮
- 按钮：主操作（事件决策）36px / 0.9rem / 700；次级操作（模式切换、接通、据此拟令、地图定位、收起）30–34px / 0.86–0.88rem；全部带绿色描边或半透明底，与法令面板 `.dd-btn` 的尺寸规范对齐
- 焦点面板左侧 3px 琥珀竖线标识当前事件；目录项选中用琥珀边框 + 内阴影；区块之间用绿色虚线分隔
- 放大（`.duty-room.is-zoomed`）时：主操作 16px / 42px 高，次级按钮与列表行 15px / 38–42px，标题 16.8px——与频道标签换算后的物理字号（约 16px）对齐（旧版 0.72rem / 24px 的压缩规则已移除，那正是按钮字过小的原因之一）
- 移动端（`#mobile-monitor`）：按钮 42–46px、字号 0.95–1rem；≤520px 时 38–42px、字号 0.88–0.95rem
- 部委来件组件此前完全没有样式（`mi-*` 类无对应 CSS，白底默认控件），本次在 `events-channel.css` 中补齐了工具栏、列表、详情、确认框、回执、文本域、错误提示等全套主题样式

## 地图联动

- 标记渲染仍由 `IncidentMarkers.renderStudioMarkers` 负责，使用项目原生的标记语言：区域事件 = 区域虚线描边 + 半透明填充 + 圆形路线徽章；铁路事件 = 虚线线路 + 端点刻线 + 方向刻度
- 点击地图标记 → `selectedEventId` 更新、放大、切到事件频道、渲染详情并聚焦
- 事件详情中的「地图定位」→ 切回地图、选中并对焦对应标记

## 反应流程（复用既有组件）

- **决策**：事件有可选项时，`.district-choices` 按钮直接调用 `window.GameUI.decideEvent(caseId, choice_id, session)`，回执由简报组件自动刷新
- **接通机构**：`.district-call` 链接到 `/institutions/?from=studio&actor=…&call=1`
- **据此拟令**：`.district-draft-decree` 的原链接 `/studio/?desk=event&channel=events&event=…` 作为兜底深链。事件页内点击被委托监听拦截，不整页跳转：`openEventDesk` 先 `GameDecrees.compose()`，再 `GameDecrees.setBasis(session, {type:'event', event_id}, false, 事件标题)`，随后打开政令拟办台，拟办台顶部显示「依据事件 · …」提示条。直接访问深链时由 `openEventDeskFromEntry` 在编辑器就绪后自动执行同一流程；`#decree-back` 返回时恢复事件频道与焦点，并从 URL 移除 `desk` 参数
- 原先手写的 `handleEventResponse` 已删除：它把选项对象传给了 `GameUI.open(kind, id, fromBack)` 的第三个布尔参数，且与项目既有反应入口重复

## 文件修改

- `frontend/studio/studio.js`
  - 事件页模式收敛为 `事件` / `部委来件` 两档，默认 `事件`
  - `ensureEventsPageChrome()`：新增焦点面板包裹、目录标题行、地图定位按钮；移除手写反应按钮
  - `renderEventsChannel()`：标题随模式变化、区块显隐、目录标题与收起状态
  - 删除 `handleEventResponse()`
- `frontend/studio/events-channel.css`
  - 重写为事件页唯一样式来源（页头、分段控件、焦点面板、简报排版、目录、空态）
  - 新增部委来件 `mi-*` 组件全套样式
  - 放大 / 移动端 / 窄屏三档尺寸覆盖
- `frontend/atlas/district-focus.css`
  - 删除重复的 `#events-page` 规则块（原先加载顺序更靠后、会覆盖事件页样式，导致模式按钮字号被压小）；保留共享的 `.district-bulletin` / 焦点条 / 地图标记样式
- `frontend/decree.js`
  - `setBasis(sid, ref, pending, label)` 增加来源标签参数并触发重绘；`compose()` 清理残留依据；起草界面渲染「依据事件 · …」提示条
- `frontend/studio/decree-compact.css`
  - 新增 `.dd-basis` 拟办依据提示条样式（纸面配色 + 左侧琥珀竖条）

## 验证记录

- 地图标记点击 → 事件频道选中对应事件 ✓
- 地图定位 → 返回地图并聚焦标记 ✓
- 模式切换：`事件` ↔ `部委来件`，焦点面板 / 目录 / 来件区显隐正确 ✓
- 目录项点击切换选中事件，详情同步更新 ✓
- 据此拟令 → 政令拟办台（事件 basis + 依据提示条）→ 返回恢复事件频道与焦点 ✓
- `?desk=event&event=…` 深链 → 编辑器就绪后自动打开拟办台 ✓
- 事件页内点击据此拟令 → 原地打开拟办台、URL 不跳转 ✓
- 返回后 URL 移除 `desk` 参数，频道回到事件并保留选中 ✓
- 放大态按钮字号 15–16px、列表行 42px，与频道标签观感一致 ✓
- `node --test tests/node_frontend.mjs tests/node_decree_frontend.mjs`：20/20 通过
- `node --test tests/node_regional_events.mjs`：1/1 通过

## 事件解决与硬干预

- 事件详情沿用 `action_items` 的办理按钮；新增罢工“行政拨款”选项，展示本案尚欠金额，执行时从国库实际转账给工业区工人，扣减可用资金并解除罢工。
- 有结构化办理选项的事件不显示“标记已解决”，避免绕过实际处置；铁路、粮食、财政等已有拨款或批准/暂缓选项继续使用原账本路径。
- 没有专门选项的来报显示“标记已解决”，调用 `/api/national-events/resolve`，Lua 写入 `resolved`、`resolution` 和 `world_event_resolved`，同一事件只记录一次。
- “据此拟令”签发后自动解决来源事件；事件详情显示“第 N 日 · 已解决 · 政令#xxx”，目录项追加“已解决”，后续刷新不会重新打开。
