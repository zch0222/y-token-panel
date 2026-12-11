import "server-only";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import type { HarnessId, HarnessUsage, UsageRecord, UsageSource } from "@/lib/usage";
import type {
  UsageIncrementalCommit,
  UsageSessionLogState,
  UsageStore,
} from "@/lib/usage-store";

/** 游标前尾部指纹字节数；同尺寸或前部重写靠它识别（与 DSH/M3 同款）。 */
export const TAIL_FINGERPRINT_BYTES = 64;

/**
 * Claude 回看窗口字节数：续读前重解析游标前这段内容以重建对话链与块计时
 * （cc-switch CHAIN_SEED_BYTES 同款量级）。窗口外的请求起点不可见，宁可不
 * 估算耗时也不持久化整份链表。
 */
export const CLAUDE_LOOKBACK_BYTES = 256 * 1024;

export interface IncrementalFileBase {
  filePath: string;
  size: number;
  mtimeMs: number;
}

/**
 * 大文件读取/解析的每来源并发上限（M5）。冷导入按此并发读文件，避免把全部
 * 历史正文一次性同时读入内存；记录组装仍按文件序串行，first-wins 语义不变。
 */
export const FILE_IO_CONCURRENCY = 8;

/** 目录发现（readdir/stat）的并发上限；解析仍按 FILE_IO_CONCURRENCY 限流。 */
export const DISCOVER_IO_CONCURRENCY = 16;

/** 顺序保持的有界并发 map：结果顺序与输入一致，单个 worker 抛错整体拒绝。 */
export async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        results[index] = await fn(items[index]!, index);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

export interface IncrementalStats {
  /** 新增正文（追加区间或整读文件本体）读取的字节数。 */
  bodyBytesRead: number;
  /** 指纹校验与回看窗口读取的字节数。 */
  verificationBytesRead: number;
  /** 回看窗口字节数（仅带链上下文的来源如 Claude；含在 verification 内）。 */
  lookbackBytesRead?: number;
  /** 依赖缓存未命中时为解析父/前序文件读取的份数（Codex）。 */
  dependencyFilesRead?: number;
  /** 解压的 zstd 帧数（DSH）。 */
  framesDecoded?: number;
  fullFilesRead: number;
  incrementalFilesRead: number;
  unchangedFiles: number;
  rebuilds: number;
}

export interface IncrementalUsageResult {
  usage: HarnessUsage;
  transaction: UsageIncrementalCommit;
  stats: IncrementalStats;
}

/** 来源摘要（不含 recordCount：由提交层按实际行数补全）。 */
export type HarnessSourceSummary = Omit<UsageSource, "harness" | "recordCount">;

export interface DeltaRecordEntry {
  record: UsageRecord;
  /** 记录来源文件（v7 溯源列）；SQLite 型来源为库路径，未知时为 null。 */
  sourceFile: string | null;
  /**
   * - "if_missing"（默认）：first-wins，若 (harness, record.id) 已在
   *   usage_dedup 或 usage_records 存在则跳过。
   * - "always"：同 ID 已存在时按新记录更新（块补齐、整读型变化文件、
   *   Qoder state.json、项目标签重贴）。
   */
  overwrite?: "if_missing" | "always";
}

export type HarnessSyncDelta =
  | {
      mode: "unchanged";
      harness: HarnessId;
      /** 仍携带当前来源摘要；仅当与 usage_sources 不一致时才更新并递增 revision。 */
      sourceSummary: HarnessSourceSummary;
      /** 如 Devin 无新增 usage 行但推进了文件戳/maxRowId，仅差量更新游标。 */
      changedCursors?: UsageSessionLogState[];
    }
  | {
      mode: "incremental";
      harness: HarnessId;
      upserts: DeltaRecordEntry[];
      /** 单文件删除/重写时按 (harness, source_file) 精确删除旧记录与对应 dedup。 */
      deleteSourceFiles: string[];
      /** 按 (harness, record_id) 精确删除（如 Qoder state.json 补差取消）。 */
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
      /** 来源级重建、换库或不可用时为 true；同库刷新无换库时为 false。 */
      resetDedup: boolean;
    };

export interface IncrementalDeltaResult {
  delta: HarnessSyncDelta;
  stats: IncrementalStats;
}

export function emptyIncrementalStats(): IncrementalStats {
  return {
    bodyBytesRead: 0,
    verificationBytesRead: 0,
    lookbackBytesRead: 0,
    dependencyFilesRead: 0,
    framesDecoded: 0,
    fullFilesRead: 0,
    incrementalFilesRead: 0,
    unchangedFiles: 0,
    rebuilds: 0,
  };
}

export function fingerprintAt(buffer: Buffer, end: number): string {
  const start = Math.max(0, end - TAIL_FINGERPRINT_BYTES);
  return createHash("sha256").update(buffer.subarray(start, end)).digest("hex");
}

export async function readRange(
  filePath: string,
  start: number,
  end: number,
): Promise<Buffer> {
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(end - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    if (bytesRead !== buffer.length) throw new Error("文件在增量读取期间发生截断");
    return buffer;
  } finally {
    await handle.close();
  }
}

/** 最后一个完整 LF 行结束（含 LF）的字节偏移；半行留给下一轮。 */
export function lastCompleteLineEnd(buffer: Buffer): number {
  return buffer.lastIndexOf(0x0a) + 1;
}

export function sessionLogState(
  harness: HarnessId,
  file: IncrementalFileBase,
  cursorOffset: number,
  parserStateJson: string | null,
  tailFingerprint: string | null,
): UsageSessionLogState {
  return {
    harness,
    filePath: file.filePath,
    fileSize: file.size,
    mtimeMs: file.mtimeMs,
    cursorOffset,
    parserStateJson,
    tailFingerprint,
    lastError: null,
    updatedAt: 0,
  };
}

/** 所有字节游标来源共用的结构校验；parser state 语义由各 reader 自行解码。 */
export function validCursorShape(state: UsageSessionLogState): boolean {
  return (
    Number.isSafeInteger(state.fileSize) &&
    Number.isSafeInteger(state.cursorOffset) &&
    state.fileSize >= 0 &&
    state.cursorOffset >= 0 &&
    state.cursorOffset <= state.fileSize &&
    Number.isFinite(state.mtimeMs) &&
    state.tailFingerprint !== null
  );
}

/** 与旧 reader 一致的记录排序：时间倒序，id 兜底保证跨轮确定性。 */
export function sortUsageRecords(records: UsageRecord[]): UsageRecord[] {
  records.sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id));
  return records;
}

/**
 * 按 UsageStore.readNormalizedRecords 的固定键序重建记录。codebuddy /
 * workbuddy 的 parser 在 status 之后追加 estimatedDurationMs，与 DB 读回
 * 键序不同；增量轮的记录一半来自 DB、一半来自 parser，不规范化会导致
 * 内容哈希跨轮漂移（假 changed）。DB 读回的记录本身已是该键序。
 */
export function canonicalRecord(record: UsageRecord): UsageRecord {
  return {
    id: record.id,
    requestId: record.requestId,
    sessionId: record.sessionId,
    harness: record.harness,
    project: record.project,
    model: record.model,
    provider: record.provider,
    timestamp: record.timestamp,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    cacheReadTokens: record.cacheReadTokens,
    cacheCreationTokens: record.cacheCreationTokens,
    // 与 DB 读回完全一致：0 值列在 mapRecordRow 中省略，键 Presence 也须对齐，
    // 否则含显式 0 的 parser 记录在读回后键消失，内容哈希跨轮漂移。
    ...(record.cacheCreation1hTokens === undefined || record.cacheCreation1hTokens === 0
      ? {}
      : { cacheCreation1hTokens: record.cacheCreation1hTokens }),
    totalTokens: record.totalTokens,
    inputTokenSemantics: record.inputTokenSemantics,
    hasTokenUsage: record.hasTokenUsage,
    credits: record.credits,
    hasCredit: record.hasCredit,
    ...(record.reportedCredits === undefined
      ? {}
      : { reportedCredits: record.reportedCredits }),
    ...(record.billable === undefined ? {} : { billable: record.billable }),
    ...(record.contextUsageRatio === undefined
      ? {}
      : { contextUsageRatio: record.contextUsageRatio }),
    ...(record.estimatedDurationMs === undefined
      ? {}
      : { estimatedDurationMs: record.estimatedDurationMs }),
    ...(record.firstTokenMs === undefined ? {} : { firstTokenMs: record.firstTokenMs }),
    status: record.status,
  };
}

/** 逐字段比较；两侧都应是 canonicalRecord / DB 读回的规范键序。 */
export function sameUsageRecord(a: UsageRecord, b: UsageRecord): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 来源不可用（未安装 / ENOENT / 库打不开）的统一 Delta：库内已是同一路径的
 * 不可用空来源且无遗留游标时返回 unchanged，让 commitDeltas 命中零变化快速
 * 路径；否则返回单来源 replace_source 以清理旧数据。
 */
export function unavailableSourceDelta(
  store: UsageStore,
  harness: HarnessId,
  source: string,
  skippedFiles = 0,
): IncrementalDeltaResult {
  const existing = store.getSourceRows().get(harness);
  const hasCursor = store.getSessionLogStates(harness).length > 0;
  if (
    existing !== undefined &&
    !existing.sourceAvailable &&
    existing.source === source &&
    existing.recordCount === 0 &&
    !hasCursor
  ) {
    return {
      delta: {
        mode: "unchanged",
        harness,
        sourceSummary: { scannedFiles: 0, skippedFiles, source, sourceAvailable: false },
      },
      stats: emptyIncrementalStats(),
    };
  }
  return {
    delta: {
      mode: "replace_source",
      harness,
      records: [],
      sourceSummary: { scannedFiles: 0, skippedFiles, source, sourceAvailable: false },
      cursors: [],
      resetDedup: true,
    },
    stats: emptyIncrementalStats(),
  };
}

/**
 * 新增文件是否必须回退单来源重建：全量 reader 的跨文件 first-wins 按文件序
 * 决定 winner；若新文件排在既有文件之前且含已存在的 record id，本地
 * `if_missing` 会保留旧 winner，与全量口径漂移。此时安全回退重建（新文件
 * 排在所有既有文件之后或没有重复 ID 时保持增量）。
 */
export function newFilesRequireRebuild(
  store: UsageStore,
  harness: HarnessId,
  previousPaths: readonly string[],
  newFiles: ReadonlyArray<{ filePath: string; recordIds: readonly string[] }>,
): boolean {
  const ids = newFiles.flatMap((file) => file.recordIds);
  if (ids.length === 0) return false;
  const existing = store.filterExistingDedupKeys(harness, ids);
  if (existing.size === 0) return false;
  return newFiles.some((file) => {
    if (!file.recordIds.some((id) => existing.has(id))) return false;
    // 与各 discover* 的 filePath.localeCompare 排序保持一致（大小写不敏感）。
    return previousPaths.some((path) => file.filePath.localeCompare(path) < 0);
  });
}

/**
 * 旧 `read*UsageIncremental()` 兼容适配层：把 Delta 结果物化成旧
 * `IncrementalUsageResult`（完整记录集 + 等价游标事务）。生产扫描入口
 * `scanUsageDeltasForStorage()` 直接消费 Delta，绝不经过这里。
 */
export function materializeIncrementalResult(
  store: UsageStore,
  result: IncrementalDeltaResult,
): IncrementalUsageResult {
  const { delta, stats } = result;
  const usageBase = {
    harness: delta.harness,
    scannedFiles: delta.sourceSummary.scannedFiles,
    skippedFiles: delta.sourceSummary.skippedFiles,
    source: delta.sourceSummary.source,
    sourceAvailable: delta.sourceSummary.sourceAvailable,
  };
  if (delta.mode === "replace_source") {
    const records = delta.records.map((entry) => canonicalRecord(entry.record));
    sortUsageRecords(records);
    return {
      usage: { ...usageBase, records },
      transaction: {
        harness: delta.harness,
        resetCursors: true,
        resetDedup: delta.resetDedup,
        cursors: delta.cursors,
      },
      stats,
    };
  }
  if (delta.mode === "unchanged") {
    // 兼容层必须保留仅推进文件戳的 changedCursors（如 Devin maxRowId 未增）。
    const cursors = new Map(
      store.getSessionLogStates(delta.harness).map((cursor) => [cursor.filePath, cursor]),
    );
    for (const cursor of delta.changedCursors ?? []) {
      cursors.set(cursor.filePath, cursor);
    }
    return {
      usage: { ...usageBase, records: store.readNormalizedRecords(delta.harness) },
      transaction: {
        harness: delta.harness,
        resetCursors: false,
        resetDedup: false,
        cursors: Array.from(cursors.values()),
      },
      stats,
    };
  }
  const recordsById = new Map(
    store.readNormalizedRecords(delta.harness).map((record) => [record.id, record]),
  );
  const deletedIds = new Set<string>(delta.deleteRecordIds);
  if (delta.deleteSourceFiles.length > 0) {
    for (const id of store.readRecordIdsBySourceFiles(delta.harness, delta.deleteSourceFiles)) {
      deletedIds.add(id);
    }
  }
  for (const id of deletedIds) recordsById.delete(id);
  // 与 commitDeltas 一致的 source_file 归属守卫：跨文件共享 ID 的 winner 不能
  // 被另一文件的 always 更新覆写（兼容旧 read*UsageIncremental 路径）。
  const sourceById = store.readRecordSourcesByIds(
    delta.harness,
    delta.upserts.map((entry) => entry.record.id),
  );
  for (const id of deletedIds) sourceById.delete(id);
  const entries = new Map<string, DeltaRecordEntry>();
  for (const entry of delta.upserts) {
    const id = entry.record.id;
    const previous = entries.get(id);
    const heldSource = previous !== undefined ? previous.sourceFile : sourceById.get(id);
    const exists = previous !== undefined || recordsById.has(id);
    if (exists) {
      if (entry.overwrite !== "always") continue;
      if (
        heldSource !== null &&
        heldSource !== undefined &&
        entry.sourceFile !== null &&
        heldSource !== entry.sourceFile
      ) {
        continue;
      }
    }
    entries.set(id, entry);
  }
  for (const entry of entries.values()) {
    recordsById.set(entry.record.id, canonicalRecord(entry.record));
  }
  const records = Array.from(recordsById.values());
  sortUsageRecords(records);
  const cursors = new Map(
    store.getSessionLogStates(delta.harness).map((cursor) => [cursor.filePath, cursor]),
  );
  for (const filePath of delta.deletedCursorPaths) cursors.delete(filePath);
  for (const cursor of delta.changedCursors) cursors.set(cursor.filePath, cursor);
  return {
    usage: { ...usageBase, records },
    transaction: {
      harness: delta.harness,
      resetCursors: delta.deletedCursorPaths.length > 0,
      resetDedup: false,
      cursors: delta.deletedCursorPaths.length > 0
        ? Array.from(cursors.values())
        : delta.changedCursors,
    },
    stats,
  };
}
