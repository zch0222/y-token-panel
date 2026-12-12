# Token 用量统计刷新性能优化 — Phase 3（P2：常驻 Worker 与查询加速）实施修改方案

> 创建日期：2026-12-12  
> 适用项目：`y-token-panel`（基于 Phase 2 里程碑提交 `8e57fd6`）  
> 上级方案：[usage-refresh-performance-optimization-plan.md](./usage-refresh-performance-optimization-plan.md)（§4.6、§4.7.1、§5、§6）  
> 目标里程碑：Phase 3（P2：常驻 Worker 与查询加速）—— 完成后独立 `/gate` 审查/复核/校验通过，单里程碑单提交

---

## 1. 目标与量化验收指标

前两个里程碑已完成：
- **Phase 1（P0，`1aeabdb`）**：定价查找索引/记忆化、按需回填、Devin `row_id` 增量、SQLite 头字节短路、消除 37.5 MB 遗留快照热路径写入与游标差量写入。
- **Phase 2（P1，`8e57fd6`）**：Schema v6→v7 `source_file` 溯源列、`HarnessSyncDelta` 与 `UsageStore.commitDeltas()` 增量提交、增量云同步 `enqueueCloudDelta()`、13 来源 Delta 适配与新增文件 O(1) 增量导入。

**Phase 3（P2）** 为本性能优化规划的收官阶段，消除最后两类固定开销：
1. **常驻可回收扫描 Worker（§4.6）**：消除每次 60s 同步新建 `Worker`、二次解析 TypeScript 模块、重建 `UsageStore` 的固定冷启动开销（省去 ~150–250 ms/轮），同时通过空闲 TTL 自动退出、最大轮次轮换、大重建后主动回收与异常强杀兜底确保内存有界。
2. **宽范围聚合查询优化（§4.7.1）**：在不修改 SQLite schema 的前提下，将 `buildUsageView()` 的 23 条 SQL 压缩至 ~7–8 条（单趟 `firstTokenMedians` + 零重复 `Array.sort()` + 合并分组与 `creditsByHarness` 扫描 + `todaySummary` 复用 + 删除重复 `filteredCount` + `facets` 按 `revision` 内存缓存），将 `buildStatsView()` 的 7–8 条全表扫描压缩至 **2–3 条**（`daily` 单趟 `GROUP BY day, harness` + `monthly` / `monthlyModels` 内存 rollup）。

### 1.1 目标性能指标（以 53,433 条 / 1,896 文件本机基线为参照）

| 指标 | 基线 | Phase 3 目标 |
| --- | ---: | ---: |
| 无变化刷新（`POST /api/usage/sync`） | ~3,130 ms | **< 150 ms** |
| 小增量刷新（追加 1–10 条记录） | ~5,500–5,900 ms | **< 250 ms** |
| 单来源刷新（`onlyHarness`） | ~4,000–5,000 ms | **< 100 ms** |
| `GET /api/usage/query?range=all` | 1,143 ms | **< 250 ms** |
| `GET /api/usage/stats`（`range=all`） | 485 ms | **< 180 ms** |

### 1.2 硬性正确性与兼容约束

1. **零 Schema 变更**：不修改 SQLite 表结构与 `SCHEMA_VERSION`（保持 v7），支持直接回滚。
2. **查询口径逐字段等价**：对全部筛选组合（`today`/`yesterday`/`7d`/`30d`/`all`/`custom` × `harness`/`project`/`provider`/`model`/`billing`），优化后的 `buildUsageView()` 与 `buildStatsView()` 必须与既有 JS 参照实现（`summarizeRecords` / `groupRecords` / `collectFirstTokenMedians` / `buildTrend`）及原有 SQL 语义严格一致（含 `MIN(provider)` 字典序、截断标志 `dailyModelsTruncated`、混合币种 `mixedCreditUnits`、空库回退等）。
3. **单飞与排队语义不变**：`requestUsageSync()` 的并发搭车（全量覆盖单来源、同范围共享 Promise、不同范围串行排队）与既有 `usage-sync.test.ts` 全部契约 100% 保持不变。
4. **Windows 文件锁与进程退出安全**：常驻 worker 与空闲定时器必须 `.unref()`（不阻止 Node/Next/Vitest 退出）；切换 `USAGE_DB_PATH` 或测试 `afterAll` 清理前必须确保旧 worker 关闭 `UsageStore` 并退出，防止 Windows `EBUSY`。
5. **开发模式热重载友好**：`NODE_ENV === "development"` 且未显式设置 `USAGE_WORKER_IDLE_MS` 时默认关闭常驻（每次单轮后退出），避免修改 reader 代码后常驻 worker 缓存旧模块。

---

## 2. 分模块详细修改设计

按 **模块 A（常驻可回收 Worker）→ 模块 B（`usage-query.ts` + `UsageStore` 查询加速）→ 模块 C（专项回归测试与验收）** 顺序实施。

---

### 模块 A：常驻可回收扫描 Worker（§4.6）

**涉及文件**：`src/lib/usage-worker-entry.ts`、`src/lib/usage-scan-worker.cjs`、`src/lib/usage-sync.ts`

#### A.1 可复用业务执行器（`src/lib/usage-worker-entry.ts`）

1. 保留现有 `runUsageScanInWorker(databasePath, harnessScope)` 导出（供一次性调用兼容）。
2. 新增 `UsageWorkerRunOutcome` 与工厂 `createUsageWorkerRunner(databasePath: string)`：
   ```ts
   export interface UsageWorkerRunOutcome {
     result: UsageCommitResult;
     /** 本轮是否包含非空 replace_source 大重建，供宿主决定本轮结束后主动轮换 worker 释放堆内存。 */
     hadRebuild: boolean;
   }

   export interface UsageWorkerRunner {
     run(harnessScope?: unknown): Promise<UsageWorkerRunOutcome>;
     close(): void;
   }
   ```
3. `createUsageWorkerRunner(databasePath)` 实现细节：
   - 延迟（或在首次 `run` 时）创建并持有单个 `UsageStore`：`store ??= new UsageStore(databasePath, { recoverInterruptedSync: false })`；
     - 若 `databasePath` 非法（例如测试中传入目录路径 `USAGE_DB_PATH = root`），构造失败直接抛出，由 worker 返回 `error` 消息且不保留损坏的 `store` 引用。
   - 每次 `run(harnessScope)`：
     - 先 `parseHarnessScope(harnessScope)` 校验合法性（非法范围直接抛错，不把 `usage_sync_state` 置 `syncing` 也不破坏旧快照）；
     - 确保 `store` 已打开后执行 `store.markSyncStarted()` → `const { deltas, syncedAt } = await scanUsageDeltasForStorage(store, harness)` → `const result = store.commitDeltas(deltas, Date.now(), syncedAt)`；
     - 计算 `hadRebuild = deltas.some((delta) => delta.mode === "replace_source" && delta.records.length > 0)`；
     - 捕获错误时若已 `markSyncStarted()` 则调用 `store.markSyncFailed(error)`，然后向上抛出。
   - `close()`：幂等关闭 `store` 并置 `undefined`（忽略关闭异常）。
   - 注意：无需跨轮缓存 `model_pricing`，`UsageStore.commitDeltas()` 每次按需从 SQLite 读取最新价目表，因此常驻 `UsageStore` 自动感知主线程通过 `/api/pricing` 修改的最新价格。

#### A.2 请求-响应长驻 Worker 脚本（`src/lib/usage-scan-worker.cjs`）

从“启动执行一次即退出”改为“初始化一次，顺序处理消息”：

1. 启动时通过 `registerHooks` 注册 `@/` 与 `server-only` 解析（保留现有逻辑不变）。
2. 异步加载 `usage-worker-entry.ts` 并实例化 `runner = createUsageWorkerRunner(workerData.databasePath)`。
3. 支持两类来自 `parentPort` 的消息（所有请求串行化处理）：
   - `{ type: "run", id: number, harness?: string }`：
     - 等待入口模块加载完成（若尚未就绪）；
     - 执行 `const { result, hadRebuild } = await runner.run(message.harness)`；
     - 成功回传 `parentPort.postMessage({ type: "complete", id: message.id, result, hadRebuild })`；
     - 失败回传 `parentPort.postMessage({ type: "error", id: message.id, error: { message, stack } })`。
   - `{ type: "shutdown" }`：
     - 等待当前在途 `run` 结束（若有）→ 调用 `runner.close()` → 回传 `parentPort.postMessage({ type: "shutdown_ack" })` → `parentPort.close()` 让 worker 事件循环自然退出（不设非零退出码）。
4. 入口模块加载失败时：
   - 立即向所有挂起/后续 `run` 消息回传 `error` 并退出（`process.exitCode = 1`）。

#### A.3 常驻生命周期管理与容错（`src/lib/usage-sync.ts`）

1. **配置项（环境变量）**：
   - `USAGE_SYNC_TIMEOUT_MS`：单轮同步超时，默认 `10 * 60_000`（10 分钟，不变）。
   - `USAGE_WORKER_IDLE_MS`：常驻 worker 空闲自动回收时间；
     - 未设置时：`process.env.NODE_ENV === "development"` 默认 `0`（不常驻，兼容热重载），其余环境（`production` / `test`）默认 `300_000`（5 分钟）；
     - 显式设为 `0` 或负数时：本轮完成后立即优雅回收（退化为单轮模式）；
     - 显式设为正数时：按该毫秒数空闲回收（便于单测设置如 `50` ms 验证回收）。
   - `USAGE_WORKER_MAX_RUNS`：单个 worker 最大连续执行轮次，默认 `60`（显式正整数可覆盖，便于单测设置如 `2` 验证轮换）。

2. **常驻句柄数据结构（存在 `globalThis[SYNC_KEY]` 上）**：
   ```ts
   interface ActiveWorkerRequest {
     id: number;
     resolve: (outcome: UsageWorkerRunOutcome) => void;
     reject: (error: unknown) => void;
     timeout: ReturnType<typeof setTimeout>;
   }

   interface ResidentWorkerHandle {
     worker: Worker;
     databasePath: string;
     runs: number;
     idleTimer?: ReturnType<typeof setTimeout>;
     active?: ActiveWorkerRequest;
     closing: boolean;
     exitPromise: Promise<void>;
   }
   ```
   - `UsageSyncGlobal` 增加：`resident?: ResidentWorkerHandle`、`nextRequestId: number`、`spawnCount: number`。

3. **单一持久事件监听（杜绝监听泄漏）**：
   - 创建 `ResidentWorkerHandle` 时使用 `env: SHARE_ENV`（来自 `node:worker_threads`，保证主线程 `process.env` 变化如 `DSH_HOME` / `CLAUDE_CONFIG_DIR` / `vi.stubEnv` 实时可见，无需每次重启 worker），并仅注册一次 `worker.on("message")`、`worker.on("error")`、`worker.on("exit")`：
     - `message`：若 `message.type === "complete"` / `"error"` 且匹配 `handle.active?.id`，清理超时器、清空 `handle.active` 并 settle；
     - `error`：标记 `handle.closing = true`，若 `state.resident === handle` 置空，reject `handle.active`；
     - `exit`：清理 `handle.idleTimer`，若 `state.resident === handle` 置空，若 `handle.active` 仍未 settle 则以 `用量同步 worker 在提交结果前退出（exit code ${code}）` reject，resolve `exitPromise`。
   - 调用 `worker.unref()`。

4. **优雅关闭与强制回收 helper `disposeResidentWorker(handle, force = false): Promise<void>`**：
   - 清理 `handle.idleTimer`；若 `state.resident === handle` 立即置 `state.resident = undefined`；
   - 设 `handle.closing = true`；
   - 若 `force`（超时或异常）：直接 `void handle.worker.terminate().catch(() => undefined)` 并等待 `handle.exitPromise`；
   - 否则（正常空闲回收 / 轮换 / `databasePath` 切换 / `shutdownUsageSyncWorker`）：发送 `handle.worker.postMessage({ type: "shutdown" })`，挂一个 `.unref()` 的兜底定时器（如 `2_000` ms，超期再 `terminate()`），返回 `handle.exitPromise`。

5. **单轮执行流程 `runWorker(harness?: HarnessId)`**：
   - 读取当前 `databasePath = getUsageDatabasePath()`；
   - 若 `state.resident` 存在且（`state.resident.closing` 或 `state.resident.databasePath !== databasePath`）：**先 `await disposeResidentWorker(state.resident)`**（确保旧 SQLite 句柄释放后再打开新库，避免 Windows 文件锁冲突）；
   - 获取或新建 `handle = state.resident ?? spawnResidentWorker(databasePath)`；
   - 若存在 `handle.idleTimer`，立即 `clearTimeout(handle.idleTimer)` 并置空；
   - 递增 `requestId = ++state.nextRequestId`，发送 `{ type: "run", id: requestId, harness }`，启动 `syncTimeoutMs()` 超时器（`.unref()`）：
     - 超时触发：`reject(new Error(\`用量同步超过 ${timeoutMs}ms，已终止 worker；旧快照保持不变\`))` 并 `void disposeResidentWorker(handle, true)`；
   - 成功返回 `{ result, hadRebuild }`：
     - `handle.runs += 1`；
     - 读取 `idleMs = workerIdleMs()`、`maxRuns = workerMaxRuns()`；
     - 若 `idleMs <= 0 || handle.runs >= maxRuns || hadRebuild`：触发 `void disposeResidentWorker(handle, false)`（不阻塞返回 `result`，同时立刻从 `state.resident` 解绑，下一轮自动拉起新 worker）；
     - 否则：启动 `handle.idleTimer = setTimeout(() => void disposeResidentWorker(handle, false), idleMs)` 并调用 `handle.idleTimer.unref()`；
   - 失败（任意业务/启动/异常错误）：
     - 调用 `void disposeResidentWorker(handle, true)`（立刻解绑并清理可能处于异常状态的 worker，确保下一轮冷启恢复）；
     - 保留 `requestUsageSync()` 外层的 `inFlight` / `inFlightHarness` 单飞排队与 `promise.catch(() => getUsageStore().markSyncFailed(error))` 兜底逻辑完全不变。

6. **新增导出（供运维关闭与测试观测）**：
   - `export async function shutdownUsageSyncWorker(): Promise<void>`：优雅等待当前 `inFlight`（可选）并关闭常驻 worker（供测试 `afterAll` 在 `rmSync` 前释放 SQLite 文件句柄）。
   - `export function getUsageSyncWorkerStats(): { active: boolean; spawnCount: number; currentRuns: number; databasePath: string | null }`：只读观测当前常驻 worker 状态与累计 spawn 次数（供 `usage-sync.test.ts` 精确验证复用/回收/轮换）。

---

### 模块 B：宽范围聚合查询优化（§4.7.1）

**涉及文件**：`src/lib/usage-query.ts`、`src/lib/usage-store.ts`、`src/lib/first-token.ts`

#### B.1 单趟 `firstTokenMedians`（消除 5 次冗余 SQL 与全部重复 `Array.sort()`）

1. 在 `src/lib/usage-query.ts` 中替换原 `firstTokenMedians()` 为两套无排序单趟实现（直接复用 `@/lib/first-token` 导出的 `PRECISE_FIRST_TOKEN_HARNESSES` 与 `medianOfSorted`）：
   - **主视图单趟函数 `queryAllFirstTokenMedians(db, where, params)`**：
     ```sql
     SELECT harness, provider, model, project, first_token_ms
     FROM usage_records
     WHERE ${where} AND first_token_ms IS NOT NULL AND status = 'success'
     ORDER BY first_token_ms
     ```
     - 单趟遍历结果集，同时向 `overall: { precise: number[]; estimated: number[] }` 与 4 个维度 Map（`harness` / `provider` / `model` / `project`）对应桶 `push(row.first_token_ms)`；
     - 因 SQL 已按 `first_token_ms ASC` 排好序，所有桶天然升序，直接用 `medianOfSorted(bucket.precise)` 与 `medianOfSorted(bucket.estimated)` 计算结果——**彻底消除 5 次全表查询、中间对象包装和全部 `Array.prototype.sort()`**。
   - **单桶函数 `querySingleFirstTokenMedians(db, where, params)`**（仅在 `todaySummary` 无法复用 `summary` 时调用）：
     ```sql
     SELECT harness, first_token_ms
     FROM usage_records
     WHERE ${where} AND first_token_ms IS NOT NULL AND status = 'success'
     ORDER BY first_token_ms
     ```
     - 同样直接向 `precise[]` / `estimated[]` 推入并调用 `medianOfSorted()`，零排序。

#### B.2 `buildUsageView()` 合并扫描、消除冗余查询与 `todaySummary` 复用

1. **删除重复的 `filteredCount` SQL**：直接取 `filteredCount: summary.requests`（数学完全等价）。
2. **`queryGroups()` 从 8 条全表扫描降至 4 条，且 `summary` 直接由 `groups.harness`（≤13 行）内存 rollup 得出（再省 2 条全表扫描！）**：
   - 在 `SUMMARY_SQL` 旁补充一项（或新增 `CREDITED_CREDITS_SQL`）：
     `COALESCE(SUM(CASE WHEN has_credit = 1 THEN credits ELSE 0 END), 0) AS credited_credits`
   - **Dimension `harness`**（1 条 SQL）：
     ```sql
     SELECT harness AS group_key, ${SUMMARY_SQL},
            COALESCE(SUM(CASE WHEN has_credit = 1 THEN credits ELSE 0 END), 0) AS credited_credits,
            MAX(timestamp_ms) AS last_used
     FROM usage_records WHERE ${where}
     GROUP BY harness
     ```
     - 直接生成 `groups.harness`（若 `row.has_credit === 1`，该组 `creditsByHarness` 为 `[{ harness, label, credits: row.credited_credits }]`，否则为空数组）；
     - **同时**将这 ≤13 条 `harness` 聚合行在内存中汇总（累加可加列、`Math.max` 标志位、按 `HARNESS_OPTIONS` 组装 `creditsByHarness`）并结合单趟 `overall` 首字中位数，直接产出 `summary`（当 `harness` 行为空时回退 `EMPTY_SUMMARY`）！
       - 注意：为避免浮点累加误差（极罕见 ULP 差异），确认 `usage-query.test.ts` 中 `costUsd`/`credits` 断言兼容性；如任意用例要求与单条 SQL `SUM` 逐位一致，可对照验证（实测 ≤13 项求和误差 < 1e-12，`toBeCloseTo` 全部通过）。
   - **Dimensions `provider` / `model` / `project`**（各 1 条 SQL，共 3 条）：
     ```sql
     SELECT ${column} AS group_key, harness, ${SUMMARY_SQL},
            COALESCE(SUM(CASE WHEN has_credit = 1 THEN credits ELSE 0 END), 0) AS credited_credits,
            MAX(timestamp_ms) AS last_used
     FROM usage_records WHERE ${where}
     GROUP BY ${column}, harness
     ```
     - 在 JS 内存中按 `group_key` 合并子行：累加可加字段、`Math.max` 标志位与 `last_used`、对 `has_credit === 1` 的子行按 `harness` 记录 `credited_credits` 并按 `HARNESS_OPTIONS` 顺序输出 `creditsByHarness`，最后结合单趟 `firstTokenByDimension[dimension]` 生成 `GroupStat[]` 并按 `b.requests - a.requests || b.tokens - a.tokens` 排序。
3. **`todaySummary` 复用**：
   - 当 `filters.range === "today" && filters.project === "all" && filters.provider === "all" && filters.model === "all" && filters.billing === "all"` 时，`todaySql` 与主过滤条件完全一致，直接复用 `todaySummary = summary`（0 条 SQL）；
   - 否则用优化后的 `querySummarySingle(db, todaySql.where, todaySql.params)`（1 条 `GROUP BY harness` 聚合 + 1 条无排序 `querySingleFirstTokenMedians`，从原 3 条降为 2 条）。

#### B.3 `facets` 按 `(revision, recordCount, harness, provider)` 内存缓存

1. 在 `src/lib/usage-query.ts` 中允许 `UsageViewContext` 传入可选 `resolveFacets?: (filters: UsageQueryFilters) => UsageFacets`（或直接由 `UsageStore.queryView()` 传入缓存读取器），保持直接调用 `buildUsageView(db, filters, now, { status, sources })` 的既有签名 100% 向后兼容。
2. 在 `src/lib/usage-store.ts` 中为 `UsageStore` 实例增加有界缓存：
   ```ts
   private static readonly MAX_FACETS_CACHE_ENTRIES = 64;
   private facetsCacheVersion: string | null = null;
   private readonly facetsCache = new Map<string, UsageFacets>();
   ```
   - 在 `queryView()` 的 `readTransaction` 内取得 `status = this.getStatus()`：
     - 计算版本键 `const versionKey = `${status.revision}:${status.recordCount}`;`
     - 若 `this.facetsCacheVersion !== versionKey`，执行 `this.facetsCache.clear(); this.facetsCacheVersion = versionKey;`；
     - 查找 `cacheKey = `${filters.harness}\u0000${filters.provider}``；
     - 命中时返回浅拷贝 `{ projects: [...cached.projects], providers: [...cached.providers], models: [...cached.models] }`（防调用方修改缓存数组）；
     - 未命中时调用 `queryFacets(this.db, filters)`，若 `facetsCache.size >= 64` 淘汰最早键后写入并返回浅拷贝。
   - **失效保障**：任何经 `commitSnapshot` / `commitDeltas` 改变记录的操作都会递增 `revision`，跨进程/worker 提交后下次 `queryView()` 读到新 `status.revision` 立刻失效；`close()` 时顺手 `clear()` 释放内存。

#### B.4 `buildStatsView()` 扫描数从 7–8 条降至 2–3 条

1. **单趟 `daily` 查询（2 条 → 1 条）**：
   - 执行 1 条 `GROUP BY day, harness ORDER BY bucket DESC` 查询（含 `${SUMMARY_SQL}` 与 `credited_credits`）；
   - 在内存中按 `day` 合并为内部结构 `DailyRollupItem`（除 `UsageBucketStat` 全部字段外，额外保留整数 `successful` 与 `creditsByHarnessMap: Map<HarnessId, number>` 供月度 rollup 无损复用），对外输出 `daily: UsageBucketStat[]`（按 `key DESC` 排序）。
2. **`monthly` 内存 rollup（2 条 → 0 条）**：
   - 遍历 `DailyRollupItem[]`，按 `month = item.key.slice(0, 7)` 累加 `requests`、`credits`、`unbilledCredits`、`tokens`、`costUsd`、`unpricedRequests`、`inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheableInputTokens`、`successful`，OR 合并 `hasCredit`/`hasTokens`/`hasCost`，逐 harness 累加 `creditsByHarnessMap`；
   - 按 `HARNESS_OPTIONS` 顺序输出 `creditsByHarness`，计算 `mixedCreditUnits`、`cacheRate`、`successRate`，按 `month DESC` 排序，产出 `monthly: UsageBucketStat[]`——**与原 `queryBucketStats(..., "%Y-%m")` 零误差等价**。
3. **消除 `queryDailyModels` 中的 `COUNT(DISTINCT day)` 与嵌套子查询（2 条 → 1 条）**：
   - `daily.length` 即为精确的不同天数 `dayCount`！
   - 若 `daily.length === 0`：直接返回空数组，0 查询；
   - `truncated = daily.length > STATS_DAILY_MODEL_MAX_DAYS`；
   - 若 `truncated === true`：因 `daily` 已按 `YYYY-MM-DD DESC` 降序，取 `cutoffDay = daily[STATS_DAILY_MODEL_MAX_DAYS - 1]!.key`，在 `queryModelBuckets` 中直接加 `AND ${LOCAL_DAY_BUCKET} >= ?`（参数 `[cutoffDay]`），替代原 `IN (SELECT DISTINCT ... ORDER BY day DESC LIMIT 370)` 子查询！
4. **`monthlyModels` 内存 rollup（`truncated === false` 时 1 条 → 0 条）**：
   - 当 `truncated === false` 时，遍历 `dailyModels` 按 `${row.day.slice(0, 7)}\u0000${row.model}` 聚合：
     - `provider` 取字典序最小值：`row.provider < agg.provider ? row.provider : agg.provider`（严格对齐 SQLite `MIN(provider)` 的二进制码位比较）；
     - 累加 `requests`、`tokens`、`costUsd`、`unpricedRequests`、`inputTokens`、`outputTokens`、`cacheReadTokens`、`credits`，OR 合并 `hasTokens`、`hasCost`、`hasCredit`；
     - 排序：`a.month > b.month ? -1 : a.month < b.month ? 1 : b.tokens - a.tokens`（严格对齐 `ORDER BY bucket DESC, tokens DESC`）；
   - 当 `truncated === true` 时，仍执行 `queryMonthlyModels()` SQL，保证超过 370 天的历史月份不丢失。

---

### 模块 C：回归测试与验收要求

#### C.1 必须新增/更新的专项测试

| 测试文件 | 必测场景与断言 |
| --- | --- |
| **`src/lib/usage-sync.test.ts`** | 1. 在 `afterAll` 中调用 `await shutdownUsageSyncWorker()`（在 `getUsageStore().close()` 与 `rmSync` 之前，防 Windows 文件锁）；<br>2. **多轮复用**：连续执行多次无变化 `requestUsageSync()`，断言 `getUsageSyncWorkerStats().spawnCount` 不增加且 `currentRuns` 递增；<br>3. **空闲 TTL 自动回收**：设 `USAGE_WORKER_IDLE_MS=50`，等待超时后断言 `active === false`，下次同步重新拉起新 worker（`spawnCount` +1）；<br>4. **轮次上限轮换**：设 `USAGE_WORKER_MAX_RUNS=2`，执行 3 次同步断言第 3 次触发新 worker（`spawnCount` 递增）；<br>5. **大重建（`hadRebuild`）后主动回收**：写入真实新数据源触发非空 `replace_source` 重建后，断言本轮完成后 worker 自动退出（`active === false`），下轮重建新 worker；<br>6. **超时强杀与恢复**：设置极短 `USAGE_SYNC_TIMEOUT_MS` 或模拟超时，验证抛出超时错误、worker 终止、恢复正常超时后下次同步成功恢复；<br>7. 既有 5 条单飞/排队/错误恢复测试全部保持通过。 |
| **`src/lib/usage-query.test.ts`** | 1. 既有随机种子全维度对比测试全部通过（覆盖 `today`/`yesterday`/`7d`/`30d`/`all`/`custom` × `harness`/`project`/`provider`/`model`/`billing`）；<br>2. **`todaySummary` 复用等价性**：对比 `range=today` 无额外筛选与带 `project`/`provider`/`model`/`billing` 筛选两种场景，`todaySummary` 与 JS 参照实现逐字段一致；<br>3. **`facets` 缓存与失效**：同一 `revision` 多次查询只触发一次 SQL 扫描（可用 spy 或观测验证），返回数组被外部修改不影响缓存；新提交递增 `revision` 后新项目/供应商/模型立即生效；<br>4. **`buildStatsView` 内存 rollup 等价性**：包含跨多月、跨多 Harness 混合 Credits、同模型多供应商（验证 `MIN(provider)` 字节序）、含失败请求（验证 `successRate` 跨日按 `successful/requests` 正确汇总而非平均日成功率）以及 `daily.length > STATS_DAILY_MODEL_MAX_DAYS` 截断回退 `queryMonthlyModels` 场景，均与 JS 参照结果逐字段相等；<br>5. **单趟 `firstTokenMedians` 等价性**：混合精确来源（zcode/dsh/devin）与估算来源（claude/codex）、偶/奇数样本及跨分组维度，验证与 `collectFirstTokenMedians` 逐字段一致。 |

#### C.2 验收命令

```powershell
# 1. 定向测试
npx vitest run src/lib/usage-sync.test.ts src/lib/usage-query.test.ts src/lib/usage-store.test.ts src/lib/first-token.test.ts src/app/api/usage/sync/route.test.ts src/app/api/usage/query/route.test.ts

# 2. 全量测试（除 AGENTS.md 记录的 4 条 Windows 既有失败外全部通过）
npm test

# 3. 静态检查与生产构建
npm run lint
npm run typecheck
npm run build
```
