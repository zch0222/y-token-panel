import "server-only";
import { createHash } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BUILTIN_MODEL_PRICING } from "@/lib/model-pricing-seed";
import {
  calculateUsageCost,
  createModelPricingResolver,
  validatePricingEntry,
  normalizeModelIdForPricing,
  normalizeModelPricingBinding,
  normalizePricingEntry,
  type ModelPricingBinding,
  type ModelPricingInfo,
  type ModelPricingResolver,
} from "@/lib/model-pricing";
import {
  deleteModelPricingInFile,
  readModelPricingFile,
  updateModelPricingInFile,
  writeModelPricingFile,
} from "@/lib/model-pricing-file";
import {
  buildRecordsPage,
  buildSessionDetail,
  buildSessionsView,
  buildStatsView,
  buildTrendSeries,
  buildUsageView,
  findAllUsageRecords,
  findUsageRecord,
  mapRecordRow,
  queryFacets,
  type RecordRow,
} from "@/lib/usage-query";
import {
  getTrendGranularity,
  HARNESS_OPTIONS,
  type HarnessId,
  type RecordSortKey,
  type SessionListQuery,
  type SortOrder,
  type TrendGranularity,
  type UsageQueryFilters,
  type UsageRecordFilters,
  type UsageRecord,
  type UsageRecordsPage,
  type UsageResponse,
  type UsageSessionDetail,
  type UsageSessionsView,
  type UsageSnapshotResponse,
  type UsageSource,
  type UsageStatsView,
  type UsageSyncPhase,
  type UsageSyncStatus,
  type UsageFacets,
  type UsageTrendView,
  type UsageView,
} from "@/lib/usage";
import {
  computeCloudDelta,
  computeCloudDiff,
  type CloudDeltaInput,
} from "@/lib/cloud/dto";
import { getCloudDeviceSecret } from "@/lib/cloud/identity";
import { CLOUD_TABLES_SQL, CloudSyncRepository } from "@/lib/cloud/store";
import {
  canonicalRecord,
  sameUsageRecord,
  type DeltaRecordEntry,
  type HarnessSyncDelta,
} from "@/lib/incremental-core";

const SCHEMA_VERSION = 7;
const APPLICATION_ID = 0x59545031; // "YTP1"，防止误打开其他应用的 SQLite 文件。
const DEFAULT_DATABASE_PATH = path.join(".data", "usage.sqlite");
const BUSY_TIMEOUT_MS = 5000;
/** IN (...) 批大小：远低于 SQLite 绑定参数上限。 */
const IN_BATCH_SIZE = 500;
const INTERRUPTED_SYNC_ERROR = "上次同步在服务重启时中断；已保留最后成功快照。";

interface UsageStoreOptions {
  recoverInterruptedSync?: boolean;
  /** 扫描 worker 用；默认从本地身份文件读取设备秘密。 */
  cloudSecretProvider?: () => string | null;
}

interface StatusRow {
  phase: UsageSyncPhase;
  revision: number;
  has_snapshot: number;
  started_at: number | null;
  synced_at: number | null;
  duration_ms: number | null;
  error: string | null;
  record_count: number;
}

interface SnapshotRow {
  response_json: string;
  revision: number;
}

interface UsageCostRow {
  id: number;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  cache_creation_1h_tokens: number;
  input_token_semantics: "fresh" | "total";
}

/** 来源级整表重写前保留历史成本所需的已定价记录字段。 */
interface PricedRecordCostRow {
  harness: HarnessId;
  record_id: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  cache_creation_1h_tokens: number;
  input_token_semantics: "fresh" | "total";
  pricing_model: string | null;
  input_cost_usd: number | null;
  output_cost_usd: number | null;
  cache_read_cost_usd: number | null;
  cache_creation_cost_usd: number | null;
  total_cost_usd: number | null;
}

export interface UsageCommitResult {
  revision: number;
  changed: boolean;
  recordCount: number;
  syncedAt: number;
}

export interface UsageSessionLogState {
  harness: HarnessId;
  filePath: string;
  fileSize: number;
  mtimeMs: number;
  cursorOffset: number;
  parserStateJson: string | null;
  tailFingerprint: string | null;
  lastError: string | null;
  updatedAt: number;
}

/** 增量 reader 的游标必须与对应快照、记录和去重账本在同一事务提交。 */
export interface UsageIncrementalCommit {
  harness: HarnessId;
  /** 文件删除、重写或非法边界后来源级重建，清理已经失效的文件游标。 */
  resetCursors: boolean;
  /** 来源级全量重建会重新执行当轮全局去重，可安全重置该来源的历史账本。 */
  resetDedup: boolean;
  cursors: UsageSessionLogState[];
}

function toStatus(row: StatusRow): UsageSyncStatus {
  return {
    phase: row.phase,
    revision: row.revision,
    hasSnapshot: row.has_snapshot === 1,
    startedAt: row.started_at,
    syncedAt: row.synced_at,
    durationMs: row.duration_ms,
    error: row.error,
    recordCount: row.record_count,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableNumber(value: number | undefined): number | null {
  return value === undefined ? null : value;
}

function snapshotContent(usage: UsageResponse): string {
  const costFields = new Set([
    "pricingModel", "hasCost", "inputCostUsd", "outputCostUsd",
    "cacheReadCostUsd", "cacheCreationCostUsd", "totalCostUsd",
  ]);
  const records = usage.records.map((record) => Object.fromEntries(
    Object.entries(record).filter(([key]) => !costFields.has(key)),
  ));
  return JSON.stringify({
    records,
    sources: usage.sources,
    scannedFiles: usage.scannedFiles,
    skippedFiles: usage.skippedFiles,
  });
}

function assertFinite(value: number, field: string): void {
  if (!Number.isFinite(value)) throw new Error(`用量记录包含非有限数值 ${field}: ${value}`);
}

function assertSafeInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value)) throw new Error(`用量记录包含非安全整数 ${field}: ${value}`);
}

/** 单记录校验：直接逐字段检查，不为每条记录构造临时对象（commitDeltas 热路径）。 */
function validateRecordForStorage(record: UsageRecord): void {
  assertSafeInteger(record.timestamp, `${record.id}.timestamp`);
  assertSafeInteger(record.inputTokens, `${record.id}.inputTokens`);
  assertSafeInteger(record.outputTokens, `${record.id}.outputTokens`);
  assertSafeInteger(record.cacheReadTokens, `${record.id}.cacheReadTokens`);
  assertSafeInteger(record.cacheCreationTokens, `${record.id}.cacheCreationTokens`);
  assertSafeInteger(record.cacheCreation1hTokens ?? 0, `${record.id}.cacheCreation1hTokens`);
  assertSafeInteger(record.totalTokens, `${record.id}.totalTokens`);
  assertFinite(record.credits, `${record.id}.credits`);
  for (const value of [
    record.reportedCredits,
    record.contextUsageRatio,
    record.estimatedDurationMs,
    record.firstTokenMs,
    record.inputCostUsd,
    record.outputCostUsd,
    record.cacheReadCostUsd,
    record.cacheCreationCostUsd,
    record.totalCostUsd,
  ]) {
    if (value !== undefined) assertFinite(value, record.id);
  }
}

function validateSourceSummaryForStorage(summary: {
  harness: HarnessId;
  scannedFiles: number;
  skippedFiles: number;
}): void {
  assertSafeInteger(summary.scannedFiles, `${summary.harness}.scannedFiles`);
  assertSafeInteger(summary.skippedFiles, `${summary.harness}.skippedFiles`);
}

/** 成本输入是否与已落库记录一致（model + token 列 + 输入语义）。 */
function sameCostInputs(previous: PricedRecordCostRow, record: UsageRecord): boolean {
  return (
    previous.model === record.model &&
    previous.input_tokens === record.inputTokens &&
    previous.output_tokens === record.outputTokens &&
    previous.cache_read_tokens === record.cacheReadTokens &&
    previous.cache_creation_tokens === record.cacheCreationTokens &&
    previous.cache_creation_1h_tokens === (record.cacheCreation1hTokens ?? 0) &&
    previous.input_token_semantics === record.inputTokenSemantics
  );
}

function costRowOf(row: RecordRow): PricedRecordCostRow {
  return {
    harness: row.harness,
    record_id: row.record_id,
    model: row.model,
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
    cache_read_tokens: row.cache_read_tokens,
    cache_creation_tokens: row.cache_creation_tokens,
    cache_creation_1h_tokens: row.cache_creation_1h_tokens,
    input_token_semantics: row.input_token_semantics,
    pricing_model: row.pricing_model,
    input_cost_usd: row.input_cost_usd,
    output_cost_usd: row.output_cost_usd,
    cache_read_cost_usd: row.cache_read_cost_usd,
    cache_creation_cost_usd: row.cache_creation_cost_usd,
    total_cost_usd: row.total_cost_usd,
  };
}

function validateUsageForStorage(usage: UsageResponse): void {
  assertSafeInteger(usage.syncedAt, "syncedAt");
  assertSafeInteger(usage.scannedFiles, "scannedFiles");
  assertSafeInteger(usage.skippedFiles, "skippedFiles");
  for (const record of usage.records) validateRecordForStorage(record);
  for (const source of usage.sources) {
    assertSafeInteger(source.recordCount, `${source.harness}.recordCount`);
    validateSourceSummaryForStorage(source);
  }
}

function validateCursorForStorage(cursor: UsageSessionLogState): void {
  assertSafeInteger(cursor.fileSize, `${cursor.filePath}.fileSize`);
  assertSafeInteger(cursor.cursorOffset, `${cursor.filePath}.cursorOffset`);
  if (cursor.fileSize < 0 || cursor.cursorOffset < 0 || cursor.cursorOffset > cursor.fileSize) {
    throw new Error(`增量游标范围非法: ${cursor.filePath}`);
  }
}

/**
 * 本地用量数据库。扫描结果由 worker 按一个明确批次原子提交；查询连接只读取
 * 已提交快照，因此失败或进行中的同步不会破坏最后成功数据。
 */
export class UsageStore {
  private static readonly MAX_FACETS_CACHE_ENTRIES = 64;
  private readonly db: DatabaseSync;
  private readonly cloudSecretProvider: () => string | null;
  private facetsCacheVersion: string | null = null;
  private readonly facetsCache = new Map<string, UsageFacets>();
  readonly cloudSync: CloudSyncRepository;
  readonly databasePath: string;

  constructor(
    databasePath: string,
    {
      recoverInterruptedSync = true,
      cloudSecretProvider = getCloudDeviceSecret,
    }: UsageStoreOptions = {},
  ) {
    this.databasePath = databasePath;
    this.cloudSecretProvider = cloudSecretProvider;
    if (databasePath !== ":memory:") {
      mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
    }

    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(databasePath);
      this.db = database;
      this.db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
      this.migrate();
      // 先验证/迁移再切换持久 journal mode，拒绝未知库时不产生 WAL 副作用。
      if (databasePath !== ":memory:") {
        this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
      }
      if (recoverInterruptedSync) this.recoverInterruptedSync();
      this.cloudSync = new CloudSyncRepository(this.db);
      this.initializeModelPricing();
      this.compactLegacySnapshot();
      this.truncateWalIfLarge();
    } catch (error) {
      database?.close();
      throw new Error(`无法初始化用量数据库 ${databasePath}: ${errorMessage(error)}`, {
        cause: error,
      });
    }
  }

  private addColumnIfMissing(table: string, column: string, definition: string): void {
    const existing = this.db
      .prepare("SELECT 1 AS found FROM pragma_table_info(?) WHERE name = ?")
      .get(table, column) as { found: number } | undefined;
    if (existing === undefined) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private createModelPricingTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS model_pricing (
        model_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        input_cost_per_million TEXT NOT NULL,
        output_cost_per_million TEXT NOT NULL,
        cache_read_cost_per_million TEXT NOT NULL,
        cache_creation_cost_per_million TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
  }

  private migrate(): void {
    let { user_version: version } = this.db.prepare("PRAGMA user_version").get() as {
      user_version: number;
    };
    if (version > SCHEMA_VERSION) {
      throw new Error(`数据库 schema 版本 ${version} 高于当前支持版本 ${SCHEMA_VERSION}`);
    }
    const { application_id: applicationId } = this.db
      .prepare("PRAGMA application_id")
      .get() as { application_id: number };
    if (applicationId !== 0 && applicationId !== APPLICATION_ID) {
      throw new Error(`数据库 application_id ${applicationId} 不属于 Y Token Panel`);
    }
    if (version === SCHEMA_VERSION) {
      if (applicationId !== APPLICATION_ID) throw new Error("用量数据库缺少 application_id");
      this.validateSchema();
      return;
    }
    if (applicationId === 0) {
      const existing = this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1")
        .get();
      if (existing) throw new Error("拒绝在未标记的既有 SQLite 数据库上执行用量迁移");
    }

    // v1/v2 → v3：v1 先补 v2 的外键索引；usage_records 增加 first_token_ms。
    // 增量 reader 只有在重扫文件时才会填充该列，清空全部文件游标触发一次
    // 来源级重建（下一轮 sync 全量重读）。
    if (version === 1 || version === 2) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        if (version === 1) {
          this.db.exec(
            "CREATE INDEX IF NOT EXISTS idx_usage_dedup_record_row_id ON usage_dedup(record_row_id)",
          );
        }
        // 降级复测等场景下列可能已存在；重复 ALTER 会报错，先查再补。
        const hasFirstTokenColumn = this.db
          .prepare("SELECT 1 FROM pragma_table_info('usage_records') WHERE name = 'first_token_ms'")
          .get();
        if (hasFirstTokenColumn === undefined) {
          this.db.exec("ALTER TABLE usage_records ADD COLUMN first_token_ms REAL");
        }
        this.db.exec("DELETE FROM session_log_sync");
        this.db.exec(
          `INSERT INTO usage_schema_migrations (version, applied_at)
           VALUES (3, ${Date.now()})
           ON CONFLICT(version) DO NOTHING`,
        );
        this.db.exec("PRAGMA user_version = 3");
        this.db.exec("COMMIT");
        version = 3;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw new Error(`用量数据库迁移到 v3 失败，已回滚: ${errorMessage(error)}`, {
          cause: error,
        });
      }
    }

    // v3 → v4：KCode 解析新增第三方 provider 归属（llm.request.modelAlias 前缀
    // 区分 managed 与第三方，model/provider 标签随之改变）。增量 reader 只在
    // 重扫 wire 文件时才产出新标签，清空 kcode 文件游标触发一次 kcode 来源级
    // 重建，其他 harness 的游标原样保留。
    if (version === 3) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec("DELETE FROM session_log_sync WHERE harness = 'kcode'");
        this.db.exec(
          `INSERT INTO usage_schema_migrations (version, applied_at)
           VALUES (4, ${Date.now()})
           ON CONFLICT(version) DO NOTHING`,
        );
        this.db.exec("PRAGMA user_version = 4");
        this.db.exec("COMMIT");
        version = 4;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw new Error(`用量数据库迁移到 v4 失败，已回滚: ${errorMessage(error)}`, {
          cause: error,
        });
      }
    }

    // v4 → v5：新增本地模型价格表、请求成本列与 Claude 1 小时缓存写入子集。
    // Claude / Devin 需要重扫才能补出 1h 缓存字段；其余 Harness 的成本可直接
    // 由已有 Token 列回填，不需要重读原始日志。
    if (version === 4) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.addColumnIfMissing("usage_records", "cache_creation_1h_tokens", "INTEGER NOT NULL DEFAULT 0");
        this.addColumnIfMissing("usage_records", "pricing_model", "TEXT");
        this.addColumnIfMissing("usage_records", "input_cost_usd", "REAL");
        this.addColumnIfMissing("usage_records", "output_cost_usd", "REAL");
        this.addColumnIfMissing("usage_records", "cache_read_cost_usd", "REAL");
        this.addColumnIfMissing("usage_records", "cache_creation_cost_usd", "REAL");
        this.addColumnIfMissing("usage_records", "total_cost_usd", "REAL");
        this.createModelPricingTable();
        this.db.exec("DELETE FROM session_log_sync WHERE harness IN ('claude', 'devin')");
        this.db.exec(
          `INSERT INTO usage_schema_migrations (version, applied_at)
           VALUES (5, ${Date.now()})
           ON CONFLICT(version) DO NOTHING`,
        );
        this.db.exec("PRAGMA user_version = 5");
        this.db.exec("COMMIT");
        version = 5;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw new Error(`用量数据库迁移到 v5 失败，已回滚: ${errorMessage(error)}`, {
          cause: error,
        });
      }
    }

    // v5 → v6：新增云同步绑定、投影、Outbox 与本地同步状态；只做 additive
    // 迁移，不重建、不清空既有 v5 用量事实。
    if (version === 5) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec(CLOUD_TABLES_SQL);
        this.db.exec(
          `INSERT INTO usage_schema_migrations (version, applied_at)
           VALUES (6, ${Date.now()})
           ON CONFLICT(version) DO NOTHING`,
        );
        this.db.exec("PRAGMA user_version = 6");
        this.db.exec("COMMIT");
        version = 6;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw new Error(`用量数据库迁移到 v6 失败，已回滚: ${errorMessage(error)}`, {
          cause: error,
        });
      }
    }

    // v6 → v7：新增记录级溯源列 source_file（可空，历史行保持 NULL），纯
    // additive 迁移；不清空 session_log_sync，升级不触发全量重建。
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

    if (version === SCHEMA_VERSION) {
      this.validateSchema();
      return;
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS usage_schema_migrations (
          version INTEGER PRIMARY KEY,
          applied_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS usage_records (
          id INTEGER PRIMARY KEY,
          record_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          harness TEXT NOT NULL,
          project TEXT NOT NULL,
          model TEXT NOT NULL,
          provider TEXT NOT NULL,
          timestamp_ms INTEGER NOT NULL,
          input_tokens INTEGER NOT NULL,
          output_tokens INTEGER NOT NULL,
          cache_read_tokens INTEGER NOT NULL,
          cache_creation_tokens INTEGER NOT NULL,
          cache_creation_1h_tokens INTEGER NOT NULL DEFAULT 0,
          total_tokens INTEGER NOT NULL,
          input_token_semantics TEXT NOT NULL
            CHECK (input_token_semantics IN ('fresh', 'total')),
          has_token_usage INTEGER NOT NULL CHECK (has_token_usage IN (0, 1)),
          credits REAL NOT NULL,
          has_credit INTEGER NOT NULL CHECK (has_credit IN (0, 1)),
          reported_credits REAL,
          billable INTEGER CHECK (billable IN (0, 1) OR billable IS NULL),
          context_usage_ratio REAL,
          estimated_duration_ms REAL,
          first_token_ms REAL,
          pricing_model TEXT,
          input_cost_usd REAL,
          output_cost_usd REAL,
          cache_read_cost_usd REAL,
          cache_creation_cost_usd REAL,
          total_cost_usd REAL,
          source_file TEXT,
          status TEXT NOT NULL CHECK (status IN ('success', 'error')),
          UNIQUE (harness, record_id)
        );

        CREATE INDEX IF NOT EXISTS idx_usage_records_timestamp
          ON usage_records(timestamp_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_usage_records_harness_timestamp
          ON usage_records(harness, timestamp_ms DESC);
        CREATE INDEX IF NOT EXISTS idx_usage_records_project
          ON usage_records(project);
        CREATE INDEX IF NOT EXISTS idx_usage_records_provider_model
          ON usage_records(provider, model);
        CREATE INDEX IF NOT EXISTS idx_usage_records_record_id
          ON usage_records(harness, record_id);
        CREATE INDEX IF NOT EXISTS idx_usage_records_harness_source_file
          ON usage_records(harness, source_file);

        CREATE TABLE IF NOT EXISTS model_pricing (
          model_id TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          input_cost_per_million TEXT NOT NULL,
          output_cost_per_million TEXT NOT NULL,
          cache_read_cost_per_million TEXT NOT NULL,
          cache_creation_cost_per_million TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS usage_sources (
          harness TEXT PRIMARY KEY,
          record_count INTEGER NOT NULL,
          scanned_files INTEGER NOT NULL,
          skipped_files INTEGER NOT NULL,
          source TEXT NOT NULL,
          source_available INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS session_log_sync (
          harness TEXT NOT NULL,
          file_path TEXT NOT NULL,
          file_size INTEGER,
          mtime_ms REAL,
          cursor_offset INTEGER,
          parser_state_json TEXT,
          tail_fingerprint TEXT,
          last_error TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (harness, file_path)
        );

        CREATE TABLE IF NOT EXISTS usage_dedup (
          harness TEXT NOT NULL,
          dedup_key TEXT NOT NULL,
          record_row_id INTEGER,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (harness, dedup_key),
          FOREIGN KEY (record_row_id) REFERENCES usage_records(id) ON DELETE SET NULL
        );

        -- v2：ON DELETE SET NULL 必须按 record_row_id 定位，避免全量替换退化为 O(n²)。
        CREATE INDEX IF NOT EXISTS idx_usage_dedup_record_row_id
          ON usage_dedup(record_row_id);

        CREATE TABLE IF NOT EXISTS usage_snapshots (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          revision INTEGER NOT NULL,
          content_hash TEXT NOT NULL,
          response_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS usage_sync_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          phase TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 0,
          has_snapshot INTEGER NOT NULL DEFAULT 0,
          started_at INTEGER,
          synced_at INTEGER,
          duration_ms INTEGER,
          error TEXT,
          record_count INTEGER NOT NULL DEFAULT 0
        );

        INSERT INTO usage_sync_state (
          id, phase, revision, has_snapshot, record_count
        ) VALUES (1, 'empty', 0, 0, 0)
        ON CONFLICT(id) DO NOTHING;

        INSERT INTO usage_schema_migrations (version, applied_at)
        VALUES (${SCHEMA_VERSION}, ${Date.now()})
        ON CONFLICT(version) DO NOTHING;
        PRAGMA application_id = ${APPLICATION_ID};
        PRAGMA user_version = ${SCHEMA_VERSION};
      `);
      this.db.exec(CLOUD_TABLES_SQL);
      this.validateSchema();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw new Error(`用量数据库迁移失败，已回滚: ${errorMessage(error)}`, { cause: error });
    }
  }

  private validateSchema(): void {
    const requiredColumns: Record<string, string[]> = {
      usage_schema_migrations: ["version", "applied_at"],
      usage_records: [
        "id", "record_id", "request_id", "session_id", "harness", "project",
        "model", "provider", "timestamp_ms", "input_tokens", "output_tokens",
        "cache_read_tokens", "cache_creation_tokens", "cache_creation_1h_tokens", "total_tokens",
        "input_token_semantics", "has_token_usage", "credits", "has_credit",
        "reported_credits", "billable", "context_usage_ratio", "estimated_duration_ms",
        "first_token_ms", "pricing_model", "input_cost_usd", "output_cost_usd",
        "cache_read_cost_usd", "cache_creation_cost_usd", "total_cost_usd",
        "source_file", "status",
      ],
      model_pricing: [
        "model_id", "display_name", "input_cost_per_million", "output_cost_per_million",
        "cache_read_cost_per_million", "cache_creation_cost_per_million", "updated_at",
      ],
      usage_sources: [
        "harness", "record_count", "scanned_files", "skipped_files", "source",
        "source_available",
      ],
      session_log_sync: [
        "harness", "file_path", "file_size", "mtime_ms", "cursor_offset",
        "parser_state_json", "tail_fingerprint", "last_error", "updated_at",
      ],
      usage_dedup: ["harness", "dedup_key", "record_row_id", "created_at"],
      usage_snapshots: ["id", "revision", "content_hash", "response_json", "updated_at"],
      usage_sync_state: [
        "id", "phase", "revision", "has_snapshot", "started_at", "synced_at",
        "duration_ms", "error", "record_count",
      ],
      cloud_bindings: [
        "account_id", "installation_id", "device_id", "stream_id", "next_seq",
        "last_ack_seq", "status", "account_email", "account_name", "device_name",
        "upload_project", "calibration_id", "created_at", "updated_at",
      ],
      cloud_meta: ["id", "active_account_id"],
      cloud_record_projection: [
        "stream_id", "harness", "record_key", "payload_hash", "occurred_at", "updated_at",
      ],
      cloud_outbox: [
        "stream_id", "seq", "op", "harness", "record_key", "payload_json",
        "payload_hash", "created_at",
      ],
      cloud_sync_state: [
        "stream_id", "last_success_at", "last_error", "retry_at", "pending_count",
        "updated_at",
      ],
    };
    for (const [table, required] of Object.entries(requiredColumns)) {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{
        name: string;
      }>;
      const names = new Set(columns.map((column) => column.name));
      if (required.some((column) => !names.has(column))) {
        throw new Error(`用量数据库 schema 不完整（${table}），请保留原库并检查迁移日志`);
      }
    }

    const dedupIndex = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_usage_dedup_record_row_id'")
      .get();
    if (!dedupIndex) throw new Error("用量数据库缺少 dedup 外键索引（schema v2）");

    const sourceFileIndex = this.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_usage_records_harness_source_file'",
      )
      .get();
    if (!sourceFileIndex) {
      throw new Error("用量数据库缺少 source_file 溯源索引（schema v7）");
    }

    const state = this.db
      .prepare("SELECT revision, has_snapshot FROM usage_sync_state WHERE id = 1")
      .get() as unknown as { revision: number; has_snapshot: number } | undefined;
    const snapshot = this.db
      .prepare("SELECT revision FROM usage_snapshots WHERE id = 1")
      .get() as unknown as { revision: number } | undefined;
    if (!state || Boolean(state.has_snapshot) !== Boolean(snapshot)) {
      throw new Error("用量数据库快照状态不一致，请保留原库并检查迁移日志");
    }
    if (snapshot && state.revision !== snapshot.revision) {
      throw new Error("用量数据库快照 revision 不一致，请保留原库并检查迁移日志");
    }
  }

  private recoverInterruptedSync(): void {
    this.db
      .prepare(
        `UPDATE usage_sync_state
         SET phase = 'error', error = ?, duration_ms = NULL
         WHERE phase = 'importing'`,
      )
      .run(INTERRUPTED_SYNC_ERROR);
  }

  private static toPricingInfo(row: {
    model_id: string;
    display_name: string;
    input_cost_per_million: string;
    output_cost_per_million: string;
    cache_read_cost_per_million: string;
    cache_creation_cost_per_million: string;
  }): ModelPricingInfo {
    return {
      modelId: row.model_id,
      displayName: row.display_name,
      inputCostPerMillion: row.input_cost_per_million,
      outputCostPerMillion: row.output_cost_per_million,
      cacheReadCostPerMillion: row.cache_read_cost_per_million,
      cacheCreationCostPerMillion: row.cache_creation_cost_per_million,
    };
  }

  private pricingRows(): ModelPricingInfo[] {
    const rows = this.db
      .prepare("SELECT * FROM model_pricing ORDER BY model_id")
      .all() as unknown as Array<Parameters<typeof UsageStore.toPricingInfo>[0]>;
    return rows.map((row) => UsageStore.toPricingInfo(row));
  }

  private upsertPricingRow(entry: ModelPricingInfo, now = Date.now()): number {
    const result = this.db
      .prepare(
        `INSERT INTO model_pricing (
          model_id, display_name, input_cost_per_million, output_cost_per_million,
          cache_read_cost_per_million, cache_creation_cost_per_million, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(model_id) DO UPDATE SET
          display_name = excluded.display_name,
          input_cost_per_million = excluded.input_cost_per_million,
          output_cost_per_million = excluded.output_cost_per_million,
          cache_read_cost_per_million = excluded.cache_read_cost_per_million,
          cache_creation_cost_per_million = excluded.cache_creation_cost_per_million,
          updated_at = excluded.updated_at
        WHERE display_name <> excluded.display_name
           OR input_cost_per_million <> excluded.input_cost_per_million
           OR output_cost_per_million <> excluded.output_cost_per_million
           OR cache_read_cost_per_million <> excluded.cache_read_cost_per_million
           OR cache_creation_cost_per_million <> excluded.cache_creation_cost_per_million`,
      )
      .run(
        entry.modelId,
        entry.displayName,
        entry.inputCostPerMillion,
        entry.outputCostPerMillion,
        entry.cacheReadCostPerMillion,
        entry.cacheCreationCostPerMillion,
        now,
      );
    return Number(result.changes);
  }

  /**
   * 启动时 seed 内置价目并应用本地覆盖；覆盖文件只存用户/models.dev 显式覆盖与删除 tombstone。
   * 只有本轮真的新增/更新了价格才回填历史未定价记录：日常启动 seed 与覆盖文件
   * 均无变化时跳过对全部未定价行的扫描（P0，省去 ~112ms/轮）。
   */
  private initializeModelPricing(): void {
    let pricedUpserts = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // 覆盖文件必须在拿到写锁之后读取：否则并发 updateModelPricingBatch /
      // deleteModelPricing 先提交时，本连接会用陈旧文件回退或删除刚提交的价目。
      const file = readModelPricingFile();
      const deletedIds = new Set(file.deletedModelIds);
      const seed = this.db.prepare(
        `INSERT OR IGNORE INTO model_pricing (
          model_id, display_name, input_cost_per_million, output_cost_per_million,
          cache_read_cost_per_million, cache_creation_cost_per_million, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0)`,
      );
      for (const entry of BUILTIN_MODEL_PRICING) {
        // 已删除的内置模型直接跳过 seed：否则每轮 INSERT OR IGNORE 复活再 DELETE，
        // pricedUpserts 恒 > 0，P0 的按需回填退化为每轮全表扫描。
        if (deletedIds.has(entry.modelId)) continue;
        pricedUpserts += Number(
          seed.run(
            entry.modelId,
            entry.displayName,
            entry.inputCostPerMillion,
            entry.outputCostPerMillion,
            entry.cacheReadCostPerMillion,
            entry.cacheCreationCostPerMillion,
          ).changes,
        );
      }

      for (const entry of file.models) {
        // 手改 JSON 同时保留同名覆盖与 tombstone 时也不先插后删。
        if (deletedIds.has(entry.modelId)) continue;
        pricedUpserts += this.upsertPricingRow(entry);
      }
      for (const modelId of file.deletedModelIds) {
        this.db.prepare("DELETE FROM model_pricing WHERE model_id = ?").run(modelId);
      }
      // 价目写入与历史回填同一事务提交：中途崩溃/失败时一起回滚，重启必然重试，
      // 不会出现"价目已齐 → 下轮 pricedUpserts=0 → 永久漏回填"。
      if (pricedUpserts > 0) this.backfillMissingUsageCostsInTransaction();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * 大改库轮次（首轮整表重建）会把 WAL 高水位推到几十 MB；SQLite 的自动
   * checkpoint 只回收内容不缩短文件。启动时超过阈值就 TRUNCATE 一次，让
   * 稳态 WAL 回到几 MB（P0 验收项）。
   */
  private truncateWalIfLarge(): void {
    if (this.databasePath === ":memory:") return;
    try {
      if (statSync(`${this.databasePath}-wal`).size <= 16 * 1024 * 1024) return;
    } catch {
      // WAL 不存在：无需截断。
      return;
    }
    this.tryTruncateWalNonBlocking();
  }

  /**
   * 在不等待其他连接释放读/写锁的前提下尝试截断 WAL。
   * 默认 busy_timeout=5000 会让 TRUNCATE 同步阻塞长达 5 秒，因此这里临时归零
   * 并在 finally 恢复；持锁冲突时立即返回，留待下一次启动重试。
   */
  private tryTruncateWalNonBlocking(): void {
    if (this.databasePath === ":memory:") return;
    this.db.exec("PRAGMA busy_timeout = 0");
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      // 其他连接持锁或 WAL 不可访问时立刻返回。
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    }
  }

  /**
   * 旧版本把完整响应 JSON（~37.5MB）写进 usage_snapshots。升级后把它压缩成
   * 只含快照时 sync 状态的紧凑元数据，并截断 WAL，避免历史大字段常驻。
   * 无法解析时保持原样（getSnapshotDocument 会按旧整包文档回退）。
   *
   * 解析 37.5MB JSON 需数百毫秒，期间不持写锁；条件 UPDATE 通过
   * (revision, updated_at, 长度) CAS 保证不会覆盖并发提交的新快照。
   */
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

    // 仅在本连接实际完成了压缩替换时截断 WAL；若并发 commitSnapshot 已抢先
    // 更新，保持无副作用。
    if (Number(result.changes) > 0) this.tryTruncateWalNonBlocking();
  }

  /** 只回填尚未定价的历史记录；已有非空成本不随价格修改重算（cc-switch 口径）。 */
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

  /** 在调用方已开启的写事务内回填未定价历史记录，确保价目变更与回填原子提交/回滚。 */
  private backfillMissingUsageCostsInTransaction(): number {
    const rows = this.db
      .prepare(
        `SELECT id, model, input_tokens, output_tokens, cache_read_tokens,
          cache_creation_tokens, cache_creation_1h_tokens, input_token_semantics
         FROM usage_records
         WHERE total_cost_usd IS NULL`,
      )
      .all() as unknown as UsageCostRow[];
    if (rows.length === 0) return 0;
    const pricing = this.pricingRows();
    if (pricing.length === 0) return 0;
    // 记录只涉及少量 distinct model；索引 + 记忆化后每模型只匹配/解析一次。
    const resolver = createModelPricingResolver(pricing, readModelPricingFile().modelBindings);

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
      const cost = calculateUsageCost({
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        cacheReadTokens: row.cache_read_tokens,
        cacheCreationTokens: row.cache_creation_tokens,
        cacheCreation1hTokens: row.cache_creation_1h_tokens,
        inputTokenSemantics: row.input_token_semantics,
      }, resolved.parsed);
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

  /** 应用用户覆盖文件的新外部修改；不重建文件，也不把完整内置表导出为覆盖。 */
  syncLocalModelPricing(): { upserted: number; deleted: number } {
    let upserted = 0;
    let deleted = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // 与 initializeModelPricing 同款：拿到写锁后再读覆盖文件。否则另一线程
      // 持锁回填、尚未写入新 model-pricing.json 时，本线程会先读到旧文件，
      // 等锁后再用旧价目回放。
      const file = readModelPricingFile();
      const deletedIds = new Set(file.deletedModelIds);
      for (const entry of file.models) {
        if (deletedIds.has(entry.modelId)) continue;
        upserted += this.upsertPricingRow(entry);
      }
      for (const modelId of file.deletedModelIds) {
        deleted += Number(
          this.db.prepare("DELETE FROM model_pricing WHERE model_id = ?").run(modelId).changes,
        );
      }
      // 与 initializeModelPricing 同款：价目变更与历史回填同一事务，避免崩溃漏回填。
      if (upserted > 0) this.backfillMissingUsageCostsInTransaction();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { upserted, deleted };
  }

  listModelPricing(): ModelPricingInfo[] {
    this.syncLocalModelPricing();
    return this.pricingRows();
  }

  updateModelPricing(entryInput: ModelPricingInfo): number {
    return this.updateModelPricingBatch([entryInput]);
  }

  /** 批量 upsert（用户编辑与 models.dev 同步共用）；返回数据库中实际发生变化的行数。 */
  updateModelPricingBatch(entriesInput: ModelPricingInfo[]): number {
    const entries = new Map<string, ModelPricingInfo>();
    for (const input of entriesInput) {
      const entry = normalizePricingEntry(input);
      const error = validatePricingEntry(entry);
      if (error) throw new Error(error);
      entries.set(entry.modelId, entry);
    }
    if (entries.size === 0) return 0;
    const values = Array.from(entries.values());

    this.syncLocalModelPricing();
    let changed = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const entry of values) changed += this.upsertPricingRow(entry);
      // 先回填再写覆盖文件：回填抛错时数据库回滚且文件未写入，避免 DB 与文件分裂。
      if (changed > 0) this.backfillMissingUsageCostsInTransaction();
      // 覆盖文件只写显式导入/编辑的模型，并清除对应删除 tombstone。
      updateModelPricingInFile(values);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return changed;
  }

  deleteModelPricing(modelId: string): void {
    const trimmed = modelId.trim();
    if (!trimmed) throw new Error("模型 ID 不能为空");
    this.syncLocalModelPricing();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM model_pricing WHERE model_id = ?").run(trimmed);
      deleteModelPricingInFile(trimmed);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private recalculateBoundUsageCostsInTransaction(
    sourceModelId: string,
    pricing: ModelPricingInfo[],
    modelBindings: ModelPricingBinding[],
  ): number {
    const sourceId = normalizeModelIdForPricing(sourceModelId);
    const models = this.db
      .prepare("SELECT DISTINCT model FROM usage_records")
      .all() as unknown as Array<{ model: string }>;
    const matchingModels = models
      .map((row) => row.model)
      .filter((model) => normalizeModelIdForPricing(model) === sourceId);
    if (matchingModels.length === 0) return 0;

    const resolver = createModelPricingResolver(pricing, modelBindings);
    const update = this.db.prepare(
      `UPDATE usage_records SET
        pricing_model = ?, input_cost_usd = ?, output_cost_usd = ?,
        cache_read_cost_usd = ?, cache_creation_cost_usd = ?, total_cost_usd = ?
       WHERE id = ?`,
    );
    let recalculated = 0;
    for (let offset = 0; offset < matchingModels.length; offset += IN_BATCH_SIZE) {
      const batch = matchingModels.slice(offset, offset + IN_BATCH_SIZE);
      const placeholders = batch.map(() => "?").join(", ");
      const rows = this.db
        .prepare(
          `SELECT id, model, input_tokens, output_tokens, cache_read_tokens,
            cache_creation_tokens, cache_creation_1h_tokens, input_token_semantics
           FROM usage_records
           WHERE model IN (${placeholders})`,
        )
        .all(...batch) as unknown as UsageCostRow[];
      for (const row of rows) {
        const resolved = resolver.resolve(row.model);
        if (!resolved?.parsed) throw new Error("目标模型价格不可用");
        const cost = calculateUsageCost({
          inputTokens: row.input_tokens,
          outputTokens: row.output_tokens,
          cacheReadTokens: row.cache_read_tokens,
          cacheCreationTokens: row.cache_creation_tokens,
          cacheCreation1hTokens: row.cache_creation_1h_tokens,
          inputTokenSemantics: row.input_token_semantics,
        }, resolved.parsed);
        update.run(
          resolved.matchedModelId,
          cost.inputCostUsd,
          cost.outputCostUsd,
          cost.cacheReadCostUsd,
          cost.cacheCreationCostUsd,
          cost.totalCostUsd,
          row.id,
        );
        recalculated += 1;
      }
    }
    return recalculated;
  }

  bindModelPricing(
    modelId: string,
    targetModelId: string,
  ): { binding: ModelPricingBinding; recalculated: number } {
    const requested = normalizeModelPricingBinding({ modelId, targetModelId });
    this.syncLocalModelPricing();
    const pricing = this.pricingRows();
    const file = readModelPricingFile();
    const sourceId = normalizeModelIdForPricing(requested.modelId);
    const existing = file.modelBindings.find(
      (binding) => normalizeModelIdForPricing(binding.modelId) === sourceId,
    );
    if (!existing && createModelPricingResolver(pricing).resolve(requested.modelId)) {
      throw new Error("该模型已有自动匹配价格，无需手动绑定");
    }

    const targetId = normalizeModelIdForPricing(requested.targetModelId);
    const target = pricing.find((entry) => entry.modelId.toLowerCase() === targetId);
    if (!target) throw new Error("目标模型不在价格目录中");
    const binding = normalizeModelPricingBinding({
      modelId: requested.modelId,
      targetModelId: target.modelId,
    });
    if (
      existing &&
      normalizeModelIdForPricing(existing.targetModelId) === normalizeModelIdForPricing(binding.targetModelId)
    ) {
      return { binding: existing, recalculated: 0 };
    }

    const nextFile = {
      ...file,
      modelBindings: [
        ...file.modelBindings.filter(
          (candidate) => normalizeModelIdForPricing(candidate.modelId) !== sourceId,
        ),
        binding,
      ],
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const recalculated = this.recalculateBoundUsageCostsInTransaction(
        binding.modelId,
        pricing,
        nextFile.modelBindings,
      );
      writeModelPricingFile(nextFile);
      this.db.exec("COMMIT");
      return { binding, recalculated };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  unbindModelPricing(modelId: string): boolean {
    const sourceId = normalizeModelIdForPricing(modelId.trim());
    if (!sourceId) throw new Error("模型 ID 不能为空");
    const file = readModelPricingFile();
    const modelBindings = file.modelBindings.filter(
      (binding) => normalizeModelIdForPricing(binding.modelId) !== sourceId,
    );
    if (modelBindings.length === file.modelBindings.length) return false;
    writeModelPricingFile({ ...file, modelBindings });
    return true;
  }

  /** 扫描输出写入快照前计算成本；价格缺失时保留 undefined，后续同步价格可回填。 */
  private enrichUsageWithCosts(usage: UsageResponse): UsageResponse {
    const pricing = this.pricingRows();
    if (pricing.length === 0) return usage;
    const resolver = createModelPricingResolver(pricing, readModelPricingFile().modelBindings);
    return {
      ...usage,
      records: usage.records.map((record) => {
        const resolved = resolver.resolve(record.model);
        if (!resolved?.parsed) return record;
        const cost = calculateUsageCost(record, resolved.parsed);
        return {
          ...record,
          pricingModel: resolved.matchedModelId,
          inputCostUsd: cost.inputCostUsd,
          outputCostUsd: cost.outputCostUsd,
          cacheReadCostUsd: cost.cacheReadCostUsd,
          cacheCreationCostUsd: cost.cacheCreationCostUsd,
          totalCostUsd: cost.totalCostUsd,
          hasCost: true,
        };
      }),
    };
  }

  private statusRow(): StatusRow {
    return this.db
      .prepare("SELECT * FROM usage_sync_state WHERE id = 1")
      .get() as unknown as StatusRow;
  }

  getStatus(): UsageSyncStatus {
    return toStatus(this.statusRow());
  }

  /** 心跳与本地状态展示用的最后成功提交时间。 */
  getUsageSyncedAt(): number | null {
    return this.statusRow().synced_at;
  }

  /**
   * 热路径不再持久化 37.5MB 响应体：usage_snapshots.response_json 只存快照时的
   * sync 状态（~200B）；这里按需从 usage_records / usage_sources 重建逐字段等价
   * 的旧版整包文档。旧库若仍是整包 JSON，直接原样返回。
   */
  getSnapshotDocument(): { json: string; revision: number } | null {
    return this.readTransaction(() => {
      const row = this.db
        .prepare("SELECT response_json, revision FROM usage_snapshots WHERE id = 1")
        .get() as unknown as SnapshotRow | undefined;
      if (!row) return null;
      return {
        json: this.snapshotDocumentJson(row.response_json, row.revision),
        revision: row.revision,
      };
    });
  }

  private snapshotDocumentJson(stored: string, revision: number): string {
    if (stored.length > 0) {
      try {
        const parsed = JSON.parse(stored) as unknown;
        if (isPlainRecord(parsed)) {
          // v6 及更早：response_json 是完整文档。
          if (Array.isArray((parsed as { records?: unknown }).records)) return stored;
          // 新版紧凑元数据：只保存了提交时的 sync 状态。
          const sync = (parsed as { sync?: unknown }).sync as UsageSyncStatus | undefined;
          if (isPlainRecord(sync)) return this.buildSnapshotJson(sync as UsageSyncStatus, revision);
        }
      } catch {
        // 损坏内容按当前状态重建，保持 GET /api/usage 可用。
      }
    }
    return this.buildSnapshotJson(this.getStatus(), revision);
  }

  /** 从归一化表组装与旧 response_json 逐字段一致的完整快照文档。 */
  private buildSnapshotJson(sync: UsageSyncStatus, revision: number): string {
    const rows = this.db
      .prepare("SELECT * FROM usage_records ORDER BY timestamp_ms DESC, id ASC")
      .all() as unknown as RecordRow[];
    const records = rows.map((row) => mapRecordRow(row, true));
    const sources = this.sourceList();
    const response: UsageSnapshotResponse = {
      records,
      sources,
      scannedFiles: sources.reduce((sum, source) => sum + source.scannedFiles, 0),
      skippedFiles: sources.reduce((sum, source) => sum + source.skippedFiles, 0),
      syncedAt: sync.syncedAt ?? 0,
      revision,
      snapshotAvailable: true,
      sync,
    };
    return JSON.stringify(response);
  }

  getSnapshotJson(): string | null {
    return this.getSnapshotDocument()?.json ?? null;
  }

  getSnapshot(): UsageSnapshotResponse | null {
    const json = this.getSnapshotJson();
    return json === null ? null : (JSON.parse(json) as UsageSnapshotResponse);
  }

  getEmptySnapshot(): UsageSnapshotResponse {
    const sync = this.getStatus();
    return {
      records: [],
      sources: [],
      scannedFiles: 0,
      skippedFiles: 0,
      syncedAt: sync.syncedAt ?? 0,
      revision: sync.revision,
      snapshotAvailable: false,
      sync,
    };
  }

  markSyncStarted(now = Date.now()): UsageSyncStatus {
    this.db
      .prepare(
        `UPDATE usage_sync_state
         SET phase = 'importing', started_at = ?, duration_ms = NULL, error = NULL
         WHERE id = 1`,
      )
      .run(now);
    return this.getStatus();
  }

  markSyncFailed(error: unknown, now = Date.now()): UsageSyncStatus {
    const current = this.statusRow();
    const durationMs = current.started_at === null ? null : Math.max(0, now - current.started_at);
    this.db
      .prepare(
        `UPDATE usage_sync_state
         SET phase = 'error', duration_ms = ?, error = ?
         WHERE id = 1`,
      )
      .run(durationMs, errorMessage(error));
    return this.getStatus();
  }

  getSessionLogStates(harness: HarnessId): UsageSessionLogState[] {
    const rows = this.db
      .prepare("SELECT * FROM session_log_sync WHERE harness = ? ORDER BY file_path")
      .all(harness) as unknown as Array<{
      harness: HarnessId;
      file_path: string;
      file_size: number;
      mtime_ms: number;
      cursor_offset: number;
      parser_state_json: string | null;
      tail_fingerprint: string | null;
      last_error: string | null;
      updated_at: number;
    }>;
    return rows.map((row) => ({
      harness: row.harness,
      filePath: row.file_path,
      fileSize: row.file_size,
      mtimeMs: row.mtime_ms,
      cursorOffset: row.cursor_offset,
      parserStateJson: row.parser_state_json,
      tailFingerprint: row.tail_fingerprint,
      lastError: row.last_error,
      updatedAt: row.updated_at,
    }));
  }

  /** 上次成功提交的各来源摘要；单来源同步失败时用于保留其最后成功数据（M5）。 */
  getSourceRows(): Map<HarnessId, {
    recordCount: number;
    scannedFiles: number;
    skippedFiles: number;
    source: string;
    sourceAvailable: boolean;
  }> {
    const rows = this.db
      .prepare("SELECT * FROM usage_sources")
      .all() as unknown as Array<{
      harness: HarnessId;
      record_count: number;
      scanned_files: number;
      skipped_files: number;
      source: string;
      source_available: number;
    }>;
    return new Map(
      rows.map((row) => [
        row.harness,
        {
          recordCount: row.record_count,
          scannedFiles: row.scanned_files,
          skippedFiles: row.skipped_files,
          source: row.source,
          sourceAvailable: row.source_available === 1,
        },
      ]),
    );
  }

  getDedupKeys(harness: HarnessId): string[] {
    return (
      this.db
        .prepare("SELECT dedup_key FROM usage_dedup WHERE harness = ?")
        .all(harness) as unknown as Array<{ dedup_key: string }>
    ).map((row) => row.dedup_key);
  }

  /** 已定价记录的稳定身份 → 成本输入与已落库成本，供整表重写时保留历史成本。 */
  private readPricedRecordCosts(): Map<string, PricedRecordCostRow> {
    const rows = this.db
      .prepare(
        `SELECT harness, record_id, model, input_tokens, output_tokens, cache_read_tokens,
                cache_creation_tokens, cache_creation_1h_tokens, input_token_semantics,
                pricing_model, input_cost_usd, output_cost_usd, cache_read_cost_usd,
                cache_creation_cost_usd, total_cost_usd
         FROM usage_records
         WHERE total_cost_usd IS NOT NULL`,
      )
      .all() as unknown as PricedRecordCostRow[];
    return new Map(rows.map((row) => [`${row.harness}\u0000${row.record_id}`, row]));
  }

  /**
   * 来源级整表重写会按当前价目重新 enrich；同一稳定身份且成本输入未变的
   * 历史记录必须保留已落库成本（cc-switch 口径：已有非空成本不随价格修改
   * 重算），否则 Devin 冷导入/重建会在改价后把历史成本整表重定价。
   */
  private withHistoricalCost(
    record: UsageRecord,
    previous: PricedRecordCostRow | undefined,
  ): UsageRecord {
    if (previous === undefined || previous.total_cost_usd === null) return record;
    if (!sameCostInputs(previous, record)) return record;
    return {
      ...record,
      pricingModel: previous.pricing_model ?? undefined,
      inputCostUsd: previous.input_cost_usd ?? undefined,
      outputCostUsd: previous.output_cost_usd ?? undefined,
      cacheReadCostUsd: previous.cache_read_cost_usd ?? undefined,
      cacheCreationCostUsd: previous.cache_creation_cost_usd ?? undefined,
      totalCostUsd: previous.total_cost_usd,
      hasCost: true,
    };
  }

  /**
   * 按来源增量提交（Phase 2 P1）。只触碰本轮传入的 harness：不再全量读库、
   * 全量 Hash 或整表 DELETE + INSERT；记录变更、去重账本、游标、来源摘要、
   * 快照与云同步 Outbox 仍在同一 BEGIN IMMEDIATE 事务内原子提交。
   */
  commitDeltas(
    deltas: HarnessSyncDelta[],
    now = Date.now(),
    syncedAt = now,
  ): UsageCommitResult {
    if (new Set(deltas.map((delta) => delta.harness)).size !== deltas.length) {
      throw new Error("同一来源出现多个增量事务批次");
    }
    for (const delta of deltas) {
      validateSourceSummaryForStorage({ harness: delta.harness, ...delta.sourceSummary });
      if (delta.mode === "incremental") {
        for (const entry of delta.upserts) validateRecordForStorage(entry.record);
        for (const cursor of delta.changedCursors) validateCursorForStorage(cursor);
      } else if (delta.mode === "replace_source") {
        for (const entry of delta.records) validateRecordForStorage(entry.record);
        for (const cursor of delta.cursors) validateCursorForStorage(cursor);
      } else {
        for (const cursor of delta.changedCursors ?? []) validateCursorForStorage(cursor);
      }
    }

    let resolver: ModelPricingResolver<ModelPricingInfo> | undefined;
    const getResolver = () => {
      resolver ??= createModelPricingResolver(this.pricingRows(), readModelPricingFile().modelBindings);
      return resolver;
    };

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.db
        .prepare("SELECT revision, content_hash FROM usage_snapshots WHERE id = 1")
        .get() as unknown as { revision: number; content_hash: string } | undefined;
      const current = this.statusRow();
      const existingSources = this.getSourceRows();
      const allUnchanged =
        deltas.length > 0 && deltas.every((delta) => delta.mode === "unchanged");
      const summariesMatch = deltas.every((delta) => {
        const existing = existingSources.get(delta.harness);
        return existing !== undefined && !this.sourceSummaryDiffers(existing, delta.sourceSummary);
      });

      // 零变化快速路径：0 读库（除来源摘要/游标差量）、0 定价、0 Hash、同 revision。
      if (allUnchanged && previous !== undefined && summariesMatch) {
        for (const delta of deltas) {
          if (delta.mode === "unchanged" && (delta.changedCursors?.length ?? 0) > 0) {
            this.writeChangedCursors(delta.changedCursors!, now);
          }
        }
        const totalRecordCount = this.totalRecordCount();
        const durationMs =
          current.started_at === null ? null : Math.max(0, now - current.started_at);
        const sync: UsageSyncStatus = {
          phase: "ready",
          revision: previous.revision,
          hasSnapshot: true,
          startedAt: current.started_at,
          syncedAt,
          durationMs,
          error: null,
          recordCount: totalRecordCount,
        };
        this.writeSnapshotAndStatus(
          previous.revision,
          previous.content_hash,
          JSON.stringify({ v: 1, sync }),
          sync,
          totalRecordCount,
          now,
        );
        this.db.exec("COMMIT");
        return {
          revision: previous.revision,
          changed: false,
          recordCount: totalRecordCount,
          syncedAt,
        };
      }

      let dataChanged = previous === undefined;
      const cloudUpserts = new Map<string, UsageRecord>();
      const cloudDeletes = new Map<string, { harness: HarnessId; id: string; timestamp: number }>();
      const cloudReplaced: Array<{ harness: HarnessId; records: UsageRecord[] }> = [];
      const cloudKey = (harness: HarnessId, id: string) => `${harness}\u0000${id}`;

      for (const delta of deltas) {
        if (delta.mode === "unchanged") {
          if ((delta.changedCursors?.length ?? 0) > 0) {
            this.writeChangedCursors(delta.changedCursors!, now);
          }
        } else if (delta.mode === "incremental") {
          if (
            this.applyIncrementalDelta(
              delta,
              now,
              cloudUpserts,
              cloudDeletes,
              cloudKey,
              getResolver,
            )
          ) {
            dataChanged = true;
          }
        } else if (this.applyReplaceSourceDelta(delta, now, cloudReplaced, getResolver)) {
          dataChanged = true;
        }

        const recordCount = this.countHarnessRecords(delta.harness);
        if (this.syncSourceRow(delta.harness, delta.sourceSummary, recordCount, existingSources)) {
          dataChanged = true;
        }
      }

      if (cloudUpserts.size > 0 || cloudDeletes.size > 0 || cloudReplaced.length > 0) {
        const cloudDelta: CloudDeltaInput = {
          upserts: Array.from(cloudUpserts.values()),
          deletes: Array.from(cloudDeletes.values()),
          replacedHarnesses: cloudReplaced,
        };
        this.enqueueCloudDelta(cloudDelta, now);
      }

      const revision = dataChanged ? (previous?.revision ?? 0) + 1 : (previous?.revision ?? 0);
      const totalRecordCount = this.totalRecordCount();
      const contentHash = dataChanged
        ? `delta-v7:${revision}`
        : (previous?.content_hash ?? `delta-v7:${revision}`);
      const durationMs = current.started_at === null ? null : Math.max(0, now - current.started_at);
      const sync: UsageSyncStatus = {
        phase: "ready",
        revision,
        hasSnapshot: true,
        startedAt: current.started_at,
        syncedAt,
        durationMs,
        error: null,
        recordCount: totalRecordCount,
      };
      this.writeSnapshotAndStatus(
        revision,
        contentHash,
        JSON.stringify({ v: 1, sync }),
        sync,
        totalRecordCount,
        now,
      );
      this.db.exec("COMMIT");
      return { revision, changed: dataChanged, recordCount: totalRecordCount, syncedAt };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private sourceSummaryDiffers(
    existing: { scannedFiles: number; skippedFiles: number; source: string; sourceAvailable: boolean },
    summary: { scannedFiles: number; skippedFiles: number; source: string; sourceAvailable: boolean },
  ): boolean {
    return (
      existing.scannedFiles !== summary.scannedFiles ||
      existing.skippedFiles !== summary.skippedFiles ||
      existing.source !== summary.source ||
      existing.sourceAvailable !== summary.sourceAvailable
    );
  }

  private syncSourceRow(
    harness: HarnessId,
    summary: { scannedFiles: number; skippedFiles: number; source: string; sourceAvailable: boolean },
    recordCount: number,
    existingSources: Map<HarnessId, {
      recordCount: number;
      scannedFiles: number;
      skippedFiles: number;
      source: string;
      sourceAvailable: boolean;
    }>,
  ): boolean {
    const existing = existingSources.get(harness);
    const differs =
      existing === undefined ||
      this.sourceSummaryDiffers(existing, summary) ||
      existing.recordCount !== recordCount;
    if (!differs) return false;
    this.db
      .prepare(
        `INSERT INTO usage_sources (
          harness, record_count, scanned_files, skipped_files, source, source_available
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(harness) DO UPDATE SET
          record_count = excluded.record_count,
          scanned_files = excluded.scanned_files,
          skipped_files = excluded.skipped_files,
          source = excluded.source,
          source_available = excluded.source_available`,
      )
      .run(
        harness,
        recordCount,
        summary.scannedFiles,
        summary.skippedFiles,
        summary.source,
        summary.sourceAvailable ? 1 : 0,
      );
    existingSources.set(harness, { ...summary, recordCount });
    return true;
  }

  private countHarnessRecords(harness: HarnessId): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM usage_records WHERE harness = ?")
      .get(harness) as { count: number };
    return Number(row.count) || 0;
  }

  private totalRecordCount(): number {
    const row = this.db
      .prepare("SELECT COALESCE(SUM(record_count), 0) AS total FROM usage_sources")
      .get() as { total: number };
    return Number(row.total) || 0;
  }

  private writeSnapshotAndStatus(
    revision: number,
    contentHash: string,
    snapshotMetaJson: string,
    sync: UsageSyncStatus,
    recordCount: number,
    now: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO usage_snapshots (id, revision, content_hash, response_json, updated_at)
         VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           revision = excluded.revision,
           content_hash = excluded.content_hash,
           response_json = excluded.response_json,
           updated_at = excluded.updated_at`,
      )
      .run(revision, contentHash, snapshotMetaJson, now);
    this.db
      .prepare(
        `UPDATE usage_sync_state
         SET phase = 'ready', revision = ?, has_snapshot = 1, synced_at = ?,
             duration_ms = ?, error = NULL, record_count = ?
         WHERE id = 1`,
      )
      .run(revision, sync.syncedAt, sync.durationMs, recordCount);
  }

  private writeChangedCursors(cursors: UsageSessionLogState[], now: number): void {
    if (cursors.length === 0) return;
    const byHarness = new Map<HarnessId, UsageSessionLogState[]>();
    for (const cursor of cursors) {
      const list = byHarness.get(cursor.harness) ?? [];
      list.push(cursor);
      byHarness.set(cursor.harness, list);
    }
    const upsert = this.db.prepare(`
      INSERT INTO session_log_sync (
        harness, file_path, file_size, mtime_ms, cursor_offset,
        parser_state_json, tail_fingerprint, last_error, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(harness, file_path) DO UPDATE SET
        file_size = excluded.file_size,
        mtime_ms = excluded.mtime_ms,
        cursor_offset = excluded.cursor_offset,
        parser_state_json = excluded.parser_state_json,
        tail_fingerprint = excluded.tail_fingerprint,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at
    `);
    for (const [harness, list] of byHarness) {
      const existingRows = this.db
        .prepare(
          `SELECT file_path, file_size, mtime_ms, cursor_offset,
                  parser_state_json, tail_fingerprint, last_error
           FROM session_log_sync WHERE harness = ?`,
        )
        .all(harness) as unknown as Array<{
        file_path: string;
        file_size: number | null;
        mtime_ms: number | null;
        cursor_offset: number | null;
        parser_state_json: string | null;
        tail_fingerprint: string | null;
        last_error: string | null;
      }>;
      const existing = new Map(existingRows.map((row) => [row.file_path, row]));
      for (const cursor of list) {
        const previous = existing.get(cursor.filePath);
        if (
          previous !== undefined &&
          previous.file_size === cursor.fileSize &&
          previous.mtime_ms === cursor.mtimeMs &&
          previous.cursor_offset === cursor.cursorOffset &&
          previous.parser_state_json === cursor.parserStateJson &&
          previous.tail_fingerprint === cursor.tailFingerprint &&
          previous.last_error === cursor.lastError
        ) {
          continue;
        }
        upsert.run(
          cursor.harness,
          cursor.filePath,
          cursor.fileSize,
          cursor.mtimeMs,
          cursor.cursorOffset,
          cursor.parserStateJson,
          cursor.tailFingerprint,
          cursor.lastError,
          now,
        );
        existing.set(cursor.filePath, {
          file_path: cursor.filePath,
          file_size: cursor.fileSize,
          mtime_ms: cursor.mtimeMs,
          cursor_offset: cursor.cursorOffset,
          parser_state_json: cursor.parserStateJson,
          tail_fingerprint: cursor.tailFingerprint,
          last_error: cursor.lastError,
        });
      }
    }
  }

  private deleteCursorPaths(harness: HarnessId, filePaths: readonly string[]): void {
    for (let start = 0; start < filePaths.length; start += IN_BATCH_SIZE) {
      const batch = filePaths.slice(start, start + IN_BATCH_SIZE);
      if (batch.length === 0) continue;
      this.db
        .prepare(
          `DELETE FROM session_log_sync
           WHERE harness = ? AND file_path IN (${batch.map(() => "?").join(",")})`,
        )
        .run(harness, ...batch);
    }
  }

  private costFieldsFor(
    record: UsageRecord,
    resolver: ModelPricingResolver<ModelPricingInfo>,
  ): Partial<UsageRecord> {
    const resolved = resolver.resolve(record.model);
    if (!resolved?.parsed) return {};
    const cost = calculateUsageCost(record, resolved.parsed);
    return {
      pricingModel: resolved.matchedModelId,
      inputCostUsd: cost.inputCostUsd,
      outputCostUsd: cost.outputCostUsd,
      cacheReadCostUsd: cost.cacheReadCostUsd,
      cacheCreationCostUsd: cost.cacheCreationCostUsd,
      totalCostUsd: cost.totalCostUsd,
      hasCost: true,
    };
  }

  private recordWithCost(
    record: UsageRecord,
    previousCost: PricedRecordCostRow | undefined,
    getResolver: () => ModelPricingResolver<ModelPricingInfo>,
  ): UsageRecord {
    if (
      previousCost !== undefined &&
      previousCost.total_cost_usd !== null &&
      sameCostInputs(previousCost, record)
    ) {
      return this.withHistoricalCost(record, previousCost);
    }
    if (record.hasCost === true) return record;
    return { ...record, ...this.costFieldsFor(record, getResolver()) };
  }

  private insertRecordRow(record: UsageRecord, sourceFile: string | null): number {
    const result = this.db
      .prepare(
        `INSERT INTO usage_records (
          record_id, request_id, session_id, harness, project, model, provider,
          timestamp_ms, input_tokens, output_tokens, cache_read_tokens,
          cache_creation_tokens, cache_creation_1h_tokens, total_tokens, input_token_semantics,
          has_token_usage, credits, has_credit, reported_credits, billable,
          context_usage_ratio, estimated_duration_ms, first_token_ms,
          pricing_model, input_cost_usd, output_cost_usd, cache_read_cost_usd,
          cache_creation_cost_usd, total_cost_usd, source_file, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.requestId,
        record.sessionId,
        record.harness,
        record.project,
        record.model,
        record.provider,
        record.timestamp,
        record.inputTokens,
        record.outputTokens,
        record.cacheReadTokens,
        record.cacheCreationTokens,
        record.cacheCreation1hTokens ?? 0,
        record.totalTokens,
        record.inputTokenSemantics,
        record.hasTokenUsage ? 1 : 0,
        record.credits,
        record.hasCredit ? 1 : 0,
        nullableNumber(record.reportedCredits),
        record.billable === undefined ? null : record.billable ? 1 : 0,
        nullableNumber(record.contextUsageRatio),
        nullableNumber(record.estimatedDurationMs),
        nullableNumber(record.firstTokenMs),
        record.hasCost === true ? record.pricingModel ?? null : null,
        nullableNumber(record.inputCostUsd),
        nullableNumber(record.outputCostUsd),
        nullableNumber(record.cacheReadCostUsd),
        nullableNumber(record.cacheCreationCostUsd),
        nullableNumber(record.totalCostUsd),
        sourceFile,
        record.status,
      );
    return Number(result.lastInsertRowid);
  }

  private updateRecordRow(rowId: number, record: UsageRecord, sourceFile: string | null): void {
    this.db
      .prepare(
        `UPDATE usage_records SET
          request_id = ?, session_id = ?, harness = ?, project = ?, model = ?, provider = ?,
          timestamp_ms = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?,
          cache_creation_tokens = ?, cache_creation_1h_tokens = ?, total_tokens = ?,
          input_token_semantics = ?, has_token_usage = ?, credits = ?, has_credit = ?,
          reported_credits = ?, billable = ?, context_usage_ratio = ?, estimated_duration_ms = ?,
          first_token_ms = ?, pricing_model = ?, input_cost_usd = ?, output_cost_usd = ?,
          cache_read_cost_usd = ?, cache_creation_cost_usd = ?, total_cost_usd = ?,
          source_file = ?, status = ?
         WHERE id = ?`,
      )
      .run(
        record.requestId,
        record.sessionId,
        record.harness,
        record.project,
        record.model,
        record.provider,
        record.timestamp,
        record.inputTokens,
        record.outputTokens,
        record.cacheReadTokens,
        record.cacheCreationTokens,
        record.cacheCreation1hTokens ?? 0,
        record.totalTokens,
        record.inputTokenSemantics,
        record.hasTokenUsage ? 1 : 0,
        record.credits,
        record.hasCredit ? 1 : 0,
        nullableNumber(record.reportedCredits),
        record.billable === undefined ? null : record.billable ? 1 : 0,
        nullableNumber(record.contextUsageRatio),
        nullableNumber(record.estimatedDurationMs),
        nullableNumber(record.firstTokenMs),
        record.hasCost === true ? record.pricingModel ?? null : null,
        nullableNumber(record.inputCostUsd),
        nullableNumber(record.outputCostUsd),
        nullableNumber(record.cacheReadCostUsd),
        nullableNumber(record.cacheCreationCostUsd),
        nullableNumber(record.totalCostUsd),
        sourceFile,
        record.status,
        rowId,
      );
  }

  private upsertDedupRow(
    harness: HarnessId,
    dedupKey: string,
    rowId: number,
    now: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO usage_dedup (harness, dedup_key, record_row_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(harness, dedup_key) DO UPDATE SET
           record_row_id = excluded.record_row_id`,
      )
      .run(harness, dedupKey, rowId, now);
  }

  private applyIncrementalDelta(
    delta: Extract<HarnessSyncDelta, { mode: "incremental" }>,
    now: number,
    cloudUpserts: Map<string, UsageRecord>,
    cloudDeletes: Map<string, { harness: HarnessId; id: string; timestamp: number }>,
    cloudKey: (harness: HarnessId, id: string) => string,
    getResolver: () => ModelPricingResolver<ModelPricingInfo>,
  ): boolean {
    let dataChanged = false;

    // Step 2a：先读待删行（保留历史成本 + 净变更判定），再先删 dedup 后删记录，
    // 防止文件重写时旧 dedup_key 阻塞同 ID 重插。
    const deletedById = new Map<string, RecordRow>();
    if (delta.deleteSourceFiles.length > 0) {
      for (const row of this.readRecordRowsBySourceFiles(delta.harness, delta.deleteSourceFiles)) {
        deletedById.set(row.record_id, row);
      }
    }
    if (delta.deleteRecordIds.length > 0) {
      for (const row of this.readRecordRowsByIds(delta.harness, delta.deleteRecordIds)) {
        deletedById.set(row.record_id, row);
      }
    }
    if (deletedById.size > 0) {
      const dedupKeys = Array.from(deletedById.keys());
      for (let start = 0; start < dedupKeys.length; start += IN_BATCH_SIZE) {
        const batch = dedupKeys.slice(start, start + IN_BATCH_SIZE);
        this.db
          .prepare(
            `DELETE FROM usage_dedup
             WHERE harness = ? AND dedup_key IN (${batch.map(() => "?").join(",")})`,
          )
          .run(delta.harness, ...batch);
      }
      const rowIds = Array.from(deletedById.values()).map((row) => row.id);
      for (let start = 0; start < rowIds.length; start += IN_BATCH_SIZE) {
        const batch = rowIds.slice(start, start + IN_BATCH_SIZE);
        this.db
          .prepare(`DELETE FROM usage_records WHERE id IN (${batch.map(() => "?").join(",")})`)
          .run(...batch);
      }
      for (const row of deletedById.values()) {
        cloudDeletes.set(cloudKey(delta.harness, row.record_id), {
          harness: delta.harness,
          id: row.record_id,
          timestamp: row.timestamp_ms,
        });
      }
    }

    // Step 2b：先批量查询库内既有行与 dedup，再按 source_file 归属归并
    // delta.upserts。否则同轮 A/B 同时出现时，B 会在批内顶掉 A 的合法更新，
    // 随后又被跨文件守卫跳过，导致 A 的同文件更新被静默丢弃。
    const candidateIds = Array.from(new Set(delta.upserts.map((entry) => entry.record.id)));
    const existingById = new Map(
      this.readRecordRowsByIds(delta.harness, candidateIds).map((row) => [row.record_id, row]),
    );
    const existingDedup = this.filterExistingDedupKeys(delta.harness, candidateIds);

    const entries = new Map<string, DeltaRecordEntry>();
    for (const entry of delta.upserts) {
      const id = entry.record.id;
      const existingRow = existingById.get(id);
      const previous = entries.get(id);
      if (existingRow !== undefined) {
        // 已存在行：只接受 always 且同来源（或来源未知）的更新；if_missing 与
        // 跨文件条目一律不参与，避免顶掉 winner 后又被跨文件守卫跳过。
        if (entry.overwrite !== "always") continue;
        // v6→v7 升级后 existingRow.source_file 可能为 NULL；此时同批先序
        // winner 的来源由 previous.sourceFile 携带，必须一并合取，否则后序
        // 跨文件 B 会顶掉 A 并永久抢占 source_file。
        const heldSource = existingRow.source_file ?? previous?.sourceFile ?? null;
        if (
          heldSource !== null &&
          entry.sourceFile !== null &&
          heldSource !== entry.sourceFile
        ) {
          continue;
        }
        entries.set(id, entry);
        continue;
      }
      if (previous === undefined) {
        entries.set(id, entry);
        continue;
      }
      // 新行（含本轮刚删除后重写）：always 仅可覆写同来源（或来源未知）的
      // 前项；跨文件共享 ID 保留先见 winner。
      if (entry.overwrite !== "always") continue;
      if (
        previous.sourceFile !== null &&
        entry.sourceFile !== null &&
        previous.sourceFile !== entry.sourceFile
      ) {
        continue;
      }
      entries.set(id, entry);
    }

    for (const entry of entries.values()) {
      const canonical = canonicalRecord(entry.record);
      const existingRow = existingById.get(canonical.id);
      if (
        entry.overwrite !== "always" &&
        (existingRow !== undefined || existingDedup.has(canonical.id))
      ) {
        continue;
      }
      if (existingRow !== undefined) {
        // always 只允许覆写同一来源文件（或来源未知）的记录：两文件共享同
        // record.id 时，其他文件的 winner 必须按 first-wins 保留。
        if (
          entry.overwrite === "always" &&
          existingRow.source_file !== null &&
          entry.sourceFile !== null &&
          existingRow.source_file !== entry.sourceFile
        ) {
          continue;
        }
        const existingRecord = mapRecordRow(existingRow, false);
        if (sameUsageRecord(canonical, existingRecord)) {
          if (existingRow.source_file === null && entry.sourceFile !== null) {
            this.db
              .prepare("UPDATE usage_records SET source_file = ? WHERE id = ?")
              .run(entry.sourceFile, existingRow.id);
          }
          continue;
        }
        const withCost = this.recordWithCost(canonical, costRowOf(existingRow), getResolver);
        this.updateRecordRow(existingRow.id, withCost, entry.sourceFile);
        this.upsertDedupRow(delta.harness, withCost.id, existingRow.id, now);
        dataChanged = true;
        cloudUpserts.set(cloudKey(delta.harness, withCost.id), withCost);
        cloudDeletes.delete(cloudKey(delta.harness, withCost.id));
        continue;
      }

      const deletedRow = deletedById.get(canonical.id);
      const withCost = this.recordWithCost(
        canonical,
        deletedRow === undefined ? undefined : costRowOf(deletedRow),
        getResolver,
      );
      const rowId = this.insertRecordRow(withCost, entry.sourceFile);
      this.upsertDedupRow(delta.harness, withCost.id, rowId, now);
      if (
        deletedRow === undefined ||
        !sameUsageRecord(canonical, mapRecordRow(deletedRow, false))
      ) {
        dataChanged = true;
      }
      cloudUpserts.set(cloudKey(delta.harness, withCost.id), withCost);
      cloudDeletes.delete(cloudKey(delta.harness, withCost.id));
    }

    // 被删除且未被 upserts 恢复的记录构成真实删除。
    for (const row of deletedById.values()) {
      if (!entries.has(row.record_id)) dataChanged = true;
    }

    // Step 2c：游标与来源摘要。
    this.deleteCursorPaths(delta.harness, delta.deletedCursorPaths);
    this.writeChangedCursors(delta.changedCursors, now);
    return dataChanged;
  }

  private applyReplaceSourceDelta(
    delta: Extract<HarnessSyncDelta, { mode: "replace_source" }>,
    now: number,
    cloudReplaced: Array<{ harness: HarnessId; records: UsageRecord[] }>,
    getResolver: () => ModelPricingResolver<ModelPricingInfo>,
  ): boolean {
    const oldRows = this.db
      .prepare("SELECT * FROM usage_records WHERE harness = ?")
      .all(delta.harness) as unknown as RecordRow[];
    const oldById = new Map(oldRows.map((row) => [row.record_id, row]));

    const newById = new Map<string, { record: UsageRecord; sourceFile: string | null }>();
    for (const entry of delta.records) {
      const canonical = canonicalRecord(entry.record);
      if (newById.has(canonical.id)) continue;
      newById.set(canonical.id, { record: canonical, sourceFile: entry.sourceFile });
    }

    let recordsDiffer = oldRows.length !== newById.size;
    let needsSourceFileBackfill = false;
    const finalEntries: Array<{ record: UsageRecord; sourceFile: string | null }> = [];
    for (const [id, entry] of newById) {
      const oldRow = oldById.get(id);
      if (oldRow === undefined) {
        recordsDiffer = true;
      } else {
        if (!sameUsageRecord(entry.record, mapRecordRow(oldRow, false))) recordsDiffer = true;
        if (oldRow.source_file !== entry.sourceFile) needsSourceFileBackfill = true;
      }
      finalEntries.push({
        record: this.recordWithCost(
          entry.record,
          oldRow === undefined ? undefined : costRowOf(oldRow),
          getResolver,
        ),
        sourceFile: entry.sourceFile,
      });
    }

    if (recordsDiffer || needsSourceFileBackfill || delta.resetDedup) {
      if (oldRows.length > 0) {
        this.db.prepare("DELETE FROM usage_records WHERE harness = ?").run(delta.harness);
      }
      // 同库刷新（resetDedup=false）不得清空历史 dedup 账本：旧键可能仍代表
      // 有效历史，只有来源级重建才允许重置。
      if (delta.resetDedup) {
        const hasDedup =
          this.db
            .prepare("SELECT 1 AS found FROM usage_dedup WHERE harness = ? LIMIT 1")
            .get(delta.harness) !== undefined;
        if (hasDedup) {
          this.db.prepare("DELETE FROM usage_dedup WHERE harness = ?").run(delta.harness);
        }
      }
      for (const entry of finalEntries) {
        const rowId = this.insertRecordRow(entry.record, entry.sourceFile);
        this.upsertDedupRow(delta.harness, entry.record.id, rowId, now);
      }
    }
    const hasCursors =
      this.db
        .prepare("SELECT 1 AS found FROM session_log_sync WHERE harness = ? LIMIT 1")
        .get(delta.harness) !== undefined;
    if (hasCursors) {
      this.db.prepare("DELETE FROM session_log_sync WHERE harness = ?").run(delta.harness);
    }
    this.writeChangedCursors(delta.cursors, now);

    // 仅记录集合真实变化才递增 revision/发云事件；单纯 source_file 回填或
    // 空 resetDedup 不伪造变更。
    if (recordsDiffer) {
      cloudReplaced.push({
        harness: delta.harness,
        records: finalEntries.map((entry) => entry.record),
      });
    }
    return recordsDiffer;
  }

  private enqueueCloudDelta(delta: CloudDeltaInput, now: number): void {
    const binding = this.cloudSync.getActiveBinding();
    if (!binding || binding.status !== "active") return;
    const secret = this.cloudSecretProvider();
    if (secret === null) {
      this.cloudSync.setBindingStatus(binding.accountId, "needs_reauth", now);
      return;
    }
    const diff = computeCloudDelta(
      delta,
      (harness, keys) => this.cloudSync.getProjectionForKeys(binding.streamId, harness, keys),
      (harness) => this.cloudSync.getProjectionForHarness(binding.streamId, harness),
      secret,
      binding.uploadProject,
    );
    this.cloudSync.enqueueEvents(binding, [...diff.upserts, ...diff.deletes], now);
  }

  commitSnapshot(
    usage: UsageResponse,
    now = Date.now(),
    incrementals: UsageIncrementalCommit[] = [],
  ): UsageCommitResult {
    validateUsageForStorage(usage);
    // 内容代次只代表扫描器采集到的用量本身；价格目录变化不能伪装成用量变化。
    const contentHash = createHash("sha256").update(snapshotContent(usage)).digest("hex");
    usage = this.enrichUsageWithCosts(usage);
    validateUsageForStorage(usage);
    if (new Set(incrementals.map((incremental) => incremental.harness)).size !== incrementals.length) {
      throw new Error("同一来源出现多个增量事务批次");
    }

    // hash 在事务外计算；代次判定、响应构造和全部写入必须在同一写事务内，
    // 防止另一个连接在两条语句之间提交不同代数据。
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // 来源级重建的 resetDedup 只有在该来源确有记录或账本行时才需要强制
      // 重写；来源长期不可用（如未安装）时的空 reset 不能让每轮 no-op 提交
      // 都重写全部归一化记录。
      const resetDedupHarnesses = incrementals
        .filter((incremental) => incremental.resetDedup)
        .filter((incremental) =>
          (
            this.db
              .prepare(
                `SELECT (EXISTS (SELECT 1 FROM usage_dedup WHERE harness = ?)
                        OR EXISTS (SELECT 1 FROM usage_records WHERE harness = ?)) AS has_rows`,
              )
              .get(incremental.harness, incremental.harness) as { has_rows: number }
          ).has_rows === 1,
        )
        .map((incremental) => incremental.harness);
      const previous = this.db
        .prepare("SELECT revision, content_hash FROM usage_snapshots WHERE id = 1")
        .get() as unknown as { revision: number; content_hash: string } | undefined;
      const current = this.statusRow();
      const changed = previous?.content_hash !== contentHash;
      const revision = changed ? (previous?.revision ?? 0) + 1 : (previous?.revision ?? 0);
      const durationMs = current.started_at === null ? null : Math.max(0, now - current.started_at);
      const sync: UsageSyncStatus = {
        phase: "ready",
        revision,
        hasSnapshot: true,
        startedAt: current.started_at,
        syncedAt: usage.syncedAt,
        durationMs,
        error: null,
        recordCount: usage.records.length,
      };
      // 只持久化提交时的 sync 状态；完整响应按需从归一化表重建。
      const snapshotMetaJson = JSON.stringify({ v: 1, sync });

      if (changed || resetDedupHarnesses.length > 0) {
        // 整表重写会重新按当前价目 enrich；对稳定身份且成本输入未变的历史记录
        // 保留已落库成本，避免价格变更后被来源级重建路径整表重定价。
        const previousCosts = this.readPricedRecordCosts();
        const recordsForStorage = usage.records.map((record) =>
          this.withHistoricalCost(
            record,
            previousCosts.get(`${record.harness}\u0000${record.id}`),
          ),
        );
        // 全量候选不经过 dedup 过滤；普通提交保留历史账本。来源级重建则明确
        // 重置该来源账本，因为被截断/重写文件中的旧键可能已不再是有效历史。
        this.db.prepare("DELETE FROM usage_records").run();
        this.db.prepare("DELETE FROM usage_sources").run();
        for (const harness of resetDedupHarnesses) {
          this.db.prepare("DELETE FROM usage_dedup WHERE harness = ?").run(harness);
        }

        const insertRecord = this.db.prepare(`
          INSERT INTO usage_records (
            record_id, request_id, session_id, harness, project, model, provider,
            timestamp_ms, input_tokens, output_tokens, cache_read_tokens,
            cache_creation_tokens, cache_creation_1h_tokens, total_tokens, input_token_semantics,
            has_token_usage, credits, has_credit, reported_credits, billable,
            context_usage_ratio, estimated_duration_ms, first_token_ms,
            pricing_model, input_cost_usd, output_cost_usd, cache_read_cost_usd,
            cache_creation_cost_usd, total_cost_usd, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const insertDedup = this.db.prepare(`
          INSERT INTO usage_dedup (harness, dedup_key, record_row_id, created_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(harness, dedup_key) DO UPDATE SET
            record_row_id = excluded.record_row_id
        `);
        for (const record of recordsForStorage) {
          const result = insertRecord.run(
            record.id,
            record.requestId,
            record.sessionId,
            record.harness,
            record.project,
            record.model,
            record.provider,
            record.timestamp,
            record.inputTokens,
            record.outputTokens,
            record.cacheReadTokens,
            record.cacheCreationTokens,
            record.cacheCreation1hTokens ?? 0,
            record.totalTokens,
            record.inputTokenSemantics,
            record.hasTokenUsage ? 1 : 0,
            record.credits,
            record.hasCredit ? 1 : 0,
            nullableNumber(record.reportedCredits),
            record.billable === undefined ? null : record.billable ? 1 : 0,
            nullableNumber(record.contextUsageRatio),
            nullableNumber(record.estimatedDurationMs),
            nullableNumber(record.firstTokenMs),
            record.hasCost === true ? record.pricingModel ?? null : null,
            nullableNumber(record.inputCostUsd),
            nullableNumber(record.outputCostUsd),
            nullableNumber(record.cacheReadCostUsd),
            nullableNumber(record.cacheCreationCostUsd),
            nullableNumber(record.totalCostUsd),
            record.status,
          );
          insertDedup.run(record.harness, record.id, result.lastInsertRowid, now);
        }

        const insertSource = this.db.prepare(`
          INSERT INTO usage_sources (
            harness, record_count, scanned_files, skipped_files, source, source_available
          ) VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const source of usage.sources) {
          insertSource.run(
            source.harness,
            source.recordCount,
            source.scannedFiles,
            source.skippedFiles,
            source.source,
            source.sourceAvailable ? 1 : 0,
          );
        }

        // 云同步差异必须与规范化快照同一事务提交：本地成功但没进队列的情况不可发生。
        // 与落库记录一致地使用保留后的历史成本，避免云端与本地成本视图分叉。
        this.enqueueCloudDiff(recordsForStorage, now);
      }

      for (const incremental of incrementals) {
        if (incremental.resetCursors) {
          this.db.prepare("DELETE FROM session_log_sync WHERE harness = ?").run(incremental.harness);
        }
        // 游标差量写入（P0）：未变化文件每轮都带回来的游标不再重复 UPSERT，
        // 只保留实际推进/新增的行，消除 99% 无效写语句。
        const existingCursors = new Map<string, {
          file_size: number | null;
          mtime_ms: number | null;
          cursor_offset: number | null;
          parser_state_json: string | null;
          tail_fingerprint: string | null;
          last_error: string | null;
        }>();
        // resetCursors 已清空该来源全部游标，无需再查一次必然为空的 SELECT。
        if (!incremental.resetCursors) {
          const existingRows = this.db
            .prepare(
              `SELECT file_path, file_size, mtime_ms, cursor_offset,
                      parser_state_json, tail_fingerprint, last_error
               FROM session_log_sync WHERE harness = ?`,
            )
            .all(incremental.harness) as unknown as Array<{
            file_path: string;
            file_size: number | null;
            mtime_ms: number | null;
            cursor_offset: number | null;
            parser_state_json: string | null;
            tail_fingerprint: string | null;
            last_error: string | null;
          }>;
          for (const row of existingRows) existingCursors.set(row.file_path, row);
        }
        const upsertCursor = this.db.prepare(`
          INSERT INTO session_log_sync (
            harness, file_path, file_size, mtime_ms, cursor_offset,
            parser_state_json, tail_fingerprint, last_error, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(harness, file_path) DO UPDATE SET
            file_size = excluded.file_size,
            mtime_ms = excluded.mtime_ms,
            cursor_offset = excluded.cursor_offset,
            parser_state_json = excluded.parser_state_json,
            tail_fingerprint = excluded.tail_fingerprint,
            last_error = excluded.last_error,
            updated_at = excluded.updated_at
        `);
        for (const cursor of incremental.cursors) {
          if (cursor.harness !== incremental.harness) {
            throw new Error("增量游标 Harness 与提交批次不一致");
          }
          for (const [field, value] of Object.entries({
            fileSize: cursor.fileSize,
            cursorOffset: cursor.cursorOffset,
          })) {
            assertSafeInteger(value, `${cursor.filePath}.${field}`);
          }
          if (cursor.fileSize < 0 || cursor.cursorOffset < 0 || cursor.cursorOffset > cursor.fileSize) {
            throw new Error(`增量游标范围非法: ${cursor.filePath}`);
          }
          const previousCursor = existingCursors.get(cursor.filePath);
          if (
            previousCursor !== undefined &&
            previousCursor.file_size === cursor.fileSize &&
            previousCursor.mtime_ms === cursor.mtimeMs &&
            previousCursor.cursor_offset === cursor.cursorOffset &&
            previousCursor.parser_state_json === cursor.parserStateJson &&
            previousCursor.tail_fingerprint === cursor.tailFingerprint &&
            previousCursor.last_error === cursor.lastError
          ) {
            continue;
          }
          upsertCursor.run(
            cursor.harness,
            cursor.filePath,
            cursor.fileSize,
            cursor.mtimeMs,
            cursor.cursorOffset,
            cursor.parserStateJson,
            cursor.tailFingerprint,
            cursor.lastError,
            now,
          );
          // 同批重复 filePath 时后一条必须与刚写入的值比较，否则会重复 UPSERT。
          existingCursors.set(cursor.filePath, {
            file_size: cursor.fileSize,
            mtime_ms: cursor.mtimeMs,
            cursor_offset: cursor.cursorOffset,
            parser_state_json: cursor.parserStateJson,
            tail_fingerprint: cursor.tailFingerprint,
            last_error: cursor.lastError,
          });
        }
      }

      this.db
        .prepare(
          `INSERT INTO usage_snapshots (id, revision, content_hash, response_json, updated_at)
           VALUES (1, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             revision = excluded.revision,
             content_hash = excluded.content_hash,
             response_json = excluded.response_json,
             updated_at = excluded.updated_at`,
        )
        .run(revision, contentHash, snapshotMetaJson, now);
      this.db
        .prepare(
          `UPDATE usage_sync_state
           SET phase = 'ready', revision = ?, has_snapshot = 1, synced_at = ?,
               duration_ms = ?, error = NULL, record_count = ?
           WHERE id = 1`,
        )
        .run(revision, usage.syncedAt, durationMs, usage.records.length);
      this.db.exec("COMMIT");
      return { revision, changed, recordCount: usage.records.length, syncedAt: usage.syncedAt };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * 登录、重新激活或设置变化后，用当前本地规范化快照与该账号已有投影做一次
   * 差异补报；投影为空时等价于全量首报。
   */
  initializeCloudProjection(
    accountId: string,
    now = Date.now(),
  ): { upserts: number; deletes: number } {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const binding = this.cloudSync.getBinding(accountId);
      if (!binding || binding.status !== "active") {
        this.db.exec("COMMIT");
        return { upserts: 0, deletes: 0 };
      }
      const secret = this.cloudSecretProvider();
      if (secret === null) {
        this.cloudSync.setBindingStatus(accountId, "needs_reauth", now);
        this.db.exec("COMMIT");
        return { upserts: 0, deletes: 0 };
      }
      const records = this.readNormalizedRecords();
      const projection = this.cloudSync.getProjection(binding.streamId);
      const diff = computeCloudDiff(records, projection, secret, binding.uploadProject);
      const result = this.cloudSync.enqueueEvents(
        binding,
        [...diff.upserts, ...diff.deletes],
        now,
      );
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** 校准：丢弃旧流队列/投影，切到服务端新建的空流，并把完整快照排入新流。 */
  resetForCalibration(
    accountId: string,
    streamId: string,
    calibrationId: string,
    now = Date.now(),
  ): { upserts: number; deletes: number } {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const binding = this.cloudSync.prepareCalibration(accountId, streamId, calibrationId, now);
      const secret = this.cloudSecretProvider();
      if (secret === null) {
        this.cloudSync.setBindingStatus(accountId, "needs_reauth", now);
        this.db.exec("COMMIT");
        return { upserts: 0, deletes: 0 };
      }
      const records = this.readNormalizedRecords();
      const diff = computeCloudDiff(records, new Map(), secret, binding.uploadProject);
      const result = this.cloudSync.enqueueEvents(
        binding,
        [...diff.upserts, ...diff.deletes],
        now,
      );
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private enqueueCloudDiff(records: UsageRecord[], now: number): void {
    const binding = this.cloudSync.getActiveBinding();
    if (!binding || binding.status !== "active") return;
    const secret = this.cloudSecretProvider();
    if (secret === null) {
      // 身份文件被删除或不可读时不阻塞本地扫描，只把绑定标记为需要重新登录。
      this.cloudSync.setBindingStatus(binding.accountId, "needs_reauth", now);
      return;
    }
    const projection = this.cloudSync.getProjection(binding.streamId);
    const diff = computeCloudDiff(records, projection, secret, binding.uploadProject);
    this.cloudSync.enqueueEvents(binding, [...diff.upserts, ...diff.deletes], now);
  }

  /** 供一致性与迁移测试及增量 reader 使用；GET 热路径直接读取预序列化快照。 */
  readNormalizedRecords(harness?: HarnessId): UsageRecord[] {    const rows = (harness
      ? this.db
          .prepare("SELECT * FROM usage_records WHERE harness = ? ORDER BY timestamp_ms DESC, id ASC")
          .all(harness)
      : this.db.prepare("SELECT * FROM usage_records ORDER BY timestamp_ms DESC, id ASC").all()) as unknown as RecordRow[];
    return rows.map((row) => mapRecordRow(row));
  }

  /** v6 升级后历史记录 source_file 仍为 NULL 的来源（首次删改需回退单源重建）。 */
  hasNullSourceFile(harness: HarnessId): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 AS found FROM usage_records WHERE harness = ? AND source_file IS NULL LIMIT 1",
        )
        .get(harness) !== undefined
    );
  }

  /** 只读取指定 record_id 的已有记录（增量补齐候选判定用，O(候选数)）。 */
  readNormalizedRecordsByIds(
    harness: HarnessId,
    ids: readonly string[],
  ): Map<string, UsageRecord> {
    const records = new Map<string, UsageRecord>();
    for (let start = 0; start < ids.length; start += IN_BATCH_SIZE) {
      const batch = ids.slice(start, start + IN_BATCH_SIZE);
      if (batch.length === 0) continue;
      const rows = this.db
        .prepare(
          `SELECT * FROM usage_records
           WHERE harness = ? AND record_id IN (${batch.map(() => "?").join(",")})`,
        )
        .all(harness, ...batch) as unknown as RecordRow[];
      for (const row of rows) {
        const record = mapRecordRow(row);
        records.set(record.id, record);
      }
    }
    return records;
  }

  /** 按会话读取已有记录（Qoder state.json 补差、项目改名局部更新）。 */
  readNormalizedRecordsBySession(harness: HarnessId, sessionId: string): UsageRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM usage_records WHERE harness = ? AND session_id = ? ORDER BY timestamp_ms DESC, id ASC",
      )
      .all(harness, sessionId) as unknown as RecordRow[];
    return rows.map((row) => mapRecordRow(row));
  }

  /** session_id → 已落库项目名集合；项目改名检查在 O(会话数) 内完成。 */
  readSessionProjects(harness: HarnessId): Map<string, string[]> {
    const rows = this.db
      .prepare("SELECT DISTINCT session_id, project FROM usage_records WHERE harness = ?")
      .all(harness) as unknown as Array<{ session_id: string; project: string }>;
    const projects = new Map<string, string[]>();
    for (const row of rows) {
      const list = projects.get(row.session_id) ?? [];
      if (!list.includes(row.project)) list.push(row.project);
      projects.set(row.session_id, list);
    }
    return projects;
  }

  /** 兼容适配层：读取指定 record_id 的 source_file 归属（跨文件 first-wins 校验）。 */
  readRecordSourcesByIds(
    harness: HarnessId,
    ids: readonly string[],
  ): Map<string, string | null> {
    const sources = new Map<string, string | null>();
    for (let start = 0; start < ids.length; start += IN_BATCH_SIZE) {
      const batch = ids.slice(start, start + IN_BATCH_SIZE);
      if (batch.length === 0) continue;
      const rows = this.db
        .prepare(
          `SELECT record_id, source_file FROM usage_records
           WHERE harness = ? AND record_id IN (${batch.map(() => "?").join(",")})`,
        )
        .all(harness, ...batch) as unknown as Array<{
        record_id: string;
        source_file: string | null;
      }>;
      for (const row of rows) sources.set(row.record_id, row.source_file);
    }
    return sources;
  }

  /** 兼容适配层：按 (harness, source_file) 读取将被删除的记录 ID。 */
  readRecordIdsBySourceFiles(harness: HarnessId, sourceFiles: readonly string[]): string[] {
    const ids: string[] = [];
    for (let start = 0; start < sourceFiles.length; start += IN_BATCH_SIZE) {
      const batch = sourceFiles.slice(start, start + IN_BATCH_SIZE);
      if (batch.length === 0) continue;
      const rows = this.db
        .prepare(
          `SELECT record_id FROM usage_records
           WHERE harness = ? AND source_file IN (${batch.map(() => "?").join(",")})`,
        )
        .all(harness, ...batch) as unknown as Array<{ record_id: string }>;
      for (const row of rows) ids.push(row.record_id);
    }
    return ids;
  }

  /** 仅查询候选 dedup_key 是否已存在，替代全表 getDedupKeys（O(候选数)）。 */
  filterExistingDedupKeys(harness: HarnessId, keys: readonly string[]): Set<string> {
    const existing = new Set<string>();
    for (let start = 0; start < keys.length; start += IN_BATCH_SIZE) {
      const batch = keys.slice(start, start + IN_BATCH_SIZE);
      if (batch.length === 0) continue;
      const rows = this.db
        .prepare(
          `SELECT dedup_key FROM usage_dedup
           WHERE harness = ? AND dedup_key IN (${batch.map(() => "?").join(",")})`,
        )
        .all(harness, ...batch) as unknown as Array<{ dedup_key: string }>;
      for (const row of rows) existing.add(row.dedup_key);
    }
    return existing;
  }

  private readRecordRowsByIds(harness: HarnessId, ids: readonly string[]): RecordRow[] {
    const rows: RecordRow[] = [];
    for (let start = 0; start < ids.length; start += IN_BATCH_SIZE) {
      const batch = ids.slice(start, start + IN_BATCH_SIZE);
      if (batch.length === 0) continue;
      rows.push(
        ...(this.db
          .prepare(
            `SELECT * FROM usage_records
             WHERE harness = ? AND record_id IN (${batch.map(() => "?").join(",")})`,
          )
          .all(harness, ...batch) as unknown as RecordRow[]),
      );
    }
    return rows;
  }

  private readRecordRowsBySourceFiles(
    harness: HarnessId,
    sourceFiles: readonly string[],
  ): RecordRow[] {
    const rows: RecordRow[] = [];
    for (let start = 0; start < sourceFiles.length; start += IN_BATCH_SIZE) {
      const batch = sourceFiles.slice(start, start + IN_BATCH_SIZE);
      if (batch.length === 0) continue;
      rows.push(
        ...(this.db
          .prepare(
            `SELECT * FROM usage_records
             WHERE harness = ? AND source_file IN (${batch.map(() => "?").join(",")})`,
          )
          .all(harness, ...batch) as unknown as RecordRow[]),
      );
    }
    return rows;
  }

  /**
   * 服务端聚合视图（M6）。只读事务保证同轮查询读到同一提交代次，不会在两次
   * SELECT 之间混入 worker 刚提交的新 revision。
   */
  queryView(filters: UsageQueryFilters, now = new Date()): UsageView {
    return this.readTransaction(() => {
      const sources = this.sourceList();
      const status = this.getStatus();
      // 滚动时间范围按分钟失效；其余筛选完整参与缓存键。
      const versionKey = `${status.revision}:${status.recordCount}`;
      if (this.facetsCacheVersion !== versionKey) {
        this.facetsCache.clear();
        this.facetsCacheVersion = versionKey;
      }
      const resolveFacets = (current: UsageQueryFilters): UsageFacets => {
        const timeKey = current.range === "all" || current.range === "custom"
          ? "fixed"
          : Math.floor(now.getTime() / 60_000);
        const cacheKey = `${JSON.stringify(current)}\u0000${timeKey}`;
        const cached = this.facetsCache.get(cacheKey);
        if (cached !== undefined) return structuredClone(cached);
        const facets = queryFacets(this.db, current, now);
        if (this.facetsCache.size >= UsageStore.MAX_FACETS_CACHE_ENTRIES) {
          const oldest = this.facetsCache.keys().next().value;
          if (oldest !== undefined) this.facetsCache.delete(oldest);
        }
        this.facetsCache.set(cacheKey, facets);
        return structuredClone(facets);
      };
      return buildUsageView(this.db, filters, now, {
        status,
        sources,
        resolveFacets,
      });
    });
  }

  /** 性能趋势按显式刻度查询；缺省沿用范围自适应的自动口径。 */
  queryTrend(
    filters: UsageQueryFilters,
    granularityOverride?: TrendGranularity,
    now = new Date(),
  ): UsageTrendView {
    return this.readTransaction(() => {
      const status = this.getStatus();
      const granularity = getTrendGranularity(
        filters.range,
        filters.start,
        filters.end,
        granularityOverride,
      );
      return {
        revision: status.revision,
        snapshotAvailable: status.hasSnapshot,
        granularity,
        trend: status.hasSnapshot
          ? buildTrendSeries(this.db, filters, now, granularity)
          : [],
      };
    });
  }

  /** 统计面板聚合：按日/月桶与日×模型分桶（与视图查询同一份筛选）。 */
  queryStats(filters: UsageQueryFilters, now = new Date()): UsageStatsView {
    return this.readTransaction(() =>
      buildStatsView(this.db, filters, now, this.getStatus()),
    );
  }

  /** 请求日志分页；页大小由调用方（路由）钳制。 */
  queryRecordsPage(
    filters: UsageRecordFilters,
    page: number,
    pageSize: number,
    now = new Date(),
    sort: RecordSortKey = "timestamp",
    order: SortOrder = "desc",
  ): UsageRecordsPage {
    return this.readTransaction(() =>
      buildRecordsPage(this.db, filters, page, pageSize, now, this.statusRow().revision, sort, order),
    );
  }

  /** 会话维度列表：全局筛选约束会话聚合口径；首字统计只补当前页。 */
  querySessions(
    filters: UsageQueryFilters,
    query: SessionListQuery,
    now = new Date(),
  ): UsageSessionsView {
    return this.readTransaction(() =>
      buildSessionsView(this.db, filters, query, now, this.getStatus()),
    );
  }

  /** 会话详情：整会话聚合（含首字与模型分组），忽略全局筛选；不存在返回 null。 */
  querySessionDetail(harness: HarnessId, sessionId: string): UsageSessionDetail | null {
    return this.readTransaction(() =>
      buildSessionDetail(this.db, harness, sessionId, this.statusRow().revision),
    );
  }

  /** 单条请求详情按 (harness, record_id) 查询。 */
  queryRecordDetail(harness: HarnessId, recordId: string): UsageRecord | null {
    return this.readTransaction(() => findUsageRecord(this.db, harness, recordId));
  }

  /** CSV 导出用：同筛选的全部记录（仅导出路由调用，不受分页限制）。 */
  queryRecordsForExport(
    filters: UsageRecordFilters,
    now = new Date(),
    sort: RecordSortKey = "timestamp",
    order: SortOrder = "desc",
  ): UsageRecord[] {
    return this.readTransaction(() => findAllUsageRecords(this.db, filters, now, sort, order));
  }

  private readTransaction<T>(run: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** usage_sources 表按 HARNESS_OPTIONS 顺序输出，供视图与设置弹窗展示。 */
  private sourceList(): UsageSource[] {
    const rows = Array.from(this.getSourceRows().entries());
    const order = new Map(HARNESS_OPTIONS.map((option, index) => [option.id, index]));
    return rows
      .sort((a, b) => (order.get(a[0]) ?? order.size) - (order.get(b[0]) ?? order.size))
      .map(([harness, row]) => ({ harness, ...row }));
  }

  close(): void {
    this.facetsCache.clear();
    this.db.close();
  }
}

export function getUsageDatabasePath(): string {
  return process.env.USAGE_DB_PATH
    ? path.resolve(process.env.USAGE_DB_PATH)
    : path.resolve(process.cwd(), DEFAULT_DATABASE_PATH);
}

const STORE_KEY = Symbol.for("y-token-panel.usage-store");
const globalStores = globalThis as typeof globalThis & {
  [STORE_KEY]?: UsageStore;
};

export function getUsageStore(): UsageStore {
  const existing = globalStores[STORE_KEY];
  if (existing) return existing;
  const store = new UsageStore(getUsageDatabasePath());
  globalStores[STORE_KEY] = store;
  return store;
}
