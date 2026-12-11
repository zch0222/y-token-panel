import "server-only";
import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import {
  emptyIncrementalStats,
  materializeIncrementalResult,
  unavailableSourceDelta,
  type IncrementalDeltaResult,
  type IncrementalUsageResult,
} from "@/lib/incremental-core";
import type { HarnessId, HarnessUsage } from "@/lib/usage";
import type { UsageSessionLogState, UsageStore } from "@/lib/usage-store";

/**
 * SQLite 型来源（ZCode / OpenCode，以及 Devin 的共用部分）的文件元数据短路。
 *
 * 这些库本身查询很快，但每 60s 无谓打开外部数据库仍要付出锁竞争与全表读取
 * 成本。仅比对主库 + `-wal` 的 `(size, mtimeMs)` 在 WAL auto-checkpoint 后
 * 原位覆写（尺寸不变 + 同一 mtime tick）时会漏读，因此额外读取固定偏移的
 * 少量头部字节（总计最多 132 字节、耗时 < 0.2ms）：
 * - 主库 `24..28` 的 file change counter（rollback 模式每次提交递增）；
 * - `-wal` 前 32 字节头（checkpoint seq + salt）；
 * - `-shm` 前 96 字节的两份镜像 `WalIndexHdr`（`iChange`/`mxFrame` 每次 WAL
 *   提交都会推进，无论 `-wal` 是否扩容）。
 * 任何一段不可读或正在撕裂（两份镜像不一致 / `isInit !== 1`）时放弃短路，
 * 退回正常读库，绝不让元数据校验影响正确性。
 */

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

interface SqliteStampState {
  v: 2;
  walSize: number;
  walMtimeMs: number;
}

/** 读取固定偏移的定长片段；文件不足或任何读取异常时返回 null。 */
async function readFileSlice(
  filePath: string,
  offset: number,
  length: number,
): Promise<Buffer | null> {
  let handle;
  try {
    handle = await open(filePath, "r");
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return bytesRead === length ? buffer : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** 主库缺失返回 null；WAL 不存在按 0 处理（与 SQLite 首次写入前的状态一致）。 */
export async function statSqliteFiles(databasePath: string): Promise<SqliteFileStamp | null> {
  let main;
  try {
    main = await stat(databasePath);
  } catch {
    return null;
  }
  const wal = await stat(`${databasePath}-wal`).catch(() => null);
  const walSize = wal?.size ?? 0;
  const walMtimeMs = wal?.mtimeMs ?? 0;

  const changeCounter = await readFileSlice(databasePath, 24, 4);
  let walHeader = "";
  let shmHeader = "";
  let shortCircuitable = changeCounter !== null;

  if (walSize > 0) {
    shortCircuitable = false;
    // 主库 change counter 读取失败时（文件不足 28 字节 / 瞬时锁）一律不短路，
    // 即使 -wal/-shm 头部校验通过：否则会绕过主库自身的变更检测。
    if (changeCounter !== null && walSize >= 32) {
      const walBytes = await readFileSlice(`${databasePath}-wal`, 0, 32);
      const shmBytes = await readFileSlice(`${databasePath}-shm`, 0, 96);
      if (
        walBytes !== null &&
        shmBytes !== null &&
        // 两份 WalIndexHdr 镜像必须一致（排除写者正在更新的撕裂瞬间）。
        shmBytes.subarray(0, 48).equals(shmBytes.subarray(48, 96)) &&
        // isInit === 1：WAL-index 已初始化。
        shmBytes[12] === 1
      ) {
        walHeader = walBytes.toString("hex");
        shmHeader = shmBytes.subarray(0, 48).toString("hex");
        shortCircuitable = true;
      }
    }
  }

  return {
    size: main.size,
    mtimeMs: main.mtimeMs,
    walSize,
    walMtimeMs,
    mainChangeCounter: changeCounter?.toString("hex") ?? "",
    walHeader,
    shmHeader,
    shortCircuitable,
  };
}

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

export function sqliteCursorState(
  harness: HarnessId,
  databasePath: string,
  stamp: SqliteFileStamp,
  parserStateJson: string | null,
): UsageSessionLogState {
  return {
    harness,
    filePath: databasePath,
    fileSize: stamp.size,
    mtimeMs: stamp.mtimeMs,
    cursorOffset: stamp.size,
    parserStateJson,
    tailFingerprint: sqliteStampFingerprint(stamp),
    lastError: null,
    updatedAt: 0,
  };
}

export function sqliteParserState(stamp: SqliteFileStamp): string {
  const state: SqliteStampState = { v: 2, walSize: stamp.walSize, walMtimeMs: stamp.walMtimeMs };
  return JSON.stringify(state);
}

function parseStampState(raw: string | null): SqliteStampState | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const state = parsed as Partial<SqliteStampState>;
    // 旧 v1 游标缺少头部摘要：返回 null 平滑触发一次全量重读并升级为 v2。
    if (state.v !== 2) return null;
    if (typeof state.walSize !== "number" || typeof state.walMtimeMs !== "number") return null;
    return state as SqliteStampState;
  } catch {
    return null;
  }
}

/**
 * SQLite 来源 Delta：元数据未变化直接返回 unchanged（0 打开库、0 读库）；
 * 有变化或不可用时仅替换该 1 个来源（replace_source），不触碰其他来源。
 */
export async function readSqliteSourceDelta(
  store: UsageStore,
  harness: HarnessId,
  databasePath: string,
  readFull: () => Promise<HarnessUsage>,
): Promise<IncrementalDeltaResult> {
  const stats = emptyIncrementalStats();
  const stamp = await statSqliteFiles(databasePath);
  const existingRow = store.getSourceRows().get(harness);
  const previous = store
    .getSessionLogStates(harness)
    .find((state) => state.filePath === databasePath);
  const previousStamp = parseStampState(previous?.parserStateJson ?? null);

  if (
    stamp !== null &&
    stamp.shortCircuitable &&
    previous !== undefined &&
    previousStamp !== null
  ) {
    const unchanged =
      previous.fileSize === stamp.size &&
      previous.mtimeMs === stamp.mtimeMs &&
      previousStamp.walSize === stamp.walSize &&
      previousStamp.walMtimeMs === stamp.walMtimeMs &&
      previous.tailFingerprint === sqliteStampFingerprint(stamp);
    if (unchanged) {
      // 游标按 filePath 查找；路径 A → B → A 切回时必须确认来源行仍属于 A，
      // 否则会短路返回 B 的数据。
      if (existingRow?.sourceAvailable === true && existingRow.source === databasePath) {
        stats.unchangedFiles = 1;
        return {
          delta: {
            mode: "unchanged",
            harness,
            sourceSummary: {
              scannedFiles: existingRow.scannedFiles,
              skippedFiles: existingRow.skippedFiles,
              source: existingRow.source,
              sourceAvailable: true,
            },
          },
          stats,
        };
      }
    }
  }

  const usage = await readFull();
  const sourceSummary = {
    scannedFiles: usage.scannedFiles,
    skippedFiles: usage.skippedFiles,
    source: usage.source,
    sourceAvailable: usage.sourceAvailable,
  };
  if (!usage.sourceAvailable) {
    // 库暂时不可读：保留上次数据由提交层决定；已不可用空来源返回 unchanged，
    // 避免每轮重复 replace_source 击穿零变化快速路径。
    return unavailableSourceDelta(store, harness, usage.source, usage.skippedFiles);
  }

  stats.fullFilesRead += 1;
  // 严守"先采 stamp、后读库"：stamp 缺失或不可短路时不在 readFull() 之后补采，
  // 否则读与采之间的写入会漏记；留待下一轮先采有效 stamp 再建游标。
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
  // 真正换库（而非同一路径文件变化）才重置 dedup 账本。
  const sourceSwitched = existingRow !== undefined && existingRow.source !== databasePath;
  return {
    delta: {
      mode: "replace_source",
      harness,
      records: usage.records.map((record) => ({ record, sourceFile: databasePath })),
      sourceSummary,
      cursors,
      resetDedup: sourceSwitched,
    },
    stats,
  };
}

/** 兼容旧导出：轻量物化为完整记录集 + 等价游标事务。 */
export async function readSqliteSourceIncremental(
  store: UsageStore,
  harness: HarnessId,
  databasePath: string,
  readFull: () => Promise<HarnessUsage>,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(
    store,
    await readSqliteSourceDelta(store, harness, databasePath, readFull),
  );
}
