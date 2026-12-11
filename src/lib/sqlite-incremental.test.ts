import {
  appendFileSync,
  closeSync,
  copyFileSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readSqliteSourceIncremental,
  statSqliteFiles,
} from "@/lib/sqlite-incremental";
import type { IncrementalUsageResult } from "@/lib/incremental-core";
import { UsageStore } from "@/lib/usage-store";
import type { UsageRecord } from "@/lib/usage";

const directories: string[] = [];
let directory: string;
let store: UsageStore;
let databasePath: string;

function record(id = "record-1", requestId = id): UsageRecord {
  return {
    id: `zcode:${id}`,
    requestId,
    sessionId: "session-1",
    harness: "zcode",
    project: "demo",
    model: "glm-5",
    provider: "Zhipu",
    timestamp: 1_700_000_000_000,
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 15,
    inputTokenSemantics: "fresh",
    hasTokenUsage: true,
    credits: 0,
    hasCredit: false,
    status: "success",
  };
}

function usage(source: string, records: UsageRecord[] = [record()]) {
  return {
    harness: "zcode" as const,
    records,
    scannedFiles: 1,
    skippedFiles: 0,
    source,
    sourceAvailable: true,
  };
}

function commit(result: IncrementalUsageResult): void {
  const resultUsage = result.usage;
  store.markSyncStarted();
  store.commitSnapshot(
    {
      records: resultUsage.records,
      sources: [{
        harness: "zcode",
        recordCount: resultUsage.records.length,
        scannedFiles: resultUsage.scannedFiles,
        skippedFiles: resultUsage.skippedFiles,
        source: resultUsage.source,
        sourceAvailable: resultUsage.sourceAvailable,
      }],
      scannedFiles: resultUsage.scannedFiles,
      skippedFiles: resultUsage.skippedFiles,
      syncedAt: Date.now(),
    },
    Date.now(),
    [result.transaction],
  );
}

/** 真实 SQLite 库（rollback journal，无 WAL）：主库头部可读、可短路。 */
function createSqliteDatabase(filePath: string, value = "value"): void {
  const db = new DatabaseSync(filePath);
  try {
    db.exec("CREATE TABLE records (id INTEGER PRIMARY KEY, value TEXT NOT NULL);");
    db.prepare("INSERT INTO records (value) VALUES (?)").run(value);
  } finally {
    db.close();
  }
}

/**
 * 在连接仍打开时复制真实 WAL 库的三件套，得到一份"有非空 WAL + 完整
 * -shm"的静态夹具；之后可安全地离线改写 -shm 头来模拟并发提交。
 */
function copyLiveWalDatabase(value = "value"): {
  dbPath: string;
  walPath: string;
  shmPath: string;
} {
  const livePath = path.join(directory, "live.sqlite");
  const db = new DatabaseSync(livePath);
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("CREATE TABLE records (id INTEGER PRIMARY KEY, value TEXT NOT NULL);");
    db.prepare("INSERT INTO records (value) VALUES (?)").run(value);
    const dbPath = path.join(directory, "copied.sqlite");
    copyFileSync(livePath, dbPath);
    copyFileSync(`${livePath}-wal`, `${dbPath}-wal`);
    copyFileSync(`${livePath}-shm`, `${dbPath}-shm`);
    return { dbPath, walPath: `${dbPath}-wal`, shmPath: `${dbPath}-shm` };
  } finally {
    db.close();
  }
}

/** 同时推进两份镜像 WalIndexHdr 的 iChange/mxFrame，模拟一次 WAL 提交。 */
function bumpShmHeader(shmPath: string): void {
  const buffer = readFileSync(shmPath);
  for (const base of [0, 48]) {
    buffer.writeUInt32LE(buffer.readUInt32LE(base + 8) + 1, base + 8);
    buffer.writeUInt32LE(buffer.readUInt32LE(base + 16) + 1, base + 16);
  }
  const fd = openSync(shmPath, "r+");
  try {
    writeSync(fd, buffer, 0, 96, 0);
  } finally {
    closeSync(fd);
  }
}

function fixMtime(filePath: string, time: Date): void {
  utimesSync(filePath, time, time);
}

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "sqlite-incremental-"));
  directories.push(directory);
  databasePath = path.join(directory, "db.sqlite");
  createSqliteDatabase(databasePath);
  store = new UsageStore(":memory:");
});

afterEach(() => {
  store.close();
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("readSqliteSourceIncremental", () => {
  it("首次全量读取并落游标；文件与 WAL 未变化时不再调用全量 reader", async () => {
    const readFull = vi.fn(async () => usage(databasePath));

    const first = await readSqliteSourceIncremental(store, "zcode", databasePath, readFull);
    expect(readFull).toHaveBeenCalledTimes(1);
    expect(first.transaction.resetCursors).toBe(true);
    expect(first.transaction.resetDedup).toBe(false);
    expect(first.transaction.cursors).toHaveLength(1);
    commit(first);

    const second = await readSqliteSourceIncremental(store, "zcode", databasePath, readFull);
    expect(readFull).toHaveBeenCalledTimes(1);
    expect(second.stats.unchangedFiles).toBe(1);
    expect(second.usage.records.map((item) => item.id)).toEqual(["zcode:record-1"]);
    // 未变化游标原样带回，提交层按差量跳过写库。
    expect(second.transaction.cursors[0]?.tailFingerprint).toBe(
      store.getSessionLogStates("zcode")[0]?.tailFingerprint,
    );
  });

  it("主库或 WAL 尺寸变化时重新全量读取", async () => {
    const readFull = vi.fn(async () => usage(databasePath));
    commit(await readSqliteSourceIncremental(store, "zcode", databasePath, readFull));

    appendFileSync(databasePath, "-appended");
    await readSqliteSourceIncremental(store, "zcode", databasePath, readFull);
    expect(readFull).toHaveBeenCalledTimes(2);
  });

  it("来源不可用时清空游标，等待下一轮全量重试", async () => {
    const readFull = vi.fn(async () => ({
      harness: "zcode" as const,
      records: [],
      scannedFiles: 0,
      skippedFiles: 0,
      source: databasePath,
      sourceAvailable: false,
    }));
    const result = await readSqliteSourceIncremental(store, "zcode", databasePath, readFull);
    expect(result.transaction.resetCursors).toBe(true);
    expect(result.transaction.cursors).toHaveLength(0);
  });

  it("库路径 A → B → A 切换后不短路返回 B 的数据", async () => {
    const pathA = path.join(directory, "a.sqlite");
    const pathB = path.join(directory, "b.sqlite");
    createSqliteDatabase(pathA, "a");
    createSqliteDatabase(pathB, "b");
    const readA = vi.fn(async () => usage(pathA, [record("record-a")]));
    const readB = vi.fn(async () => usage(pathB, [record("record-b")]));

    commit(await readSqliteSourceIncremental(store, "zcode", pathA, readA));

    const toB = await readSqliteSourceIncremental(store, "zcode", pathB, readB);
    expect(toB.transaction.resetCursors).toBe(true);
    expect(toB.transaction.resetDedup).toBe(true);
    commit(toB);
    expect(store.getSessionLogStates("zcode").map((cursor) => cursor.filePath)).toEqual([pathB]);

    // A 文件完全未变，但来源行属于 B：必须重新全量读取 A 而不是短路。
    const backToA = await readSqliteSourceIncremental(store, "zcode", pathA, readA);
    expect(readA).toHaveBeenCalledTimes(2);
    expect(backToA.stats.unchangedFiles).toBe(0);
    expect(backToA.usage.source).toBe(pathA);
    expect(backToA.usage.records.map((item) => item.id)).toEqual(["zcode:record-a"]);
    expect(backToA.transaction.resetDedup).toBe(true);
  });
});

describe("SQLite 文件戳头部校验（F6）", () => {
  it("WAL 尺寸与 mtime 均未变但 WalIndexHdr 推进时不短路", async () => {
    const { dbPath, shmPath } = copyLiveWalDatabase();
    const fixed = new Date("2026-01-02T03:04:05.000Z");
    fixMtime(dbPath, fixed);
    fixMtime(`${dbPath}-wal`, fixed);

    const before = await statSqliteFiles(dbPath);
    expect(before?.shortCircuitable).toBe(true);
    expect(before?.walSize).toBeGreaterThan(0);

    const readFull = vi.fn(async () => usage(dbPath));
    commit(await readSqliteSourceIncremental(store, "zcode", dbPath, readFull));

    // 保持主库/-wal 的 size 与 mtime 完全不变，只推进 -shm 的 WAL-index 头。
    bumpShmHeader(shmPath);
    fixMtime(dbPath, fixed);
    fixMtime(`${dbPath}-wal`, fixed);
    const after = await statSqliteFiles(dbPath);
    expect(after?.shortCircuitable).toBe(true);
    expect(after?.size).toBe(before?.size);
    expect(after?.mtimeMs).toBe(before?.mtimeMs);
    expect(after?.walSize).toBe(before?.walSize);
    expect(after?.walMtimeMs).toBe(before?.walMtimeMs);
    expect(after?.shmHeader).not.toBe(before?.shmHeader);

    const second = await readSqliteSourceIncremental(store, "zcode", dbPath, readFull);
    expect(readFull).toHaveBeenCalledTimes(2);
    expect(second.stats.unchangedFiles).toBe(0);
  });

  it("非 WAL 原位同尺寸 UPDATE 且 mtime 复原时靠 file change counter 不短路", async () => {
    const dbPath = path.join(directory, "rollback.sqlite");
    createSqliteDatabase(dbPath, "aaaa");
    const fixed = new Date("2026-02-03T04:05:06.000Z");
    fixMtime(dbPath, fixed);

    const before = await statSqliteFiles(dbPath);
    expect(before?.shortCircuitable).toBe(true);
    expect(before?.walSize).toBe(0);

    const readFull = vi.fn(async () => usage(dbPath));
    commit(await readSqliteSourceIncremental(store, "zcode", dbPath, readFull));

    const db = new DatabaseSync(dbPath);
    try {
      db.prepare("UPDATE records SET value = 'bbbb' WHERE value = 'aaaa'").run();
    } finally {
      db.close();
    }
    expect(statSync(dbPath).size).toBe(before?.size);
    fixMtime(dbPath, fixed);
    const after = await statSqliteFiles(dbPath);
    expect(after?.size).toBe(before?.size);
    expect(after?.mtimeMs).toBe(before?.mtimeMs);
    expect(after?.mainChangeCounter).not.toBe(before?.mainChangeCounter);

    const second = await readSqliteSourceIncremental(store, "zcode", dbPath, readFull);
    expect(readFull).toHaveBeenCalledTimes(2);
    expect(second.stats.unchangedFiles).toBe(0);
  });

  it("主库 change counter 读取失败时即使 WAL/SHM 头有效也不短路", async () => {
    const dbPath = path.join(directory, "short-main.sqlite");
    // 主库不足 28 字节：偏移 24..28 读取失败，changeCounter 为 null。
    writeFileSync(dbPath, "short");
    // -wal 至少 32 字节；-shm 96 字节且两份镜像一致、isInit=1。
    writeFileSync(`${dbPath}-wal`, Buffer.alloc(32, 1));
    const shm = Buffer.alloc(96, 0);
    shm[12] = 1;
    shm[48 + 12] = 1;
    writeFileSync(`${dbPath}-shm`, shm);

    const stamp = await statSqliteFiles(dbPath);
    expect(stamp?.mainChangeCounter).toBe("");
    expect(stamp?.walSize).toBeGreaterThanOrEqual(32);
    // 旧实现会在这组 WAL/SHM 头校验通过后把 shortCircuitable 置回 true。
    expect(stamp?.shortCircuitable).toBe(false);
  });

  it("-wal 非空但缺 -shm 时放弃短路，正常全量读取且不产出游标", async () => {
    const { dbPath, shmPath } = copyLiveWalDatabase();
    rmSync(shmPath);
    const stamp = await statSqliteFiles(dbPath);
    expect(stamp).not.toBeNull();
    expect(stamp?.shortCircuitable).toBe(false);

    const readFull = vi.fn(async () => usage(dbPath));
    const result = await readSqliteSourceIncremental(store, "zcode", dbPath, readFull);
    expect(readFull).toHaveBeenCalledTimes(1);
    expect(result.transaction.resetCursors).toBe(true);
    expect(result.transaction.cursors).toHaveLength(0);
  });

  it("-shm 两份 WalIndexHdr 镜像撕裂时放弃短路", async () => {
    const { dbPath, shmPath } = copyLiveWalDatabase();
    const buffer = readFileSync(shmPath);
    buffer[60] = buffer[60]! ^ 0xff;
    writeFileSync(shmPath, buffer);
    const stamp = await statSqliteFiles(dbPath);
    expect(stamp?.shortCircuitable).toBe(false);

    const readFull = vi.fn(async () => usage(dbPath));
    const result = await readSqliteSourceIncremental(store, "zcode", dbPath, readFull);
    expect(readFull).toHaveBeenCalledTimes(1);
    expect(result.transaction.cursors).toHaveLength(0);
  });

  it("首次 stamp 缺失时不在 readFull 之后补采游标", async () => {
    const missingPath = path.join(directory, "late.sqlite");
    const readFull = vi.fn(async () => {
      createSqliteDatabase(missingPath, "late");
      return usage(missingPath);
    });

    const result = await readSqliteSourceIncremental(store, "zcode", missingPath, readFull);
    expect(readFull).toHaveBeenCalledTimes(1);
    expect(result.transaction.resetCursors).toBe(true);
    expect(result.transaction.cursors).toHaveLength(0);
    expect(store.getSessionLogStates("zcode")).toHaveLength(0);
  });
});
