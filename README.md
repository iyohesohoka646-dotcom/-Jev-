# 国家模拟器

你在一个由三个地区、29 个主体组成的虚构国家执政。可以暂停时间、拟办政令，观察机构如何决定和执行，再从地区变化、财政收支和账目核对结果。

## 启动与试玩

安装 Node.js 18 或更新版本，在仓库根目录运行以下命令，再打开[政务厅](http://127.0.0.1:4173/studio/)。

```sh
npm ci
npm start
```

服务优先查找本机 Lua 5.3、5.4 或 MiKTeX `texlua`，找不到时使用随 npm 依赖安装的 Lua 5.4 WebAssembly 解释器。Lua 模块加载时创建本局世界，Node 接管同一个世界与时钟。打开、刷新网页或切换标签页都会回到这一局。服务运行期间，只有确认「重新开局」才替换世界并清除当局进度。对局保存在服务进程内，退出服务也会结束本局。

## 让队友或公网访问

默认 `npm start` 只监听本机。需要局域网直连时运行：

```sh
npm run start:public
```

终端会打印局域网地址，例如 `http://192.168.1.20:4173/studio/`。公网演示可以在这个基础上加 Tailscale Funnel 或 Cloudflare Tunnel；需要常驻时可用 `docker compose up -d --build`。完整命令、反向代理和权限说明见[在线访问与部署](docs/在线访问与部署.md)。

公网对局没有登录，所有访问者共用同一个世界，任何人都能暂停、签发政令或重新开局。对外分享前请加一层认证。

| 入口 | 可以做什么 |
| --- | --- |
| [中央屏](http://127.0.0.1:4173/studio/) | 下拉屏框旁的挂绳切换远近，查看地图专题、财政和三区对照。桌前拨杆暂停，滑轨调速。左扶手拟令，右扶手调阅案卷柜。 |
| [组织谱系](http://127.0.0.1:4173/institutions/index.html?from=studio) | 点名牌聚焦到主体，查看登记职务、在任人和有方向的制度关系。切到「近期往来」查看交易、拨付等实际记录。 |
| [地图](http://127.0.0.1:4173/atlas/) | 选择地区和专题，比较两区数据或查看属地机构。 |

首次读取整局状态或连接状态流时开始计时。1× 下五秒推进一个游戏日，支持暂停和 1×～5×。空格暂停或继续，加减键调速。暂停中可以拟办政令，核对解释预览、保存修改并签发。恢复后先处理玩家命令，再复核排队的主体决定。每 30 个游戏日结算月报，可查国库月内流入、流出和日均指标，另可查看月结当日财政部可见的账目。[详细操作](docs/双版游戏界面.md)

## 启用主体决策与政令解释

主体自动决策和中文政令规则解释需要 Python 3.11+ 与 `requirements-b.txt` 中的 Pydantic 2。Python 缺失或启动失败时，Lua 与网页仍可运行，`decision_runtime.worker_status` 和服务终端会报告原因，主体自动决策暂停。政令原文仍可登记，解释不可用时可在草案中手动补全条款。Python 负责选择 Lua 给出的主体候选及解释政令草案，最终校验和执行均由 Lua 负责。网页运行无需安装独立开发示例使用的 Lupa。

Windows PowerShell 可使用已安装的 Python 3.11 或更新版本创建项目虚拟环境。例如：

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-b.txt
$env:PYTHON_BIN = "$PWD\.venv\Scripts\python.exe"
npm start
```

Linux、WSL 或 macOS 可使用：

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-b.txt
PYTHON_BIN="$PWD/.venv/bin/python" npm start
```

默认 `DECISION_MODE=local`，按本地策略选择，无需模型密钥。显式设置为 `jev` 才尝试调用 Jev。当前 OpenRouter 提供方需要 `OPENROUTER_API_KEY`，决策记录分别标出实际选择来源、失败和超时。政令草案的限定规则解释独立于模型选择。[Jev 接入说明](B_JEV_INTEGRATION.md)

| 环境变量 | 用途 |
| --- | --- |
| `PORT` | HTTP 端口，默认 4173 |
| `HOST` | 监听地址，默认 `127.0.0.1`；局域网或容器使用 `0.0.0.0` |
| `ALLOW_REMOTE` | 设为 `1` 时接受非本机 Host；`npm run start:public` 会自动开启 |
| `ALLOWED_HOSTS` | 逗号分隔的允许 Host；设置后只接受本机和列表中的域名 |
| `LUA_BIN` | 指定本机 Lua 解释器路径 |
| `PYTHON_BIN` | 指定已安装上述依赖的 Python 解释器路径 |
| `DECISION_MODE` | `local` 或 `jev`，默认 `local` |
| `DECISION_TIMEOUT_MS` | 决策现实时间上限，范围为 100 至 120000 毫秒。默认本地模式为 3000 毫秒，Jev 模式为 15000 毫秒 |

## 政令从原文到签发

例如，在政务厅输入「针对商业银行，未来30天，禁止新增贷款」。本地解释器 `rules-v1` 从已登记词典和限定中文表达中提出主体范围、期限与约束。玩家可以修改建议，保存新版本后签发。未修改且无待处理提示时可直接签发预览版本。警告需要核对，未知范围需要玩家选择或确认，错误条款需要修正。签发后的执行情况在政令案卷中查看。[政令流程和支持的表达](B_DECREE_PIPELINE.md)

## 新禁令、施工与贷款

已开工项目遇到适用的新禁令时，负责主体会收到复核候选，可以继续、停工或取消。继续施工的许可只对应已有项目及经复核的政令版本，项目仍须满足材料、资金和账户权限要求。取消只释放剩余未支付的预留，未开工项目仍按硬约束处理。

`loan` 与 `loan_repayment` 分别表示新增贷款和偿还旧债，可以分别受政令约束。信贷资金、债权和债务由 Lua 账本记载。[信贷接口](lua_kernel/CREDIT.md)

## 工程与验证

| 目录 | 职责 |
| --- | --- |
| `lua_kernel/` | A 岗维护世界、权限、政令、合法候选、项目、信用、原子账本和事实事件 |
| `server/` | 唯一 Lua 宿主、时钟、有序写入、Python 调度和 HTTP |
| `services/`、`jev/`、`scheduler/`、`contract/` | B 岗 JSONL 决策服务、中文政令解释器、本地与 Jev 提供方、数据协议 |
| `frontend/` | C 岗政务厅、地图、机构、政令和报告 |
| `lua/live_bridge.py`、`examples/` | 独立开发和联调示例，使用与网页分开的测试对局 |

在安装 npm 和 Python 决策依赖后，运行 `npm test` 执行前端与 Node、Python、Lua 联调回归。接口和运行边界见[本地游戏接口](docs/live-api.md)、[跨层协议](docs/integration-protocol.md)、[Lua 内核说明](lua_kernel/README.md)与[交互与报告设计](docs/交互与报告设计.md)。
