import "server-only";
import { access } from "node:fs/promises";
import { resolveDevinSource } from "@/lib/devin";
import {
  collectDevinUsage,
  DEVIN_INCREMENTAL_USAGE_SQL,
  DEVIN_USAGE_SQL,
  parseDevinMessageRow,
  type DevinMessageRow,
} from "@/lib/devin-usage";
import {
  canonicalRecord,
  emptyIncrementalStats,
  sortUsageRecords,
  type IncrementalStats,
  type IncrementalUsageResult,
} from "@/lib/incremental-core";
import {
  sqliteCursorState,
  sqliteStampFingerprint,
  statSqliteFiles,
  type SqliteFileStamp,
} from "@/lib/sqlite-incremental";
import type { UsageRecord } from "@/lib/usage";
import type {
  UsageIncrementalCommit,
  UsageSessionLogState,
  UsageStore,
} from "@/lib/usage-store";

/**
 * Devin（sessions.db）增量读取（P0）。
 *
 * 全量 reader 每轮扫描 348MB 库、在 SQLite 内解析 233MB chat_message 并回传
 * 全部行到 JS 二次 JSON.parse（~1s/轮）。这里用 message_nodes 自增主键
 * `row_id` 做游标：文件/WAL 元数据未变化时直接返回已提交记录；有变化时先做
 * O(1) 锚点校验，再从 `row_id > 游标` 读取新增行。
 *
 * 正确性边界（与全量 reader 对齐）：
 * - compaction 会为同一 (session_id, request_id) 追加副本行，row_id 天然更晚；
 *   合并时已入库的 id 优先，保持 first-wins（保留最早一行的时间戳）。
 * - 库被清空/重建/VACUUM 导致 row_id 重排、锚点行消失或历史行被删时，
 *   `nodeCount` 与锚点校验会失配，自动回退单来源全量重建。
 * - session_store=files 时 SQLite 不再更新（陈旧数据），按来源不可用处理。
 */

interface DevinCursorState {
  v: 2;
  lastRowId: number;
  lastCreatedAt: number | null;
  lastSessionId: string | null;
  /** row_id <= lastRowId 的行总数；用于发现历史行被删除。 */
  nodeCount: number;
  sessionCount: number;
  walSize: number;
  walMtimeMs: number;
}

interface NodeAnchorRow {
  row_id: number;
  created_at: number | null;
  session_id: string | null;
}

function parseCursorState(raw: string | null): DevinCursorState | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const state = parsed as Partial<DevinCursorState>;
    // 旧 v1 游标缺少头部摘要：返回 null 平滑触发一次全量重读并升级为 v2。
    if (state.v !== 2) return null;
    if (!Number.isSafeInteger(state.lastRowId) || (state.lastRowId ?? -1) < 0) return null;
    if (!Number.isSafeInteger(state.nodeCount) || (state.nodeCount ?? -1) < 0) return null;
    if (!Number.isSafeInteger(state.sessionCount) || (state.sessionCount ?? -1) < 0) return null;
    if (typeof state.walSize !== "number" || typeof state.walMtimeMs !== "number") return null;
    return state as DevinCursorState;
  } catch {
    return null;
  }
}

function cursorStateJson(
  anchor: NodeAnchorRow | undefined,
  nodeCount: number,
  sessionCount: number,
  stamp: SqliteFileStamp,
): string {
  const state: DevinCursorState = {
    v: 2,
    lastRowId: anchor?.row_id ?? 0,
    lastCreatedAt: anchor?.created_at ?? null,
    lastSessionId: anchor?.session_id ?? null,
    nodeCount,
    sessionCount,
    walSize: stamp.walSize,
    walMtimeMs: stamp.walMtimeMs,
  };
  return JSON.stringify(state);
}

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

function result(
  records: UsageRecord[],
  source: string,
  sessionCount: number,
  stamp: SqliteFileStamp,
  anchor: NodeAnchorRow | undefined,
  nodeCount: number,
  reset: boolean,
  stats: IncrementalStats,
): IncrementalUsageResult {
  const cursor = sqliteCursorState(
    "devin",
    source,
    stamp,
    cursorStateJson(anchor, nodeCount, sessionCount, stamp),
  );
  // stamp 不可短路时（如 -shm 正在撕裂写）仍保留 row_id 游标以便下轮继续走
  // O(1) 增量，但清空尾部指纹，确保下轮不会跳过打开库校验。
  if (!stamp.shortCircuitable) cursor.tailFingerprint = null;
  const cursors: UsageSessionLogState[] = [cursor];
  const transaction: UsageIncrementalCommit = {
    harness: "devin",
    resetCursors: reset,
    resetDedup: reset,
    cursors,
  };
  return {
    usage: {
      harness: "devin",
      records: sortUsageRecords(records),
      scannedFiles: sessionCount,
      skippedFiles: 0,
      source,
      sourceAvailable: true,
    },
    transaction,
    stats,
  };
}

function countSessions(records: UsageRecord[]): number {
  const sessions = new Set<string>();
  for (const record of records) {
    if (record.sessionId) sessions.add(record.sessionId);
  }
  return sessions.size;
}

export async function readDevinUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  const stats = emptyIncrementalStats();
  const { source, fileStoreActive } = await resolveDevinSource();
  if (fileStoreActive) return unavailableResult(source);
  try {
    await access(source);
  } catch {
    return unavailableResult(source);
  }

  const stamp = await statSqliteFiles(source);
  if (stamp === null) return unavailableResult(source);

  const previous = store
    .getSessionLogStates("devin")
    .find((state) => state.filePath === source);
  const previousState = parseCursorState(previous?.parserStateJson ?? null);
  const fingerprint = sqliteStampFingerprint(stamp);
  if (
    stamp.shortCircuitable &&
    previous !== undefined &&
    previousState !== null &&
    previous.tailFingerprint !== null &&
    previous.fileSize === stamp.size &&
    previous.mtimeMs === stamp.mtimeMs &&
    previousState.walSize === stamp.walSize &&
    previousState.walMtimeMs === stamp.walMtimeMs &&
    previous.tailFingerprint === fingerprint
  ) {
    const row = store.getSourceRows().get("devin");
    if (row?.sourceAvailable === true && row.source === source) {
      stats.unchangedFiles = 1;
      return {
        usage: {
          harness: "devin",
          records: store.readNormalizedRecords("devin"),
          scannedFiles: row.scannedFiles,
          skippedFiles: row.skippedFiles,
          source: row.source,
          sourceAvailable: true,
        },
        transaction: {
          harness: "devin",
          resetCursors: false,
          resetDedup: false,
          cursors: [previous],
        },
        stats,
      };
    }
  }

  let DatabaseSync: typeof import("node:sqlite").DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch (error) {
    console.error("Devin usage skipped: node:sqlite unavailable", error);
    return unavailableResult(source);
  }

  let db;
  try {
    db = new DatabaseSync(source, { readOnly: true });
  } catch (error) {
    console.error("Devin usage skipped: cannot open sqlite db", error);
    return unavailableResult(source, 1);
  }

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
    const countUpTo = (rowId: number): number => {
      const row = db
        .prepare("SELECT COUNT(*) AS count FROM message_nodes WHERE row_id <= ?")
        .get(rowId) as { count: number };
      return Number(row.count) || 0;
    };
    const nodeCount = countUpTo(maxRowId);

    let canAppend = false;
    if (previousState !== null && maxRowId >= previousState.lastRowId) {
      if (previousState.lastRowId === 0) {
        canAppend = previousState.nodeCount === 0;
      } else {
        const anchor = db
          .prepare("SELECT row_id, created_at, session_id FROM message_nodes WHERE row_id = ?")
          .get(previousState.lastRowId) as unknown as NodeAnchorRow | undefined;
        canAppend =
          anchor !== undefined &&
          previousState.nodeCount === countUpTo(previousState.lastRowId) &&
          anchor.created_at === previousState.lastCreatedAt &&
          anchor.session_id === previousState.lastSessionId;
      }
    }

    if (canAppend && previousState !== null) {
      // 上界固定本轮快照的 maxRowId：游标推进与返回行严格同版本。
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
        // 与 DB 读回/全量扫描统一键序，避免独立调用时内容哈希跨轮漂移。
        recordsById.set(record.id, canonicalRecord(record));
        appended += 1;
      }
      stats.incrementalFilesRead += 1;
      console.info(
        `[usage] devin 增量读取：新增 ${appended} 条（message_nodes + ${rows.length} 行）`,
      );
      const records = Array.from(recordsById.values());
      return result(
        records,
        source,
        countSessions(records),
        stamp,
        maxRow,
        nodeCount,
        false,
        stats,
      );
    }

    // 冷导入、库重建、历史行被删或游标缺失：单来源全量重建。
    const rows = db.prepare(DEVIN_USAGE_SQL).all();
    const { records, sessionCount } = collectDevinUsage(rows);
    stats.fullFilesRead += 1;
    stats.rebuilds += 1;
    return result(records, source, sessionCount, stamp, maxRow, nodeCount, true, stats);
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
}
