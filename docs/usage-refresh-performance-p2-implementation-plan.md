# Token 用量统计刷新性能优化 — Phase 2（P1：增量落库治本）实施修改方案

> 创建日期：2026-12-12  
> 适用项目：`y-token-panel`（基于 Phase 1 里程碑提交 `1aeabdb`）  
> 上级方案：[usage-refresh-performance-optimization-plan.md](./usage-refresh-performance-optimization-plan.md)（§4.4、§4.5、§5、§6）  
> 目标里程碑：Phase 2（P1：增量落库治本）—— 完成后独立 `/gate` 审查/复核/校验通过，单里程碑单提交

---

## 1. 目标与量化验收指标

Phase 1（P0，`1aeabdb`）已完成定价记忆化、按需回填、Devin `row_id` 增量、ZCode/OpenCode 头字节短路、消除 37.5 MB 遗留快照热路径写入和游标差量写入。  
Phase 2（P1）从架构根因上消除两类 O(N) 瓶颈：

1. **消除 `commitSnapshot` 全量读库、全量哈希、整表 `DELETE + INSERT` 与全量云投影比对**：将扫描 → 提交链路重构为按来源的增量协议 `HarnessSyncDelta` + `UsageStore.commitDeltas()` + 增量云同步 `enqueueCloudDelta()`；单来源同步（`onlyHarness`）不再读取/触碰其余 12 个来源。
2. **Schema v6 → v7 引入 `source_file` 溯源列，消除“新增 1 个会话文件就全源重建”**：新增文件仅解析新文件并增量写入；安全范围内支持单文件删除/重写局部更新；同步将各来源 `discover*` 与 `fullImport` 并发化，消除 Qoder `state.json` 双读与 Antigravity 双 `stat`。

### 1.1 目标性能指标（以 53,433 条 / 1,896 文件本机基线为参照）

| 场景 | Phase 1 后状态 | Phase 2 目标 |
| --- | --- | ---: |
| 无变化刷新（`POST /api/usage/sync`） | < 1,100 ms（仍需读库 5.3 万行 + 全量 Hash） | **< 450 ms**（0 读库、0 定价、0 Hash） |
| 小增量刷新（追加 1–10 条记录） | ~3,200 ms（整表 DELETE + 5.3 万 INSERT） | **< 550 ms**（仅写变更行） |
| 单来源刷新（`onlyHarness`） | ~2,800 ms | **< 300 ms**（O(单来源)） |
| 新开 1 个会话文件的刷新 | ~14–35 s+（触发整源全量重建） | **< 600 ms**（仅读该新文件） |
| SQLite WAL 稳态大小 | < 15 MB | **< 5 MB** |

### 1.2 不可突破的正确性与兼容边界

1. **统计口径零漂移**：冻结样本上“全量旧 reader”与“冷导入 → 追加 → 新增会话文件 → 删除单文件 → 单文件截断/重写 → 单来源刷新”后的全部 `usage_records`、`usage_sources`、`usage_dedup` 逐条逐字段完全一致。
2. **cc-switch 成本语义不变**：已有非空成本的历史记录在内容未变时（含 `incremental` 更新、`deleteSourceFiles` 后同 ID 重写、`replace_source` 单源重建）必须保留原 `pricing_model` 与各项成本；只有未定价记录或成本输入变化时重新计算。
3. **原子性与错误隔离不变**：记录变更、去重账本、游标推进/删除、来源摘要、`usage_snapshots`/`usage_sync_state` 与云同步 Outbox 必须在同一个 `BEGIN IMMEDIATE ... COMMIT` 事务内提交；全量扫描中单个来源失败时直接不提交该来源 delta，自动保留其上次成功数据与游标（0 读 0 写）。
4. **云同步事件完全等价**：`enqueueCloudDelta()` 产出的 `(harness, record_key)`、`payload_hash`、`upsert`/`delete` 事件及排序与全量 `computeCloudDiff()` 逐条等价；同一轮先删后插（单文件重写）同 ID 且 payload 未变时不得产生多余的 delete+upsert 噪声。
5. **向后兼容**：保留既有 `commitSnapshot()`、`scanUsageForStorage()` 与各 `read*UsageIncremental()` 导出（通过轻量适配层复用新 `read*UsageDelta()`），确保既有单测与遗留 `GET /api/usage` 100% 兼容；生产 worker（`usage-worker-entry.ts`）切换到纯 Delta 路径。
6. **升级零重建卡顿**：Schema v6 → v7 迁移为纯 additive 变更，**禁止**在迁移时清空 `session_log_sync`。

---

## 2. 分模块详细修改设计

按 **模块 A（Schema v7 + `commitDeltas`）→ 模块 B（增量云同步）→ 模块 C（Delta 协议 + 13 来源适配 + 并发发现）→ 模块 D（Worker 切换 + 回归测试）** 顺序推进。

---

### 模块 A：Schema v6 → v7 与 `UsageStore.commitDeltas()`

**涉及文件**：`src/lib/usage-store.ts`、`src/lib/incremental-core.ts`

#### A.1 Schema v6 → v7 迁移（`src/lib/usage-store.ts`）

1. 将 `SCHEMA_VERSION` 从 `6` 升至 `7`。
2. 在新建数据库建表语句的 `usage_records` 中增加可空列 `source_file TEXT`，并新增索引：
   ```sql
   CREATE INDEX IF NOT EXISTS idx_usage_records_harness_source_file
     ON usage_records(harness, source_file);
   ```
3. 在 `migrate()` 中 `if (version === 5)` 之后新增 `if (version === 6)` 事务块：
   ```ts
   if (version === 6) {
     this.db.exec("BEGIN IMMEDIATE");
     try {
       this.addColumnIfMissing("usage_records", "source_file", "TEXT");
       this.db.exec(
         `CREATE INDEX IF NOT EXISTS idx_usage_records_harness_source_file
          ON usage_records(harness, source_file)`,
       );
       this.db.exec(
         `INSERT INTO usage_schema_migrations (version, applied_at)
          VALUES (7, ${Date.now()})
          ON CONFLICT(version) DO NOTHING`,
       );
       this.db.exec("PRAGMA user_version = 7");
       this.db.exec("COMMIT");
       version = 7;
     } catch (error) {
       this.db.exec("ROLLBACK");
       throw new Error(`用量数据库迁移到 v7 失败，已回滚: ${errorMessage(error)}`, {
         cause: error,
       });
     }
   }
   ```
   - **关键约束**：不删除 `session_log_sync`，历史记录的 `source_file` 允许暂为 `NULL`。
   - `validateSchema()` 中：`usage_records` 必需列列表加入 `"source_file"`，并校验索引 `idx_usage_records_harness_source_file` 存在。
   - `mapRecordRow()` **不**把 `source_file` 暴露到 `UsageRecord` 对象上，确保 `GET /api/usage` 与前端类型逐字段不变。

#### A.2 面向 Delta Reader 的 O(delta) 辅助查询方法（`src/lib/usage-store.ts`）

为避免增量 reader 为少数变化记录读取全表，新增以下轻查询方法（统一按 500 项分批处理 `IN (...)`，避免触及 SQLite 绑定参数上限）：

1. `hasNullSourceFile(harness: HarnessId): boolean`  
   `SELECT 1 FROM usage_records WHERE harness = ? AND source_file IS NULL LIMIT 1`（走 `idx_usage_records_harness_source_file` 覆盖索引，O(1)）。
2. `readNormalizedRecordsByIds(harness: HarnessId, ids: readonly string[]): Map<string, UsageRecord>`  
   仅按需读取指定 `record_id`（如 Claude 增量补齐 `claudeCandidateImproves` 只需查本轮变更窗口解析出的几条 ID）。
3. `readNormalizedRecordsBySession(harness: HarnessId, sessionId: string): UsageRecord[]`  
   供 Qoder 变化 `state.json` 按单个会话查询已有 JSONL 记录，无需加载全部 Qoder 记录。
4. `readSessionProjects(harness: HarnessId): Map<string, string[]>`（或 `Map<string, Set<string>>`）  
   `SELECT DISTINCT session_id, project FROM usage_records WHERE harness = ?`，供 PiDesktop / Antigravity 在 O(会话数) 内检查项目改名，未改名时 0 记录读取。
5. `readRecordIdsBySourceFiles(harness: HarnessId, sourceFiles: readonly string[]): string[]`  
   供兼容层 `materializeIncrementalResult` 使用。
6. `filterExistingDedupKeys(harness: HarnessId, keys: readonly string[]): Set<string>`  
   仅查询候选 `dedup_key` 是否已存在，替代 `getDedupKeys(harness)` 的全表拉取。

#### A.3 单记录无分配校验（`src/lib/usage-store.ts`）

抽取 `validateRecordForStorage(record: UsageRecord): void` 与 `validateSourceSummaryForStorage(summary)`：
- 直接逐字段做有限数/整数校验，**去掉**原 `validateUsageForStorage` 里每条记录构造 `Object.entries({...})` 临时对象的写法；
- `commitDeltas()` 只校验本轮 `upserts` 与 `replace_source.records`（无变化轮 0 次校验）。

#### A.4 `HarnessSyncDelta` 协议类型定义（`src/lib/incremental-core.ts` / `src/lib/usage-store.ts`）

```ts
export type HarnessSourceSummary = Omit<UsageSource, "harness" | "recordCount">;

export interface DeltaRecordEntry {
  record: UsageRecord;
  sourceFile: string | null;
  /**
   * - "if_missing"（默认）：first-wins，若 (harness, record.id) 已在 usage_dedup 或 usage_records 存在则跳过
   * - "always"：同 ID 已存在时按新记录更新（用于 Claude 块补齐、整读型变化文件、Qoder state.json、项目标签重贴）
   */
  overwrite?: "if_missing" | "always";
}

export type HarnessSyncDelta =
  | {
      mode: "unchanged";
      harness: HarnessId;
      /** 仍携带当前来源摘要；仅当与 usage_sources 不一致时才更新并递增 revision */
      sourceSummary: HarnessSourceSummary;
      /** 可选：如 Devin 无新增 usage 行但推进了文件戳/maxRowId，仅差量更新游标，不递增 revision */
      changedCursors?: UsageSessionLogState[];
    }
  | {
      mode: "incremental";
      harness: HarnessId;
      upserts: DeltaRecordEntry[];
      /** 单文件删除/重写时按 (harness, source_file) 精确删除旧记录与对应 dedup */
      deleteSourceFiles: string[];
      /** 按 (harness, record_id) 精确删除（如 Qoder state.json 补差取消） */
      deleteRecordIds: string[];
      sourceSummary: HarnessSourceSummary;
      changedCursors: UsageSessionLogState[];
      deletedCursorPaths: string[];
    }
  | {
      mode: "replace_source";
      harness: HarnessId;
      records: Array<{ record: UsageRecord; sourceFile: string | null }>;
      sourceSummary: HarnessSourceSummary;
      cursors: UsageSessionLogState[];
      /** 来源级重建、换库或不可用时为 true；同库刷新无换库（如 ZCode/OpenCode）时为 false */
      resetDedup: boolean;
    };

export interface IncrementalDeltaResult {
  delta: HarnessSyncDelta;
  stats: IncrementalStats;
}
```

#### A.5 `UsageStore.commitDeltas(deltas, now, syncedAt)` 事务流程（`src/lib/usage-store.ts`）

在单个 `BEGIN IMMEDIATE ... COMMIT` 事务内执行（同一批次不允许重复 `harness`）：

1. **前置校验**：
   - 在写事务外，对所有 `incremental.upserts`（先 `canonicalRecord` 规范化）和 `replace_source.records` 运行 `validateRecordForStorage()`，并校验游标范围合法性（`fileSize >= 0`, `cursorOffset >= 0`, `cursorOffset <= fileSize`）。
2. **延迟构建定价解析器**：
   - 仅当至少有一条记录需要新算成本时才懒初始化 `let resolver: ModelPricingResolver | undefined`（无变化轮 0 查询 `model_pricing`）。
3. **零变化快速路径**：
   - 读取 `previousSnapshot = SELECT revision, content_hash FROM usage_snapshots WHERE id = 1`、`current = this.statusRow()` 与 `existingSources = this.getSourceRows()`。
   - 若 `previousSnapshot` 存在，且所有 `deltas` 均为 `mode === "unchanged"`，且所有 `delta.sourceSummary` 与 `existingSources.get(delta.harness)`（`scannedFiles`, `skippedFiles`, `source`, `sourceAvailable`）完全一致：
     - 若存在 `delta.changedCursors`，仅执行差量游标 `UPSERT`；
     - 用原 `revision`、`content_hash`、更新后的 `syncedAt` / `durationMs` 写约 200B 的 `usage_snapshots.response_json`（保持同 revision 更新 `syncedAt` 语义）与 `usage_sync_state`；
     - `COMMIT` 并返回 `{ revision, changed: false, recordCount, syncedAt }`。
4. **逐 Delta 局部写库（只触碰本轮传入的 harness，绝不整表 `DELETE`）**：
   - 维护本轮云同步收集器：
     - `cloudUpserts: Map<string, UsageRecord>`（key 为 `${harness}\u0000${record.id}`）
     - `cloudDeletes: Map<string, { harness: HarnessId; id: string; timestamp: number }>`
     - `cloudReplacedHarnesses: Array<{ harness: HarnessId; records: UsageRecord[] }>`
   - 维护 `let dataChanged = previousSnapshot === undefined;`

   - **分支 1：`mode === "unchanged"`**
     - 差量写入 `delta.changedCursors`（若有）。
     - 校验 `usage_sources`：若 `existingSources.get(harness)` 不存在或 `scannedFiles`/`skippedFiles`/`source`/`sourceAvailable` 变化，更新该行并置 `dataChanged = true`。

   - **分支 2：`mode === "incremental"`**
     - **Step 2a — 预读待删行的历史成本与旧记录（用于重写保成本与净变更判定）**：
       - 合并 `deleteSourceFiles`（`SELECT * FROM usage_records WHERE harness = ? AND source_file IN (...)`）与 `deleteRecordIds`（`SELECT * FROM usage_records WHERE harness = ? AND record_id IN (...)`）命中行，记入 `deletedRowsById: Map<string, RecordRow>`。
       - 若 `deletedRowsById.size > 0`：
         - **先删对应 `usage_dedup`**（`DELETE FROM usage_dedup WHERE harness = ? AND dedup_key IN (...)`），再删 `usage_records`（`DELETE FROM usage_records WHERE id IN (...)`）——防止文件重写时旧 `dedup_key` 阻塞同 ID 重插！
         - 将被删记录登记到 `cloudDeletes`（稍后若同 ID 被重新 upsert 会从中剔除）。
     - **Step 2b — 处理 `upserts`**：
       - 批内去重：`if_missing` 按先见保留，`always` 按后见覆盖（保留 `overwrite: "always"` 优先级高于 `"if_missing"`）。
       - 批量查询候选 `record_id` 在库中现存行 `existingRowsById`（不含刚在 2a 删除的），以及 `if_missing` 候选在 `usage_dedup` 中已存在的键集合 `existingDedupKeys`。
       - 逐条判定：
         - 若 `overwrite === "if_missing"` 且（`existingRowsById.has(id)` 或 `existingDedupKeys.has(id)`）：跳过（严格 first-wins）。
         - 若 `existingRowsById.has(id)`（必为 `always`）：
           - 用 `sameUsageRecord(canonical, mapRecordRow(existingRow, false))` 比较非成本字段：
             - 若完全相同：不视为变更，不写库也不发云事件（若仅 `existingRow.source_file === null && entry.sourceFile !== null`，可就地 `UPDATE usage_records SET source_file = ? WHERE id = ?` 静默补齐溯源列且不置 `dataChanged`）。
             - 若有变化：对比成本输入字段（`model`、6 个 token 列、`input_token_semantics`），未变且旧行 `total_cost_usd !== null` 时沿用旧成本（`withHistoricalCost`），否则用懒初始化的 `resolver` 重算；执行 `UPDATE usage_records SET ... WHERE id = ?` 并同步 `usage_dedup`，置 `dataChanged = true`，写入 `cloudUpserts` 并从 `cloudDeletes` 移除该键。
         - 若为新插入（不在 `existingRowsById`，包括 2a 刚删除后重写回来的记录）：
           - 若 `deletedRowsById.has(id)`，以旧行作为 `previousCost` 执行 `withHistoricalCost`（保留重写前已落库成本！）；否则用懒初始化 `resolver` 计算成本。
           - 执行 `INSERT INTO usage_records (..., source_file) VALUES (...)` 与 `INSERT INTO usage_dedup ... ON CONFLICT DO UPDATE SET record_row_id = excluded.record_row_id`。
           - 若 `!deletedRowsById.has(id)` 或 `!sameUsageRecord(canonical, mapRecordRow(deletedRow, false))`，置 `dataChanged = true`。
           - 将最终记录写入 `cloudUpserts` 并从 `cloudDeletes` 移除该键。
       - 若 `deletedRowsById` 中仍有未被 `upserts` 恢复的记录，置 `dataChanged = true`。
     - **Step 2c — 更新游标与 `usage_sources`**：
       - 按 `deletedCursorPaths` 删除 `session_log_sync` 对应行（`DELETE FROM session_log_sync WHERE harness = ? AND file_path IN (...)`）。
       - 对 `changedCursors` 执行差量 `UPSERT`（复用 N2 已优化逻辑，仅写实际变化的游标）。
       - 用 `SELECT COUNT(*) FROM usage_records WHERE harness = ?` 算出精确 `recordCount`，对比 `existingSources.get(harness)` 仅在变化或缺失时 `UPSERT usage_sources` 并置 `dataChanged = true`。

   - **分支 3：`mode === "replace_source"`**
     - 仅读取本来源旧行 `SELECT * FROM usage_records WHERE harness = ?`（绝不读其他 12 个来源！）。
     - 仅对本来源记录按 `withHistoricalCost` 保留历史成本，未定价/变化记录通过懒初始化 `resolver` 计价。
     - 对比本来源旧集合与新集合（逐 `record_id` 比较非成本字段是否完全一致 + 集合大小一致）：
       - 记 `recordsDiffer = ...`；
       - 仅当 `recordsDiffer || needsSourceFileBackfill || delta.resetDedup` 时才写本来源的 `usage_records`（`DELETE FROM usage_records WHERE harness = ?` + 批量 `INSERT`）；
       - 若 `delta.resetDedup`：先 `DELETE FROM usage_dedup WHERE harness = ?`，再为本来源记录插入 `usage_dedup`；
       - **关键**：仅当 `recordsDiffer` 时才置 `dataChanged = true` 并加入 `cloudReplacedHarnesses`（单次 `source_file` 回填或空 `resetDedup` 不伪造 `revision` 变化或云事件！）。
     - 清理并写入本来源游标（`DELETE FROM session_log_sync WHERE harness = ?` + 写入 `delta.cursors`）。
     - 对比并更新本来源 `usage_sources` 行（若有变化置 `dataChanged = true`）。

5. **事务内提交增量云同步**：
   - 若 `cloudUpserts.size > 0 || cloudDeletes.size > 0 || cloudReplacedHarnesses.length > 0`，调用 `this.enqueueCloudDelta({ upserts: Array.from(cloudUpserts.values()), deletes: Array.from(cloudDeletes.values()), replacedHarnesses: cloudReplacedHarnesses }, now)`（见模块 B）。

6. **更新 `usage_snapshots` 与 `usage_sync_state`**：
   - `revision = dataChanged ? (previousSnapshot?.revision ?? 0) + 1 : (previousSnapshot?.revision ?? 0)`；
   - `totalRecordCount = SELECT COALESCE(SUM(record_count), 0) FROM usage_sources`；
   - `contentHash = dataChanged ? \`delta-v7:${revision}\` : (previousSnapshot?.content_hash ?? \`delta-v7:${revision}\`)`；
   - 写入约 200B `snapshotMetaJson = JSON.stringify({ v: 1, sync })` 到 `usage_snapshots` 与 `usage_sync_state`，`COMMIT`。

---

### 模块 B：增量云同步投影比对（`enqueueCloudDelta`）

**涉及文件**：`src/lib/cloud/store.ts`、`src/lib/cloud/dto.ts`、`src/lib/usage-store.ts`

1. **`CloudSyncRepository` 新增两项局部查询（`src/lib/cloud/store.ts`）**：
   - `getProjectionForHarness(streamId: string, harness: HarnessId): Map<string, CloudProjectionEntry>`：  
     `SELECT harness, record_key, payload_hash, occurred_at FROM cloud_record_projection WHERE stream_id = ? AND harness = ?`
   - `getProjectionForKeys(streamId: string, harness: HarnessId, recordKeys: readonly string[]): Map<string, CloudProjectionEntry>`：  
     按 500 键分批 `SELECT ... FROM cloud_record_projection WHERE stream_id = ? AND harness = ? AND record_key IN (...)`
2. **`computeCloudDelta()`（`src/lib/cloud/dto.ts`）**：
   - 接收 `{ upserts: UsageRecord[], deletes: Array<{ harness: HarnessId; id: string }>, replacedHarnesses: Array<{ harness: HarnessId; records: UsageRecord[] }> }` 以及上述两个按需投影查询回调。
   - 对 `upserts`：调用现有 `prepareRecord()`，按 harness 分组批量查 `getProjectionForKeys()`，仅当 `existing?.payloadHash !== prepared.payloadHash` 时产出 `CloudUpsertEvent`。
   - 对 `deletes`：调用 `recordKeyFor(secret, item)`，按 harness 分组批量查 `getProjectionForKeys()`，仅当该键存在于投影中且未被本轮 `upserts` 覆盖时，使用投影里的 `entry.occurredAt` 与 `entry.payloadHash` 构造 `CloudDeleteEvent`（与 `computeCloudDiff` 第 88-104 行逐字段一致）。
   - 对 `replacedHarnesses`：每个 harness 仅查 `getProjectionForHarness(streamId, harness)` 后直接复用 `computeCloudDiff(records, harnessProjection, secret, uploadProject)`，合并进总 `upserts` / `deletes`。
   - 合并后用与 `computeCloudDiff()` 相同的排序函数 `(occurredAt, harness, recordKey)` 排序，返回 `{ upserts, deletes }`。
3. **`UsageStore.enqueueCloudDelta()`（`src/lib/usage-store.ts`）**：
   - 检查 `activeBinding` 与 `cloudSecretProvider()`（缺失时同原逻辑置 `needs_reauth`）；
   - 调用 `computeCloudDelta(...)` 并通过 `this.cloudSync.enqueueEvents(binding, [...diff.upserts, ...diff.deletes], now)` 原子入队。
   - **复杂度**：从 O(53,433) 降至 O(本轮变更条数)。

---

### 模块 C：13 个增量 Reader 切换 Delta 协议 + 新增文件增量 + 并发发现

**涉及文件**：
- 核心与扫描：`src/lib/incremental-core.ts`、`src/lib/usage-scanner.ts`
- 增量 reader：`src/lib/dsh-incremental.ts`、`src/lib/claude-incremental.ts`、`src/lib/qoder-incremental.ts`、`src/lib/qoder-state.ts`、`src/lib/codex-incremental.ts`、`src/lib/codex.ts`、`src/lib/wholefile-incremental.ts`、`src/lib/antigravity.ts`、`src/lib/antigravity-incremental.ts`、`src/lib/stepcode.ts`、`src/lib/stepcode-incremental.ts`、`src/lib/devin-incremental.ts`、`src/lib/sqlite-incremental.ts`

#### C.1 兼容适配器与并发常量（`src/lib/incremental-core.ts`）

1. 导出 `DISCOVER_IO_CONCURRENCY = 16`。
2. 导出 `materializeIncrementalResult(store: UsageStore, result: IncrementalDeltaResult): IncrementalUsageResult`：
   - 供各旧导出 `read*UsageIncremental(store)` 一行包装复用新 `read*UsageDelta(store)`，不破坏既有单测；
   - 生产扫描入口 `scanUsageDeltasForStorage()` 直接消费 `read*UsageDelta()`，**绝不调用** `materializeIncrementalResult`。

#### C.2 分级文件集变更处理（全部文件型来源统一规则）

对 `dsh-incremental.ts`、`claude-incremental.ts`、`qoder-incremental.ts`、`wholefile-incremental.ts`（覆盖 CodeBuddy / WorkBuddy / KCode / PiDesktop / Antigravity / StepCode）及 `codex-incremental.ts`，将原先的“文件集任何变化即 `fullImport`”升级为分级处理：

1. **冷导入 / 游标缺失 / 伴随文件变更 / 游标损坏**：
   - 保持单来源 `mode: "replace_source"`（仅影响该 1 个来源），每条记录携带 `sourceFile: file.filePath`。
2. **全部文件均未变化（0 新增、0 删除、0 变更）**：
   - 直接返回 `mode: "unchanged"`（**0 读库、0 正文读取、0 游标重传**）。
   - **特例守护**：
     - **PiDesktop**：仍轻查 `readPiDesktopProjectLabels()` 并与 `store.readSessionProjects("pidesktop")` 对比；仅当某个 session 的项目名真的改变时，按 `readNormalizedRecordsBySession` 加载该受影响 session 的记录并产出 `incremental`（`overwrite: "always"`）；未改名直接 `unchanged`。
     - **Antigravity**：将 `discoverAntigravityTranscripts` 查到的 `conversationId -> project` 与 `store.readSessionProjects("antigravity")` 对比；仅当有会话改名时局部更新受影响会话（或单源刷新），未改名直接 `unchanged`。
3. **新增会话文件（日常 99% 的文件集变更场景）**：
   - 不论 `hasNullSourceFile(harness)` 为 `true` 或 `false`，**均无需全源重建**！
   - 使用 `mapBounded(newFiles, FILE_IO_CONCURRENCY, ...)` 并发读取并解析新文件（**禁止**在并发回调内共享写 `seen`；在 `mapBounded` 返回后按文件序串行去重），每条记录附 `sourceFile: file.filePath`、`overwrite: "if_missing"`，连同新文件游标放入 `changedCursors`，返回 `mode: "incremental"`。
   - **Codex 专项规则**：
     - 当无文件删除/截断且仅有新增文件（或增长文件/deferred 重试）时，将 `newPaths` 并入 `toParse`；
     - 检查是否有任意 `newFile` 的 `threadId` / `leadingThreadId` 被某个**未在 `toParse` 中且已 `imported`** 的既有文件引用为 `parentThreadId`（新文件恰好是旧已导入子文件的父候选）：若命中则安全回退单来源 `replace_source`；
     - 其余 99% 场景（正常新开对话或正常子 fork）：仅解析 `toParse` + 按需补载其直接父依赖，新/变化文件记录标 `overwrite: "always"`、`sourceFile: file.filePath`，仅输出发生变化的游标到 `changedCursors`——**彻底消除 `store.readNormalizedRecords("codex")` 与全量重读**！
4. **已有文件正常追加（`file.size > previous.fileSize` 且 64B 尾部指纹通过）**：
   - **DSH**：仅读增量区间，产出 `upserts`（`overwrite: "if_missing"`, `sourceFile: file.filePath`），不再读全表 `readNormalizedRecords` 或全表 `getDedupKeys`。
   - **Claude**：读取至多 256KB 回看窗口 + 新增区间；仅按解析出的候选 ID 集合调用 `store.readNormalizedRecordsByIds("claude", candidateIds)` 执行 `claudeCandidateImproves`，只把真正新增或改进的记录放入 `upserts`（`overwrite: "always"`, `sourceFile: file.filePath`）。
   - **WholeFile（CodeBuddy / WorkBuddy / KCode / PiDesktop / Antigravity / StepCode）**：整读变化文件，产出 `upserts`（`overwrite: "always"`, `sourceFile: file.filePath`）。
   - **Qoder**：
     - JSONL 追加产出 `upserts`（`overwrite: "if_missing"`, `sourceFile: file.filePath`）并记录受影响的 `sessionId`；
     - 对本轮变化的 `state.json`（及有新增 JSONL 记录且存在 `state.json` 的会话），用 `store.readNormalizedRecordsBySession("qoder", sessionId)` 合并本轮新增记录后重算补差：需保留则放入 `upserts`（`overwrite: "always"`, `sourceFile: meta.filePath`），无需补差/解不开则放入 `deleteRecordIds`！
5. **单文件删除或截断/同尺寸重写（`file.size <= previous.fileSize` 或 64B 指纹失配）**：
   - **安全可局部处理的来源**（DSH、Claude、CodeBuddy、WorkBuddy、KCode、PiDesktop、Antigravity，单文件与会话 1:1 无跨文件 fork 副本）：
     - 若 `!store.hasNullSourceFile(harness)`：
       - 删除文件：加入 `deleteSourceFiles: [path]` 与 `deletedCursorPaths: [path]`；
       - 截断/重写文件：加入 `deleteSourceFiles: [file.filePath]`，整文件重读后产出 `upserts`（`sourceFile: file.filePath`, `overwrite: "always"`）与新游标；
     - 若 `store.hasNullSourceFile(harness)`（v6 升级后首次删改旧文件）：自动回退单来源 `replace_source`（顺便补齐该来源全部 `source_file`，之后即支持局部删改）。
   - **跨文件依赖来源**（StepCode 存在跨文件 `originSessionId` fork 副本；Codex 存在跨文件父子/分段依赖；Qoder JSONL 被 `state.json` 聚合依赖）：
     - 单文件删除或截断/重写时安全回退**单来源 `replace_source`**（绝不误删跨文件副本或破坏 `state.json` 汇总，且不牵连其余 12 个来源）；
     - Qoder 仅删除 `state.json`（JSONL 未删改）可直接 `deleteRecordIds: [qoderStateRecordId(sessionId)]` + `deletedCursorPaths`。
6. **SQLite 型来源（Devin / ZCode / OpenCode）**：
   - **Devin（`devin-incremental.ts`）**：
     - 文件/WAL/SHM 头短路命中 → `mode: "unchanged"`（0 打开库、0 读库）；
     - 锚点通过且 `maxRowId === previousState.lastRowId`（无新行，仅文件戳变化）→ `mode: "unchanged"` + `changedCursors: [newCursor]`（推进游标但不触发 `revision` 变化）；
     - 锚点通过且有新增行 → `mode: "incremental"`，`upserts`（`overwrite: "if_missing"`, `sourceFile: source`）+ `changedCursors: [newCursor]`（**不再读回全部 Devin 历史记录**）；
     - 锚点失配 / 冷导入 / 历史行被删 / 不可用 → `mode: "replace_source"`（`resetDedup: true`）。
   - **ZCode / OpenCode（`sqlite-incremental.ts`）**：
     - 文件/WAL/SHM 头短路命中 → `mode: "unchanged"`（0 读库）；
     - 有变化或不可用 → `mode: "replace_source"`（仅替换该 1 个来源，`resetDedup: sourceSwitched || !usage.sourceAvailable`）。

#### C.3 目录发现与冷导入并发化（§4.5.3）

1. **并发 `discover*`（`DISCOVER_IO_CONCURRENCY = 16` + 确定性路径排序）**：
   - `dsh-incremental.ts`（`discoverDshFiles`）
   - `qoder-incremental.ts`（`discoverQoderFiles`）
   - `claude-incremental.ts`（`discoverClaudeFiles`）
   - `wholefile-incremental.ts`（`discoverCodeBuddyFiles`、`discoverWorkBuddyFiles`、`discoverKcodeFiles`、`discoverPiDesktopFiles`）
   - `antigravity.ts`（`discoverAntigravityTranscripts`：同时修改 `transcriptPath()` 返回 `{ filePath, size, mtimeMs }`，消除第 175 行的重复 `stat()`）
   - `codex.ts`（`discoverCodexRolloutFiles`）与 `stepcode.ts`（`discoverStepCodeFiles`）
   - **强制要求**：所有并发 `discover*` 结束后按 `filePath` 升序排序（`a.filePath.localeCompare(b.filePath)`），保证全量/重建时跨文件 first-wins 顺序完全确定。
2. **并发 `fullImport` + 消除 Qoder `state.json` 双读**：
   - `dsh-incremental.ts`、`claude-incremental.ts`、`qoder-incremental.ts` 的 `fullImport` 全部改用 `mapBounded(..., FILE_IO_CONCURRENCY, ...)` 并发读解析，返回后再按文件序串行做 `seen` 去重与游标组装；
   - `qoder-incremental.ts` + `qoder-state.ts`：`fullImport` 中用 `mapBounded` 一次性将每个 `state.json` 读取到 `Buffer`（只读 `0..meta.size`），直接用同一份 `Buffer` 解密生成补差记录并计算 `stateCursor` 的 `tailFingerprint`，彻底消除原先 `attachQoderStateRecords` + `readRange` 的双读。

#### C.4 `scanUsageDeltasForStorage()`（`src/lib/usage-scanner.ts`）

新增 `scanUsageDeltasForStorage(store: UsageStore, onlyHarness?: HarnessId): Promise<{ deltas: HarnessSyncDelta[]; syncedAt: number }>`：
- **`onlyHarness !== undefined`（单来源刷新）**：只运行目标来源的 `read*UsageDelta(store)`，直接返回 `{ deltas: [result.delta], syncedAt: Date.now() }`——**完全不读也不提交另外 12 个来源**；失败直接抛出。
- **全量刷新**：`Promise.allSettled` 并行运行 13 个来源的 `read*UsageDelta(store)`：
  - 成功来源的 `delta` 收入 `deltas`；
  - 失败来源打印错误日志并**省略**（不放入 `deltas`，`commitDeltas` 自动原样保留其库内记录、来源摘要、dedup 与游标）；
  - 全部 13 个来源均失败时抛出 `firstError`。
- 保留原 `scanUsageForStorage()` 导出（供旧单测兼容）。

---

### 模块 D：Worker 切换与回归测试验收

#### D.1 Worker 入口切换（`src/lib/usage-worker-entry.ts`）

将第 24-25 行切换为 Delta 路径：
```ts
const { deltas, syncedAt } = await scanUsageDeltasForStorage(store, harness);
return store.commitDeltas(deltas, Date.now(), syncedAt);
```

#### D.2 必须新增的专项回归测试

| 覆盖目标 | 测试文件 | 必测场景与断言 |
| --- | --- | --- |
| **Schema v6 → v7 迁移** | `src/lib/usage-store.test.ts` | 构造真实 v6 库（含已有记录与 `session_log_sync` 游标），用新 `UsageStore` 打开：验证升级到 `user_version = 7`、`source_file` 列与索引存在、**原有游标未被清空**、原有记录保留；随后用 `commitDeltas` 新增一条带 `sourceFile` 的记录，验证历史行未受影响且新行写入 `source_file` |
| **`commitDeltas` 核心语义** | `src/lib/usage-store.test.ts` | 1) 全 `unchanged` 轮不递增 `revision`、更新 `syncedAt`；2) `incremental` 新增/更新/删除只影响目标 harness，其余 harness 行与 rowid 不动；3) `if_missing` 遵守 `usage_dedup` first-wins，`always` 无变化时不触发 `changed=true`；4) 改价后 `always` 更新非成本字段、`deleteSourceFiles` 重写同内容记录、`replace_source` 重建均保留历史成本（cc-switch 语义）；5) 单来源 `deltas: [singleDelta]` 不触碰其他来源；6) 首次空库即使全 `unchanged` 也正确初始化 `usage_snapshots` 与 `has_snapshot = 1` |
| **云同步 Delta 等价性** | `src/lib/usage-store-cloud.test.ts` | 同一序列操作（冷导入 → 增量新增 → 更新 → 单文件重写[1条未变+1条改+1条删] → 单文件删除 → `replace_source`）下，对比 `commitDeltas` 产出的 `cloud_outbox` 事件与 `cloud_record_projection` 状态，与全量 `commitSnapshot` + `computeCloudDiff` 完全等价；验证单文件重写中未变记录不产生多余 delete+upsert |
| **新增文件零全源重建** | `dsh-incremental.test.ts`、`claude-incremental.test.ts`、`qoder-incremental.test.ts`、`wholefile-incremental.test.ts`、`codex-incremental.test.ts` | 1) 冷导入 2 个历史文件并 `commitDeltas`；2) 新增第 3 个会话文件：断言 `stats.rebuilds === 0`、`stats.unchangedFiles === 2`、旧文件 0 字节读取、仅新文件被解析，最终库内记录与全量 reader 逐条逐字段一致；3) 单文件删除 & 单文件截断/重写：验证 `source_file` 完备时局部生效（`rebuilds === 0`，跨文件来源安全回退单源 `replace_source`），且最终库内记录与全量 reader 全等 |
| **PiDesktop / Antigravity 改名与 Qoder state.json** | `wholefile-incremental.test.ts`、`antigravity-incremental.test.ts`、`qoder-incremental.test.ts` | 1) PiDesktop / Antigravity 文件未变但项目名变更时正确更新受影响记录；未改名时返回 `unchanged`（0 读库）；2) Qoder JSONL 新增导致同会话 `state.json` 补差变化或归零时正确更新/删除补差记录 |
| **Devin / SQLite Delta 路径** | `devin-incremental.test.ts`、`sqlite-incremental.test.ts` | 1) Devin 无变化返回 `unchanged`；仅文件戳推进但 `maxRowId` 未增返回 `unchanged` + `changedCursors`；有新增行返回 `incremental` 且只含新增记录；2) ZCode/OpenCode 未变返回 `unchanged`，有变化返回 `replace_source` |
| **单来源扫描与错误隔离** | `src/lib/usage-scanner.test.ts` | 1) `scanUsageDeltasForStorage(store, "dsh")` 只扫描并返回 1 个 delta，不调用其他来源且不读库中其他来源记录；2) 全量扫描中 1 个来源抛错时被安全省略、其余来源正常提交且失败来源数据与游标保持不动 |

---

## 3. 验收命令与性能复测

开发完成后在 `C:\Users\YXLMz\code\y-token-panel` 执行全部验证（不做 git 提交，留待 `/gate` 审查/复核/校验通过后统一提交本里程碑）：

```powershell
# 1. 定向测试（全部增量 reader + store + cloud + scanner）
npx vitest run src/lib/usage-store.test.ts src/lib/usage-store-cloud.test.ts src/lib/usage-scanner.test.ts src/lib/dsh-incremental.test.ts src/lib/claude-incremental.test.ts src/lib/qoder-incremental.test.ts src/lib/codex-incremental.test.ts src/lib/wholefile-incremental.test.ts src/lib/antigravity-incremental.test.ts src/lib/stepcode-incremental.test.ts src/lib/devin-incremental.test.ts src/lib/sqlite-incremental.test.ts src/lib/cloud/dto.test.ts

# 2. 全量测试（除 AGENTS.md 记录的 4 条 Windows 既有失败外全部通过）
npm test

# 3. 静态检查与生产构建
npm run lint
npm run typecheck
npm run build
```
