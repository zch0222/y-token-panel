import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDevinUsageIncremental } from "@/lib/devin-incremental";
import { DEVIN_INCREMENTAL_USAGE_SQL } from "@/lib/devin-usage";
import { canonicalRecord, type IncrementalUsageResult } from "@/lib/incremental-core";
import { UsageStore } from "@/lib/usage-store";

const ENV_KEYS = ["DEVIN_DATA_DIR", "DEVIN_SESSIONS_DIR", "DEVIN_CONFIG_HOME", "DEVIN_SESSION_STORE"] as const;
const original = new Map<string, string | undefined>();
let root: string;
let store: UsageStore;
let databasePath: string;

const DEVIN_DDL = `
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  working_directory TEXT NOT NULL,
  backend_type TEXT NOT NULL,
  model TEXT NOT NULL,
  agent_mode TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  title TEXT,
  main_chain_id INTEGER,
  shell_last_seen_index INTEGER DEFAULT 0,
  cogs_json TEXT,
  workspace_dirs TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  metadata TEXT
);
CREATE TABLE message_nodes (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  node_id INTEGER NOT NULL,
  parent_node_id INTEGER,
  chat_message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  metadata TEXT,
  FOREIGN KEY (session_id) REFERENCES sessions(id),
  UNIQUE(session_id, node_id)
);
`;

function assistantMessage(requestId: string, outputTokens = 100): string {
  return JSON.stringify({
    message_id: `${requestId}-message`,
    role: "assistant",
    content: "…",
    metadata: {
      num_tokens: outputTokens,
      request_id: requestId,
      metrics: {
        input_tokens: 10,
        output_tokens: outputTokens,
        cache_read_tokens: 5,
        cache_creation_tokens: 0,
        ttft_ms: 120,
        total_time_ms: 900,
      },
      finish_reason: "stop",
      generation_model: "claude-sonnet-5-5-medium",
    },
  });
}

async function createDatabase(): Promise<string> {
  const cliDir = path.join(root, "cli");
  await mkdir(cliDir, { recursive: true });
  const filePath = path.join(cliDir, "sessions.db");
  const db = new DatabaseSync(filePath);
  try {
    db.exec(DEVIN_DDL);
    db.prepare(
      "INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at) VALUES ('session-a', 'C:/code/demo', 'windsurf', 'claude-sonnet-5-5-medium', 'smart', 1, 2)",
    ).run();
  } finally {
    db.close();
  }
  return filePath;
}

function appendNode(nodeId: number, createdAt: number, chatMessage: string): void {
  const db = new DatabaseSync(databasePath);
  try {
    db.prepare(
      "INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at) VALUES ('session-a', ?, NULL, ?, ?)",
    ).run(nodeId, chatMessage, createdAt);
  } finally {
    db.close();
  }
}

function commit(result: IncrementalUsageResult): void {
  const usage = result.usage;
  store.markSyncStarted();
  store.commitSnapshot(
    {
      records: usage.records,
      sources: [{
        harness: "devin",
        recordCount: usage.records.length,
        scannedFiles: usage.scannedFiles,
        skippedFiles: usage.skippedFiles,
        source: usage.source,
        sourceAvailable: usage.sourceAvailable,
      }],
      scannedFiles: usage.scannedFiles,
      skippedFiles: usage.skippedFiles,
      syncedAt: Date.now(),
    },
    Date.now(),
    [result.transaction],
  );
}

beforeEach(async () => {
  for (const key of ENV_KEYS) {
    if (!original.has(key)) original.set(key, process.env[key]);
    delete process.env[key];
  }
  root = await mkdtemp(path.join(tmpdir(), "devin-incremental-"));
  process.env.DEVIN_DATA_DIR = root;
  databasePath = await createDatabase();
  store = new UsageStore(":memory:");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(async () => {
  store.close();
  for (const key of ENV_KEYS) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("readDevinUsageIncremental", () => {
  it("冷导入建立 row_id 游标，未变化轮零扫描直接返回已提交记录", async () => {
    appendNode(1, 1_794_600_100, assistantMessage("req-1"));
    appendNode(2, 1_794_600_200, assistantMessage("req-2"));

    const cold = await readDevinUsageIncremental(store);
    expect(cold.usage.records.map((record) => record.id).sort()).toEqual([
      "devin:session-a:req-1",
      "devin:session-a:req-2",
    ]);
    expect(cold.transaction.resetCursors).toBe(true);
    commit(cold);

    const cursors = store.getSessionLogStates("devin");
    expect(cursors).toHaveLength(1);
    expect(cursors[0]?.filePath).toBe(databasePath);
    const state = JSON.parse(cursors[0]!.parserStateJson!) as { lastRowId: number; nodeCount: number };
    expect(state.lastRowId).toBe(2);
    expect(state.nodeCount).toBe(2);

    const unchanged = await readDevinUsageIncremental(store);
    expect(unchanged.stats.unchangedFiles).toBe(1);
    expect(unchanged.usage.records).toHaveLength(2);
    expect(unchanged.transaction.resetCursors).toBe(false);
    expect(unchanged.transaction.cursors[0]?.tailFingerprint).toBe(cursors[0]?.tailFingerprint);
  });

  it("追加 assistant 行只增量读取新行，旧记录保持不变", async () => {
    appendNode(1, 1_794_600_100, assistantMessage("req-1"));
    commit(await readDevinUsageIncremental(store));

    appendNode(2, 1_794_600_300, assistantMessage("req-2"));
    const appended = await readDevinUsageIncremental(store);
    expect(appended.usage.records.map((record) => record.id).sort()).toEqual([
      "devin:session-a:req-1",
      "devin:session-a:req-2",
    ]);
    expect(appended.transaction.resetCursors).toBe(false);
    expect(appended.stats.incrementalFilesRead).toBe(1);
    commit(appended);

    const state = JSON.parse(
      store.getSessionLogStates("devin")[0]!.parserStateJson!,
    ) as { lastRowId: number };
    expect(state.lastRowId).toBe(2);
    expect(store.readNormalizedRecords("devin")).toHaveLength(2);
  });

  it("compaction 同 request_id 副本按 first-wins 去重，保留最早时间戳", async () => {
    appendNode(1, 1_794_600_100, assistantMessage("req-1"));
    commit(await readDevinUsageIncremental(store));
    const before = store.readNormalizedRecords("devin")[0]!;

    // 压缩重写会追加一行同 request_id 的副本，created_at 更晚。
    appendNode(2, 1_794_601_000, assistantMessage("req-1", 999));
    const after = await readDevinUsageIncremental(store);
    expect(after.usage.records).toHaveLength(1);
    expect(after.usage.records[0]?.id).toBe("devin:session-a:req-1");
    expect(after.usage.records[0]?.timestamp).toBe(before.timestamp);
    expect(after.usage.records[0]?.outputTokens).toBe(before.outputTokens);
    commit(after);
    expect(store.readNormalizedRecords("devin")).toHaveLength(1);
  });

  it("历史行被删除或库被清空时自动回退全量重建", async () => {
    appendNode(1, 1_794_600_100, assistantMessage("req-1"));
    appendNode(2, 1_794_600_200, assistantMessage("req-2"));
    commit(await readDevinUsageIncremental(store));

    const db = new DatabaseSync(databasePath);
    try {
      db.prepare("DELETE FROM message_nodes WHERE row_id = 1").run();
    } finally {
      db.close();
    }
    const rebuild = await readDevinUsageIncremental(store);
    expect(rebuild.transaction.resetCursors).toBe(true);
    expect(rebuild.stats.rebuilds).toBe(1);
    expect(rebuild.usage.records.map((record) => record.id)).toEqual([
      "devin:session-a:req-2",
    ]);
    commit(rebuild);

    const clear = new DatabaseSync(databasePath);
    try {
      clear.prepare("DELETE FROM message_nodes").run();
    } finally {
      clear.close();
    }
    const empty = await readDevinUsageIncremental(store);
    expect(empty.transaction.resetCursors).toBe(true);
    expect(empty.usage.records).toHaveLength(0);
  });

  it("session_store=files 模式按来源不可用处理", async () => {
    process.env.DEVIN_SESSION_STORE = "files";
    const result = await readDevinUsageIncremental(store);
    expect(result.usage.sourceAvailable).toBe(false);
    expect(result.usage.records).toHaveLength(0);
    expect(result.usage.skippedFiles).toBe(0);
    expect(result.transaction.resetCursors).toBe(true);
  });

  it("增量 SQL 以 maxRowId 为上界，越界行不参与本轮", () => {
    appendNode(1, 1_794_600_100, assistantMessage("req-1"));
    appendNode(2, 1_794_600_200, assistantMessage("req-2"));
    appendNode(3, 1_794_600_300, assistantMessage("req-3"));

    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const first = db.prepare(DEVIN_INCREMENTAL_USAGE_SQL).all(0, 2) as Array<{ row_id: number }>;
      expect(first.map((row) => row.row_id)).toEqual([1, 2]);
      const second = db.prepare(DEVIN_INCREMENTAL_USAGE_SQL).all(2, 3) as Array<{ row_id: number }>;
      expect(second.map((row) => row.row_id)).toEqual([3]);
    } finally {
      db.close();
    }
  });

  it("整轮增量与全量读取结束后不残留打开的 SQLite 事务", async () => {
    appendNode(1, 1_794_600_100, assistantMessage("req-1"));
    commit(await readDevinUsageIncremental(store));
    appendNode(2, 1_794_600_200, assistantMessage("req-2"));
    await readDevinUsageIncremental(store);

    // 读连接已 ROLLBACK + close：外部写入不应遇到 SQLITE_BUSY。
    expect(() => appendNode(3, 1_794_600_300, assistantMessage("req-3"))).not.toThrow();
  });

  it("增量追加的新记录与 canonicalRecord 键序一致", async () => {
    appendNode(1, 1_794_600_100, assistantMessage("req-1"));
    commit(await readDevinUsageIncremental(store));
    appendNode(2, 1_794_600_300, assistantMessage("req-2"));

    const appended = await readDevinUsageIncremental(store);
    const record = appended.usage.records.find((item) => item.id === "devin:session-a:req-2");
    expect(record).toBeDefined();
    expect(Object.keys(record!)).toEqual(Object.keys(canonicalRecord(record!)));
  });

  it("损坏/非 SQLite 的 sessions.db 按 skippedFiles=1 报告不可用", async () => {
    await writeFile(databasePath, "not a sqlite database");
    const result = await readDevinUsageIncremental(store);
    expect(result.usage.sourceAvailable).toBe(false);
    expect(result.usage.records).toHaveLength(0);
    expect(result.usage.skippedFiles).toBe(1);
  });

  it("缺 message_nodes 表的旧 schema 库按 skippedFiles=1 报告不可用", async () => {
    const db = new DatabaseSync(databasePath);
    try {
      db.exec("DROP TABLE message_nodes");
    } finally {
      db.close();
    }
    const result = await readDevinUsageIncremental(store);
    expect(result.usage.sourceAvailable).toBe(false);
    expect(result.usage.skippedFiles).toBe(1);
  });

  it("sessions.db 不存在时 skippedFiles 保持 0", async () => {
    await rm(databasePath);
    const result = await readDevinUsageIncremental(store);
    expect(result.usage.sourceAvailable).toBe(false);
    expect(result.usage.skippedFiles).toBe(0);
  });
});
