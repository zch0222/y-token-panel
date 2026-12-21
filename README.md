# Y Token Panel

参考 CC Switch 用量统计模板实现的 CodeBuddy CLI 本地 Token 用量面板。使用 Next.js、Tailwind CSS、shadcn/ui 和 Recharts。

## 功能

- 读取本机 CodeBuddy CLI 会话 JSONL，展示真实 Token、Credits 和缓存用量
- 当天、昨天、近 7 天、近 30 天和全部时间筛选
- 按项目、供应商、模型组合筛选
- 请求数、Tokens、Credits、缓存命中率趋势图（柱状图 / 面积图）
- 请求日志、供应商、模型和项目聚合表格
- 请求详情、分页、CSV 导出、自动刷新、深色 / 浅色主题
- 余额查询面板：集中查询供应商账户余额与 GLM / Kimi 等编程套餐额度，内置限流保护（见下文）
- Kimi Code 与 DeepSeek Harness 本地配置工作台：内联管理供应商、模型、默认模型与凭据（密钥只写）

## 启动

要求 Node.js 22.18 或更高版本（本地 SQLite 快照与独立 TypeScript worker 均使用该运行时能力）。

~~~bash
npm install
npm run dev
~~~

打开 <http://127.0.0.1:29317>。

## Tauri 2 桌面版

在目标系统上安装 Node.js 22.18+、Rust stable 和 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)。Windows 构建需要 MSVC、Windows SDK 和 WebView2。运行 `npm install` 后可使用以下命令。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:dev` | 自动启动 Next 开发服务器并打开桌面窗口，需空出 29317 端口 |
| `npm run desktop:build` | 构建当前平台的发布包。Windows 安装程序位于 `src-tauri/target/release/bundle/nsis/` |
| `npm run desktop:test` | 构建后用临时数据库检查打包的本地服务、静态资源和扫描 worker |

发布包包含构建机的 Node 运行时、Next standalone 服务和静态资源，用户无需安装 Node。离线构建可用 `NODE_LICENSE_PATH` 指向对应版本的 Node LICENSE。发布时请分发安装包，单独复制主程序会缺少运行资源。

桌面版优先监听 `127.0.0.1:29318`，端口被占用时自动分配空闲端口。显示偏好按端口保存。重复启动会激活已有窗口，退出时关闭本地服务。云同步服务仍需独立部署。

发布版的 `usage.sqlite` 和 `cloud/identity.json` 默认位于系统的应用本地数据目录（Windows 为 `%LOCALAPPDATA%\com.ytokenpanel.desktop`）。可分别设置 `USAGE_DB_PATH` 和 `CLOUD_IDENTITY_PATH` 指定绝对路径，请为身份文件单独使用子目录。开发版沿用项目的 `.data` 目录。

## 数据源

默认读取：

~~~text
~/.codebuddy/projects/<project>/*.jsonl
~~~

可以通过 **CODEBUDDY_DATA_DIR** 直接指定另一个 CodeBuddy projects 目录，或通过 CodeBuddy 官方的 **CODEBUDDY_CONFIG_DIR** 指定整个配置根目录（其下需有 `projects`）；前者优先级更高：

~~~powershell
$env:CODEBUDDY_DATA_DIR="D:\path\to\projects"
npm run dev
~~~

WorkBuddy（CodeBuddy 衍生的桌面 / CLI agent）数据源同样是本地会话 JSONL：

~~~text
~/.workbuddy/projects/<压缩 cwd>/<会话>.jsonl（子 agent 在 <父会话>/subagents/ 下）
~~~

可以通过 **WORKBUDDY_DATA_DIR** 或 **WORKBUDDY_CONFIG_DIR**（与 WorkBuddy 自身的环境变量一致）指定另一个 `.workbuddy` 根目录（其下需有 `projects`）；前者优先级更高。注：WorkBuddy 的 `WORKBUDDY_INSTANCE_NUMBER` 仅作用于窗口名与 URI scheme，不改变配置目录；面板同进程同时读取 CodeBuddy，故不会回退读取 `CODEBUDDY_CONFIG_DIR`。字段语义按本机 WorkBuddy 2.137.1 的 CLI bundle（@genie/agent-cli 2.165.0）反查确认：用量在 `message`（assistant）/ `function_call` 条目的 `providerData`（归一化 `usage` + 提供方原始 `rawUsage`），Responses API 走独立 `model-usage` 事实条目；`usage.inputTokens` 是含缓存的总输入（total 口径），缓存读写按官方 `getCacheReadTokens` / `getCacheCreationTokens` 回退链取第一个正数（DeepSeek 的 `prompt_cache_miss_tokens` 计入缓存写入）；`rawUsage.credit` 是服务端逐请求上报的计费 Credits。同一 id 会先落无 usage 行、响应结束补全后重写，按 last-wins 去重；credits 按 `messageId` 去重后与 WorkBuddy 自身 workbuddy.db `session_usage.credit_json` 的聚合精确一致（本机实测对账相等）。项目目录直下 `agent-` 前缀的遗留文件跳过，`subagents/` 下的子 agent 用量计入。转录里没有单请求延迟，耗时沿 `parentId` 父链回溯到请求边界估算（含首字等待）。

Qoder CN 数据源是其本地会话 JSONL（递归读取项目目录）：

~~~text
~/.qoder-cn/projects/<项目>/**/*.jsonl
~~~

可以通过 **QODER_DATA_DIR** 直接覆盖 projects 目录。官方 **QODERCN_CONFIG_DIR** 指定完整配置根目录；未设置时对齐本机 Qoder CN 主进程与 SDK 规则，用 **QODERCN_CLI_HOME**（缺省用户目录）拼接 **QODERCN_CONFIG_DIR_NAME**（缺省 `.qoder-cn`）。`message.usage` 提供 Tokens 与 Credits；仅 `billable=true` 的 Credits 计入实际消耗，`billable=false` 的报告值单独保留。无上游请求 ID 时使用稳定的文件行号 ID，增量游标会持久化行号基准。

ZCode 数据源是其本地用量库（SQLite，只读打开）：

~~~text
~/.zcode/cli/db/db.sqlite（model_usage 表，join session 表取项目目录）
~~~

可以通过 **ZCODE_DATA_DIR** 指定另一个 `.zcode` 根目录（其下需有 `cli/db/db.sqlite`）。未设置该面板变量时，对齐本机 ZCode CLI（`zcode.cjs`）的解析顺序：`ZCODE_SESSION_DB_PATH` / `ZCODE_SESSION_DB`（按枚举顺序后者覆盖前者，非空字符串生效），随后读取 `~/.zcode/cli/config.json` 的 `storage.sessionDbPath`，最后回退默认库；`~/` 前缀展开到用户目录，其余路径按 `path.resolve` 解析，配置文件缺失、损坏或字段类型不合法时与 `zcode.cjs` 一样静默回退默认库。读取该库使用 `node:sqlite`；应用整体最低 Node.js 版本见“启动”。注意 ZCode 自身只保留最近 30 天的用量行。

KCode（Kimi Code）数据源是其本地会话 wire 日志：

~~~text
~/.kimi-code/sessions/<workspace>/<session>/agents/<agent>/wire.jsonl
~~~

可以通过 **KIMI_CODE_HOME**（与 Kimi Code 自身的环境变量一致，空白值忽略并支持 `~`、`~/`、`~\` 展开）指定另一个 `.kimi-code` 根目录（其下需有 `sessions`）。旧版主 agent 读已提交的 assistant 消息用量，1.3.5 起主/子 agent 统一消费带用量的 `step.end`（按 `messageId` 去重、并在代理省略响应 `messageId` 时回退 `uuid` / 文件行号）及 `usageScope="session"` 压缩操作，并结合 `config.toml` 的 `[models.*]` 解析自定义模型名与第三方供应商（官方渠道归为 `"Moonshot AI"`）；输入 Tokens 已扣除缓存（新鲜输入口径），请求耗时取 wire 内的原生计时（含首字等待，不含工具执行）。wire 里没有 Credits 字段，KCode 记录不参与 Credits 统计。

模型归属按 `llm.request` 的 `modelAlias`（config.toml `models` 表的键 `<provider>/<model>`）区分：内置订阅（`managed:kimi-code`，别名固定 `kimi-code/` 前缀）按裸模型名归入 Moonshot AI 等供应商；第三方 provider（用户在 Kimi Code 里自建的服务，别名前缀即 provider 名）的请求以完整别名作为模型标签、provider 名作为供应商，与订阅下同名模型分开统计。

Claude Code 数据源是其本地会话转录：

~~~text
~/.claude/projects/<项目>/<会话>.jsonl（子 agent 在 <会话>/subagents/ 下）
~~~

可以通过 **CLAUDE_CONFIG_DIR**（与 Claude Code 自身的环境变量一致）指定另一个 `.claude` 根目录（其下需有 `projects`）。字段语义按本机 Claude Code 2.1.317 的代码反查确认：`message.usage` 是 Anthropic Messages API 的原始用量，同一响应按内容块落多行、按响应 message ID 去重；输入 Tokens 不含缓存读写（新鲜输入口径）。转录里没有单请求延迟，耗时按时间戳沿 `parentUuid` 父链估算（含首字等待）；`cost-state` 是会话级累计、无法归因到单请求，因此 Claude Code 记录不参与 Credits 统计。统计基于当前转录内容，与 Claude 自身 /cost 的全程累计相比可能略低（失败重试等场景的行会被清理），属数据源口径差异。

Codex / ChatGPT（Codex CLI 与 Codex Desktop）数据源是其本地 rollout 会话：

~~~text
~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl（7 天不动会压成 .jsonl.zst）
~/.codex/archived_sessions/*.jsonl[.zst]
~~~

可以通过 **CODEX_HOME**（与 Codex 自身的环境变量一致）指定另一个 `.codex` 根目录（其下需有 `sessions`）。字段语义按本机 Codex 的二进制与真实 rollout 反查确认，解析口径对齐 cc-switch 的会话导入：优先取每次请求的精确 `last_token_usage`，缺失时按 `total_token_usage` 累计差推；限额刷新重发的相同快照按来源去重；缓存读 / 写是 `input_tokens` 的不相交组成部分，输入 Tokens 按扣除缓存后的新鲜输入统计；子代理 fork 复制的父历史事件按签名序列剔除重放，翻页续写页恢复前序分段的累计基线（bounded 引用走字节区间校验）。读取压缩形态需要 Node.js 22.15+（`zlib.zstdDecompressSync`）；版本过低时压缩文件跳过，普通 `.jsonl` 照常。rollout 里没有单请求费用，Codex 记录不参与 Credits 统计；耗时按各行时间戳估算（含首字等待）。

DeepSeek Harness（DSH）数据源是其本地会话日志：

~~~text
~/.dsh/sessions/<项目>/<会话>/session.<版本>.jsonl[.zstd]
~~~

可以通过 **DSH_HOME** 指定另一个 DSH 根目录；空白值按未设置处理，`~`、`~/` 和 `~\` 按 DSH 自身规则展开。逐帧压缩日志只解压新增完整帧，普通 JSONL 只读取新增完整行；`step/start` 与未完成行字节跨轮持久化。输入 Tokens 不含缓存读写，无 Credits 字段，耗时按 `step/start` 到响应事件估算。

Antigravity 数据源是其本地会话转录：

~~~text
~/.gemini/antigravity/brain/<会话>/.system_generated/logs/transcript.jsonl（紧凑版）
~/.gemini/antigravity-cli/brain/...（agy CLI，布局相同）
~~~

可以通过 **ANTIGRAVITY_DATA_DIR** 指定另一个数据根目录（其下需有 `brain` 与 `conversation_summaries.db`）。字段语义按本机 Antigravity IDE 的 `resources/bin/language_server.exe` 与 `conversations/<id>.db` 反查确认：每行一个 step，只有 `PLANNER_RESPONSE` 与 `CHECKPOINT`（上下文压缩请求）带 `input_tokens` / `cache_read_tokens` / `output_tokens`；`input_tokens` 是不含缓存的新鲜输入（实测同一响应 input 24011、cache 117055，input 含缓存不可能成立），`output_tokens` 已包含思考（数据库里 thinking 289 + response 125 = output 414），转录里没有缓存写入与 Credits 字段；`PLANNER_RESPONSE` 的耗时取自 `conversations/<id>.db` 的首字等待 + 流式 Duration（`steps.metadata` 的 generation 索引 → `gen_metadata` 字段 11/12），`CHECKPOINT` 的原生引用指向下一条生成，不计耗时。只导入状态为 `DONE` 且用量非零的响应，按会话 ID + step 索引去重。转录没有模型字段，模型按会话内 `Model Selection` 切换事件继承，缺失时记为「未知模型」；项目名取自 `conversation_summaries.db` 的工作区 URI。

Pi Desktop（vastsa/PI-Desktop 桌面编码助手）数据源是其本地会话转录：

~~~text
~/.pi-desktop/sessions/<会话 uuid>.jsonl
~~~

可以通过 **PI_DESKTOP_DATA_DIR**（与 PI-Desktop 自身的环境变量一致）指定另一个数据根目录（其下需有 `sessions`）；未设置时跟随应用内存储位置设置（Electron userData 下的 `storage-location.json`，损坏或缺失时静默回退默认根；`PI_DESKTOP_DEV=1` 的开发安装为 `~/.pi-desktop-dev`）。字段语义按本机 PI-Desktop 0.22.0 的代码反查确认（app.asar 主进程 `usageFromPi` 归一化、host-core 的 transcript 写入口径）：用量只出现在 `role:"assistant"` 消息的 `meta.usage`，`inputTokens` 不含缓存读写（新鲜输入口径），`reasoningTokens` 是 output 子集不另行累计，`totalTokens` 为上游报告值（权威，缺失回退四项求和）；`operationId` 是单次模型请求的稳定标识，消息编辑重写后不变，按其去重（无则回退消息 id / 文件行号）；`cost` 为绝对美元，仅 `costStatus="reported"`（供应商计费）时计入 Credits，`"estimated"` 本地估算不计费、以报告值单独显示；`responseDurationMs` 为应用精确计时。失败（`status=error/aborted`）请求通常无 usage，仍按零 token 计入请求数与成功率。`*.revisions.jsonl`（消息编辑历史）与 `*.inflight.json`（流式中转瞬态）不是转录，不纳入扫描；消息编辑 / 删除 / 截断会原子重写主文件，增量按整文件重读引擎处理（未变化文件零读取）。`meta.providerId` 是应用内部行 UUID，供应商按模型名推断；转录不含项目信息，项目名只读查询同目录 `pi.sqlite`（`sessions.project_id → projects.name`，应用运行中 WAL 并发只读安全），映射命中前记「未知项目」，库不可读时保留已入库标签、不触发会话文件重读。

Devin（Devin Desktop / Devin CLI）数据源是其本地会话库（SQLite，只读打开）：

~~~text
Windows: %APPDATA%/devin/cli/sessions.db
macOS / Linux: ~/.local/share/devin/cli/sessions.db（跟随 XDG_DATA_HOME）
~~~

平台默认路径按本机实际应用代码确认（Windows devin.exe 与 macOS Devin.app 内 CLI 二进制字符串表 + 应用内官方文档）：macOS/Linux 的数据根是 `~/.local/share/devin`（官方 troubleshooting 文档与 macOS 实测库位置，配置在 `~/.config/devin`、缓存在 `~/.cache/devin`，三层 XDG 布局，与 `~/Library/Application Support` 无关）；Windows 的配置与数据同在 `%APPDATA%\devin`。可以通过 **DEVIN_DATA_DIR**（面板专用，优先级最高）指定另一个数据根目录（其下需有 `cli/sessions.db`）；亦跟随 Devin 官方变量 **DEVIN_SESSIONS_DIR**（直接指向含 `sessions.db` 的目录）与 **DEVIN_CONFIG_HOME**（仅 Windows：覆盖 `%APPDATA%\devin` 根；macOS/Linux CLI 二进制无该变量，Desktop airgap 模式经 XDG_CONFIG_HOME 重定向配置）。字段语义按本机 Devin 1.141.2 的代码与真实数据反查确认（devin.exe 内嵌 SQL / serde 字段表、`share/devin/docs` 官方文档、sessions.db 的 sqlite_master DDL 与 309 条 assistant 行实测）：表为 `message_nodes`（每条消息一行，`chat_message` 存 ACP ChatMessage JSON）join `sessions`；只有 `role:"assistant"` 且 `metadata.metrics` 非空的行对应一次模型生成（实测全部携带 `request_id`，user / system / tool 行的 `metrics` 恒为 null）。`metrics.input_tokens` 是不含缓存的新鲜输入（实测 6+ 行满足 `context_input_tokens = input + cache_read + cache_creation` 恒等式），`num_tokens` 恒等于 `output_tokens` 不是总量；`cache_creation_1h_tokens` 本机从未出现、与 `cache_creation_tokens` 的包含关系无证据，不累加；总量按四项求和。`ttft_ms` / `total_time_ms` 为 CLI 原生精确计时（实测 `ttft + 输出×tpot ≈ total_time` 闭环，含首字等待），分别作为首字时间（精确口径）与耗时；`created_at` 列为 Unix 秒。模型取 `metadata.generation_model`（如 `claude-opus-5-5-xhigh`，回退会话默认模型），模型→显示名映射来自服务端 model_configs、本地无稳定规则，直接用原始 id；项目名取 `sessions.working_directory` 目录叶子。本地无 Credits（`cogs_json` 全 0、`committed_*_cost` 从未持久化，计费在服务端），Devin 记录不参与 Credits 统计；`finish_reason` 无 error 终态（失败请求不落 metrics 行），有 metrics 的行一律按成功。同一 `(session_id, request_id)` 会有多行——上下文压缩（compaction）重写消息森林时按 `compact/prior_node_ids` 血缘复制节点、树簿记重存也会再落一行，实测副本的 `message_id` 与 metrics 完全一致（本机 251 行去重后 82 个请求），按 request_id 去重防止同一次生成被重复计入，并保留最早一行（原始行 `created_at` 即生成时刻；压缩副本的 `created_at` 是重写时刻，跨天会掉进错误的统计桶）。`sessions.hidden=1` 是内部辅助会话（如 summarizer，不进用户会话列表），其生成同样是真实消耗，照常计入。`DEVIN_SESSION_STORE=files`（或 config.json 的 `session_store:"files"`）时 CLI 改用逐会话文件存储、不再更新 SQLite，面板按来源不可用处理以免读到陈旧数据。库为 WAL 模式，Devin 运行中并发只读安全（与 pi.sqlite 同款口径）；SQLite 原地改写不适合字节游标增量，每轮全量查询（约数百行）。

StepCode 数据源是其本地 session v3 JSONL：

~~~text
~/.stepcode/agent/sessions/--<path>--/<timestamp>_<uuid>.jsonl
~~~

可以通过 StepCode 自身的 **STEP_CODING_AGENT_DIR** 指定 agent 目录（默认 `~/.stepcode/agent`），或用 **STEP_CODING_AGENT_SESSION_DIR** 直接覆盖 `sessions` 根目录；未设置 agent 目录时跟随 **STEPCODE_CONFIG_DIR**（默认 `.stepcode`）。空白值忽略，支持 `~`、`~/`、`~\` 与相对路径。字段语义按本机 StepCode 0.1.9 的 `step` 二进制内嵌源码（`core/usage-totals.ts`、`core/request-provenance.ts`、`core/usage-lineage.ts`、`step/usage/activity-engine.ts`）与真实 JSONL 反查确认：计量只取 assistant / toolResult 的 `message.usage`、`compaction` / `branch_summary` 的 `usage`，以及增量 `step-auto-clm-usage.data.usage`；累计 `step-auto-clm` 汇总不重复计入。`usage.input` 不含缓存，官方要求 `input` / `output` / `cacheRead` / `cacheWrite` 都是非负安全整数，总量按四项之和计算，`reasoning` 不另加。`step.usage_provenance` 提供稳定 `requestId`、原生 `durationMs` / `ttftMs` 与请求结果；分别作为请求 ID、耗时和精确首字时间。fork / export 复制条目通过 `step.usage_lineage.origins` 归到原始会话，按官方 Overview 的 `originSessionId|entryId` 去重；子 agent 按 `parentCwd` 归项目。StepCode 的 `usage.cost` 是自身成本字段而非 Harness Credits，本地记录不参与 Credits 统计。扫描递归读取 `sessions` 下的 JSONL（跳过符号链接），变化文件整读重解析，未变化文件不读取正文。

## 本地用量快照与同步

用量数据默认持久化到项目目录的 `.data/usage.sqlite`（该目录已被 Git 忽略），可通过 **USAGE_DB_PATH** 指定其他数据库文件。数据库保存归一化用量、来源状态、去重账本、后续增量游标和最后一次成功快照，不保存完整会话正文。当前 schema 为 v6，启动时通过事务自动迁移；未知版本、错误 application_id 或不完整 schema 会明确报错，不会删除原库重建。

- `GET /api/usage` 只读取最后成功快照，不扫描原始会话日志；数据库为空时明确返回 `snapshotAvailable: false`。这是 M6 前的 legacy 响应（仍含全部 records，约 12.7MB），保留用于兼容，页面默认不再调用。
- `GET /api/usage/query?range=&harness=&project=&provider=&model=&billing=` 在 SQLite 中聚合返回汇总卡片、趋势、各维度分组、下拉 facet 与来源状态（默认筛选约 4–50KB），带 `X-Usage-Revision` 头；非法参数返回 400。
- `GET /api/usage/records?…&page=&pageSize=` 按同一筛选分页返回请求日志，页大小服务端钳制在 1–100（默认 10）；`GET /api/usage/records/detail?harness=&recordId=` 按 ID 查询单条详情。
- `GET /api/usage/export?…` 按同一筛选导出全部命中记录的 CSV。
- `POST /api/usage/sync` 在独立 worker 中执行扫描、解析和事务写入，同进程重叠请求共享同一轮同步；只返回 revision 等小结果（约 0.2KB），不再回传全部记录，客户端按 revision 变化决定是否重查聚合视图。
- `GET /api/usage/sync` 查询导入状态、revision、最后成功时间与错误；同步失败不会清空旧快照。
- 前端刷新由 revision 驱动：设置中的“日志扫描间隔”只控制后台增量导入；数据未变化时自动同步只更新“上次同步”时间，统计视图不重复查询。滚动范围（当天等）保留按分钟失效以处理跨午夜。worker 默认最长运行 10 分钟，可通过 **USAGE_SYNC_TIMEOUT_MS** 调整（毫秒）。超时后释放本轮请求，可重新同步。

### 架构、迁移与故障恢复

- Next 主进程只处理 SQLite 查询与小结果响应；原始日志发现、解压和解析在一次性 `worker_threads` 中执行。同一进程内所有标签页和手动/自动同步共享一个 in-flight worker。
- `usage_records` 是聚合与分页的事实来源；`usage_sources` 保存各来源摘要，`usage_dedup` 持久化全局去重账本，`session_log_sync` 保存文件游标、尾部指纹与 parser state，`usage_snapshots` 保存兼容 API 的最后成功响应。
- schema v6 迁移在事务中执行，并校验 `application_id`；v5→v6 只新增云同步绑定、投影与 Outbox 表。未知高版本、非本应用数据库或不完整 schema 会报错，不会删库重建。
- 未变化文件不读取正文；DSH/Claude/Qoder 按完整帧或完整行续读，CodeBuddy/WorkBuddy/KCode/Antigravity 对变化文件整读，Codex 额外持久化父时间线与 deferred 依赖状态。文件集变化、可检测的重写/截断或指纹失配会触发对应来源级重建。
- 单个来源失败时保留其最后成功记录与游标，其他来源仍可提交；下一轮自动重试失败来源。整轮失败不会清空快照。
- 需要强制重建单个来源时，先停止面板并备份数据库，再删除 `session_log_sync` 中该 Harness 的行，下次同步会全量重扫该来源。需要完全重置时，在停止面板后备份并移除 `.data/usage.sqlite` 及其 `-wal` / `-shm` 文件；不要直接删除无法识别版本的线上数据库来绕过迁移错误。
- 全量 reader 保留用于冷导入、来源级重建和一致性基线；legacy `GET /api/usage` 仅为外部兼容保留，页面不再调用。

应用只提取时间、项目、模型和用量元数据，不读取或返回对话正文。开发和生产启动脚本默认只监听 127.0.0.1；不要将本地用量接口直接暴露到公网。


## 模型价格与估算成本

「模型价格」视图参考 cc-switch 的本地估算计费方案。价格目录不是单一硬编码常量，而是三层来源合并：启动时写入内置 seed（当前约 236 条文本模型价格）、随后应用本机覆盖文件，并可从 models.dev 同步公开价格。覆盖文件默认是 `~/.y-token-panel/model-pricing.json`（可用 **Y_TOKEN_PANEL_DATA_DIR** 改变根目录），只保存用户/models.dev 显式覆盖与删除 tombstone，不会把完整内置表导出成用户配置。

- 价格单位统一为 **美元 / 1M tokens**，字段为输入、输出、缓存读取、缓存写入四项；缓存写入价按 5 分钟 TTL 档保存，Claude 1 小时缓存写入按该档的 1.6 倍估算。
- 计算沿用 cc-switch 口径：输入 / 输出 / 缓存读 / 缓存写分别乘对应单价后求和。对“输入包含缓存”的来源，可计费输入会先扣除缓存读写；Claude 等“新鲜输入”来源不重复扣除。
- 模型 ID 先精确匹配，再按 cc-switch 的归一化规则处理大小写、供应商命名空间、`:free` / variant、`@`、日期与 Bedrock 版本后缀，并进行有限前缀匹配。
- 找不到价格的请求保留为未定价，不计入成本总额；价格新增、更新或 models.dev 同步后只回填这些未定价历史记录，已有非空成本不因价格修改而重算。
- 「模型价格」页面可搜索、新增、编辑、删除价格，并可手动同步 models.dev。自动同步默认开启，但最多 6 小时一次；同步会过滤音频、图片、视频、embedding、moderation、TTS 和 deprecated 等非文本模型。统计面板的指标切换也支持“价格”，日/月热力、柱状图与模型排名会改按估算成本排序和着色。
- 相关接口：`GET /api/pricing` 读取目录，`POST /api/pricing` 新增或更新，`DELETE /api/pricing?modelId=…` 删除；`GET/PATCH/POST /api/pricing/models-dev` 分别读取配置、修改开关和触发同步。

成本是本地按公开/用户维护单价得到的**估算美元成本**，不是供应商账单，也不替代各 Harness 原始 Credits。价格表没有供应商维度、套餐折扣、上下文分档、高峰/低谷、多模态或账号优惠等完整计费规则；同一模型经不同中转站的实际价格可能不同。

## 余额查询

「余额查询」视图支持查询供应商账户余额与编程套餐（coding plan）额度，查询口径与限流策略参考 cc-switch（`balance.rs`、`coding_plan.rs` 与 usage 脚本模板）。支持：

- **原生供应商**：DeepSeek（多币种钱包）、StepFun、SiliconFlow（.cn 人民币 / .com 美元）、OpenRouter（剩余 = 总额度 − 已用）、Novita AI、智谱 / Z.ai（账户余额报表，Key 不带 Bearer）
- **编程套餐（coding plan）**：按 5 小时 / 周 / 月窗口展示已用百分比、剩余额度与重置倒计时
  - **Kimi For Coding**（`api.kimi.com` / `api.kimi.ai`）：`GET /usages`，5 小时与周窗口绝对额度
  - **GLM Coding Plan**（智谱个人版，国内 / 国际站）：`GET /api/monitor/usage/quota/limit`，Key 不带 Bearer；有 `TIME_LIMIT` 时额外展示 MCP 每月调用额度（不是 Token 月限额），没有则不展示；按量付费账户无套餐时自动回落查询账户余额
  - **GLM Coding Plan 团队版**：同一额度接口加 `?type=2`，需 API Key + 组织 ID + 项目 ID
  - **MiniMax Coding Plan**（`api.minimaxi.com` / `api.minimax.io`）：`coding_plan/remains`，剩余百分比反转为已用，无周限额套餐自动隐藏周窗口
  - **火山方舟 Agent Plan / Coding Plan**：控制面 OpenAPI（`GetAFPUsage` → `GetCodingPlanUsage` 双 plan 自动探测），火山签名 V4；需填写火山引擎账号 AccessKey ID / Secret（与推理 API Key 是两套凭据）
  - **OpenCode Go**：`GET /zen/go/v1/usage`，5 小时 / 周 / 月三窗口；403 表示 Key 有效但没有 Go 订阅
  - **ZenMux**：直接 GET 用户配置的用量端点，窗口可含美元金额
  - **Command Code**：`/alpha` 控制面接口（whoami → credits → subscriptions → summary），月度额度 + 5 小时 / 周窗口
- **通用模板**：new-api 中转站（`/api/user/self`，Access Token + 用户 ID，500000 配额 = $1）、Sub2API（`/v1/usage`）、通用 `/user/balance`

Base URL 命中已知供应商时自动识别模板，其余按所选模板查询。智谱 Coding Plan 与账户余额共用域名，需在预设里显式选择。供应商配置与凭据保存在本机（默认 `~/.y-token-panel/balance.json`，可用 **Y_TOKEN_PANEL_DATA_DIR** 指定其他根目录），接口只返回脱敏后的凭据（Key 前 6 后 4）。

### 限流与防风控

查询由服务端保留轻量限流与失败冷却（对齐 cc-switch：手动刷新点击即真查，无分钟级间隔限制）：

- 同一供应商两次真实查询至少间隔 **5 秒**（防连点抖动），间隔内的请求直接返回缓存
- 单次请求 15 秒超时；网络错误 / 5xx 自动重试 1 次（1.5 秒后），HTTP 429 不重试
- 瞬时失败（网络 / 5xx）后冷却 60 秒；被限流（HTTP 429）后冷却 5 分钟，期间不外呼并继续展示上次成功值
- HTTP 401 / 403 判定为 Key 失效并明确提示，不当作网络问题反复重试；零余额不判失效
- 同一供应商的并发查询在服务端合并为一次请求；「全部刷新」最多 2 路并发
- 自动刷新间隔 5 秒起步（对齐 cc-switch 用量页 5 / 10 / 30 / 60 秒档位，默认 5 分钟），且仅在余额视图可见时轮询
- 限流与冷却状态随配置持久化，重启面板后依然生效

## 统计口径

- **请求数**：包含用量字段的 CodeBuddy API 调用记录数。
- **总 Tokens**：优先使用原始 total_tokens。CodeBuddy 的输入 Tokens 已包含缓存读取，因此不会再次累加缓存 Tokens。
- **缓存命中率**：缓存读取 Tokens ÷ 输入 Tokens。
- **估算成本**：按本地模型价格目录与 Token 用量计算的美元估算；有请求未定价时是已定价部分下限并以 * 提示，完全未定价显示 —。它不是供应商账单。
- **Credits**：原始 credit 字段的合计，不是美元金额；缺失时显示为 —。
- **成功率**：根据会话记录状态统计，不推测日志中没有的 HTTP 状态码或生成速度。
- **首字时间（TTFT）**：请求发出到上游开始输出的等待。ZCode（`time_to_first_token_ms`）、KCode（`llmFirstTokenLatencyMs`）、Antigravity（原生库首字 Duration）、DSH（stream 最早分片时刻 − `step/start`）是各自本地记录的原生计时；Claude Code（`thinkingDurationMs` 推导，仅思考开头的回复）与 Codex（`item_completed.started_at_ms`，仅新版日志）按时间戳推算，展示带 ≈（起点含客户端组装请求的时间，系统性偏高）；CodeBuddy / WorkBuddy / Qoder / Pi Desktop 的本地会话没有首字计时，显示 —。分组行取中位数，精确口径优先、没有才回落估算口径。

## 远程云同步（一阶段）

本仓库同时包含一阶段远程中心化服务的实现（`cloud/`），设计与边界见 [docs/remote-token-platform-phase1-design.md](docs/remote-token-platform-phase1-design.md)。本地面板仍只展示本地数据，只在顶部账号入口新增“登录账号 / 云同步状态”。

### 启动远程服务

开发环境默认使用 PGlite（编译到 WASM 的 PostgreSQL，数据在 `.data/cloud/`），无需额外安装数据库：

~~~bash
npm run cloud:dev
# 打开 http://127.0.0.1:4100
~~~

生产环境使用 PostgreSQL，并通过网关终止 TLS：

~~~bash
CLOUD_DATABASE_URL=postgres://user:pass@db:5432/ytp CLOUD_PUBLIC_ORIGIN=https://token.example.com CLOUD_HOST=0.0.0.0 CLOUD_PORT=4100 npm run cloud:start
~~~

常用环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `CLOUD_DATABASE_URL` | `pglite://.data/cloud` | `postgres://…` 或 `pglite://<目录>` |
| `CLOUD_PUBLIC_ORIGIN` | `http://127.0.0.1:4100` | 设备确认页与 Cookie 的同源地址；非回环部署必须 HTTPS |
| `CLOUD_HOST` / `CLOUD_PORT` | `127.0.0.1` / `4100` | 监听地址 |
| `CLOUD_BASE_URL` | `http://127.0.0.1:4100` | 本地面板上报与登录使用的远程地址 |
| `CLOUD_SYNC_ENABLED` | `true` | 设为 `false` 时本地面板不启动上报器，也不发起远程请求 |
| `CLOUD_IDENTITY_PATH` | `.data/cloud/identity.json` | 安装身份与设备凭据文件（不进入用量库） |

### 本地账号入口

- 顶栏“登录账号”使用设备授权码流程：本地面板请求授权码并打开浏览器确认页，不在本地收集账号密码。
- 登录后，扫描 worker 在提交规范化用量的同一 SQLite 事务里生成差异事件（Outbox），主进程上报器单并发按序上传；断网、重启、重复重试不会重复计数。
- 本地数据库 v6 只新增 `cloud_bindings`、`cloud_record_projection`、`cloud_outbox`、`cloud_sync_state`，不清空既有 v5 用量事实；关闭云同步后本地功能完全可用。
- 默认不上传项目名称、请求 ID、会话 ID、对话正文、路径或本地估算成本；项目显示名需要在网页设置里显式开启。
- 设备凭据保存在仅当前用户可读的本地文件（Windows 额外尝试 `icacls` 限制 ACL），不会进入用量快照、日志、CSV 或前端响应；未使用系统钥匙串，状态里明确标记为降级存储。

### 接口与实时刷新

- 设备侧：`/v1/device-authorizations`、`/v1/device-authorizations/token`、`/v1/device-credentials/refresh`、`/v1/devices/heartbeat`、`/v1/usage/batches`、`/v1/devices/self/calibration*`。
- 网页侧：`/v1/auth/*`、`/v1/me`、`/v1/devices`、`/v1/usage/summary|trend|breakdown|facets`、`/v1/usage/stream`（SSE）。
- 在线网页收到账号 revision 变化后做 400ms 防抖并按当前筛选重查；SSE 断线自动重连，另带 5 秒服务端 revision 轮询与 15 秒网页轮询兜底。
- 异常大规模删除或空快照不会由常规上报静默清空；服务端返回 `calibration_required`，本地面板显示“需要校准”，用户确认后走独立校准会话替换设备事实。

### 验证

~~~bash
npx vitest run cloud/src/cloud.test.ts
npx vitest run src/lib/cloud src/lib/usage-store-cloud.test.ts
~~~

云服务测试使用内存 PGlite，覆盖注册登录、设备授权、幂等批次、序号冲突、账号隔离、凭据轮换重放检测、批量删除防护与校准交换。

## DeepSeek Harness 配置管理

侧栏「工具与配置 → DeepSeek Harness」提供与 Kimi Code 工作台同款的本地配置管理，读写的是 DSH 自身模型页维护的两份文件：

- **profile patch**：`$DSH_HOME/profiles/<profile>/cordis.patch.yml`（`$DSH_HOME` 规则同 `@deepseek-ai/dsh-home-paths`，缺省 `~/.dsh`；`<profile>` 取 `DSH_PROFILE`，未设置时优先已存在的 `desktop`，否则 `web`）。
  - `llm-pi-ai.config.providers`：按路由键管理的 pi-ai 供应商。字段、默认值与校验口径取自本机 DSH 0.3.0-rc.4 的 `dsh-llm-pi-ai/src/config.ts`、`catalog.ts`、`provider.ts` 与 `dsh-client-ui-settings-models`：供应商级 `apiKeyEnv`、`displayName`、`api`（`openai-completions` / `openai-responses` / `anthropic-messages` / `google-generative-ai`）、`baseURL`；`models` 数组内逐项可编辑 `id`、`name`、`contextWindow`、`maxTokens`、`input`、`reasoningEfforts`。`compat` 会按各协议 gate 校验字段名、值与协议归属；未在表单展示的 `headers`、`retryPolicy`、`defaultInput`、`defaultContextWindow` 与模型级 `compat` 等高级字段保存时原样保留（目录专有的 `modelOverrides` 引用与 `retryPolicy` 深层约束仍由 DSH 运行时最终校验）。内置目录路由可沿用目录协议/端点/模型；自定义路由必须显式声明协议、地址与模型。
  - `agent-default-model.config`：`{ provider, model, reasoningEffort? }`，即新会话默认模型选择；在模型行点「设为默认」或「设为当前供应商」更新。
  - 写入按 YAML Document AST 做最小替换：只重写真正变化的供应商/字段，其他配置行以及未变化的节点（含注释与 `!!js` 表达式）保留；含 `!!js` 或 YAML 别名的供应商拒绝被改写（仍可编辑其他供应商或删除它）；文件损坏时只展示原文、拒绝覆盖。
- **凭据库**：`$DSH_HOME/.credentials.yaml` 的 `refs.<apiKeyEnv>`。API 密钥只写、不回显明文；视图只返回按 DSH `maskCredential` 生成的脱敏预览。新输入密钥且配置未写 `apiKeyEnv` 时按 DSH `deriveKeyRef` 推导 `<ROUTE>_API_KEY` 并写回引用；保存前会预检凭据库，损坏、旧版无 `version`、非法 refs/records 的文件一律拒绝写入。删除供应商对齐 DSH：仅当 profile **显式声明**的 `apiKeyEnv` 恰等于 `<ROUTE>_API_KEY` 时，先清理该 `refs` 项再删除配置（第一步失败时供应商保留、可幂等重试）；未声明 `apiKeyEnv` 时即使 `refs` 存在同名派生键也保留，自定义引用、`records` 与未知顶层键同样保留。
- **并发**：配置与凭据的读改写均持有与 DSH 兼容的 `<file>.lock` 跨进程写锁并原子替换，避免在 DSH Desktop 运行时用旧快照覆盖它刚写入的凭据或设置。
- 原始配置面板实时展示 `cordis.patch.yml` 原文；凭据库不在此面板暴露。DeepSeek 直连路由（`llm-deepseek`）、账号路由、`modelOverrides` 与部署方 home patch 插入的 provider 行不在本页管理范围内。

~~~bash
npx vitest run src/lib/harness-config/dsh.test.ts
~~~

## 检查

~~~bash
npm run lint
npm run typecheck
npm run build
~~~
