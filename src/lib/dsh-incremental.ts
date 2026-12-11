import "server-only";
import { createHash } from "node:crypto";
import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { dshSource } from "@/lib/dsh";
import {
  decodeDshParserState,
  dshProjectLabel,
  emptyDshParserState,
  parseDshSessionLogIncremental,
  scanZstdFrames,
  type DshParserState,
} from "@/lib/dsh-session";
import {
  canonicalRecord,
  emptyIncrementalStats,
  FILE_IO_CONCURRENCY,
  mapBounded,
  materializeIncrementalResult,
  unavailableSourceDelta,
  newFilesRequireRebuild,
  type DeltaRecordEntry,
  type IncrementalDeltaResult,
  type IncrementalStats,
  type IncrementalUsageResult,
} from "@/lib/incremental-core";
import type { UsageRecord } from "@/lib/usage";
import type { UsageSessionLogState, UsageStore } from "@/lib/usage-store";

const TAIL_FINGERPRINT_BYTES = 64;
const zstdDecompressSync: ((buffer: Buffer) => Buffer) | undefined =
  typeof zlib.zstdDecompressSync === "function"
    ? (buffer) => zlib.zstdDecompressSync(buffer)
    : undefined;

interface DshFile {
  filePath: string;
  name: string;
  project: string;
  sessionId: string;
  size: number;
  mtimeMs: number;
}

interface Discovery {
  source: string;
  files: DshFile[];
  skippedFiles: number;
}

export type DshIncrementalStats = IncrementalStats;

export interface DshIncrementalResult {
  usage: IncrementalUsageResult["usage"];
  transaction: IncrementalUsageResult["transaction"];
  stats: IncrementalStats;
}

class RebuildRequired extends Error {}

function isSessionLogName(name: string): boolean {
  return (
    name.startsWith("session.") &&
    (name.endsWith(".jsonl") || name.endsWith(".jsonl.zstd"))
  );
}

async function discoverDshFiles(source: string): Promise<Discovery> {
  const files: DshFile[] = [];
  let skippedFiles = 0;
  let projects;
  try {
    projects = await readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { source, files, skippedFiles };
    }
    throw error;
  }

  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const projectDirectory = path.join(source, project.name);
    let sessions;
    try {
      sessions = await readdir(projectDirectory, { withFileTypes: true });
    } catch {
      skippedFiles += 1;
      continue;
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue;
      const sessionDirectory = path.join(projectDirectory, session.name);
      let entries;
      try {
        entries = await readdir(sessionDirectory, { withFileTypes: true });
      } catch {
        skippedFiles += 1;
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !isSessionLogName(entry.name)) continue;
        const filePath = path.join(sessionDirectory, entry.name);
        try {
          const metadata = await stat(filePath);
          files.push({
            filePath,
            name: entry.name,
            project: dshProjectLabel(project.name),
            sessionId: session.name,
            size: metadata.size,
            mtimeMs: metadata.mtimeMs,
          });
        } catch {
          skippedFiles += 1;
        }
      }
    }
  }
  files.sort((a, b) => a.filePath.localeCompare(b.filePath));
  return { source, files, skippedFiles };
}

function fingerprintAt(buffer: Buffer, end: number): string {
  const start = Math.max(0, end - TAIL_FINGERPRINT_BYTES);
  return createHash("sha256").update(buffer.subarray(start, end)).digest("hex");
}

async function readRange(filePath: string, start: number, end: number): Promise<Buffer> {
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

function cursorState(
  file: DshFile,
  cursorOffset: number,
  parserState: DshParserState,
  tailFingerprint: string | null,
): UsageSessionLogState {
  return {
    harness: "dsh",
    filePath: file.filePath,
    fileSize: file.size,
    mtimeMs: file.mtimeMs,
    cursorOffset,
    parserStateJson: JSON.stringify(parserState),
    tailFingerprint,
    lastError: null,
    updatedAt: 0,
  };
}

function validPrevious(state: UsageSessionLogState): boolean {
  return (
    Number.isSafeInteger(state.fileSize) &&
    Number.isSafeInteger(state.cursorOffset) &&
    state.fileSize >= 0 &&
    state.cursorOffset >= 0 &&
    state.cursorOffset <= state.fileSize &&
    Number.isFinite(state.mtimeMs) &&
    state.parserStateJson !== null &&
    decodeDshParserState(state.parserStateJson) !== null
  );
}

function summaryOf(discovery: Discovery, skippedFiles: number) {
  return {
    scannedFiles: discovery.files.length,
    skippedFiles: discovery.skippedFiles + skippedFiles,
    source: discovery.source,
    sourceAvailable: true,
  };
}

async function importWholeFile(
  file: DshFile,
  stats: IncrementalStats,
): Promise<{ records: UsageRecord[]; cursor: UsageSessionLogState }> {
  // 只读 stat 尺寸内的旧前缀：stat 后追加的帧/行下一轮续读，保证
  // cursorOffset 不超过已记录的 fileSize。
  const buffer = await readRange(file.filePath, 0, file.size);
  stats.bodyBytesRead += buffer.length;
  stats.fullFilesRead += 1;
  let bytes: Buffer;
  let cursorOffset: number;
  if (file.name.endsWith(".jsonl.zstd") && zstdDecompressSync) {
    const { frames } = scanZstdFrames(buffer);
    const chunks: Buffer[] = [];
    // 与旧实现一致：任一完整帧解压失败则整文件跳过，不导入该文件的前半部分。
    for (const frame of frames) chunks.push(zstdDecompressSync(buffer.subarray(frame.start, frame.end)));
    stats.framesDecoded = (stats.framesDecoded ?? 0) + frames.length;
    cursorOffset = frames.at(-1)?.end ?? 0;
    bytes = Buffer.concat(chunks);
  } else {
    const lastNewline = buffer.lastIndexOf(0x0a);
    cursorOffset = lastNewline + 1;
    bytes = buffer.subarray(0, cursorOffset);
  }
  const parsed = parseDshSessionLogIncremental(
    bytes,
    file.project,
    file.sessionId,
    emptyDshParserState(),
  );
  return {
    records: parsed.records,
    cursor: cursorState(
      file,
      cursorOffset,
      parsed.state,
      fingerprintAt(buffer, cursorOffset),
    ),
  };
}

/** 冷导入 / 来源级重建：并发读解析，按文件序串行 first-wins 去重。 */
async function fullImportDelta(
  discovery: Discovery,
  stats: IncrementalStats,
): Promise<IncrementalDeltaResult> {
  const loaded = await mapBounded(discovery.files, FILE_IO_CONCURRENCY, async (file) => {
    try {
      return { file, ...(await importWholeFile(file, stats)) };
    } catch {
      return null;
    }
  });
  const records: Array<{ record: UsageRecord; sourceFile: string | null }> = [];
  const cursors: UsageSessionLogState[] = [];
  const seen = new Set<string>();
  let skippedFiles = 0;
  for (const item of loaded) {
    if (item === null) {
      skippedFiles += 1;
      continue;
    }
    for (const record of item.records) {
      if (seen.has(record.id)) continue;
      seen.add(record.id);
      records.push({ record: canonicalRecord(record), sourceFile: item.file.filePath });
    }
    cursors.push(item.cursor);
  }
  stats.rebuilds += 1;
  return {
    delta: {
      mode: "replace_source",
      harness: "dsh",
      records,
      sourceSummary: summaryOf(discovery, skippedFiles),
      cursors,
      resetDedup: true,
    },
    stats,
  };
}

/**
 * DSH 帧级/行级 Delta 读取：未变化文件零读取；新增文件只解析新文件；追加
 * 文件校验游标前 64B 指纹后只读增量区间；安全来源的单文件删改局部生效。
 * 所有写库动作由 UsageStore.commitDeltas 在最终事务中一次提交。
 */
export async function readDshUsageDelta(store: UsageStore): Promise<IncrementalDeltaResult> {
  const source = dshSource();
  let discovery: Discovery;
  try {
    discovery = await discoverDshFiles(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    discovery = { source, files: [], skippedFiles: 0 };
  }
  const stats = emptyIncrementalStats();

  // 保持旧 reader 的 sourceAvailable=false 语义；同时清理游标，避免来源恢复后
  // 仅凭旧游标把此前清空的记录误当作仍存在于归一化表中。
  try {
    await stat(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return unavailableSourceDelta(store, "dsh", source);
  }

  const previousStates = store.getSessionLogStates("dsh");
  const currentPaths = new Set(discovery.files.map((file) => file.filePath));
  const previousByPath = new Map(previousStates.map((state) => [state.filePath, state]));
  if (previousStates.length === 0 || previousStates.some((state) => !validPrevious(state))) {
    return fullImportDelta(discovery, stats);
  }

  const deletedPaths = previousStates
    .filter((state) => !currentPaths.has(state.filePath))
    .map((state) => state.filePath);
  if (deletedPaths.length > 0 && store.hasNullSourceFile("dsh")) {
    return fullImportDelta(discovery, stats);
  }

  // 同会话目录仍存在其他版本文件时，局部删除/重写会丢失其他文件里共享的
  // 消息 ID 记录（winner 可能归属被删文件），安全回退单来源重建。
  const filesBySessionDir = new Map<string, number>();
  for (const file of discovery.files) {
    const directory = path.dirname(file.filePath);
    filesBySessionDir.set(directory, (filesBySessionDir.get(directory) ?? 0) + 1);
  }
  if (deletedPaths.some((filePath) => filesBySessionDir.has(path.dirname(filePath)))) {
    return fullImportDelta(discovery, stats);
  }

  const deleteSourceFiles = new Set<string>(deletedPaths);
  const deletedCursorPaths = new Set<string>(deletedPaths);
  const upserts: DeltaRecordEntry[] = [];
  const changedCursors: UsageSessionLogState[] = [];
  const newFileIds: Array<{ filePath: string; recordIds: string[] }> = [];
  let skippedFiles = 0;

  for (const file of discovery.files) {
    const previous = previousByPath.get(file.filePath);
    if (previous === undefined) {
      // 新增会话文件：只解析新文件，不触发全源重建。
      try {
        const imported = await importWholeFile(file, stats);
        newFileIds.push({
          filePath: file.filePath,
          recordIds: imported.records.map((record) => record.id),
        });
        for (const record of imported.records) {
          upserts.push({
            record: canonicalRecord(record),
            sourceFile: file.filePath,
            overwrite: "if_missing",
          });
        }
        changedCursors.push(imported.cursor);
      } catch {
        skippedFiles += 1;
      }
      continue;
    }
    if (file.size === previous.fileSize && file.mtimeMs === previous.mtimeMs) {
      stats.unchangedFiles += 1;
      continue;
    }

    let rewrite = file.size <= previous.fileSize || file.size < previous.cursorOffset;
    let parserState: DshParserState | null = null;
    let prefix: Buffer = Buffer.alloc(0);
    if (!rewrite) {
      parserState = decodeDshParserState(previous.parserStateJson);
      if (parserState === null) rewrite = true;
    }
    if (!rewrite) {
      try {
        if (previous.cursorOffset > 0) {
          prefix = await readRange(
            file.filePath,
            Math.max(0, previous.cursorOffset - TAIL_FINGERPRINT_BYTES),
            previous.cursorOffset,
          );
          stats.verificationBytesRead += prefix.length;
          if (
            previous.tailFingerprint === null ||
            fingerprintAt(prefix, prefix.length) !== previous.tailFingerprint
          ) {
            rewrite = true;
          }
        }
      } catch {
        rewrite = true;
      }
    }
    if (
      rewrite &&
      (store.hasNullSourceFile("dsh") ||
        (filesBySessionDir.get(path.dirname(file.filePath)) ?? 0) > 1)
    ) {
      return fullImportDelta(discovery, stats);
    }
    if (rewrite) {
      try {
        const imported = await importWholeFile(file, stats);
        // 读取/解析成功后才允许删除旧记录；重写文件以 if_missing 重插，
        // 避免覆写归属其他文件的 winner。
        deleteSourceFiles.add(file.filePath);
        for (const record of imported.records) {
          upserts.push({
            record: canonicalRecord(record),
            sourceFile: file.filePath,
            overwrite: "if_missing",
          });
        }
        changedCursors.push(imported.cursor);
      } catch {
        skippedFiles += 1;
      }
      continue;
    }

    try {
      const delta = await readRange(file.filePath, previous.cursorOffset, file.size);
      stats.bodyBytesRead += delta.length;
      stats.incrementalFilesRead += 1;
      let bytes: Buffer;
      let advanced: number;
      if (file.name.endsWith(".jsonl.zstd") && zstdDecompressSync) {
        const { frames, invalidAt } = scanZstdFrames(delta);
        if (invalidAt !== null) throw new RebuildRequired();
        const chunks: Buffer[] = [];
        for (const frame of frames) chunks.push(zstdDecompressSync(delta.subarray(frame.start, frame.end)));
        stats.framesDecoded = (stats.framesDecoded ?? 0) + frames.length;
        advanced = frames.at(-1)?.end ?? 0;
        bytes = Buffer.concat(chunks);
      } else {
        advanced = delta.lastIndexOf(0x0a) + 1;
        bytes = delta.subarray(0, advanced);
      }
      const parsed = parseDshSessionLogIncremental(
        bytes,
        file.project,
        file.sessionId,
        parserState!,
      );
      for (const record of parsed.records) {
        upserts.push({
          record: canonicalRecord(record),
          sourceFile: file.filePath,
          overwrite: "if_missing",
        });
      }
      const nextOffset = previous.cursorOffset + advanced;
      const basis = Buffer.concat([prefix, delta]);
      changedCursors.push(
        cursorState(
          file,
          nextOffset,
          parsed.state,
          advanced > 0
            ? fingerprintAt(basis, prefix.length + advanced)
            : previous.tailFingerprint,
        ),
      );
    } catch (error) {
      if (error instanceof RebuildRequired) return fullImportDelta(discovery, stats);
      // 解压或读取失败不推进游标，也不删除该文件上一轮已经提交的记录。
      skippedFiles += 1;
    }
  }

  if (
    newFilesRequireRebuild(
      store,
      "dsh",
      previousStates.map((state) => state.filePath),
      newFileIds,
    )
  ) {
    return fullImportDelta(discovery, stats);
  }

  if (upserts.length === 0 && deleteSourceFiles.size === 0 && changedCursors.length === 0) {
    return {
      delta: {
        mode: "unchanged",
        harness: "dsh",
        sourceSummary: summaryOf(discovery, skippedFiles),
      },
      stats,
    };
  }

  return {
    delta: {
      mode: "incremental",
      harness: "dsh",
      upserts,
      deleteSourceFiles: Array.from(deleteSourceFiles),
      deleteRecordIds: [],
      sourceSummary: summaryOf(discovery, skippedFiles),
      changedCursors,
      deletedCursorPaths: Array.from(deletedCursorPaths),
    },
    stats,
  };
}

/** 兼容旧导出：轻量物化为完整记录集 + 等价游标事务。 */
export async function readDshUsageIncremental(store: UsageStore): Promise<DshIncrementalResult> {
  return materializeIncrementalResult(store, await readDshUsageDelta(store));
}
