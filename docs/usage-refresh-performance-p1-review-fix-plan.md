# Phase 1（P0）刷新性能优化代码审查问题修复方案

> 创建日期：2026-12-12  
> 适用项目：`y-token-panel`（基线提交 `fb9237dfe159e4084c9af5eed29a10c3eb9935e1` 上的当前工作区改动）  
> 依据文档：[refuter.md](../agent-review/usage-refresh-performance-p1/refuter.md)（SEALED，ID `33a730c4e2f2`，依据 `reviewer@4034983b8a82`）、[reviewer.md](../agent-review/usage-refresh-performance-p1/reviewer.md)、[usage-refresh-performance-optimization-plan.md](./usage-refresh-performance-optimization-plan.md)  
> 执行对象：供开发实现与回归验收使用

---

## 1. 修复范围总览

复核员对审查员提交的全部候选完成验证，结果为 **8 项 Important（全部 CONFIRMED）+ 3 项 Nit + 1 项 Pre-existing**。本次修复覆盖 **全部 8 项 Important（必改）** 与 **3 项 Nit（低成本一并清理）**；Pre-existing 项按既有路线图留待 Phase 2。

### 1.1 必改项（Important，8 项）

| 编号 | 位置 | 问题摘要 | 核心修复策略 |
| --- | --- | --- | --- |
| **F1** | `src/lib/usage-store.ts:686-720` | 删除任意内置模型后，`initializeModelPricing()` 每轮先 `INSERT OR IGNORE` 复活再 `DELETE`，导致 `pricedUpserts >= 1` 恒真，P0 按需回填失效且每轮产生无效写事务 | 先读覆盖文件建 `deletedIds = new Set(file.deletedModelIds)`，seed 内置价目（及应用 `file.models`）时直接跳过已删模型；同步修复 `usage-store.test.ts:580` 未隔离 `Y_TOKEN_PANEL_DATA_DIR` |
| **F2** | `src/lib/usage-store.ts:714-719,838-843,875-880` | 价目表 `COMMIT` 后在事务外执行 `backfillMissingUsageCosts()`，中途崩溃/`SQLITE_BUSY` 导致重启后 `pricedUpserts === 0` 永久漏回填 | 抽取 `backfillMissingUsageCostsInTransaction()`，在 `initializeModelPricing()` / `syncLocalModelPricing()` / `updateModelPricingBatch()` 的同一 `BEGIN IMMEDIATE ... COMMIT` 事务内原子提交 |
| **F3** | `src/lib/sqlite-incremental.ts:119-120,160-163` | ZCode/OpenCode 切换数据库路径 `A → B → A` 时，A 的旧游标未清除且短路未校验 `row.source === databasePath`，短路误返回 B 的数据 | 短路分支增加 `row.source === databasePath` 校验；全量读分支固定 `resetCursors: true`，仅在确实换库（`existingRow !== undefined && existingRow.source !== databasePath`）时设 `resetDedup: true` |
| **F4** | `src/lib/devin-incremental.ts:229-298`<br>`src/lib/devin-usage.ts:215-231` | 对活跃外部 WAL 库 `sessions.db` 的多条 `SELECT` 未包裹在只读事务内且增量 SQL 缺少 `row_id` 上界，并发写入时游标与记录撕裂 | 打开只读库后用 `BEGIN`（DEFERRED 只读事务）包住整轮校验与查询、`finally` 安全 `ROLLBACK`；`DEVIN_INCREMENTAL_USAGE_SQL` 增加 `and m.row_id <= ?` 并传入 `maxRowId` |
| **F5** | `src/lib/devin-incremental.ts:100-113,226,295` | Devin 打开数据库或查询失败时 `skippedFiles` 写死为 `0`，偏离原全量 reader（`devin.ts:232,249` 返回 `1`）契约 | `unavailableResult(source, skippedFiles = 0)` 增加参数，打开失败与查询失败两处传入 `1` |
| **F6** | `src/lib/sqlite-incremental.ts:19-53,105-165`<br>`src/lib/devin-incremental.ts:46-98,173-211` | 仅比对主库与 `-wal` 的 `(size, mtimeMs)` 存在 WAL 同尺寸同 tick 覆写漏读窗口；且 `stamp === null` 在 `readFull()` 后补采游标 | 在 `SqliteFileStamp` 中补充主库 `24..28` 字节（`file change counter`）、`-wal` 前 32 字节头与 `-shm` 前 96 字节双副本校验的 `WalIndexHdr`（含 `iChange`/`mxFrame`），不可读/撕裂时放弃短路；移除读后补 `stat` |
| **F7** | `src/lib/usage-store.ts:743-759` | `compactLegacySnapshot()` 非原子读-解析-无条件覆写 `usage_snapshots`，并发 `commitSnapshot()` 时会用旧 `sync` 覆盖新快照 | 读取 `revision, updated_at, response_json`（SQL 加 `length(response_json) > 1000000`），解析后走条件 CAS `UPDATE ... WHERE id = 1 AND revision = ? AND updated_at = ? AND length(response_json) > 1000000`，仅 `changes > 0` 时截断 WAL |
| **F8** | `src/lib/usage-store.ts:216,728-736,755` | `busy_timeout = 5000` 下执行 `PRAGMA wal_checkpoint(TRUNCATE)` 在他连接持读/写锁时同步阻塞长达 5 秒 | 抽取 `tryTruncateWalNonBlocking()`，执行前临时 `PRAGMA busy_timeout = 0`，`finally` 恢复 `5000`，让持锁冲突时立刻返回 |

### 1.2 顺手清理项（Nit，3 项）

| 编号 | 位置 | 问题摘要 | 修复策略 |
| --- | --- | --- | --- |
| **N1** | `src/lib/devin-incremental.ts:265-267` | 增量追加记录未经过 `canonicalRecord()`，独立调用时键序与 DB 读回不一致 | 导入 `canonicalRecord`（`@/lib/incremental-core`），写入 `recordsById` 前统一包装 |
| **N2** | `src/lib/usage-store.ts:1245-1326` | `resetCursors === true` 删完游标后仍查一次必空 `SELECT`；同批重复 `filePath` 未更新 `existingCursors` Map | `!incremental.resetCursors` 时才查旧游标；每次 `upsertCursor.run` 后同步更新 `existingCursors.set(...)` |
| **N3** | `src/lib/model-pricing.test.ts:119-132` | `findModelPricing` 已委托给 `createModelPricingResolver().resolve()`，测试循环用前者作基准属于自比对 | 改为显式 golden 期望表（含受控前缀多候选取最短用例）直接断言 `matchedModelId`，另保留包装等价性断言 |

### 1.3 明确不纳入本次修复（Out of Scope）

以下项目维持现状，避免在修复分支扩大改动面：
- **[Pre-existing]** `src/lib/usage-store.ts:1117,1166-1223`：`changed === true` 时重算全表成本与整表重写，基线 `fb9237dfe` 已存在，按主设计方案 4.4.2 留待 Phase 2（`commitDeltas`）。
- **人工确认项（未获 Owner 决策前不动）**：
  1. `getSnapshotDocument()` 进程内缓存（若加须同时绑定 `revision` 与 `updated_at`/`syncedAt`）；
  2. `DEVIN_INCREMENTAL_USAGE_SQL` 是否改写为小 JSON 片段抽取；
  3. `.gitignore:55-56` 的 `agent-review/` 忽略项是否保留在本次提交中。

---

## 2. 分模块详细修复设计

按文件拆分为 4 个清晰单元，建议按 **模块 A → 模块 B → 模块 C → 模块 D** 顺序实施。

---

### 模块 A：`src/lib/usage-store.ts`（F1、F2、F7、F8 + N2）

#### A.1 常量与非阻塞 WAL 截断（F8）

1. 在文件顶部抽取常量：
   ```ts
   const BUSY_TIMEOUT_MS = 5000;
   ```
   将构造函数第 216 行改为：
   ```ts
   this.db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
   ```
2. 新增私有方法 `tryTruncateWalNonBlocking()`：
   ```ts
   /**
    * 在不等待其他连接释放读/写锁的前提下尝试截断 WAL。
    * 默认 busy_timeout=5000 会让 TRUNCATE 同步阻塞长达 5 秒，因此这里临时归零并在 finally 恢复。
    */
   private tryTruncateWalNonBlocking(): void {
     if (this.databasePath === ":memory:") return;
     this.db.exec("PRAGMA busy_timeout = 0");
     try {
       this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
     } catch {
       // 其他连接持锁或 WAL 不可访问时立刻返回，留待下一次启动重试。
     } finally {
       this.db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
     }
   }
   ```
3. `truncateWalIfLarge()` 改为检查 `statSync(`${this.databasePath}-wal`).size > 16 * 1024 * 1024` 后调用 `this.tryTruncateWalNonBlocking()`，并修正原方法注释（删除“其他连接占读锁时 checkpoint 是 no-op”的错误描述）。

#### A.2 `initializeModelPricing()` 与原子回填（F1 + F2）

1. 抽取无事务边界的内部回填方法：
   ```ts
   /** 在调用方已开启的写事务内回填未定价历史记录，确保价目变更与回填原子提交/回滚。 */
   private backfillMissingUsageCostsInTransaction(): number {
     const rows = this.db
       .prepare(
         `SELECT id, model, input_tokens, output_tokens, cache_read_tokens,
           cache_creation_tokens, cache_creation_1h_tokens, input_token_semantics
          FROM usage_records
          WHERE total_cost_usd IS NULL`,
       )
       .all() as unknown as Array<{
       id: number;
       model: string;
       input_tokens: number;
       output_tokens: number;
       cache_read_tokens: number;
       cache_creation_tokens: number;
       cache_creation_1h_tokens: number;
       input_token_semantics: "fresh" | "total";
     }>;
     if (rows.length === 0) return 0;
     const pricing = this.pricingRows();
     if (pricing.length === 0) return 0;
     const resolver = createModelPricingResolver(pricing);

     let updated = 0;
     const update = this.db.prepare(
       `UPDATE usage_records SET
         pricing_model = ?, input_cost_usd = ?, output_cost_usd = ?,
         cache_read_cost_usd = ?, cache_creation_cost_usd = ?, total_cost_usd = ?
        WHERE id = ?`,
     );
     for (const row of rows) {
       const resolved = resolver.resolve(row.model);
       if (!resolved?.parsed) continue;
       const cost = calculateUsageCost(
         {
           inputTokens: row.input_tokens,
           outputTokens: row.output_tokens,
           cacheReadTokens: row.cache_read_tokens,
           cacheCreationTokens: row.cache_creation_tokens,
           cacheCreation1hTokens: row.cache_creation_1h_tokens,
           inputTokenSemantics: row.input_token_semantics,
         },
         resolved.parsed,
       );
       update.run(
         resolved.matchedModelId,
         cost.inputCostUsd,
         cost.outputCostUsd,
         cost.cacheReadCostUsd,
         cost.cacheCreationCostUsd,
         cost.totalCostUsd,
         row.id,
       );
       updated += 1;
     }
     return updated;
   }
   ```
2. 保留公开方法 `backfillMissingUsageCosts(): number`（供外部直接调用）：
   ```ts
   backfillMissingUsageCosts(): number {
     this.db.exec("BEGIN IMMEDIATE");
     try {
       const updated = this.backfillMissingUsageCostsInTransaction();
       this.db.exec("COMMIT");
       return updated;
     } catch (error) {
       this.db.exec("ROLLBACK");
       throw error;
     }
   }
   ```
3. 重写 `initializeModelPricing()`（同时解决 F1 与 F2）：
   - 在开启 `BEGIN IMMEDIATE` 之前先读取 `const file = readModelPricingFile();`（避免磁盘 I/O 占住写锁），构建 `const deletedIds = new Set(file.deletedModelIds);`；
   - 在 `BUILTIN_MODEL_PRICING` 循环中跳过 `deletedIds.has(entry.modelId)`；
   - 在 `file.models` 循环中也跳过 `deletedIds.has(entry.modelId)`（防手改 JSON 同时存在同名覆盖与 tombstone 时先插后删）；
   - 执行 `DELETE FROM model_pricing WHERE model_id = ?` 清理数据库中可能已有的被删模型；
   - **在 `COMMIT` 之前**：`if (pricedUpserts > 0) this.backfillMissingUsageCostsInTransaction();`；
   - 任何异常统一 `ROLLBACK`，确保 `model_pricing` 写入与历史回填要么一起成功、要么一起回滚（重启必然重试）。
4. 同步加固另外两处同款门控（消除同类崩溃漏回填隐患）：
   - `syncLocalModelPricing()`（第 826-845 行）：同样建 `deletedIds = new Set(file.deletedModelIds)` 跳过 `file.models` 中已删项；将 `if (upserted > 0) this.backfillMissingUsageCostsInTransaction();` 移到 `COMMIT` 之前；
   - `updateModelPricingBatch()`（第 857-882 行）：将 `if (changed > 0) this.backfillMissingUsageCostsInTransaction();` 移到 `COMMIT` 之前，且放在 `updateModelPricingInFile(values)` **之前**执行（若回填抛错，数据库回滚且本地覆盖文件未被写入，避免 DB 与文件分裂）。

#### A.3 `compactLegacySnapshot()` 条件 CAS 更新（F7 + F8）

将第 743-759 行改为：
```ts
private compactLegacySnapshot(): void {
  if (this.databasePath === ":memory:") return;
  const row = this.db
    .prepare(
      `SELECT revision, updated_at, response_json
       FROM usage_snapshots
       WHERE id = 1 AND length(response_json) > 1000000`,
    )
    .get() as unknown as
    | { revision: number; updated_at: number; response_json: string }
    | undefined;
  if (!row) return;

  let compactJson: string;
  try {
    const parsed = JSON.parse(row.response_json) as unknown;
    if (!isPlainRecord(parsed) || !isPlainRecord(parsed.sync)) return;
    compactJson = JSON.stringify({ v: 1, sync: parsed.sync });
  } catch {
    // 旧快照损坏时保留原值，读取路径自行回退；不影响本次启动。
    return;
  }

  const result = this.db
    .prepare(
      `UPDATE usage_snapshots
       SET response_json = ?, updated_at = ?
       WHERE id = 1
         AND revision = ?
         AND updated_at = ?
         AND length(response_json) > 1000000`,
    )
    .run(compactJson, Date.now(), row.revision, row.updated_at);

  // 仅在本连接实际完成了压缩替换时截断 WAL；若并发 commitSnapshot 已抢先更新，保持无副作用。
  if (Number(result.changes) > 0) {
    this.tryTruncateWalNonBlocking();
  }
}
```
> 关键点：`SELECT` 与 `UPDATE` 之间不持写锁（避免解析 37.5 MB JSON 阻塞写事务），而 `UPDATE` 通过 `(revision, updated_at, length > 1000000)` CAS 保证绝不会覆盖并发新提交。

#### A.4 游标差量写入微调（N2）

在 `commitSnapshot()` 第 1245-1326 行：
1. 仅在 `!incremental.resetCursors` 时执行 `SELECT ... FROM session_log_sync WHERE harness = ?` 填充 `existingCursors`（当 `resetCursors === true` 时已 `DELETE` 全表，`existingCursors` 直接为空 `Map`）。
2. 在 `upsertCursor.run(...)` 之后立刻更新 `existingCursors`：
   ```ts
   existingCursors.set(cursor.filePath, {
     file_size: cursor.fileSize,
     mtime_ms: cursor.mtimeMs,
     cursor_offset: cursor.cursorOffset,
     parser_state_json: cursor.parserStateJson,
     tail_fingerprint: cursor.tailFingerprint,
     last_error: cursor.lastError,
   });
   ```

---

### 模块 B：`src/lib/sqlite-incremental.ts`（F3、F6）

#### B.1 轻量 SQLite 文件头 + WAL/SHM 版本字节校验（F6）

仅比对 `(size, mtimeMs)` 在 SQLite `PASSIVE` auto-checkpoint 后原位覆写 `-wal`（尺寸不变 + 同 NTFS mtime tick）时会漏读。需要补充读取固定偏移的少量头部字节（总计最多 132 字节、耗时 < 0.2 ms）：

1. **字节布局与判定规则**：
   - **主库文件头（offset `24`, length `4`）**：SQLite `file change counter`（每次 rollback 模式提交及每次 WAL checkpoint 写回页 1 均递增）。若主库文件 `< 28` 字节或读取失败，标 `shortCircuitable = false`。
   - **无 WAL 或空 WAL（`walSize === 0`）**：`walHeader = ""`、`shmHeader = ""`，只要主库 `change counter` 读取成功即 `shortCircuitable = true`。
   - **存在非空 WAL（`walSize > 0`）**：
     - 若 `walSize < 32`，标 `shortCircuitable = false`；
     - 读取 `-wal` 偏移 `0..32`（32 字节，含 `checkpoint seq`、`salt-1`、`salt-2`）；
     - 读取 `-shm` 偏移 `0..96`（96 字节，包含两份镜像 `WalIndexHdr`：bytes `0..48` 与 bytes `48..96`；其中 `iChange` 在 `8..12`、`isInit` 在 `12`、`mxFrame` 在 `16..20`、`aFrameCksum` 在 `24..32`，**每次 WAL 提交无论 `-wal` 是否扩容都会推进 `iChange`/`mxFrame`**）；
     - **一致性验证**（缺一不可，否则 `shortCircuitable = false`）：
       1. `-wal` 实际读满 32 字节；
       2. `-shm` 实际读满 96 字节；
       3. `shmBuf.subarray(0, 48).equals(shmBuf.subarray(48, 96))`（排除写者正在更新 `WalIndexHdr` 的撕裂瞬间）；
       4. `shmBuf[12] === 1`（`isInit === 1`，WAL-index 已初始化）。
     - 若 `-shm` 不存在（如崩溃未恢复或 `locking_mode=EXCLUSIVE`）或读取报错（`EACCES`/`EBUSY`/`ENOENT`），**不把库判为不可用**，而是将 `shortCircuitable = false`，跳过短路退回正常读库。

2. **数据结构更新**：
   ```ts
   export interface SqliteFileStamp {
     size: number;
     mtimeMs: number;
     walSize: number;
     walMtimeMs: number;
     /** 主库偏移 24..28（4 字节 file change counter）hex；未读到为空串。 */
     mainChangeCounter: string;
     /** -wal 偏移 0..32 hex；无 WAL 或不可读为空串。 */
     walHeader: string;
     /** -shm 偏移 0..48（经与 48..96 镜像比对校验）hex；无 WAL 或不可读为空串。 */
     shmHeader: string;
     /** 仅当主库（及非空 WAL 对应的 -wal/-shm）头部均完整校验通过时允许短路。 */
     shortCircuitable: boolean;
   }
   ```
   - 辅助读取函数 `readFileSlice(filePath: string, offset: number, length: number): Promise<Buffer | null>` 使用 `open(filePath, "r")` + `handle.read(buf, 0, length, offset)` + `finally { await handle.close(); }`，仅当 `bytesRead === length` 时返回 `buf`，否则返回 `null`（任何异常捕获返回 `null`）。
   - `sqliteStampFingerprint(stamp)` 将全部字段纳入 SHA-256：
     ```ts
     export function sqliteStampFingerprint(stamp: SqliteFileStamp): string {
       return createHash("sha256")
         .update(
           [
             stamp.size,
             stamp.mtimeMs,
             stamp.walSize,
             stamp.walMtimeMs,
             stamp.mainChangeCounter,
             stamp.walHeader,
             stamp.shmHeader,
           ].join(":"),
         )
         .digest("hex");
     }
     ```
   - `SqliteStampState` 版本升为 `v: 2`（含 `walSize`, `walMtimeMs`；完整头部摘要由 `tailFingerprint` 持有）。旧 `v: 1` 游标在 `parseStampState` 返回 `null`，自动平滑触发一次全量重读并升级为 `v: 2`，无需库迁移。
   - **严守“先采 stamp、后读库”不变式**：删除第 149 行 `const currentStamp = stamp ?? (await statSqliteFiles(databasePath));`。读前 `stamp === null` 或 `!stamp.shortCircuitable` 时，**不在 `readFull()` 之后补采游标**，改为返回 `cursors: []`（`resetCursors: true`），留待下一轮先采有效 `stamp` 再建游标。

#### B.2 路径切换 A → B → A 防串库与游标清理（F3）

修改 `readSqliteSourceIncremental()`：
1. 在函数前部读取既有来源行：
   ```ts
   const existingRow = store.getSourceRows().get(harness);
   ```
2. 短路判断（原第 111-136 行）增加两个守卫条件：
   - `stamp !== null && stamp.shortCircuitable`
   - `existingRow?.sourceAvailable === true && existingRow.source === databasePath`
   只有全部满足且 `(fileSize, mtimeMs, walSize, walMtimeMs, tailFingerprint)` 均一致时才短路返回缓存记录。
3. 全量读取成功后的事务返回（原第 148-164 行）：
   ```ts
   stats.fullFilesRead += 1;
   const cursors =
     stamp !== null && stamp.shortCircuitable
       ? [
           sqliteCursorState(
             harness,
             databasePath,
             stamp,
             sqliteParserState(stamp),
           ),
         ]
       : [];
   const sourceSwitched = existingRow !== undefined && existingRow.source !== databasePath;
   return {
     usage,
     transaction: {
       harness,
       resetCursors: true,
       resetDedup: sourceSwitched,
       cursors,
     },
     stats,
   };
   ```
   - `resetCursors: true`：彻底清理旧路径（如路径 A）残留在 `session_log_sync` 的游标；
   - `resetDedup: sourceSwitched`：仅当真正发生换库时重置 dedup 账本；同一路径仅文件时间戳变化且记录未变时保持 `resetDedup: false`，避免触发 `usage-store.ts:1163` 的无谓整表重写。

---

### 模块 C：`src/lib/devin-usage.ts` 与 `src/lib/devin-incremental.ts`（F4、F5、F6 联动 + N1）

#### C.1 `DEVIN_INCREMENTAL_USAGE_SQL` 增加 `row_id` 上界（F4）

修改 `src/lib/devin-usage.ts:215-231`：
```sql
export const DEVIN_INCREMENTAL_USAGE_SQL = `
  select
    m.row_id,
    m.session_id,
    m.node_id,
    m.created_at,
    m.chat_message,
    s.working_directory,
    s.model as session_model
  from message_nodes m
  join sessions s on s.id = m.session_id
  where m.row_id > ?
    and m.row_id <= ?
    and json_valid(m.chat_message)
    and json_extract(m.chat_message, '$.role') = 'assistant'
    and json_extract(m.chat_message, '$.metadata.metrics') is not null
  order by m.created_at asc, m.row_id asc
`;
```

#### C.2 `readDevinUsageIncremental()` 只读事务快照与全部守卫（F4 + F5 + F6 + N1）

1. **`unavailableResult` 契约对齐（F5）**：
   ```ts
   function unavailableResult(source: string, skippedFiles = 0): IncrementalUsageResult {
     return {
       usage: {
         harness: "devin",
         records: [],
         scannedFiles: 0,
         skippedFiles,
         source,
         sourceAvailable: false,
       },
       transaction: { harness: "devin", resetCursors: true, resetDedup: true, cursors: [] },
       stats: emptyIncrementalStats(),
     };
   }
   ```
   - 打开 `DatabaseSync` 失败（原第 226 行）：`return unavailableResult(source, 1);`
   - 查询阶段异常（原第 295 行）：`return unavailableResult(source, 1);`
   - `fileStoreActive`、文件不存在、`stamp === null`、`node:sqlite` 不可用：保持默认 `0`（与 `src/lib/devin.ts` 完全一致）。

2. **短路守卫与版本升级（F3 防御 + F6 联动）**：
   - 将 `DevinCursorState.v` 升为 `2`（旧 `v: 1` 游标自动 miss 一次并无缝刷新为含头字节指纹的 `v: 2`）；
   - 短路判断增加 `stamp.shortCircuitable`、`previous.tailFingerprint !== null` 以及 `row?.sourceAvailable && row.source === source`；
   - 生成游标时：若 `!stamp.shortCircuitable`（如读取瞬间 `-shm` 正在撕裂写），仍保存 `DevinCursorState`（保留 `lastRowId`/`nodeCount` 以便下轮继续走 O(1) `row_id` 增量），但将游标的 `tailFingerprint` 置为 `null`，确保下轮不会跳过打开库校验。

3. **只读事务包裹整轮查询（F4）**：
   ```ts
   let inTransaction = false;
   try {
     // WAL 模式下用 DEFERRED 只读事务固定单一快照（只读连接不可用 BEGIN IMMEDIATE），
     // 确保 maxRow / countUpTo / anchor 与数据查询读到同一提交版本。
     db.exec("BEGIN");
     inTransaction = true;

     const maxRow = db
       .prepare("SELECT row_id, created_at, session_id FROM message_nodes ORDER BY row_id DESC LIMIT 1")
       .get() as unknown as NodeAnchorRow | undefined;
     const maxRowId = maxRow?.row_id ?? 0;
     // ... countUpTo / anchor / canAppend 判定不变 ...

     if (canAppend && previousState !== null) {
       const rows =
         maxRowId > previousState.lastRowId
           ? db.prepare(DEVIN_INCREMENTAL_USAGE_SQL).all(previousState.lastRowId, maxRowId)
           : [];
       const recordsById = new Map(
         store.readNormalizedRecords("devin").map((record) => [record.id, record]),
       );
       let appended = 0;
       for (const row of rows) {
         const record = parseDevinMessageRow(row as unknown as DevinMessageRow);
         if (!record || recordsById.has(record.id)) continue;
         // N1：统一规范化键序，避免独立调用与 DB 读回键序不一致。
         recordsById.set(record.id, canonicalRecord(record));
         appended += 1;
       }
       // ... 返回增量结果 ...
     }

     // 全量重建同样在同一只读事务内读取，与 maxRow / nodeCount 严格同快照。
     const rows = db.prepare(DEVIN_USAGE_SQL).all();
     // ...
   } catch (error) {
     console.error("Devin usage skipped: query failed", error);
     return unavailableResult(source, 1);
   } finally {
     if (inTransaction) {
       try {
         db.exec("ROLLBACK");
       } catch {
         // 连接已异常中止时忽略回滚错误，继续关闭句柄。
       }
     }
     db.close();
   }
   ```
   > 顺序不变式确认：`statSqliteFiles(source)` 仍在打开 `db` 之前执行。如果 `stat` 与 `BEGIN` 之间有新写入，本轮读取的是新快照、保存的是旧 `stamp`，下一轮 `stat` 会发现变化并 O(1) 确认无新增或追平，绝不漏读。

---

### 模块 D：测试修复与回归用例清单（含 N3）

#### D.1 既有测试适配（因实现契约加固需同步更新）

1. **`src/lib/usage-store.test.ts:580`**（配合 F1）：
   - 该用例未隔离 `Y_TOKEN_PANEL_DATA_DIR`，会读本机真实 `~/.y-token-panel/model-pricing.json`。
   - 改为在 `beforeEach`/`afterEach`（或该用例内）临时设置 `process.env.Y_TOKEN_PANEL_DATA_DIR` 指向隔离临时目录并在结束后恢复；
   - 由于 `initializeModelPricing()` 改为事务内调用 `backfillMissingUsageCostsInTransaction()`，同步调整断言：spy `UsageStore.prototype["backfillMissingUsageCostsInTransaction" as never]`（或通过可观察副作用/mock）确认未触发回填扫描，避免 spy 公共外层方法出现假通过。
2. **`src/lib/sqlite-incremental.test.ts`**（配合 F3 + F6）：
   - `beforeEach` 中原 `writeFileSync(databasePath, "v1")` 是 2 字节非 SQLite 文件，无法读取主库 `24..28` 字节头；改为用 `new DatabaseSync(databasePath)` 创建真实 SQLite 库（建一张最小表）；
   - 第 86 行 `expect(first.transaction.resetCursors).toBe(false)` 更新为 `expect(first.transaction.resetCursors).toBe(true)`（并断言 `expect(first.transaction.resetDedup).toBe(false)`）。
3. **`src/lib/model-pricing.test.ts:119-132`**（N3）：
   - 将自比对循环替换为显式 golden 断言表（逐条写死期望 `matchedModelId` 与 `parsed`），并在 `rows` 中新增一对共享前缀的候选模型（如 `claude-sonnet-4-5-20250929` 与 `claude-sonnet-4-5-20250929-long` 或 `gpt-5.2-codex` vs `gpt-5.2-codex-mini`）验证“受控前缀多候选取最短”；
   - 另保留一条简洁断言确认 `findModelPricing(rows, id)` 与 `resolver.resolve(id)` 返回等价。

#### D.2 必须新增的专项回归测试

| 对应项 | 测试文件 | 用例场景与断言 |
| --- | --- | --- |
| **F1** | `src/lib/usage-store.test.ts` | 删除一个内置模型（如 `deleteModelPricing("claude-sonnet-4-5")`）并关闭重开 `UsageStore`：断言该模型不会复活、不触发 `backfillMissingUsageCostsInTransaction`，且 `model_pricing` 无写变化 |
| **F2** | `src/lib/usage-store.test.ts` | 模拟 `initializeModelPricing()`（或 `syncLocalModelPricing()`）回填阶段抛错：断言事务回滚后 `model_pricing` 中对应新价目未提交；再次重启无错时正常写入价目并成功回填历史未定价记录的 `total_cost_usd` |
| **F3** | `src/lib/sqlite-incremental.test.ts` | 建库 A（记录 `rec-a`）与库 B（记录 `rec-b`）：同步 A → 切路径同步 B（验证 `resetCursors: true, resetDedup: true`，且库内仅剩 B 游标）→ 切回未改动的 A，断言**不短路**，返回 `rec-a` 且 `source === pathA` |
| **F6 (WAL)** | `src/lib/sqlite-incremental.test.ts` | 使用真实 WAL 模式 `DatabaseSync`：首次写入并同步 → 保持 `-wal` 尺寸不变且用 `utimesSync` 将主库和 `-wal` 的 `mtime` 强制重置回与上次完全一致后再提交新事务（推进 `-shm` 的 `iChange`/`mxFrame`），断言**不短路**并重新调用 `readFull` |
| **F6 (非WAL)** | `src/lib/sqlite-incremental.test.ts` | 非 WAL 模式下原位 `UPDATE`（文件 `size` 不变）并用 `utimesSync` 复原 `mtime`，断言因主库 `file change counter`（bytes `24..28`）变化而**不短路** |
| **F6 (无shm/撕裂/读后stat)** | `src/lib/sqlite-incremental.test.ts` | 1) `-wal` 非空但无 `-shm`（或 `-shm` 两份头不一致）时不短路、正常调用 `readFull` 且不产出短路游标；2) 首次 `stamp === null` 但在 `readFull()` 内部才创建文件时，不落游标（`cursors.length === 0`），留待下轮建游标 |
| **F4** | `src/lib/devin-incremental.test.ts` | 验证 `DEVIN_INCREMENTAL_USAGE_SQL` 接受 `(lastRowId, maxRowId)` 双参数且正确截断 `row_id > maxRowId` 的越界行；验证整轮增量与全量读取正常结束不残留打开的 SQLite 事务 |
| **F5** | `src/lib/devin-incremental.test.ts` | 1) 损坏/非 SQLite 的 `sessions.db` 返回 `sourceAvailable: false, skippedFiles: 1`；2) 缺 `message_nodes` 表的旧 schema 库返回 `sourceAvailable: false, skippedFiles: 1`；3) `sessions.db` 不存在或 `DEVIN_SESSION_STORE=files` 仍返回 `skippedFiles: 0` |
| **N1** | `src/lib/devin-incremental.test.ts` | 增量追加返回的新记录 `Object.keys(record)` 与 `canonicalRecord(record)` 完全一致 |
| **F7** | `src/lib/usage-store.test.ts` | 构造 >1 MB 遗留快照库，在 `compactLegacySnapshot` 解析后 / 条件更新前模拟另一连接执行 `commitSnapshot()` 更新到新 `revision`（或新 `updated_at`）：断言旧 `compactLegacySnapshot` 不覆盖新快照，`getSnapshot().sync.revision` 与 `usage_snapshots.revision` 一致 |
| **F8** | `src/lib/usage-store.test.ts` | 另开一个只读 `DatabaseSync` 执行 `BEGIN` + `SELECT 1 FROM usage_records LIMIT 1` 持读锁，在 WAL > 16 MB 的库上执行 `new UsageStore(databasePath)`：断言构造函数耗时远小于 `busy_timeout`（例如 `< 1000 ms`，实测应 `< 100 ms`），且结束后 `PRAGMA busy_timeout` 已恢复为 `5000` |
| **N2** | `src/lib/usage-store.test.ts` | 同一 `commitSnapshot` 批次中传入相同 `filePath` 两条不同游标后，再传与第二条相同的游标，验证最终落库值与差量跳写行为正确 |

---

## 3. 验收标准与执行命令

修复完成后，开发侧需在 `C:\Users\YXLMz\code\y-token-panel` 工作区逐项跑通以下验证：

```powershell
# 1. 定向单元测试（本次改动覆盖的全部测试文件）
npx vitest run src/lib/usage-store.test.ts src/lib/sqlite-incremental.test.ts src/lib/devin-incremental.test.ts src/lib/devin.test.ts src/lib/model-pricing.test.ts src/lib/usage-scanner.test.ts

# 2. 全量测试（注意 AGENTS.md 记录的 3 个已知 Windows 既有失败，其余必须全绿）
npm test

# 3. 静态检查与构建
npm run lint
npm run typecheck
npm run build
```

全部通过后，建议对照 `docs/usage-refresh-performance-optimization-plan.md` §6.2 复测隔离真实库样本上的无变化刷新耗时与 WAL 大小，确认 F1/F6/F8 修复后 P0 性能收益未回退，即可进入新一轮 `/gate` 审查。
