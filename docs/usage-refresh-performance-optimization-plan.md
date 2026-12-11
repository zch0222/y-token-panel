# Token 用量统计刷新性能优化方案（二阶段）

> 创建日期：2026-12-12<br>
> 适用项目：`y-token-panel`<br>
> 文档状态：设计方案（供评审与分阶段实施，尚未修改业务代码）<br>
> 前置关联：[一阶段性能调研报告](./usage-api-performance-research.md)、[一阶段改造里程碑台账（M0–M7）](./usage-api-performance-milestones.md)、[远程中心化平台一阶段设计](./remote-token-platform-phase1-design.md)

---

## 1. 背景与实测基线

### 1.1 为什么完成 M0–M7 后刷新仍然偏慢

一阶段（M0–M7）已完成前后端 single-flight、本地 SQLite 持久化、后台 `worker_threads` 扫描、10 个文件型 Harness 的增量读取，以及 `/api/usage/query` 服务端聚合分页，解决了“60 秒自动刷新积压雪崩”与“12 MB 整包下发”问题。

但在持续演进中，以下三个因素叠加，使二阶段瓶颈重新暴露：

1. **数据规模翻倍**：本机记录从 M7 验收时的 25,673 条（397 文件、8 来源）增长到 **53,433 条（1,896 文件、13 来源）**；`.data/usage.sqlite` 主文件膨胀到 **117.5 MB**，WAL 文件达 **78.3 MB**。
2. **新接入来源与能力放大了全量路径成本**：
   - 新接入的 **Devin**（SQLite）未实现增量，本机 `sessions.db` 已达 **347.78 MB**（`message_nodes.chat_message` 共 **232.69 MB**），每轮都做全表 JSON 解析；
   - 新增的模型定价计算（Schema v5）与云同步投影比对（Schema v6）挂接在全量提交路径上，随总记录数线性甚至乘性放大。
3. **存储提交与文件集变更仍为全量 O(N) 模型**：增量 reader 虽跳过了未变化文件，但每轮仍将全部 5.3 万条记录从 SQLite 读回内存拼成完整 `UsageResponse`，再由 `commitSnapshot()` 做全量成本重算、全量 SHA-256、全表 `DELETE + INSERT`、以及无条件覆写 **37.5 MB** 的 `usage_snapshots.response_json`。

### 1.2 本机只读实测基线

测试方法：将本机 `.data/usage.sqlite`（含 `-wal`/`-shm`）复制到临时目录执行只读/隔离 profiling，不修改原库与源码。数据规模：53,433 条记录（其中 8,811 条未匹配到价格目录，共 58 个 distinct model，价格表 254 条）、1,896 个文件、1,767 条游标、legacy 快照 37.5 MB。

#### 同步链路分段耗时

| 阶段 / 子项 | 实测耗时 | 关键观测数据 |
| --- | ---: | --- |
| 1. Worker 冷启动 + TS 动态加载 | **~120 ms** | 每次 `new Worker`；因 `package.json` 无 `"type": "module"` 触发 CJS→ESM 二次解析 |
| 2. `new UsageStore()` 初始化 | **~262 ms** | 其中 `backfillMissingUsageCosts()` 独占 **112 ms**（查 8,811 条未定价记录，匹配结果 `backfilled = 0`） |
| 3. `scanUsageForStorage()`（13 来源并行） | **~1,705 ms** | 详见下表单来源拆解；其中全量读回归一化表 `readNormalizedRecords()` 合计 **412 ms** |
| 4. `commitSnapshot()` — 无变化 (`changed=false`) | **~1,044 ms** | `enrichUsageWithCosts` **598 ms** + `snapshotContent`/SHA-256 **270 ms** + 序列化/覆写 ~30–37.5 MB 快照 + 1,767 条游标 UPSERT |
| 5. `commitSnapshot()` — 有 1 条变更 (`changed=true`) | **~3,338 – 3,830 ms** | 在上述基础上整表 `DELETE` 53,433 行 + 重插 53,433 行记录与 53,433 行 dedup（纯写库增加 **~2.3–2.8 s**） |
| **合计：`POST /api/usage/sync`（无变化轮）** | **~3.1 s** | 每次 60s 自动 tick 的最低固定开销 |
| **合计：`POST /api/usage/sync`（有新增轮）** | **~5.5 – 5.9 s** | 活跃编码期间几乎每轮触发 |
| **合计：新开 1 个会话文件（整源重建轮）** | **~14 – 35 s+** | 任意工具新开对话触发该来源几百个历史文件全量重读/zstd 解压 |

#### 扫描阶段单来源串行拆解（未变化场景，仅 Antigravity 有 1 个文件追加 163 KB）

| 来源 | 实测耗时 | 记录数 | 文件/会话数 | 路径类型 | 备注 |
| --- | ---: | ---: | ---: | --- | --- |
| **devin** | **1,008 ms** | 3,414 | 43 | **全量 SQLite** | **第一短板**：全表扫 348 MB 库 + 3 次 SQL JSON 解析 + JS `JSON.parse` |
| **dsh** | **270 ms** | 25,217 | 393 | 增量（0B 读取） | 393 文件串行 `stat`（~165 ms）+ 读库 25,217 行（105 ms） |
| **qoder** | **132 ms** | 3,564 | 954 | 增量（0B 读取） | 954 文件递归串行 `readdir`/`stat` + 读库 3,564 行（9 ms） |
| **claude** | **56 ms** | 6,482 | 106 | 增量（0B 读取） | 106 文件串行 `stat` + 读库 6,482 行（29 ms） |
| **codex** | **42 ms** | 4,291 | 143 | 增量（0B 读取） | 143 文件发现 + 读库 4,291 行（15 ms） |
| **zcode** | **30 ms** | 4,890 | 91 | 全量 SQLite | 每次全量读取 `db.sqlite` |
| workbuddy / kcode | 22 / 22 ms | 1,643 / 2,218 | 63 / 53 | 整读型增量 | 0B 读取 |
| antigravity | 12 ms | 561 | 21 | 整读型增量 | 1 文件追加 163 KB |
| codebuddy / pidesktop / opencode / stepcode | 1–9 ms | 0–979 | 0–18 | 增量/SQLite | 轻量 |

#### 查询接口实测耗时（revision 变更后前端重查）

| 接口与参数 | 实测耗时 | 说明 |
| --- | ---: | --- |
| `GET /api/usage/query?range=today` | 30 ms | 默认视图，可接受 |
| `GET /api/usage/query?range=7d` / `30d` | 37 ms / 79 ms | 可接受 |
| **`GET /api/usage/query?range=all`** | **1,143 ms** | 执行 23 条 SQL；6 次 `firstTokenMedians` + 重复排序 + 8 次分组全表扫 |
| **`GET /api/usage/stats`（固定 `range=all`）** | **485 ms** | 7 条带 `strftime(..., 'localtime')` 的全表分组扫描 |
| `GET /api/usage/records`（第 1 页） | 1–4 ms | 索引命中，性能良好 |

---

## 2. 根因剖析

```mermaid
flowchart LR
    subgraph Now["现状：增量读取 + 全量组装/全量覆盖（5.5s ~ 35s）"]
      W1["每次刷新新建 Worker<br/>+ TS二次解析 (120ms)"] --> S1["new UsageStore()<br/>回填8,811未定价 (262ms)"]
      S1 --> R1["13来源扫描 (1.7s)<br/>Devin全扫348MB (1s)<br/>新文件→全源重建 (10-30s)<br/>未变源仍读库5.3万行 (412ms)"]
      R1 --> C1["commitSnapshot 全量提交 (3.3-3.8s)<br/>定价5.3万×254循环 (598ms)<br/>29.5MB全量Hash (270ms)<br/>整表DELETE+5.3万INSERT (2.5s)<br/>无条件写37.5MB快照到WAL"]
      C1 --> Q1["前端重查聚合<br/>range=all 23条SQL (1.14s)<br/>stats 7条SQL (485ms)"]
    end
```

### 2.1 瓶颈一：`commitSnapshot` 全量重算、全表重建与 37.5 MB 快照写放大

代码位置：[src/lib/usage-store.ts](../src/lib/usage-store.ts#L849-L872)、[src/lib/usage-store.ts](../src/lib/usage-store.ts#L1010-L1221)、[src/lib/model-pricing.ts](../src/lib/model-pricing.ts#L297-L321)

1. **定价查找 O(记录数 × 价格表数) 无缓存（~598 ms/轮）**：
   `enrichUsageWithCosts()` 对全部 53,433 条记录逐条调用 `findModelPricing(pricing, record.model)`，而 `findModelPricing()` 每次进入函数都会重新遍历 254 条定价构造 `byLowercaseId = new Map()`（合计约 **1,357 万次** `toLowerCase()` 与 Map 写入），并对命中的 44,622 条反复运行 `parseModelPricing()`（4 次正则 + BigInt 转换），对未命中的 8,811 条反复做前缀遍历。实际全部记录仅涉及 **58 个 distinct model**。
2. **任意 1 条变化即整表 `DELETE` + 10.6 万次 `INSERT`（~2.3–2.8 s/轮）**：
   `commitSnapshot()` 在 `changed === true` 时执行 `DELETE FROM usage_records`（销毁全部 53,433 行、维护 6 个索引，并触发 `usage_dedup(record_row_id)` 外键 `ON DELETE SET NULL` 更新 53,433 行），再逐条插入 53,433 行 `usage_records` 和 53,433 行 `usage_dedup`。即便是用户点击「仅同步某单个 Harness」（`scanSingleHarnessForStorage`），也会先把另外 12 个来源的记录全读出再整表清空重插。
3. **无条件全量内容哈希 + 覆写 37.5 MB 遗留快照（~362 ms/轮 + 78 MB WAL 放大）**：
   - `snapshotContent()` 对 53,433 条记录逐条 `Object.entries().filter()` + `Object.fromEntries()` 再 `JSON.stringify`（29.5 MB）求 SHA-256（270 ms）；
   - `validateUsageForStorage()` 在 `enrich` 前后各跑一遍全量 53,433 条，每条内部构造临时字面量对象调用 `Object.entries`；
   - **即使 `changed === false`**，仍执行 `JSON.stringify(response)` 并 `UPSERT` 37.5 MB 文本到 `usage_snapshots`，且把全部 1,767 条游标无差别 `UPSERT` 一遍，导致 WAL 体积常驻近 80 MB。而前端页面早在 M6 就彻底停用了 `GET /api/usage`。
4. **云同步差异全量计算隐患**：
   开启云同步后，`enqueueCloudDiff()` 在同一写事务内读取全部 `cloud_record_projection` 并对 53,433 条记录逐条执行 HMAC-SHA256 + `JSON.stringify` + SHA-256，随记录数增长线性拉长锁库时间。

### 2.2 瓶颈二：Devin（及 SQLite 来源）无增量扫描

代码位置：[src/lib/devin.ts](../src/lib/devin.ts#L168-L238)、[src/lib/devin-usage.ts](../src/lib/devin-usage.ts#L194-L237)、[src/lib/usage-scanner.ts](../src/lib/usage-scanner.ts#L74-L101)

- 本机 Devin `sessions.db` 达 **347.78 MB**，`message_nodes` 共 16,371 行，含大量工具输出与长上下文，`chat_message` 总文本 **232.69 MB**。
- `DEVIN_USAGE_SQL` 缺少任何增量游标，每轮扫描必须全表读取全部 233 MB 文本并在 SQLite 内部对每行解析 JSON 3 次（`json_valid` + `json_extract('$.role')` + `json_extract('$.metadata.metrics')`，耗时 **945 ms**），再把 8,282 条完整 `chat_message` 传回 JS 做第 4 次 `JSON.parse`（总耗时 **1,008 ms**）。
- `zcode`（30 ms）与 `opencode`（3 ms）同样每轮重新打开并全表读取外部 SQLite，缺乏基于文件+WAL 元数据的未变化短路。

### 2.3 瓶颈三：新增 1 个会话文件即全源重建 + 串行目录扫描

代码位置：[src/lib/dsh-incremental.ts](../src/lib/dsh-incremental.ts#L319-L327)、[src/lib/claude-incremental.ts](../src/lib/claude-incremental.ts#L294-L302)、[src/lib/qoder-incremental.ts](../src/lib/qoder-incremental.ts#L365-L372)、[src/lib/codex-incremental.ts](../src/lib/codex-incremental.ts#L249-L256)、[src/lib/wholefile-incremental.ts](../src/lib/wholefile-incremental.ts#L257-L264)

1. **新开一个对话就全源重扫**：因 `usage_records` 没有记录每条记录来自哪个源文件（provenance），全部 10 个增量 reader 均将“出现新文件路径”或“少了一个文件路径”判定为必须全源重建（`fullImport` / `fullRebuild`）。日常每在 DSH / Claude / Qoder / Codex 中新开一个会话，就会将该来源几百个历史文件全部从头读取、解压、解析，引发 10–30 秒级偶发卡顿。
2. **`fullImport` 与 `discover` 串行 I/O**：
   - `dsh-incremental.ts`、`claude-incremental.ts`、`qoder-incremental.ts` 的 `fullImport` 均未接入 `mapBounded` 并发；
   - `qoder-incremental.ts:304-315` 的 `fullImport` 将每个 `state.json` 读取了两遍（`attachQoderStateRecords` 读一遍，`readRange` 算指纹再读一遍）；
   - 各来源 `discover*` 目录遍历均串行 `await readdir` + 串行 `await stat`，在 Windows NTFS 上对 Qoder（954 文件）与 DSH（393 文件）耗时显著。
3. **未变化来源也强制读回全库记录**：为迎合全量 `combineUsageResults`，未变化的来源每轮仍调用 `store.readNormalizedRecords(harness)` 将 5.3 万行反序列化到 JS（合计 **412 ms**），随后又白白丢弃或覆盖。

### 2.4 瓶颈四：Worker 冷启动与 `UsageStore` 构造期无效回填

代码位置：[src/lib/usage-sync.ts](../src/lib/usage-sync.ts#L56-L109)、[src/lib/usage-store.ts](../src/lib/usage-store.ts#L677-L772)

- 每次同步新建 `Worker` 线程加载 TS 模块耗时 **~120 ms**；
- Worker 每次执行 `new UsageStore()`（**~262 ms**）时，构造函数无条件调用 `initializeModelPricing()` → `backfillMissingUsageCosts()`：每次开写事务 seed 254 行，再查出全部 8,811 条永远无法匹配到价格目录的记录（如 `dfmodel`、`auto`、`swe-2-1-xhigh` 等）逐条跑 `findModelPricing`，结果 0 行更新，白白消耗 **~112 ms**。

### 2.5 瓶颈五：宽范围聚合查询 SQL 冗余与重复排序

代码位置：[src/lib/usage-query.ts](../src/lib/usage-query.ts#L236-L267)、[src/lib/usage-query.ts](../src/lib/usage-query.ts#L332-L376)、[src/lib/usage-query.ts](../src/lib/usage-query.ts#L472-L526)、[src/lib/usage-query.ts](../src/lib/usage-query.ts#L709-L737)、[src/lib/first-token.ts](../src/lib/first-token.ts#L80-L97)

- `buildUsageView()` 单次请求执行 **23 条 SQL**：
  - `firstTokenMedians()` 被调用 **6 次**（`summary` + `todaySummary` + 4 个分组维度），在 `range=all` 时每次查询并传输 **37,074 行**；更关键的是，SQL 已经 `ORDER BY first_token_ms`，但 `collectFirstTokenMedians()` 内部又对每个分组的精确/估算数组重新 `Array.prototype.sort()`，浪费数百毫秒；
  - 4 个分组维度各自执行 2 条全表扫描 SQL（主聚合 + `creditsByHarness`），共 8 次全表扫；
  - `filteredCount` 单独执行一次 `SELECT COUNT(*)`，实际与 `summary.requests` 完全重复；
  - `facets` 每次请求做 3 次全表 `SELECT DISTINCT`（不随时间范围收窄）。
- `buildStatsView()`（统计页写死 `range=all`）对全表执行 **7 条** 带 `strftime(..., 'unixepoch', 'localtime')` 的分组扫描，其中 `monthly` 与 `daily` 重复扫描全表。
- `DatabaseSync` 为同步 API，revision 变更时前端并行请求 `/query` + `/records` + `/stats`，会在 Next.js 主线程上串行阻塞超 **1.6 s**。

---

## 3. 优化目标与硬性约束

### 3.1 量化目标（以当前 53,433 条 / 1,896 文件本机规模为基准）

| 指标 | 当前实测基线 | P0 完成后目标 | P0+P1 完成后目标 | P0+P1+P2 完成后目标 |
| --- | ---: | ---: | ---: | ---: |
| 无变化刷新（`POST /api/usage/sync`） | ~3,130 ms | < 1,100 ms | **< 450 ms** | **< 150 ms** |
| 小增量刷新（追加 1–10 条记录） | ~5,500–5,900 ms | < 3,500 ms | **< 550 ms** | **< 250 ms** |
| 单来源刷新（点击「仅同步某 Harness」） | ~4,000–5,000 ms | < 2,800 ms | **< 300 ms** | **< 100 ms** |
| 新开 1 个会话文件的刷新 | ~14–35 s+ | ~14–35 s+ | **< 600 ms** | **< 300 ms** |
| `GET /api/usage/query?range=all` | 1,143 ms | 1,143 ms | 1,143 ms | **< 250 ms**（含预聚合 < 30 ms） |
| `GET /api/usage/stats`（`range=all`） | 485 ms | 485 ms | 485 ms | **< 180 ms**（含预聚合 < 30 ms） |
| SQLite WAL 稳态大小 | ~78 MB | < 15 MB | **< 5 MB** | **< 5 MB** |

### 3.2 不可突破的正确性与兼容约束

1. **统计口径零漂移**：所有优化前后，冻结日志样本上的记录总数、全量 ID 集合、逐条逐字段（Token / 缓存 / 1h 缓存 / Credits / billable / 耗时 / 首字时间 / 成本 / 项目 / 模型 / 供应商）必须与全量基线严格一致。
2. **cc-switch 成本语义不变**：已有非空成本的历史记录不随价格目录修改而重算；只有未定价记录在价格新增/更新时回填。
3. **原子性与失败隔离不变**：记录变更、去重账本、游标推进、来源摘要与云同步 Outbox 必须在同一个 SQLite 写事务内提交；单来源失败仍隔离并保留其上次成功数据。
4. **云同步完全兼容**：不改变 `cloud_record_projection` 的 `(harness, record_key)` 业务键、`payload_hash` 算法及 `cloud_outbox` 事件顺序语义。
5. **legacy `GET /api/usage` 契约兼容**：响应体结构、字段键序、`X-Usage-Revision` 与空库回退保持兼容，不破坏既有测试与外部消费者。
6. **内存有界**：常驻 Worker 必须具备空闲超时自动回收与周期轮换机制，防止长时间运行内存泄漏。

---

## 4. 分项技术设计

```mermaid
flowchart LR
    subgraph Target["目标架构：常驻 Worker + 全增量 Delta 提交 + 单趟聚合（<250ms）"]
      W2["常驻可回收 Worker<br/>复用模块与 Store (<1ms)"] --> R2["13 来源并发发现 + 增量扫描<br/>Devin row_id 增量 (<5ms)<br/>新文件按 source_file 单独导入<br/>未变源直接返回 unchanged (0读库)"]
      R2 --> C2["commitDelta 增量事务 (<30ms)<br/>仅对变更记录做校验/缓存定价/UPSERT<br/>仅同步变更游标与变更云投影<br/>不写 37.5MB 遗留快照"]
      C2 --> Q2["优化聚合查询<br/>单趟中位数(无二次sort)<br/>monthly 内存 rollup + facets 缓存"]
    end
```

### 4.1 定价查找索引化与按需回填（P0）

**涉及文件**：[src/lib/model-pricing.ts](../src/lib/model-pricing.ts)、[src/lib/usage-store.ts](../src/lib/usage-store.ts)

1. **提取预构建索引的 `ModelPricingResolver`**：
   - 在 `model-pricing.ts` 新增 `createModelPricingResolver(rows: Iterable<ModelPricingInfo>)`：
     - 初始化时一次性构建 `byLowercaseId: Map<string, { info: ModelPricingInfo; parsed: ParsedModelPricing | null }>` 及小写键列表；
     - 内部维护按原始 `modelId` 缓存的 `memo: Map<string, ResolvedModelPricing | null>`；
     - `resolve(modelId)` 首次未命中时执行与现有 `findModelPricing()` 完全一致的候选精确匹配 + 受控前缀匹配，并将结果（含 `null` 负缓存）写入 `memo`；
     - 保留现有 `findModelPricing()` 导出作为兼容封装（测试与单次调用不变）。
   - `enrichUsageWithCosts()` 与 `backfillMissingUsageCosts()` 统一复用该 resolver：53,433 条记录仅做 **58 次**匹配与解析，预计从 **598 ms 降至 < 10 ms**。
2. **移除 `UsageStore` 构造期的无条件全量回填**：
   - `initializeModelPricing()` 统计本轮内置 seed 的 `changes` 与外部覆盖文件的 `upserted` 之和；
   - 仅当 `seedChanged + fileUpserted > 0`（或数据库刚完成 v4→v5 迁移且存在首次回填标记）时，才调用 `backfillMissingUsageCosts()`；
   - 日常启动 worker 时 `changes === 0`，直接跳过扫描 8,811 条未定价行，预计直接省去 **~112 ms/轮**。

### 4.2 SQLite 来源增量读取：Devin `row_id` 游标 + ZCode/OpenCode 元数据短路（P0）

**涉及文件**：新增 `src/lib/devin-incremental.ts`（或扩展 [src/lib/devin.ts](../src/lib/devin.ts)）、[src/lib/devin-usage.ts](../src/lib/devin-usage.ts)、[src/lib/zcode.ts](../src/lib/zcode.ts)、[src/lib/opencode.ts](../src/lib/opencode.ts)、[src/lib/usage-scanner.ts](../src/lib/usage-scanner.ts)

#### 4.2.1 Devin 增量设计
- **文件戳校验（零查询快速路径）**：
  - 同时 `stat` 主文件 `sessions.db` 与伴随 WAL 文件 `sessions.db-wal`（不存在按 `size=0, mtimeMs=0`），将两者元组序列化存入 `session_log_sync`（`file_path = sessions.db`）。
  - 若 `sessions.db` 与 `sessions.db-wal` 的 `(size, mtimeMs)` 及 `config.json`（`session_store` 模式）均与上次一致，且本库已有 Devin 游标，直接返回未变化（**耗时 < 2 ms**）。
- **`row_id` 增量查询（有新增行路径）**：
  - `parser_state_json` 保存：`{ v: 1, lastRowId, lastRowCreatedAt, lastRowSessionId, sessionCount, walSize, walMtimeMs }`。
  - 若文件或 WAL 发生变化，打开只读连接后先执行 1 条 O(1) 锚点校验 SQL：
    ```sql
    SELECT created_at, session_id FROM message_nodes WHERE row_id = ?
    ```
    以及 `SELECT COALESCE(MAX(row_id), 0) AS max_row_id FROM message_nodes`。
  - **锚点一致且 `max_row_id >= lastRowId`**：仅查询 `WHERE m.row_id > ?` 的新增行！
    - 结合 Devin 的去重口径：Devin 在 compaction 重写消息森林时新增副本行，口径要求 **first-wins（保留最早行）**；由于 `row_id` 单调递增，历史行天然早于新增行，若新增行的 `devin:${sessionId}:${requestId}` 已存在于 `usage_dedup`，直接跳过，100% 保持 first-wins 语义。
    - 优化查询列，避免将数百 KB 的整段 `chat_message` 传回 JS 再做二次 `JSON.parse`：在 SQL 内先做 `m.chat_message LIKE '%"role":"assistant"%' AND m.chat_message LIKE '%"metrics":{%'` 粗过滤，再做 `json_valid` / `json_extract` 精确校验，并直接 `SELECT` 所需的 `metadata.request_id`、`metadata.generation_model`、`metadata.metrics` 几个小 JSON 片段（实测单 SQL 也能减少 ~35% 开销，在 `row_id > ?` 增量下仅扫几行，耗时 **< 5 ms**）。
  - **锚点失配（库被清空/重建/VACUUM 导致 `row_id` 重排）或历史行被删**：自动回退全表重建（`resetSource: true`）。
  - **边界说明**：`sessions.working_directory` 为 `NOT NULL` 且创建会话时确定，极罕见变更不改 `message_nodes`；如用户需要重算全部 Devin 记录，可走强制重建。

#### 4.2.2 ZCode / OpenCode 未变化短路
- `zcode`（30 ms）与 `opencode`（3 ms）本身全表查询已经很快，但每 60s 仍无谓打开外部数据库。
- 接入统一的文件+WAL 元数据检查：在 `session_log_sync` 中记录主库 + `-wal` 的 `(size, mtimeMs)`；若均未变化则直接返回 `unchanged`（0 查询、0 读库）；有变化时继续沿用原只读查询，确保 ZCode `pruneUsage`（30 天窗口清理）与 OpenCode 事件投影语义 100% 不变。

### 4.3 消除 37.5 MB 遗留快照热路径写入与游标全量 UPSERT（P0）

**涉及文件**：[src/lib/usage-store.ts](../src/lib/usage-store.ts)、[src/lib/usage-http.ts](../src/lib/usage-http.ts)

1. **遗留快照改为按需懒构建（保留 `GET /api/usage` 完整兼容）**：
   - `commitSnapshot` / `commitDelta` 不再序列化和写入 37.5 MB 的 `usage_snapshots.response_json`；
   - `usage_snapshots` 表可保留用于 schema 校验与 `revision` / `content_hash` 记录（`response_json` 存空串 `""` 或仅在 `GET /api/usage` 命中时按需回填缓存）；
   - `UsageStore.getSnapshotDocument()` 改为：
     - 检查 `usage_sync_state.has_snapshot === 1`，若无快照返回 `null`；
     - 进程内按 `revision` 缓存一份最新的 `responseJson`（或读取 `usage_snapshots` 中同 `revision` 的缓存）；若未命中，在单次只读事务内从 `usage_records`（`includeCost = true`）+ `usage_sources` + `usage_sync_state` 组装出逐字段等价的 `UsageSnapshotResponse` 并返回。
   - **收益**：彻底消灭每轮刷新向 SQLite WAL 写入 37.5 MB 大字段，WAL 文件体积从 ~78 MB 降至几 MB，并直接省去 `JSON.stringify` + 磁盘写入开销。
   - 配套运维：可在启动或迁移时按需执行一次 `PRAGMA wal_checkpoint(TRUNCATE)`，释放既有 78 MB WAL 空间。
2. **仅 `UPSERT` 发生变化的游标行**：
   - 增量 reader 在 `UsageIncrementalCommit` 中区分 `changedCursors` 与 `deletedCursorPaths`（而非每轮传回全部 1,767 条未变化游标）；
   - 无变化文件不再执行 `INSERT ... ON CONFLICT DO UPDATE`，减少 99% 无效写语句。

### 4.4 核心改造：增量 Delta 提交协议（P1）

**涉及文件**：[src/lib/usage-scanner.ts](../src/lib/usage-scanner.ts)、[src/lib/usage-store.ts](../src/lib/usage-store.ts)、[src/lib/cloud/dto.ts](../src/lib/cloud/dto.ts)、[src/lib/cloud/store.ts](../src/lib/cloud/store.ts)、各增量 reader

将当前“拼装全量 `UsageResponse` → 整表清空重插”的提交链路重构为**按来源 Delta 提交**：

#### 4.4.1 新的扫描产出接口 `HarnessSyncDelta`
每个来源的增量 reader 返回以下两种模式之一：

```ts
export type HarnessSyncDelta =
  | {
      mode: "unchanged";
      harness: HarnessId;
      /** 若仅 scannedFiles / skippedFiles / sourceAvailable 变化，仍更新 usage_sources */
      sourceSummary?: Omit<UsageSource, "harness" | "recordCount">;
    }
  | {
      mode: "incremental";
      harness: HarnessId;
      /** 本轮新增或被更新（如 Claude 后续块补齐、整读型同 ID 替换）的记录，携带 sourceFile */
      upserts: Array<{ record: UsageRecord; sourceFile: string | null }>;
      /** 需要按文件维度删除的旧记录（单文件删除/截断/重写场景） */
      deleteSourceFiles: string[];
      /** 需要按记录 ID 精确删除的记录（如 Qoder state.json 补差取消） */
      deleteRecordIds: string[];
      sourceSummary: Omit<UsageSource, "harness" | "recordCount">;
      changedCursors: UsageSessionLogState[];
      deletedCursorPaths: string[];
    }
  | {
      mode: "replace_source";
      harness: HarnessId;
      /** 仅在冷导入、伴随文件变更、版本升级或外部库重置时走单来源替换 */
      records: Array<{ record: UsageRecord; sourceFile: string | null }>;
      sourceSummary: Omit<UsageSource, "harness" | "recordCount">;
      cursors: UsageSessionLogState[];
    };
```

#### 4.4.2 `store.commitDeltas(deltas, now)` 事务流程
在单个 `BEGIN IMMEDIATE ... COMMIT` 事务内执行：
1. **零变化快速短路**：若所有来源均为 `mode: "unchanged"`（且无 `sourceSummary` 变化），仅更新 `usage_sync_state`（`phase = 'ready', synced_at, duration_ms, error = NULL`）并 `COMMIT`。**零全量读库、零定价计算、零 Hash、零表写入**。
2. **仅对变更子集做校验与定价**：
   - 只对 `upserts`（以及 `replace_source` 中该来源的记录）运行 `validateRecordForStorage`（单遍，不用 `Object.entries` 创建临时对象）与缓存版 `ModelPricingResolver` 成本计算；
   - 对 `incremental` 中的已存在记录更新时：若新记录的 token/model 未变化且旧行已有非空成本，保留旧成本（严格对齐 cc-switch 成本口径）；若 token/model 变化或旧行无成本，写入新计算成本。
3. **局部精确写库（替代整表 `DELETE FROM usage_records`）**：
   - `incremental` 来源：
     - 先按 `deleteSourceFiles` / `deleteRecordIds` 删除对应行，并记录被删除的 `(harness, record_id, timestamp_ms)` 供云同步生成 `delete` 事件；
     - 对 `upserts` 执行：
       - 先查同 `(harness, record_id)` 现有行（批量 `IN (...)` 或单条主键索引查）比对不含成本字段的内容是否有实质变更，过滤无变化的重复发射；
       - 仅对真实新增/变更的行执行 `INSERT INTO usage_records (...) VALUES (...) ON CONFLICT(harness, record_id) DO UPDATE SET ...` 并同步 `usage_dedup`；
   - `replace_source` 来源：仅执行 `DELETE FROM usage_records WHERE harness = ?` 和 `DELETE FROM usage_dedup WHERE harness = ?`（**只影响这 1 个来源，不动其他 12 个来源！**），再批量插入该来源记录。
   - 更新变动来源的 `usage_sources` 行（`record_count` 由 `SELECT COUNT(*) FROM usage_records WHERE harness = ?` 精确计算）。
4. **`revision` 判定**：
   - 只要本轮有任何 1 条记录实际新增、字段变更、删除，或 `usage_sources` 摘要变化，则 `changed = true`，`revision += 1`；否则 `changed = false`，`revision` 不变。
   - 彻底告别对 53,433 条记录做 `snapshotContent` + 29.5 MB `JSON.stringify` + SHA-256。
5. **增量云同步 Outbox（`enqueueCloudDelta`）**：
   - 对 `incremental` 来源：只需为本轮实际变动的 `upserts`（和 `deletes`）查询对应 `(stream_id, harness, record_key)` 的 `cloud_record_projection` 行做增量比对并入队 `cloud_outbox`，复杂度从 **O(53,433)** 降为 **O(本轮变更数)**；
   - 对 `replace_source` 来源：仅读取该 `harness` 的投影子集（`WHERE stream_id = ? AND harness = ?`）做 diff，不牵连其他来源。
6. **单来源同步（`onlyHarness`）真正 O(单来源)**：
   - 不再读取另外 12 个来源的记录，只传 `[singleDelta]` 进 `commitDeltas`，耗时直接与该单一来源变化量成正比。

### 4.5 Schema v6 → v7：`source_file` 溯源列，消除“新增 1 个文件就全源重建”（P1）

**涉及文件**：[src/lib/usage-store.ts](../src/lib/usage-store.ts)、[src/lib/dsh-incremental.ts](../src/lib/dsh-incremental.ts)、[src/lib/claude-incremental.ts](../src/lib/claude-incremental.ts)、[src/lib/qoder-incremental.ts](../src/lib/qoder-incremental.ts)、[src/lib/codex-incremental.ts](../src/lib/codex-incremental.ts)、[src/lib/wholefile-incremental.ts](../src/lib/wholefile-incremental.ts)

#### 4.5.1 Schema v7 迁移设计（Additive + 安全回填）
```sql
ALTER TABLE usage_records ADD COLUMN source_file TEXT;
CREATE INDEX IF NOT EXISTS idx_usage_records_harness_source_file
  ON usage_records(harness, source_file);
```
- **迁移策略**：
  - `SCHEMA_VERSION` 从 `6` 升至 `7`；
  - 对已有记录的 `source_file` 允许暂为 `NULL`（**不在迁移时强制清空全部游标引发一次性漫长全量重建**）：
    - 只要某来源发生一次文件删除/重写且命中 `source_file IS NULL` 的历史记录，才退回一次 `replace_source` 顺便补齐该来源全部 `source_file`；
    - 对于**纯新增文件**（日常 99% 的文件集变化场景），不需要历史记录有 `source_file`——新文件直接以 `source_file = file.filePath` 增量写入即可！
  - 因此升级到 v7 后**首次启动零重建卡顿**，后续新开对话立刻享受 O(1) 增量导入。

#### 4.5.2 文件集变更分级处理策略

| 文件变化类型 | 现行行为 | 优化后行为 | 正确性边界保障 |
| --- | --- | --- | --- |
| **新增会话文件**（DSH / Claude / Qoder / CodeBuddy / WorkBuddy / KCode / Antigravity / PiDesktop / StepCode） | 丢弃全部游标 → 整源 `fullImport` | **仅解析新增文件**，结果按现有 `usage_dedup`（first-wins）过滤后增量 `UPSERT`，追加新游标 | 新会话文件天然带有新 sessionId/requestId；若罕见包含与既有文件重复的 ID，已有 `usage_dedup` 保持先见者不覆盖 |
| **已有文件正常追加** | 增量读新增区间，但回读全库再全表重写 | 仅解析增量区间，仅返回增量 `upserts` 与该文件新游标（0 回读其他文件记录） | 沿用现有 64B 尾部指纹 + Claude 256KB 回看窗口 + DSH parserState |
| **单文件删除** | 整源 `fullImport` | 若该来源已有 `source_file` 且被删文件记录未与其他文件碰撞去重键，直接 `deleteSourceFiles: [path]` + `deletedCursorPaths: [path]`；否则退回单来源 `replace_source` | 删除带跨文件副本的旧文件时自动回退重算 winner，不丢有效记录 |
| **单文件截断/重写** | 整源 `fullImport` | 若该文件记录全部带 `source_file` 且无跨文件碰撞，局部删除该 `source_file` 后单文件重读替换；否则退回单来源 `replace_source` | 同上 |
| **Codex 新增文件** | 整源 `fullRebuild` | 若新文件无父子跨文件冲突，加入 `toParse` 按现有依赖图增量解析（仅加载其直接 `parentThreadId` 依赖，复用缓存父时间线）；仅当新文件恰好作为已有已导入子文件的父候选时触发关联重算或 `replace_source` | 严格维持 Codex “宁可暂缓也不双算”与 bounded fork 校验 |
| **伴随全局文件变更 / Parser 升级**（如 KCode `projects.json`/`config.toml`、`PARSER_VERSION`） | 整源 `fullImport` | 保持单来源 `replace_source`（不牵连其他 12 个来源） | 全局项目名/模型别名映射必须整源重贴 |

#### 4.5.3 目录发现与冷导入并发化
- **并发 `discover*`**：将 DSH（393 文件）、Qoder（954 文件）、Claude（106 文件）、KCode（56 文件）、WorkBuddy（63 文件）、Antigravity（21 文件）等 `discover*` 中的串行 `await stat(filePath)` 与子目录 `readdir` 改为基于 `mapBounded(..., 16)` 的有界并发（最终按 `filePath` 排序保持确定性顺序），Windows 上目录发现耗时预计降低 **60%–75%**。
- **并发 `fullImport`**：为 `dsh-incremental.ts`、`claude-incremental.ts`、`qoder-incremental.ts` 的冷导入/重建路径补齐 `mapBounded(..., FILE_IO_CONCURRENCY)`（保持文件序串行去重语义不变），并消除 `qoder-incremental.ts` 对 `state.json` 的二次读取（在 `attachQoderStateRecords` 时同步产出游标指纹）。
- **Antigravity 去重 `stat`**：[src/lib/antigravity.ts](../src/lib/antigravity.ts#L114-L188) 中 `transcriptPath()` 已调用 `stat(filePath)`，直接返回 `{ filePath, metadata }`，避免外层再 `stat` 一次。

### 4.6 常驻可回收扫描 Worker（P2）

**涉及文件**：[src/lib/usage-sync.ts](../src/lib/usage-sync.ts)、[src/lib/usage-scan-worker.cjs](../src/lib/usage-scan-worker.cjs)、[src/lib/usage-worker-entry.ts](../src/lib/usage-worker-entry.ts)

1. **协议从“一次性退出”改为“请求-响应长驻”**：
   - `usage-scan-worker.cjs` 启动后只加载一次 `usage-worker-entry.ts` 并持有一个常驻 `UsageStore` 实例，通过 `parentPort.on("message", { id, harness })` 顺序处理同步请求并回传 `{ id, type: "complete" | "error", ... }`；
   - `usage-sync.ts` 保留现有 `inFlight` / `inFlightHarness` 单飞与排队语义不变；
   - 每次同步不再支付 120 ms 的 `new Worker` + TS 二次解析 + `validateSchema` + `initializeModelPricing` 开销（直接省去 **~150–250 ms/轮**）。
2. **内存有界与容错机制**：
   - **空闲自动回收**：上次同步完成超过 **5 分钟**（可由环境变量 `USAGE_WORKER_IDLE_MS` 配置，默认 300,000 ms）无新请求时，优雅通知 worker 关闭 `store` 并退出，释放堆内存（调用 `.unref()` 不阻止 Next 进程退出）；
   - **轮换上限**：连续执行 N 轮（如 60 轮）或执行过 `replace_source` 大内存重建后，在该轮响应后主动优雅回收，下轮按需重建，防止 V8 堆水位滞留；
   - **超时与异常兜底**：单轮超时仍调用 `worker.terminate()` 并置空句柄，下次请求自动拉起新 worker；
   - **热重载兼容**：在开发模式（`NODE_ENV === "development"`）下可默认关闭常驻或缩短 TTL，避免修改 reader 代码后旧 worker 缓存旧模块。

### 4.7 宽范围聚合查询优化（P2）

**涉及文件**：[src/lib/usage-query.ts](../src/lib/usage-query.ts)、[src/lib/first-token.ts](../src/lib/first-token.ts)、[src/lib/usage-store.ts](../src/lib/usage-store.ts)

#### 4.7.1 SQL 层立即可落地的优化（无需新表，`range=all` 预期 1,143 ms → < 250 ms，`stats` 485 ms → < 180 ms）
1. **合并 `firstTokenMedians` 为单次扫描 + 去掉重复排序**：
   - `buildUsageView()` 中 `summary` 与 4 个 `groups` 共享同一 `WHERE` 过滤条件：
     - 将 5 次 SQL 合并为 **1 次**：
       ```sql
       SELECT harness, provider, model, project, first_token_ms
       FROM usage_records
       WHERE <where> AND first_token_ms IS NOT NULL AND status = 'success'
       ORDER BY first_token_ms
       ```
     - 单趟遍历结果集，直接向全局与 4 个维度的 `precise: number[]` / `estimated: number[]` 桶 `push`——由于 SQL 已按 `first_token_ms ASC` 排好序，各桶天然升序，**直接调用 `medianOfSorted()`，彻底省去 5 次全量传输、5 次中间对象包装和 5 次 `Array.sort()`**（预计省去 **~450–550 ms**）。
   - `todaySummary` 仅在 `filters.range === "today"` 且无 `project/provider/model/billing` 筛选时直接复用 `summary`，否则再单独查询。
2. **消除冗余查询与冗余扫描**：
   - `filteredCount` 直接取 `summary.requests`，省去 1 次 `SELECT COUNT(*)`；
   - `queryGroups()` 中，4 个维度各自执行“主聚合”和“`has_credit = 1` 按 harness 聚合”共 8 条 SQL：
     - 对于 `harness` 维度本身，主聚合按 `harness` 分组后已包含 `credits` 和 `has_credit`，**完全不需要第二条 `creditRows` SQL**；
     - 对于 `provider`/`model`/`project` 维度，可在单次 `GROUP BY column, harness` 中产出全部聚合字段，再在 JS 内存按 `column` 合并（SQL 从 8 条降为 **4 条**，且各来源数 ≤ 13，内存合并耗时 < 1 ms），预计再省 **~150–200 ms**。
   - `facets` 内存缓存：下拉选项只依赖 `(revision, harness, provider)`，在 `UsageStore` 内维护小容量 LRU/Map（上限 64 项，仅当 `revision` 变化时自动失效），同一代次切时间范围/切模型/切项目时 `facets` **0 ms**。
3. **`buildStatsView()` 减少一半全表扫描**：
   - `daily` 与 `monthly` 原本各自执行 2 条全表 `strftime(..., 'localtime')` SQL（共 4 条）；
   - 改为只查 `daily`（保留原始 `successful` 计数），在内存中按 `day.slice(0, 7)` 直接 rollup 汇总出 `monthly`（含 `creditsByHarness` 与 `cacheableInputTokens`），零误差且直接省去 2 次全表扫描（约 **130–160 ms**）；
   - `monthlyModels` 在 `dailyModelsTruncated === false` 时同理直接从 `dailyModels` 内存 rollup，再省 1 次全表扫描（`buildStatsView` 从 7 条 SQL 降为 **3–4 条**）。

#### 4.7.2 面向 10 万+ 记录的可选进阶预案：日级物化预聚合表
若后续数据量继续增长至 10–30 万条、即使优化 SQL 后 `range=all` 仍超过 300 ms，可平滑演进：
- 新增预聚合表 `usage_daily_rollups(day_utc_or_local, harness, provider, model, project, billable, requests, tokens, ...)`（注：按本地时区日桶或小时桶维护，时区变化时触发重建）；
- 随 P1 的 `commitDeltas` 增量维护变更行所属桶，使 `range=all` / `30d` 与 `/api/usage/stats` 的趋势和分组查询稳定在 **< 20 ms**；
- 首字时间中位数作为非可加指标，仍保留原始表按过滤条件单趟读取（或在明细表上建立部分索引 `CREATE INDEX idx_usage_records_first_token ON usage_records(timestamp_ms, first_token_ms) WHERE first_token_ms IS NOT NULL AND status = 'success'` 加速覆盖扫描）。

---

## 5. 分阶段实施路线图

建议按 **3 个独立可验收的阶段** 推进，每阶段都能单独合并、单独回归测试、并产出可量化提速：

| 阶段 | 包含项目 | 改动范围 | 预估风险 | 预期收益 |
| --- | --- | --- | --- | --- |
| **Phase 1（P0：快赢止血）** | 1. 定价查找记忆化 + 按需回填<br>2. Devin `row_id` 增量 + ZCode/OpenCode 元数据短路<br>3. 停止热路径覆写 37.5 MB 遗留快照 + 游标差量写入 | `model-pricing.ts`<br>`usage-store.ts`<br>`usage-http.ts`<br>`devin-incremental.ts`（新）<br>`devin-usage.ts` / `zcode.ts` / `opencode.ts`<br>`usage-scanner.ts` | **低**（不改 SQLite 主表结构、不改增量引擎核心） | 无变化刷新 **3.1s → <1.1s**<br>有变化刷新 **5.8s → ~3.2s**<br>WAL **78MB → <15MB** |
| **Phase 2（P1：增量落库治本）** | 4. `commitDeltas` 增量提交 + 增量云同步投影 diff + `revision` 增量判定<br>5. Schema v7 `source_file` 溯源列，消除“新增文件全源重建” + 并发 `discover`/`fullImport` | `usage-store.ts`（v6→v7）<br>`usage-scanner.ts`<br>`cloud/dto.ts` / `cloud/store.ts`<br>10 个增量 reader + `wholefile-incremental.ts` | **中**（涉及提交协议与 10 个 reader 返回结构适配） | 无变化刷新 **<450ms**<br>小增量刷新 **<550ms**<br>单源刷新 **<300ms**<br>新开会话 **14–35s → <600ms** |
| **Phase 3（P2：常驻 Worker 与查询加速）** | 6. 常驻可回收扫描 Worker<br>7. `usage-query.ts` 单趟中位数、合并分组 SQL、`monthly` rollup、`facets` 缓存 | `usage-sync.ts`<br>`usage-scan-worker.cjs`<br>`usage-worker-entry.ts`<br>`usage-query.ts`<br>`first-token.ts` | **低–中**（Worker 生命周期需重点测超时/回收/并发） | 无变化刷新 **<150ms**<br>小增量刷新 **<250ms**<br>`range=all` **1,143ms → <250ms**<br>`stats` **485ms → <180ms** |

---

## 6. 验证、测试与回滚方案

### 6.1 自动化回归与专项测试要求

除全量运行 `npm run lint`、`npm run typecheck`、`npm run build`、`npm test` 外，各阶段必须新增/覆盖以下专项测试：

1. **Phase 1（P0）**：
   - `model-pricing.test.ts`：`createModelPricingResolver` 对精确匹配、大小写、命名空间/日期/思考后缀、前缀匹配与未命中负缓存的结果，与原 `findModelPricing` 100% 一致；
   - `devin-incremental.test.ts`：冷导入、文件/WAL 未变化 0 查询、新增 assistant 行增量追加、compaction 同 `request_id` 副本 first-wins 去重、库清空/重建后自动回退全扫；
   - `usage-store.test.ts` & `api/usage/route.test.ts`：验证热路径不写 37.5 MB 快照的同时，`GET /api/usage` 返回的 JSON 与 `X-Usage-Revision` 仍与原快照逐字段一致；验证 `new UsageStore()` 无价格变更时不重复执行全表回填。
2. **Phase 2（P1）**：
   - **冻结真实数据等价性回归**：同一份冻结多来源副本上，对比“全量旧 reader”与“增量冷导入 → 追加 → 新开会话文件 → 删除单文件 → 单文件截断重写 → 单来源刷新”后的全部 `usage_records`、`usage_sources`、`usage_dedup`，逐条逐字段全等；
   - **成本语义回归**：修改某模型价格后触发新同步，已入库记录成本保持不变，新增记录使用新价格，未定价记录在价格补齐后正常回填；
   - **云同步回归**（`usage-store-cloud.test.ts`）：增量 `upsert` / `delete` / `replace_source` 产生的 `cloud_outbox` 事件序列、`record_key` 与 `payload_hash` 与全量 `computeCloudDiff` 完全等价；
   - **Schema v6 → v7 迁移测试**：验证从 v6 既有库无损升级、无需全量重建、已有记录保留且新增文件即刻走增量。
3. **Phase 3（P2）**：
   - **Worker 生命周期测试**（`usage-sync.test.ts`）：多轮复用同一 worker、空闲 TTL 后自动退出并按需重建、单轮超时强杀后下轮自动恢复、并发全量与单来源排队行为不变；
   - **查询口径等价性测试**（`usage-query.test.ts`）：对全部筛选组合（`today`/`7d`/`30d`/`all`/`custom` × `harness`/`project`/`provider`/`model`/`billing`），断言优化后的 `buildUsageView` 与 `buildStatsView` 输出与现有 JS 参照实现（`summarizeRecords` / `groupRecords` / `collectFirstTokenMedians`）逐字段相等。

### 6.2 性能验收方法

每完成一个 Phase，使用同一份隔离拷贝的真实数据库与冻结日志副本复测以下 6 项指标，并将实测前后数值记录回进度台账：

1. 无变化刷新耗时（连续 5 次取中位数）；
2. 单文件追加 1–5 条记录的刷新耗时；
3. 新增 1 个会话文件时的刷新耗时；
4. 点击「仅同步单个 Harness」的耗时；
5. `GET /api/usage/query?range=all` 与 `GET /api/usage/stats` 耗时；
6. 连续运行 30 分钟后的 WAL 文件大小与 Next.js 服务进程 `privateBytes` 内存波动范围。

### 6.3 风险与回滚边界

- **Phase 1 & Phase 3** 均不修改 SQLite schema，若出现异常可直接按提交回滚代码，零数据兼容风险。
- **Phase 2（Schema v6 → v7）** 仅向 `usage_records` 增加可空列 `source_file` 与单条索引，属于纯 additive 变更：
  - 实施前应备份 `.data/usage.sqlite`；
  - 若需临时排查任何来源的增量差异，可保留清空单个 harness `session_log_sync` 触发单源 `replace_source` 的恢复路径；
  - 升级完成后执行一次 `PRAGMA wal_checkpoint(TRUNCATE)`，回收历史 78 MB WAL 磁盘占用。
