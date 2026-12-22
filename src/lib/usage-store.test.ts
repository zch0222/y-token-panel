import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageRecord, UsageResponse, UsageSource } from "@/lib/usage";
import { UsageStore } from "@/lib/usage-store";
import { readModelPricingFile } from "@/lib/model-pricing-file";
import {
  emptyIncrementalStats,
  materializeIncrementalResult,
  newFilesRequireRebuild,
  type HarnessSyncDelta,
} from "@/lib/incremental-core";

const temporaryDirectories: string[] = [];
const stores: UsageStore[] = [];
const originalDataDir = process.env.Y_TOKEN_PANEL_DATA_DIR;
let dataDir: string;

function temporaryDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "y-token-usage-store-"));
  temporaryDirectories.push(directory);
  return directory;
}

function openStore(databasePath = ":memory:"): UsageStore {
  const store = new UsageStore(databasePath);
  stores.push(store);
  return store;
}

function record(patch: Partial<UsageRecord> = {}): UsageRecord {
  return {
    id: "claude:message-1",
    requestId: "message-1",
    sessionId: "session-1",
    harness: "claude",
    project: "project-a",
    model: "claude-sonnet",
    provider: "Anthropic",
    timestamp: 1_700_000_000_000,
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 3,
    cacheCreationTokens: 4,
    totalTokens: 37,
    inputTokenSemantics: "fresh",
    hasTokenUsage: true,
    credits: 0,
    hasCredit: false,
    status: "success",
    ...patch,
  };
}

function source(patch: Partial<UsageSource> = {}): UsageSource {
  return {
    harness: "claude",
    recordCount: 1,
    scannedFiles: 1,
    skippedFiles: 0,
    source: "/tmp/claude",
    sourceAvailable: true,
    ...patch,
  };
}

function usage(patch: Partial<UsageResponse> = {}): UsageResponse {
  return {
    records: [record()],
    sources: [source()],
    scannedFiles: 1,
    skippedFiles: 0,
    syncedAt: 1_700_000_100_000,
    ...patch,
  };
}

beforeEach(() => {
  // 隔离 ~/.y-token-panel/model-pricing.json：每个用例用自己的空覆盖目录，
  // 避免本机真实价目文件影响 pricedUpserts / 回填断言。
  dataDir = temporaryDirectory();
  process.env.Y_TOKEN_PANEL_DATA_DIR = dataDir;
});

afterEach(() => {
  if (originalDataDir === undefined) delete process.env.Y_TOKEN_PANEL_DATA_DIR;
  else process.env.Y_TOKEN_PANEL_DATA_DIR = originalDataDir;
  while (stores.length) {
    const store = stores.pop();
    try {
      store?.close();
    } catch {
      // 构造失败或测试已显式关闭的实例无需重复关闭。
    }
  }
  while (temporaryDirectories.length) {
    rmSync(temporaryDirectories.pop()!, { recursive: true, force: true });
  }
});

describe("UsageStore", () => {
  it("空库明确标记没有快照，而不是伪造零用量", () => {
    const store = openStore();
    expect(store.getSnapshot()).toBeNull();
    expect(store.getStatus()).toMatchObject({
      phase: "empty",
      revision: 0,
      hasSnapshot: false,
      recordCount: 0,
    });
    expect(store.getEmptySnapshot()).toMatchObject({
      records: [],
      revision: 0,
      snapshotAvailable: false,
      sync: { phase: "empty", hasSnapshot: false },
    });
  });

  it("原子保存归一化记录、独立去重账本和预序列化快照", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    const optionalRecord = record({
      id: "claude:message-optional",
      reportedCredits: 1.25,
      billable: false,
      contextUsageRatio: 0.42,
      estimatedDurationMs: 1234.5,
    });
    const otherHarness = record({
      id: "claude:message-1",
      requestId: "shared-request-id",
      harness: "codebuddy",
    });
    const payload = usage({
      records: [record(), optionalRecord, otherHarness],
      sources: [source({ recordCount: 2 }), source({ harness: "codebuddy", recordCount: 1 })],
    });
    store.markSyncStarted(100);
    const result = store.commitSnapshot(payload, 250);

    expect(result).toEqual({ revision: 1, changed: true, recordCount: 3, syncedAt: payload.syncedAt });
    expect(store.getSnapshot()).toMatchObject({
      records: payload.records,
      revision: 1,
      snapshotAvailable: true,
      sync: { phase: "ready", revision: 1, durationMs: 150, recordCount: 3 },
    });
    expect(store.readNormalizedRecords()).toEqual(payload.records);
    expect(store.getSnapshotJson()).not.toContain("undefined");

    const db = new DatabaseSync(databasePath, { readOnly: true });
    expect(
      db.prepare("SELECT count(*) AS count FROM usage_dedup").get() as { count: number },
    ).toEqual({ count: 3 });
    expect(
      db
        .prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'session_log_sync'")
        .get() as { count: number },
    ).toEqual({ count: 1 });
    expect(
      db
        .prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_usage_records_%'")
        .get() as { count: number },
    ).toEqual({ count: 6 });
    db.close();
  });

  it("内容未变化时只更新同步时间与状态，不提升 revision 或重写记录", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    const payload = usage();
    store.markSyncStarted(100);
    store.commitSnapshot(payload, 150);
    const firstJson = store.getSnapshotJson();
    const db = new DatabaseSync(databasePath, { readOnly: true });
    const firstRowId = (db.prepare("SELECT id FROM usage_records").get() as { id: number }).id;
    db.close();

    store.markSyncStarted(200);
    const unchanged = store.commitSnapshot({ ...payload, syncedAt: payload.syncedAt + 1000 }, 250);
    expect(unchanged).toMatchObject({ revision: 1, changed: false });
    expect(store.getSnapshot()?.syncedAt).toBe(payload.syncedAt + 1000);
    expect(store.getSnapshotJson()).not.toBe(firstJson);
    const unchangedVerify = new DatabaseSync(databasePath, { readOnly: true });
    expect((unchangedVerify.prepare("SELECT id FROM usage_records").get() as { id: number }).id).toBe(firstRowId);
    unchangedVerify.close();

    store.markSyncStarted(300);
    const changed = store.commitSnapshot(
      { ...payload, records: [record({ outputTokens: 21, totalTokens: 38 })] },
      350,
    );
    expect(changed).toMatchObject({ revision: 2, changed: true });
    expect(store.readNormalizedRecords()[0]).toMatchObject({ outputTokens: 21, totalTokens: 38 });
  });

  it("全量替换保留历史 dedup 键与首次见到时间", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    store.markSyncStarted(100);
    store.commitSnapshot(usage(), 150);
    store.markSyncStarted(200);
    store.commitSnapshot(
      usage({
        records: [record({ id: "claude:message-new" })],
        sources: [source()],
        syncedAt: 1_700_000_200_000,
      }),
      250,
    );

    const db = new DatabaseSync(databasePath, { readOnly: true });
    const rows = db
      .prepare("SELECT dedup_key, record_row_id, created_at FROM usage_dedup ORDER BY dedup_key")
      .all();
    expect(rows).toEqual([
      { dedup_key: "claude:message-1", record_row_id: null, created_at: 150 },
      { dedup_key: "claude:message-new", record_row_id: 1, created_at: 250 },
    ]);
    db.close();
  });

  it("同 Harness 重 ID 与非有限数值都会失败且不触碰旧快照", () => {
    const store = openStore();
    store.markSyncStarted(100);
    store.commitSnapshot(usage(), 150);
    const lastSuccess = store.getSnapshotJson();

    store.markSyncStarted(200);
    expect(() =>
      store.commitSnapshot(
        usage({ records: [record(), record()], sources: [source({ recordCount: 2 })] }),
        250,
      ),
    ).toThrow(/UNIQUE/);
    expect(store.getSnapshotJson()).toBe(lastSuccess);

    expect(() =>
      store.commitSnapshot(usage({ records: [record({ outputTokens: Number.NaN })] }), 300),
    ).toThrow(/非安全整数/);
    expect(store.getSnapshotJson()).toBe(lastSuccess);
  });

  it("批次中途失败会回滚记录、来源、快照与 revision", () => {
    const store = openStore();
    const payload = usage();
    store.markSyncStarted(100);
    store.commitSnapshot(payload, 150);
    const lastSuccess = store.getSnapshotJson();

    store.markSyncStarted(200);
    expect(() =>
      store.commitSnapshot(
        usage({
          records: [record({ id: "claude:new" })],
          sources: [source(), source()],
          syncedAt: payload.syncedAt + 1000,
        }),
        250,
      ),
    ).toThrow();
    expect(store.getSnapshotJson()).toBe(lastSuccess);
    expect(store.readNormalizedRecords()).toEqual(payload.records);
    expect(store.getStatus()).toMatchObject({ phase: "importing", revision: 1 });

    store.markSyncFailed(new Error("injected failure"), 300);
    expect(store.getSnapshotJson()).toBe(lastSuccess);
    expect(store.getStatus()).toMatchObject({
      phase: "error",
      revision: 1,
      hasSnapshot: true,
      error: "injected failure",
    });
  });

  it("记录、去重、快照与增量游标在同一事务中失败回滚", () => {
    const store = openStore();
    const initial = usage();
    const oldCursor = {
      harness: "dsh" as const,
      filePath: "/tmp/dsh/session.jsonl",
      fileSize: 10,
      mtimeMs: 100,
      cursorOffset: 5,
      parserStateJson: null,
      tailFingerprint: "old",
      lastError: null,
      updatedAt: 0,
    };
    store.markSyncStarted(100);
    store.commitSnapshot(initial, 150, [
      {
        harness: "dsh",
        resetCursors: true,
        resetDedup: false,
        cursors: [oldCursor],
      },
    ]);
    const lastSuccess = store.getSnapshotJson();

    store.markSyncStarted(200);
    expect(() =>
      store.commitSnapshot(
        usage({
          records: [record({ id: "claude:new" })],
          syncedAt: initial.syncedAt + 1000,
        }),
        250,
        [
          {
            harness: "dsh",
            resetCursors: false,
            resetDedup: false,
            cursors: [
              { ...oldCursor, fileSize: 20, cursorOffset: 15, tailFingerprint: "new" },
              { ...oldCursor, filePath: "/tmp/dsh/invalid.jsonl", fileSize: 1, cursorOffset: 2 },
            ],
          },
        ],
      ),
    ).toThrow(/游标范围非法/);

    expect(store.getSnapshotJson()).toBe(lastSuccess);
    expect(store.readNormalizedRecords()).toEqual(initial.records);
    expect(store.getDedupKeys("claude")).toEqual(["claude:message-1"]);
    expect(store.getSessionLogStates("dsh")).toEqual([
      expect.objectContaining({ filePath: oldCursor.filePath, cursorOffset: 5, tailFingerprint: "old" }),
    ]);
  });

  it("多来源增量事务在同一提交中各自重建，空 reset 不强制重写", () => {
    const store = openStore();
    const claudeCursor = {
      harness: "claude" as const,
      filePath: "/tmp/claude/a.jsonl",
      fileSize: 10,
      mtimeMs: 100,
      cursorOffset: 10,
      parserStateJson: null,
      tailFingerprint: "fp-claude",
      lastError: null,
      updatedAt: 0,
    };
    store.markSyncStarted(100);
    const committed = store.commitSnapshot(
      usage({ records: [record({ id: "claude:one" })] }),
      150,
      [
        { harness: "claude", resetCursors: true, resetDedup: true, cursors: [claudeCursor] },
        // 未安装来源的空 reset：无记录无账本，不应触发全量重写。
        { harness: "qoder", resetCursors: true, resetDedup: true, cursors: [] },
      ],
    );
    expect(committed).toMatchObject({ revision: 1, changed: true, recordCount: 1 });
    expect(store.getSessionLogStates("claude")).toEqual([
      expect.objectContaining({ filePath: claudeCursor.filePath, cursorOffset: 10 }),
    ]);
    expect(store.getSessionLogStates("qoder")).toEqual([]);

    // 内容不变 + 无非空 reset：不重写，revision 保持。
    const unchanged = store.commitSnapshot(
      usage({ records: [record({ id: "claude:one" })], syncedAt: 200 }),
      250,
      [
        { harness: "claude", resetCursors: false, resetDedup: false, cursors: [claudeCursor] },
        { harness: "qoder", resetCursors: true, resetDedup: true, cursors: [] },
      ],
    );
    expect(unchanged).toMatchObject({ revision: 1, changed: false });
    expect(store.getDedupKeys("claude")).toEqual(["claude:one"]);

    // 同一来源两个批次是程序错误，整批拒绝。
    expect(() =>
      store.commitSnapshot(usage(), 300, [
        { harness: "claude", resetCursors: false, resetDedup: false, cursors: [] },
        { harness: "claude", resetCursors: false, resetDedup: false, cursors: [] },
      ]),
    ).toThrow(/多个增量事务批次/);
  });

  it("Next 重启后可读取同一快照，中断导入会恢复为错误且保留数据", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const first = openStore(databasePath);
    first.markSyncStarted(100);
    first.commitSnapshot(usage(), 150);
    const lastSuccess = first.getSnapshotJson();
    first.markSyncStarted(200);
    first.close();

    const restarted = openStore(databasePath);
    expect(restarted.getSnapshotJson()).toBe(lastSuccess);
    expect(restarted.getStatus()).toMatchObject({
      phase: "error",
      hasSnapshot: true,
      revision: 1,
      error: "上次同步在服务重启时中断；已保留最后成功快照。",
    });
  });

  it("schema v1 升级 v6 时补外键索引、加 first_token_ms 且保留快照与记录", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const first = openStore(databasePath);
    first.markSyncStarted(100);
    first.commitSnapshot(usage(), 150);
    const lastSuccess = first.getSnapshotJson();
    first.close();

    const v1 = new DatabaseSync(databasePath);
    v1.exec(`
      DROP INDEX idx_usage_dedup_record_row_id;
      DELETE FROM usage_schema_migrations;
      INSERT INTO usage_schema_migrations (version, applied_at) VALUES (1, 100);
      PRAGMA user_version = 1;
    `);
    v1.close();

    const migrated = openStore(databasePath);
    expect(migrated.getSnapshotJson()).toBe(lastSuccess);
    expect(migrated.readNormalizedRecords()).toEqual(usage().records);
    const verify = new DatabaseSync(databasePath, { readOnly: true });
    expect(verify.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });
    expect(
      verify.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_usage_dedup_record_row_id'").get(),
    ).toEqual({ name: "idx_usage_dedup_record_row_id" });
    expect(
      verify.prepare("SELECT name FROM pragma_table_info('usage_records') WHERE name = 'first_token_ms'").get(),
    ).toEqual({ name: "first_token_ms" });
    expect(verify.prepare("SELECT version FROM usage_schema_migrations ORDER BY version").all()).toEqual([
      { version: 1 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
      { version: 6 },
      { version: 7 },
    ]);
    verify.close();
  });

  it("schema v2 升级 v6 时加 first_token_ms 并清空增量游标", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const first = openStore(databasePath);
    first.markSyncStarted(100);
    first.commitSnapshot(usage(), 150);
    first.close();

    const v2 = new DatabaseSync(databasePath);
    v2.exec(`
      DELETE FROM usage_schema_migrations;
      INSERT INTO usage_schema_migrations (version, applied_at) VALUES (2, 100);
      PRAGMA user_version = 2;
      INSERT INTO session_log_sync (
        harness, file_path, file_size, mtime_ms, cursor_offset,
        parser_state_json, tail_fingerprint, last_error, updated_at
      ) VALUES ('claude', 'C:/a.jsonl', 10, 1, 10, NULL, 'fp', NULL, 1);
    `);
    v2.close();

    const migrated = openStore(databasePath);
    const verify = new DatabaseSync(databasePath, { readOnly: true });
    expect(verify.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });
    expect(
      verify.prepare("SELECT name FROM pragma_table_info('usage_records') WHERE name = 'first_token_ms'").get(),
    ).toEqual({ name: "first_token_ms" });
    // 清空游标让增量 reader 下一轮全量重读，为存量记录回填 firstTokenMs。
    expect(verify.prepare("SELECT COUNT(*) AS n FROM session_log_sync").get()).toEqual({ n: 0 });
    verify.close();
    migrated.close();
  });

  it("schema v3 升级 v6 时清 kcode 游标；v5 另清 claude/devin 以重扫 1h 缓存字段", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const first = openStore(databasePath);
    first.markSyncStarted(100);
    first.commitSnapshot(usage(), 150);
    first.close();

    const v3 = new DatabaseSync(databasePath);
    v3.exec(`
      DELETE FROM usage_schema_migrations;
      INSERT INTO usage_schema_migrations (version, applied_at) VALUES (3, 100);
      PRAGMA user_version = 3;
      INSERT INTO session_log_sync (
        harness, file_path, file_size, mtime_ms, cursor_offset,
        parser_state_json, tail_fingerprint, last_error, updated_at
      ) VALUES
        ('kcode', 'C:/w.jsonl', 10, 1, 10, NULL, 'fp-k', NULL, 1),
        ('claude', 'C:/a.jsonl', 10, 1, 10, NULL, 'fp-c', NULL, 1);
    `);
    v3.close();

    const migrated = openStore(databasePath);
    const verify = new DatabaseSync(databasePath, { readOnly: true });
    expect(verify.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });
    // kcode 解析的第三方 provider 归属变更需要重读 wire 文件；claude 不受影响。
    expect(
      verify.prepare("SELECT harness FROM session_log_sync ORDER BY harness").all(),
    ).toEqual([]);
    expect(
      verify.prepare("SELECT version FROM usage_schema_migrations ORDER BY version").all(),
    ).toEqual([{ version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }]);
    verify.close();
    migrated.close();
  });

  it("实际 DDL 迁移失败会回滚且保留原有表和数据", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const db = new DatabaseSync(databasePath);
    db.exec(`
      CREATE TABLE usage_records (id INTEGER PRIMARY KEY, existing_value TEXT);
      INSERT INTO usage_records (existing_value) VALUES ('keep');
      PRAGMA application_id = 0x59545031;
    `);
    db.close();

    expect(() => new UsageStore(databasePath)).toThrow(/迁移失败，已回滚/);
    const verify = new DatabaseSync(databasePath, { readOnly: true });
    expect(verify.prepare("SELECT existing_value FROM usage_records").get()).toEqual({
      existing_value: "keep",
    });
    expect(verify.prepare("PRAGMA user_version").get()).toEqual({ user_version: 0 });
    expect(verify.prepare("SELECT name FROM sqlite_master WHERE name = 'usage_sources'").get()).toBeUndefined();
    verify.close();
  });

  it("拒绝更高 schema 版本且不破坏已有数据库", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const db = new DatabaseSync(databasePath);
    db.exec("CREATE TABLE existing_data (value TEXT); INSERT INTO existing_data VALUES ('keep'); PRAGMA user_version = 99;");
    db.close();

    expect(() => new UsageStore(databasePath)).toThrow(/schema 版本 99/);
    const verify = new DatabaseSync(databasePath, { readOnly: true });
    expect(verify.prepare("SELECT value FROM existing_data").get()).toEqual({ value: "keep" });
    expect(verify.prepare("PRAGMA user_version").get()).toEqual({ user_version: 99 });
    expect(
      verify.prepare("SELECT name FROM sqlite_master WHERE name = 'usage_records'").get(),
    ).toBeUndefined();
    verify.close();
    expect(existsSync(`${databasePath}-wal`)).toBe(false);
  });
  it("提交只持久化紧凑 sync 元数据，完整快照按需重建", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    store.markSyncStarted(100);
    store.commitSnapshot(usage(), 150);

    const db = new DatabaseSync(databasePath, { readOnly: true });
    const row = db
      .prepare("SELECT length(response_json) AS bytes FROM usage_snapshots WHERE id = 1")
      .get() as { bytes: number };
    db.close();
    expect(row.bytes).toBeLessThan(1000);

    expect(store.getSnapshot()).toMatchObject({
      records: [{ id: "claude:message-1" }],
      sources: [{ harness: "claude", recordCount: 1 }],
      scannedFiles: 1,
      skippedFiles: 0,
      revision: 1,
      snapshotAvailable: true,
      sync: { phase: "ready", revision: 1, durationMs: 50, recordCount: 1 },
    });
    expect(JSON.parse(store.getSnapshotJson()!).records).toHaveLength(1);
  });

  it("未变化游标不重复写库，保留首次写入的 updated_at", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    const cursor = {
      harness: "claude" as const,
      filePath: "/tmp/claude/a.jsonl",
      fileSize: 10,
      mtimeMs: 100,
      cursorOffset: 5,
      parserStateJson: null,
      tailFingerprint: "old",
      lastError: null,
      updatedAt: 0,
    };
    store.markSyncStarted(100);
    store.commitSnapshot(usage(), 150, [
      { harness: "claude", resetCursors: false, resetDedup: false, cursors: [cursor] },
    ]);
    store.markSyncStarted(200);
    store.commitSnapshot(usage(), 250, [
      { harness: "claude", resetCursors: false, resetDedup: false, cursors: [cursor] },
    ]);

    const db = new DatabaseSync(databasePath, { readOnly: true });
    const row = db
      .prepare("SELECT updated_at FROM session_log_sync WHERE harness = 'claude'")
      .get() as { updated_at: number };
    db.close();
    expect(row.updated_at).toBe(150);
  });

  it("启动时价格目录无变化则跳过未定价记录全量回填", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const first = openStore(databasePath);
    first.markSyncStarted(100);
    first.commitSnapshot(usage(), 150);
    first.close();

    // 事务内回填才是 initializeModelPricing 的真实路径；spy 外层公共方法会假通过。
    const spy = vi.spyOn(backfillPrototype(), "backfillMissingUsageCostsInTransaction");
    const restarted = openStore(databasePath);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    restarted.close();
  });

  it("删除内置模型后重启不会复活，也不触发回填扫描", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const first = openStore(databasePath);
    first.deleteModelPricing("claude-sonnet-4-5-20250929");
    const pricingBefore = readPricingRows(databasePath);
    expect(pricingBefore.some((row) => row.model_id === "claude-sonnet-4-5-20250929")).toBe(false);
    first.close();

    const spy = vi.spyOn(backfillPrototype(), "backfillMissingUsageCostsInTransaction");
    const restarted = openStore(databasePath);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();

    const pricingAfter = readPricingRows(databasePath);
    expect(pricingAfter.some((row) => row.model_id === "claude-sonnet-4-5-20250929")).toBe(false);
    // 除被删模型外，价目表整表无写变化（updated_at 保持不变）。
    expect(pricingAfter).toEqual(pricingBefore);
    restarted.close();
  });

  it("价目写入与历史回填同一事务：回填失败整体回滚，重启后补上", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const first = openStore(databasePath);
    first.markSyncStarted(100);
    first.commitSnapshot(
      usage({ records: [record({ model: "custom-model-x" })] }),
      150,
    );
    first.close();

    // 关闭后新增覆盖价目：下次启动插入新价目并触发历史回填。
    writeFileSync(
      path.join(dataDir, "model-pricing.json"),
      JSON.stringify({
        version: 1,
        models: [{
          modelId: "custom-model-x",
          displayName: "Custom X",
          inputCostPerMillion: "1",
          outputCostPerMillion: "2",
          cacheReadCostPerMillion: "0.1",
          cacheCreationCostPerMillion: "0.2",
        }],
        deletedModelIds: [],
      }),
    );

    const spy = vi
      .spyOn(backfillPrototype(), "backfillMissingUsageCostsInTransaction")
      .mockImplementation(() => {
        throw new Error("boom");
      });
    expect(() => new UsageStore(databasePath)).toThrow(/无法初始化用量数据库/);
    spy.mockRestore();

    const verify = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(
        verify.prepare("SELECT 1 AS found FROM model_pricing WHERE model_id = 'custom-model-x'").get(),
      ).toBeUndefined();
      const row = verify
        .prepare("SELECT total_cost_usd FROM usage_records WHERE model = 'custom-model-x'")
        .get() as { total_cost_usd: number | null };
      expect(row.total_cost_usd).toBeNull();
    } finally {
      verify.close();
    }

    const restarted = openStore(databasePath);
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(
        db.prepare("SELECT 1 AS found FROM model_pricing WHERE model_id = 'custom-model-x'").get(),
      ).toEqual({ found: 1 });
      const row = db
        .prepare("SELECT total_cost_usd FROM usage_records WHERE model = 'custom-model-x'")
        .get() as { total_cost_usd: number };
      expect(row.total_cost_usd).toBeGreaterThan(0);
    } finally {
      db.close();
    }
    restarted.close();
  });

  it("手动绑定会重算历史成本，换绑与新请求跟随目标，解绑保留历史成本", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    const target = (suffix: string, input: string) => ({
      modelId: `bound-target-${suffix}`,
      displayName: `Bound Target ${suffix}`,
      inputCostPerMillion: input,
      outputCostPerMillion: "0",
      cacheReadCostPerMillion: "0",
      cacheCreationCostPerMillion: "0",
    });
    store.updateModelPricingBatch([target("a", "1"), target("b", "2")]);
    const unpriced = record({
      id: "claude:custom-1",
      model: "vendor/custom-unpriced",
      inputTokens: 1000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 1000,
    });
    store.markSyncStarted(100);
    store.commitSnapshot(usage({ records: [unpriced] }), 150);
    expect(readRecordCost(databasePath, unpriced.id).total_cost_usd).toBeNull();

    expect(store.bindModelPricing(unpriced.model, "bound-target-a")).toEqual({
      binding: { modelId: unpriced.model, targetModelId: "bound-target-a" },
      recalculated: 1,
    });
    expect(readRecordCost(databasePath, unpriced.id)).toMatchObject({
      pricing_model: "bound-target-a",
      input_cost_usd: 0.001,
      total_cost_usd: 0.001,
    });
    expect(readModelPricingFile().modelBindings).toEqual([
      { modelId: unpriced.model, targetModelId: "bound-target-a" },
    ]);

    expect(store.bindModelPricing(unpriced.model, "bound-target-b").recalculated).toBe(1);
    expect(readRecordCost(databasePath, unpriced.id)).toMatchObject({
      pricing_model: "bound-target-b",
      input_cost_usd: 0.002,
    });

    const addedWhileBound = record({
      ...unpriced,
      id: "claude:custom-2",
      requestId: "custom-2",
    });
    store.markSyncStarted(200);
    store.commitSnapshot(usage({
      records: [unpriced, addedWhileBound],
      sources: [source({ recordCount: 2 })],
    }), 250);
    expect(readRecordCost(databasePath, addedWhileBound.id)).toMatchObject({
      pricing_model: "bound-target-b",
      input_cost_usd: 0.002,
    });

    expect(store.unbindModelPricing(unpriced.model)).toBe(true);
    expect(readModelPricingFile().modelBindings).toEqual([]);
    const addedAfterUnbind = record({
      ...unpriced,
      id: "claude:custom-3",
      requestId: "custom-3",
    });
    store.markSyncStarted(300);
    store.commitSnapshot(usage({
      records: [unpriced, addedWhileBound, addedAfterUnbind],
      sources: [source({ recordCount: 3 })],
    }), 350);
    expect(readRecordCost(databasePath, unpriced.id).input_cost_usd).toBe(0.002);
    expect(readRecordCost(databasePath, addedAfterUnbind.id).total_cost_usd).toBeNull();
  });

  it("compactLegacySnapshot 不会用旧 sync 覆盖并发提交的新快照", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);

    const legacySync = {
      phase: "ready",
      revision: 1,
      hasSnapshot: true,
      startedAt: null,
      syncedAt: 1,
      durationMs: null,
      error: null,
      recordCount: 0,
    };
    const legacyJson = JSON.stringify({
      records: [],
      sources: [],
      scannedFiles: 0,
      skippedFiles: 0,
      syncedAt: 1,
      revision: 1,
      snapshotAvailable: true,
      sync: legacySync,
      padding: "x".repeat(1_000_001),
    });
    const writer = new DatabaseSync(databasePath);
    try {
      writer
        .prepare(
          `INSERT INTO usage_snapshots (id, revision, content_hash, response_json, updated_at)
           VALUES (1, 1, 'legacy', ?, 111)`,
        )
        .run(legacyJson);
    } finally {
      writer.close();
    }

    const newSync = { ...legacySync, revision: 2, syncedAt: 2 };
    const newJson = JSON.stringify({ v: 1, sync: newSync });
    const concurrent = new DatabaseSync(databasePath);
    const originalParse = JSON.parse.bind(JSON);
    let interleaved = false;
    JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
      const parsed = originalParse(text, reviver);
      if (!interleaved) {
        interleaved = true;
        // 模拟另一连接在 SELECT 与条件 UPDATE 之间提交了新一代快照。
        concurrent
          .prepare(
            "UPDATE usage_snapshots SET revision = 2, response_json = ?, updated_at = 222 WHERE id = 1",
          )
          .run(newJson);
      }
      return parsed;
    }) as typeof JSON.parse;
    try {
      (store as unknown as { compactLegacySnapshot(): void }).compactLegacySnapshot();
    } finally {
      JSON.parse = originalParse;
      concurrent.close();
    }

    const db = new DatabaseSync(databasePath, { readOnly: true });
    const row = db
      .prepare("SELECT revision, response_json, updated_at FROM usage_snapshots WHERE id = 1")
      .get();
    db.close();
    expect(row).toEqual({ revision: 2, response_json: newJson, updated_at: 222 });
    expect(store.getSnapshot()?.sync.revision).toBe(2);
  });

  it("WAL 超过阈值且他人持读锁时构造不阻塞，busy_timeout 恢复 5000", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const seed = openStore(databasePath);

    // 一次大事务把 WAL 高水位推过 16MB；auto-checkpoint 只重置不缩短文件。
    const writer = new DatabaseSync(databasePath);
    try {
      writer.exec("BEGIN");
      writer
        .prepare(
          `INSERT INTO usage_dedup (harness, dedup_key, record_row_id, created_at)
           VALUES ('claude', hex(randomblob(10000000)), NULL, 0)`,
        )
        .run();
      writer.exec("COMMIT");
    } finally {
      writer.close();
    }
    expect(statSync(`${databasePath}-wal`).size).toBeGreaterThan(16 * 1024 * 1024);

    const reader = new DatabaseSync(databasePath, { readOnly: true });
    try {
      reader.exec("BEGIN");
      reader.prepare("SELECT 1 FROM usage_records LIMIT 1").get();

      const started = Date.now();
      const store = new UsageStore(databasePath);
      const elapsed = Date.now() - started;
      stores.push(store);
      expect(elapsed).toBeLessThan(1000);
      const busy = (store as unknown as { db: DatabaseSync }).db
        .prepare("PRAGMA busy_timeout")
        .get() as { timeout: number };
      expect(busy.timeout).toBe(5000);
    } finally {
      reader.exec("ROLLBACK");
      reader.close();
      seed.close();
    }
  });

  it("改价后 unchanged resetDedup 重建不会重定价历史成本", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    const pricingEntry = {
      modelId: "devin-rebuild-model",
      displayName: "Devin Rebuild",
      inputCostPerMillion: "1",
      outputCostPerMillion: "0",
      cacheReadCostPerMillion: "0",
      cacheCreationCostPerMillion: "0",
    };
    store.updateModelPricingBatch([pricingEntry]);

    const devinRecord = record({
      id: "devin:session-1:req-1",
      requestId: "req-1",
      sessionId: "session-1",
      harness: "devin",
      model: "devin-rebuild-model",
      provider: "Devin",
      inputTokens: 1000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 1000,
    });
    const payload = usage({
      records: [devinRecord],
      sources: [source({ harness: "devin", recordCount: 1, source: "/tmp/devin" })],
    });
    const rebuild = [
      { harness: "devin" as const, resetCursors: true, resetDedup: true, cursors: [] },
    ];
    store.markSyncStarted(100);
    store.commitSnapshot(payload, 150, rebuild);
    expect(readRecordCost(databasePath, "devin:session-1:req-1").input_cost_usd).toBeCloseTo(
      0.001,
      12,
    );

    // 改价 1 → 99：已有非空成本不回填；随后 Devin 冷导入/重建（内容不变）。
    store.updateModelPricingBatch([{ ...pricingEntry, inputCostPerMillion: "99" }]);
    expect(readRecordCost(databasePath, "devin:session-1:req-1").input_cost_usd).toBeCloseTo(
      0.001,
      12,
    );

    store.markSyncStarted(200);
    const second = store.commitSnapshot(payload, 250, rebuild);
    expect(second.changed).toBe(false);
    const afterRebuild = readRecordCost(databasePath, "devin:session-1:req-1");
    expect(afterRebuild.input_cost_usd).toBeCloseTo(0.001, 12);
    expect(afterRebuild.total_cost_usd).toBeCloseTo(0.001, 12);
  });

  it("syncLocalModelPricing 在写锁内读取覆盖文件，不会回放并发前的旧文件", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    const staleFile = {
      version: 1,
      models: [{
        modelId: "sync-race-model",
        displayName: "Sync Race",
        inputCostPerMillion: "5",
        outputCostPerMillion: "5",
        cacheReadCostPerMillion: "0",
        cacheCreationCostPerMillion: "0",
      }],
      deletedModelIds: [] as string[],
    };
    const freshFile = {
      ...staleFile,
      models: [{ ...staleFile.models[0], inputCostPerMillion: "7" }],
      deletedModelIds: ["claude-sonnet-4-5-20250929"],
    };
    const pricingFile = path.join(dataDir, "model-pricing.json");
    writeFileSync(pricingFile, JSON.stringify(staleFile));

    const hook = hookNextBeginImmediate(() => {
      writeFileSync(pricingFile, JSON.stringify(freshFile));
    });
    let result: { upserted: number; deleted: number };
    try {
      result = store.syncLocalModelPricing();
    } finally {
      hook.restore();
    }
    expect(hook.hit()).toBe(true);
    expect(result).toEqual({ upserted: 1, deleted: 1 });

    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(
        db
          .prepare("SELECT input_cost_per_million FROM model_pricing WHERE model_id = 'sync-race-model'")
          .get(),
      ).toEqual({ input_cost_per_million: "7" });
      expect(
        db.prepare("SELECT 1 AS found FROM model_pricing WHERE model_id = 'claude-sonnet-4-5-20250929'").get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("initializeModelPricing 在写锁内读取覆盖文件，不会用并发前的旧文件回退价目", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const first = openStore(databasePath);
    first.close();

    const staleFile = {
      version: 1,
      models: [{
        modelId: "race-model",
        displayName: "Race",
        inputCostPerMillion: "5",
        outputCostPerMillion: "5",
        cacheReadCostPerMillion: "0",
        cacheCreationCostPerMillion: "0",
      }],
      deletedModelIds: [] as string[],
    };
    const freshFile = {
      ...staleFile,
      models: [{ ...staleFile.models[0], inputCostPerMillion: "7" }],
      deletedModelIds: ["claude-sonnet-4-5-20250929"],
    };
    const pricingFile = path.join(dataDir, "model-pricing.json");
    writeFileSync(pricingFile, JSON.stringify(staleFile));

    const originalExec = DatabaseSync.prototype.exec;
    let interleaved = false;
    const spy = vi
      .spyOn(DatabaseSync.prototype, "exec")
      .mockImplementation(function (this: DatabaseSync, sql: string) {
        if (!interleaved && sql === "BEGIN IMMEDIATE") {
          interleaved = true;
          // 模拟并发 updateModelPricingBatch / deleteModelPricing 在本连接拿锁前
          // 先提交：覆盖文件与 model_pricing 都已更新。
          writeFileSync(pricingFile, JSON.stringify(freshFile));
          const concurrent = new DatabaseSync(databasePath);
          try {
            concurrent
              .prepare("DELETE FROM model_pricing WHERE model_id = 'claude-sonnet-4-5-20250929'")
              .run();
          } finally {
            concurrent.close();
          }
        }
        return originalExec.call(this, sql);
      });

    let restarted: UsageStore;
    try {
      restarted = openStore(databasePath);
    } finally {
      spy.mockRestore();
    }
    expect(interleaved).toBe(true);

    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(
        db
          .prepare("SELECT input_cost_per_million FROM model_pricing WHERE model_id = 'race-model'")
          .get(),
      ).toEqual({ input_cost_per_million: "7" });
      expect(
        db.prepare("SELECT 1 AS found FROM model_pricing WHERE model_id = 'claude-sonnet-4-5-20250929'").get(),
      ).toBeUndefined();
    } finally {
      db.close();
    }
    restarted.close();
  });

  it("同一批次重复 filePath 的游标以最后一条为准并差量跳写", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);

    // 用触发器统计 session_log_sync 的实际 UPDATE 次数：同批第三条与第二条
    // 完全相同，修复后必须跳过，不能只依赖 UPSERT last-wins 掩盖重复写。
    const counter = new DatabaseSync(databasePath);
    try {
      counter.exec(`
        CREATE TABLE cursor_write_count (n INTEGER NOT NULL);
        INSERT INTO cursor_write_count VALUES (0);
        CREATE TRIGGER count_cursor_updates AFTER UPDATE ON session_log_sync
        BEGIN UPDATE cursor_write_count SET n = n + 1; END;
      `);
    } finally {
      counter.close();
    }

    const first = {
      harness: "claude" as const,
      filePath: "/tmp/claude/a.jsonl",
      fileSize: 10,
      mtimeMs: 100,
      cursorOffset: 5,
      parserStateJson: null,
      tailFingerprint: "one",
      lastError: null,
      updatedAt: 0,
    };
    const second = {
      ...first,
      fileSize: 20,
      mtimeMs: 200,
      cursorOffset: 15,
      tailFingerprint: "two",
    };
    store.markSyncStarted(100);
    store.commitSnapshot(usage(), 150, [
      { harness: "claude", resetCursors: false, resetDedup: false, cursors: [first, second, second] },
    ]);

    const db = new DatabaseSync(databasePath, { readOnly: true });
    const row = db
      .prepare(
        `SELECT file_size, mtime_ms, cursor_offset, tail_fingerprint, updated_at
         FROM session_log_sync WHERE harness = 'claude'`,
      )
      .get();
    const writes = db.prepare("SELECT n FROM cursor_write_count").get() as { n: number };
    db.close();
    expect(row).toEqual({
      file_size: 20,
      mtime_ms: 200,
      cursor_offset: 15,
      tail_fingerprint: "two",
      updated_at: 150,
    });
    // 只有 first → second 一次真实变化；第三条相同游标被差量跳过。
    expect(writes.n).toBe(1);

    // 再提交与第二条完全相同的游标：差量跳写，updated_at 保持首次写入值。
    store.markSyncStarted(200);
    store.commitSnapshot(usage(), 250, [
      { harness: "claude", resetCursors: false, resetDedup: false, cursors: [second] },
    ]);
    const verify = new DatabaseSync(databasePath, { readOnly: true });
    const after = verify
      .prepare("SELECT updated_at FROM session_log_sync WHERE harness = 'claude'")
      .get() as { updated_at: number };
    const writesAfter = verify.prepare("SELECT n FROM cursor_write_count").get() as { n: number };
    verify.close();
    expect(after.updated_at).toBe(150);
    expect(writesAfter.n).toBe(1);
  });
  it("schema v6 升级 v7 只加 source_file 与索引，不清空游标与记录", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const first = openStore(databasePath);
    first.markSyncStarted(100);
    first.commitSnapshot(usage(), 150, [
      {
        harness: "claude",
        resetCursors: false,
        resetDedup: false,
        cursors: [{
          harness: "claude",
          filePath: "/tmp/claude/a.jsonl",
          fileSize: 10,
          mtimeMs: 100,
          cursorOffset: 10,
          parserStateJson: null,
          tailFingerprint: "fp",
          lastError: null,
          updatedAt: 0,
        }],
      },
    ]);
    first.close();

    // 降级为 v6 形态：去掉 v7 列/索引/迁移记录。
    const downgrade = new DatabaseSync(databasePath);
    downgrade.exec(`
      DROP INDEX idx_usage_records_harness_source_file;
      ALTER TABLE usage_records DROP COLUMN source_file;
      DELETE FROM usage_schema_migrations WHERE version = 7;
      PRAGMA user_version = 6;
    `);
    downgrade.close();

    const migrated = openStore(databasePath);
    const verify = new DatabaseSync(databasePath, { readOnly: true });
    expect(verify.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });
    expect(
      verify.prepare("SELECT name FROM pragma_table_info('usage_records') WHERE name = 'source_file'").get(),
    ).toEqual({ name: "source_file" });
    expect(
      verify.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_usage_records_harness_source_file'",
      ).get(),
    ).toEqual({ name: "idx_usage_records_harness_source_file" });
    expect(verify.prepare("SELECT COUNT(*) AS n FROM session_log_sync").get()).toEqual({ n: 1 });
    expect(verify.prepare("SELECT record_id, source_file FROM usage_records").all()).toEqual([
      { record_id: "claude:message-1", source_file: null },
    ]);
    verify.close();

    // 升级后 commitDeltas 写入 source_file，历史行保持不变。
    migrated.commitDeltas([
      {
        mode: "incremental",
        harness: "claude",
        upserts: [{
          record: record({ id: "claude:message-2" }),
          sourceFile: "/tmp/claude/b.jsonl",
          overwrite: "always",
        }],
        deleteSourceFiles: [],
        deleteRecordIds: [],
        sourceSummary: { scannedFiles: 2, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
        changedCursors: [],
        deletedCursorPaths: [],
      },
    ], 200);
    const after = new DatabaseSync(databasePath, { readOnly: true });
    expect(
      after.prepare("SELECT record_id, source_file FROM usage_records ORDER BY record_id").all(),
    ).toEqual([
      { record_id: "claude:message-1", source_file: null },
      { record_id: "claude:message-2", source_file: "/tmp/claude/b.jsonl" },
    ]);
    after.close();
    migrated.close();
  });

  it("commitDeltas：unchanged 不递增 revision，只更新 syncedAt", () => {
    const store = openStore();
    const delta: HarnessSyncDelta = {
      mode: "replace_source",
      harness: "claude",
      records: [{ record: record(), sourceFile: "/tmp/claude/a.jsonl" }],
      sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
      cursors: [],
      resetDedup: true,
    };
    const first = store.commitDeltas([delta], 100, 100);
    expect(first).toMatchObject({ revision: 1, changed: true, recordCount: 1 });

    const unchanged: HarnessSyncDelta = {
      mode: "unchanged",
      harness: "claude",
      sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
    };
    const second = store.commitDeltas([unchanged], 200, 200);
    expect(second).toMatchObject({ revision: 1, changed: false, recordCount: 1, syncedAt: 200 });
    expect(store.getStatus()).toMatchObject({ phase: "ready", revision: 1, syncedAt: 200 });
  });

  it("commitDeltas：首次空库即使全 unchanged 也正确初始化快照", () => {
    const store = openStore();
    const result = store.commitDeltas([
      {
        mode: "unchanged",
        harness: "claude",
        sourceSummary: { scannedFiles: 0, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: false },
      },
    ], 100, 100);
    expect(result).toMatchObject({ revision: 1, changed: true, recordCount: 0 });
    expect(store.getStatus()).toMatchObject({ phase: "ready", revision: 1, hasSnapshot: true });
    expect(store.getSourceRows().get("claude")).toMatchObject({
      recordCount: 0,
      sourceAvailable: false,
    });
  });

  it("commitDeltas：incremental 只触碰目标 harness，if_missing/always 语义正确", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    const claudeA = record({ id: "claude:a" });
    const devinD = record({ id: "devin:d", harness: "devin", requestId: "d", sessionId: "s" });
    store.commitDeltas([
      {
        mode: "replace_source",
        harness: "claude",
        records: [{ record: claudeA, sourceFile: "/tmp/claude/a.jsonl" }],
        sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
        cursors: [],
        resetDedup: true,
      },
      {
        mode: "replace_source",
        harness: "devin",
        records: [{ record: devinD, sourceFile: "/tmp/devin/sessions.db" }],
        sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/devin", sourceAvailable: true },
        cursors: [],
        resetDedup: true,
      },
    ], 100);

    const before = new DatabaseSync(databasePath, { readOnly: true });
    const devinRowBefore = before
      .prepare("SELECT id, record_id FROM usage_records WHERE harness = 'devin'")
      .get();
    before.close();

    const updatedA = { ...claudeA, outputTokens: 99, totalTokens: 116 };
    const result = store.commitDeltas([
      {
        mode: "incremental",
        harness: "claude",
        upserts: [
          { record: claudeA, sourceFile: "/tmp/claude/a.jsonl", overwrite: "if_missing" },
          { record: updatedA, sourceFile: "/tmp/claude/a.jsonl", overwrite: "always" },
        ],
        deleteSourceFiles: [],
        deleteRecordIds: [],
        sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
        changedCursors: [],
        deletedCursorPaths: [],
      },
    ], 200);
    expect(result.changed).toBe(true);
    const records = store.readNormalizedRecords("claude");
    expect(records).toHaveLength(1);
    expect(records[0]?.outputTokens).toBe(99);
    const after = new DatabaseSync(databasePath, { readOnly: true });
    expect(
      after.prepare("SELECT id, record_id FROM usage_records WHERE harness = 'devin'").get(),
    ).toEqual(devinRowBefore);
    after.close();
  });

  it("commitDeltas：同批同 ID 两条 if_missing 保留首条（first-wins）", () => {
    const store = openStore();
    store.commitDeltas([
      {
        mode: "incremental",
        harness: "claude",
        upserts: [
          {
            record: record({ id: "claude:dup", outputTokens: 100, totalTokens: 117 }),
            sourceFile: "/f1",
            overwrite: "if_missing",
          },
          {
            record: record({ id: "claude:dup", outputTokens: 999, totalTokens: 1016 }),
            sourceFile: "/f2",
            overwrite: "if_missing",
          },
        ],
        deleteSourceFiles: [],
        deleteRecordIds: [],
        sourceSummary: { scannedFiles: 2, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
        changedCursors: [],
        deletedCursorPaths: [],
      },
    ], 100);
    expect(store.readNormalizedRecords("claude")[0]?.outputTokens).toBe(100);
  });

  it("commitDeltas：同轮 A/B 双 always 时保留 A 的同文件更新", () => {
    const store = openStore();
    const summary = { scannedFiles: 2, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true };
    store.commitDeltas([
      {
        mode: "replace_source",
        harness: "claude",
        records: [{
          record: record({ id: "claude:shared", outputTokens: 100 }),
          sourceFile: "/a.jsonl",
        }],
        sourceSummary: summary,
        cursors: [],
        resetDedup: true,
      },
    ], 100);
    store.commitDeltas([
      {
        mode: "incremental",
        harness: "claude",
        upserts: [
          {
            record: record({ id: "claude:shared", outputTokens: 120 }),
            sourceFile: "/a.jsonl",
            overwrite: "always",
          },
          {
            record: record({ id: "claude:shared", outputTokens: 250 }),
            sourceFile: "/b.jsonl",
            overwrite: "always",
          },
        ],
        deleteSourceFiles: [],
        deleteRecordIds: [],
        sourceSummary: summary,
        changedCursors: [],
        deletedCursorPaths: [],
      },
    ], 200);
    // A 是 winner 且同文件更新合法；B 的跨文件 always 不得顶掉 A 后又被跳过。
    expect(store.readNormalizedRecords("claude")[0]?.outputTokens).toBe(120);
  });

  it("commitDeltas：source_file 为 NULL 时同轮 A/B 双 always 仍保留先序 A", () => {
    const store = openStore();
    // 旧 commitSnapshot 路径写入的行 source_file 为 NULL（v6 升级形态）。
    store.markSyncStarted(100);
    store.commitSnapshot(usage(), 150);
    const summary = { scannedFiles: 2, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true };
    store.commitDeltas([
      {
        mode: "incremental",
        harness: "claude",
        upserts: [
          {
            record: record({ id: "claude:message-1", outputTokens: 120 }),
            sourceFile: "/a.jsonl",
            overwrite: "always",
          },
          {
            record: record({ id: "claude:message-1", outputTokens: 250 }),
            sourceFile: "/b.jsonl",
            overwrite: "always",
          },
        ],
        deleteSourceFiles: [],
        deleteRecordIds: [],
        sourceSummary: summary,
        changedCursors: [],
        deletedCursorPaths: [],
      },
    ], 200);
    expect(store.readNormalizedRecords("claude")[0]?.outputTokens).toBe(120);
    expect(
      store.readRecordSourcesByIds("claude", ["claude:message-1"]).get("claude:message-1"),
    ).toBe("/a.jsonl");
  });

  it("commitDeltas：同轮 A 重写 if_missing + B 追加 always 时保留 A", () => {
    const store = openStore();
    const summary = { scannedFiles: 2, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true };
    store.commitDeltas([
      {
        mode: "replace_source",
        harness: "claude",
        records: [{
          record: record({ id: "claude:shared", outputTokens: 100 }),
          sourceFile: "/a.jsonl",
        }],
        sourceSummary: summary,
        cursors: [],
        resetDedup: true,
      },
    ], 100);
    store.commitDeltas([
      {
        mode: "incremental",
        harness: "claude",
        upserts: [
          {
            record: record({ id: "claude:shared", outputTokens: 120 }),
            sourceFile: "/a.jsonl",
            overwrite: "if_missing",
          },
          {
            record: record({ id: "claude:shared", outputTokens: 250 }),
            sourceFile: "/b.jsonl",
            overwrite: "always",
          },
        ],
        deleteSourceFiles: ["/a.jsonl"],
        deleteRecordIds: [],
        sourceSummary: summary,
        changedCursors: [],
        deletedCursorPaths: [],
      },
    ], 200);
    expect(store.readNormalizedRecords("claude")[0]?.outputTokens).toBe(120);
  });

  it("commitDeltas：replace_source resetDedup=false 不清历史 dedup 键", () => {
    const store = openStore();
    const summary = { scannedFiles: 1, skippedFiles: 0, source: "/tmp/zcode", sourceAvailable: true };
    store.commitDeltas([
      {
        mode: "replace_source",
        harness: "zcode",
        records: [{ record: record({ id: "zcode:old", harness: "zcode" }), sourceFile: "/db" }],
        sourceSummary: summary,
        cursors: [],
        resetDedup: true,
      },
    ], 100);
    store.commitDeltas([
      {
        mode: "replace_source",
        harness: "zcode",
        records: [{ record: record({ id: "zcode:new", harness: "zcode" }), sourceFile: "/db" }],
        sourceSummary: summary,
        cursors: [],
        resetDedup: false,
      },
    ], 200);
    expect(store.getDedupKeys("zcode").sort()).toEqual(["zcode:new", "zcode:old"]);
    expect(store.readNormalizedRecords("zcode").map((item) => item.id)).toEqual(["zcode:new"]);
  });

  it("materializeIncrementalResult：unchanged 保留 changedCursors", () => {
    const store = openStore();
    const result = materializeIncrementalResult(store, {
      delta: {
        mode: "unchanged",
        harness: "devin",
        sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/devin", sourceAvailable: true },
        changedCursors: [{
          harness: "devin",
          filePath: "/tmp/devin/sessions.db",
          fileSize: 10,
          mtimeMs: 200,
          cursorOffset: 10,
          parserStateJson: null,
          tailFingerprint: "new-fingerprint",
          lastError: null,
          updatedAt: 0,
        }],
      },
      stats: emptyIncrementalStats(),
    });
    expect(
      result.transaction.cursors.find((cursor) => cursor.filePath === "/tmp/devin/sessions.db")
        ?.tailFingerprint,
    ).toBe("new-fingerprint");
  });

  it("newFilesRequireRebuild：按 localeCompare 判断大小写路径顺序", () => {
    const store = openStore();
    store.commitDeltas([
      {
        mode: "replace_source",
        harness: "claude",
        records: [{ record: record({ id: "claude:shared" }), sourceFile: "/x/Beta.jsonl" }],
        sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
        cursors: [],
        resetDedup: true,
      },
    ], 100);
    expect(
      newFilesRequireRebuild(
        store,
        "claude",
        ["/x/Beta.jsonl"],
        [{ filePath: "/x/alpha.jsonl", recordIds: ["claude:shared"] }],
      ),
    ).toBe(true);
  });

  it("commitDeltas：deleteSourceFiles 重写与 replace_source 都保留历史成本", () => {
    const databasePath = path.join(temporaryDirectory(), "usage.sqlite");
    const store = openStore(databasePath);
    const pricingEntry = {
      modelId: "delta-cost-model",
      displayName: "Delta Cost",
      inputCostPerMillion: "1",
      outputCostPerMillion: "0",
      cacheReadCostPerMillion: "0",
      cacheCreationCostPerMillion: "0",
    };
    store.updateModelPricingBatch([pricingEntry]);
    const costRecord = record({
      id: "claude:cost",
      model: "delta-cost-model",
      inputTokens: 1000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 1000,
    });
    const sourceFile = "/tmp/claude/cost.jsonl";
    store.commitDeltas([
      {
        mode: "replace_source",
        harness: "claude",
        records: [{ record: costRecord, sourceFile }],
        sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
        cursors: [],
        resetDedup: true,
      },
    ], 100);
    expect(readStoredCost(databasePath, "claude:cost")).toBeCloseTo(0.001, 12);

    store.updateModelPricingBatch([{ ...pricingEntry, inputCostPerMillion: "99" }]);

    // 单文件重写：先按 source_file 删除，再以 always 写回同一内容。
    store.commitDeltas([
      {
        mode: "incremental",
        harness: "claude",
        upserts: [{ record: costRecord, sourceFile, overwrite: "always" }],
        deleteSourceFiles: [sourceFile],
        deleteRecordIds: [],
        sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
        changedCursors: [],
        deletedCursorPaths: [],
      },
    ], 200);
    expect(readStoredCost(databasePath, "claude:cost")).toBeCloseTo(0.001, 12);

    // replace_source 重建同样保留历史成本。
    store.commitDeltas([
      {
        mode: "replace_source",
        harness: "claude",
        records: [{ record: costRecord, sourceFile }],
        sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
        cursors: [],
        resetDedup: true,
      },
    ], 300);
    expect(readStoredCost(databasePath, "claude:cost")).toBeCloseTo(0.001, 12);
  });
});

function backfillPrototype(): {
  backfillMissingUsageCostsInTransaction(): number;
} {
  return UsageStore.prototype as unknown as {
    backfillMissingUsageCostsInTransaction(): number;
  };
}

function readPricingRows(databasePath: string): Array<{ model_id: string; updated_at: number }> {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db
      .prepare("SELECT model_id, updated_at FROM model_pricing ORDER BY model_id")
      .all() as unknown as Array<{ model_id: string; updated_at: number }>;
  } finally {
    db.close();
  }
}

function readRecordCost(
  databasePath: string,
  recordId: string,
): { pricing_model: string | null; input_cost_usd: number | null; total_cost_usd: number | null } {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db
      .prepare("SELECT pricing_model, input_cost_usd, total_cost_usd FROM usage_records WHERE record_id = ?")
      .get(recordId) as unknown as { pricing_model: string | null; input_cost_usd: number | null; total_cost_usd: number | null };
  } finally {
    db.close();
  }
}

/**
 * 在下一个 BEGIN IMMEDIATE 执行前触发回调，用于确定性模拟"文件/库在读取
 * 覆盖文件与拿到写锁之间被并发修改"的交错顺序。
 */
function hookNextBeginImmediate(onBegin: () => void): {
  hit: () => boolean;
  restore: () => void;
} {
  const originalExec = DatabaseSync.prototype.exec;
  let hit = false;
  const spy = vi
    .spyOn(DatabaseSync.prototype, "exec")
    .mockImplementation(function (this: DatabaseSync, sql: string) {
      if (!hit && sql === "BEGIN IMMEDIATE") {
        hit = true;
        onBegin();
      }
      return originalExec.call(this, sql);
    });
  return { hit: () => hit, restore: () => spy.mockRestore() };
}

function readStoredCost(databasePath: string, recordId: string): number | null {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db
      .prepare("SELECT input_cost_usd FROM usage_records WHERE record_id = ?")
      .get(recordId) as { input_cost_usd: number | null } | undefined;
    return row?.input_cost_usd ?? null;
  } finally {
    db.close();
  }
}
