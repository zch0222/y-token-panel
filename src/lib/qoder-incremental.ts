import "server-only";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  canonicalRecord,
  emptyIncrementalStats,
  FILE_IO_CONCURRENCY,
  fingerprintAt,
  lastCompleteLineEnd,
  mapBounded,
  materializeIncrementalResult,
  unavailableSourceDelta,
  newFilesRequireRebuild,
  readRange,
  sessionLogState,
  validCursorShape,
  type DeltaRecordEntry,
  type IncrementalDeltaResult,
  type IncrementalFileBase,
  type IncrementalStats,
  type IncrementalUsageResult,
} from "@/lib/incremental-core";
import {
  buildQoderStateRecord,
  isQoderStateRecord,
  parseQoderStateContent,
  qoderStateRecordId,
  qoderStateRootCandidates,
  type QoderStateFileMeta,
} from "@/lib/qoder-state";
import { extractQoderCwd, parseSessionLine, qoderDerivedWorkspaceRoot, qoderSource } from "@/lib/qoder";
import { getProjectLabel, type UsageRecord } from "@/lib/usage";
import type { UsageSessionLogState, UsageStore } from "@/lib/usage-store";

interface QoderFile extends IncrementalFileBase {
  name: string;
  /** 首层目录名派生、整棵子树共享的项目标签（与全量 reader 一致）。 */
  project: string;
}

interface QoderStateFile extends QoderStateFileMeta, IncrementalFileBase {}

interface Discovery {
  source: string;
  files: QoderFile[];
  stateFiles: QoderStateFile[];
  scannedFiles: number;
  skippedFiles: number;
}

/**
 * 游标 parser state：已提交的完整行数 + 该文件出现过的 workspace cwd 与
 * sessionId（供 state.json 解密的 AAD 候选跨轮携带）。
 */
interface QoderCursorState {
  lineCount: number;
  sessionId?: string;
  cwds?: string[];
}

class RebuildRequired extends Error {}

function decodeCursorState(json: string | null): QoderCursorState | null {
  if (json === null) return null;
  try {
    const value = JSON.parse(json) as {
      lineCount?: unknown;
      sessionId?: unknown;
      cwds?: unknown;
    };
    if (value === null || typeof value !== "object") return null;
    if (typeof value.lineCount !== "number" || !Number.isSafeInteger(value.lineCount) || value.lineCount < 0) {
      return null;
    }
    if (
      value.sessionId !== undefined &&
      (typeof value.sessionId !== "string" || value.sessionId === "")
    ) {
      return null;
    }
    if (
      value.cwds !== undefined &&
      (!Array.isArray(value.cwds) ||
        value.cwds.some((entry) => typeof entry !== "string" || entry === ""))
    ) {
      return null;
    }
    return {
      lineCount: value.lineCount,
      ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
      ...(value.cwds === undefined ? {} : { cwds: value.cwds }),
    };
  } catch {
    return null;
  }
}

/** 递归遍历与 readQoderUsage 完全一致；项目标签在首层目录确定后向下传递。 */
async function discoverQoderFiles(source: string): Promise<Discovery> {
  const files: QoderFile[] = [];
  const stateFiles: QoderStateFile[] = [];
  let scannedFiles = 0;
  let skippedFiles = 0;

  const scanDirectory = async (directory: string, project: string, depth: number, isRoot = false): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isRoot && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      skippedFiles += 1;
      return;
    }

    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await scanDirectory(entryPath, project || getProjectLabel(entry.name), depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      // 会话目录（<project>/<sessionId>）里的聚合用量库，与 jsonl 同游标机制但整文件重读。
      if (depth === 3 && entry.name === "state.json") {
        scannedFiles += 1;
        try {
          const metadata = await stat(entryPath);
          stateFiles.push({
            filePath: entryPath,
            sessionId: path.basename(directory),
            project: project || "未知项目",
            artifactDir: path.dirname(directory),
            derivedRoot: qoderDerivedWorkspaceRoot(path.basename(path.dirname(directory))),
            size: metadata.size,
            mtimeMs: metadata.mtimeMs,
          });
        } catch {
          skippedFiles += 1;
        }
        continue;
      }
      if (!entry.name.endsWith(".jsonl")) continue;

      scannedFiles += 1;
      try {
        const metadata = await stat(entryPath);
        files.push({
          filePath: entryPath,
          name: entry.name,
          project,
          size: metadata.size,
          mtimeMs: metadata.mtimeMs,
        });
      } catch {
        skippedFiles += 1;
      }
    }
  };

  try {
    await scanDirectory(source, "", 1, true);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { source, files, stateFiles, scannedFiles, skippedFiles };
  }
  files.sort((a, b) => a.filePath.localeCompare(b.filePath));
  stateFiles.sort((a, b) => a.filePath.localeCompare(b.filePath));
  return { source, files, stateFiles, scannedFiles, skippedFiles };
}

function summaryOf(discovery: Discovery, skippedFiles: number) {
  return {
    scannedFiles: discovery.scannedFiles,
    skippedFiles: discovery.skippedFiles + skippedFiles,
    source: discovery.source,
    sourceAvailable: true,
  };
}

/** 追加行里的 cwd / sessionId 并入跨轮候选（先见者优先，去重）。 */
function mergeCwds(
  cursorState: QoderCursorState | null,
  lines: readonly string[],
  fallbackSessionId: string,
): { sessionId?: string; cwds?: string[] } {
  let sessionId = cursorState?.sessionId;
  const cwds = [...(cursorState?.cwds ?? [])];
  for (const line of lines) {
    const extracted = extractQoderCwd(line);
    if (extracted.cwd === undefined) continue;
    sessionId ??= extracted.sessionId ?? fallbackSessionId;
    if (!cwds.includes(extracted.cwd)) cwds.push(extracted.cwd);
  }
  return {
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(cwds.length === 0 ? {} : { cwds }),
  };
}

function parseLines(
  text: string,
  file: QoderFile,
  startLine: number,
): { records: UsageRecord[]; lineCount: number } {
  const lines = text.split(/\r?\n/);
  const records: UsageRecord[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue;
    const record = parseSessionLine(
      lines[index],
      file.project || "未知项目",
      file.name,
      startLine + index,
    );
    if (record) records.push(record);
  }
  return { records, lineCount: lines.length - 1 };
}

async function importWholeFile(
  file: QoderFile,
  stats: IncrementalStats,
): Promise<{
  records: UsageRecord[];
  cursor: UsageSessionLogState;
  cwds: { sessionId?: string; cwds?: string[] };
}> {
  const buffer = await readRange(file.filePath, 0, file.size);
  stats.bodyBytesRead += buffer.length;
  stats.fullFilesRead += 1;
  const cursorOffset = lastCompleteLineEnd(buffer);
  const committed = buffer.subarray(0, cursorOffset).toString("utf8");
  const parsed = parseLines(committed, file, 0);
  const lines = committed.split(/\r?\n/);
  const cwdState = mergeCwds(null, lines, path.basename(file.name, ".jsonl"));
  return {
    records: parsed.records,
    cursor: sessionLogState(
      "qoder",
      file,
      cursorOffset,
      JSON.stringify({ lineCount: parsed.lineCount, ...cwdState } satisfies QoderCursorState),
      fingerprintAt(buffer, cursorOffset),
    ),
    cwds: cwdState,
  };
}

function stateCursor(meta: QoderStateFile, buffer: Buffer): UsageSessionLogState {
  return sessionLogState("qoder", meta, buffer.length, null, fingerprintAt(buffer, buffer.length));
}

function appendSessionCwds(
  cwdsBySession: Map<string, string[]>,
  sessionId: string | undefined,
  cwds: string[] | undefined,
): void {
  if (sessionId === undefined || cwds === undefined || cwds.length === 0) return;
  const existing = cwdsBySession.get(sessionId) ?? [];
  for (const cwd of cwds) {
    if (!existing.includes(cwd)) existing.push(cwd);
  }
  cwdsBySession.set(sessionId, existing);
}

function stateRecordFor(
  meta: QoderStateFile,
  buffer: Buffer,
  cwds: string[] | undefined,
  sessionRecords: UsageRecord[],
): { record: UsageRecord | null; skipped: boolean } {
  const usage = parseQoderStateContent(
    buffer.toString("utf8"),
    meta.sessionId,
    qoderStateRootCandidates(meta, cwds),
  );
  const record = buildQoderStateRecord(meta.sessionId, meta.project, usage, sessionRecords);
  return { record: record === null ? null : canonicalRecord(record), skipped: usage === null };
}

/** 冷导入 / 来源级重建：jsonl 并发读解析；state.json 只读一次 Buffer 复用。 */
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
  const cwdsBySession = new Map<string, string[]>();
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
    appendSessionCwds(cwdsBySession, item.cwds.sessionId, item.cwds.cwds);
  }

  // state.json：每个文件只读取一次 Buffer，解密与 tailFingerprint 复用同一份。
  const stateBuffers = await mapBounded(discovery.stateFiles, FILE_IO_CONCURRENCY, async (meta) => {
    try {
      const buffer = await readRange(meta.filePath, 0, meta.size);
      stats.bodyBytesRead += buffer.length;
      return { meta, buffer };
    } catch {
      return null;
    }
  });
  for (const item of stateBuffers) {
    if (item === null) {
      skippedFiles += 1;
      continue;
    }
    const sessionRecords = records
      .filter(
        (entry) =>
          entry.record.sessionId === item.meta.sessionId && !isQoderStateRecord(entry.record),
      )
      .map((entry) => entry.record);
    const { record, skipped } = stateRecordFor(
      item.meta,
      item.buffer,
      cwdsBySession.get(item.meta.sessionId),
      sessionRecords,
    );
    if (skipped) skippedFiles += 1;
    if (record !== null && !seen.has(record.id)) {
      seen.add(record.id);
      records.push({ record, sourceFile: item.meta.filePath });
    }
    cursors.push(stateCursor(item.meta, item.buffer));
  }

  stats.rebuilds += 1;
  return {
    delta: {
      mode: "replace_source",
      harness: "qoder",
      records,
      sourceSummary: summaryOf(discovery, skippedFiles),
      cursors,
      resetDedup: true,
    },
    stats,
  };
}

/**
 * Qoder 普通 JSONL 字节游标 Delta + state.json 聚合整文件增量：
 * jsonl 未变化文件零读取；新增文件只解析新文件；追加文件校验指纹后只读新增行；
 * state.json 变化时整读并重算该会话补差记录（同 ID 替换或删除）。
 * JSONL 删除/截断/重写与 state.json 删除安全回退单来源 replace_source；
 * 仅删除 state.json（JSONL 未动）按 record_id 精确删除补差记录。
 */
export async function readQoderUsageDelta(store: UsageStore): Promise<IncrementalDeltaResult> {
  const source = qoderSource();
  let discovery: Discovery;
  try {
    discovery = await discoverQoderFiles(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    discovery = { source, files: [], stateFiles: [], scannedFiles: 0, skippedFiles: 0 };
  }
  const stats = emptyIncrementalStats();

  try {
    await stat(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return unavailableSourceDelta(store, "qoder", source);
  }

  const previousStates = store.getSessionLogStates("qoder");
  const currentPaths = new Set([
    ...discovery.files.map((file) => file.filePath),
    ...discovery.stateFiles.map((meta) => meta.filePath),
  ]);
  const statePaths = new Set(discovery.stateFiles.map((meta) => meta.filePath));
  const previousByPath = new Map(previousStates.map((state) => [state.filePath, state]));
  if (previousStates.length === 0 || previousStates.some((state) => !validCursorShape(state))) {
    return fullImportDelta(discovery, stats);
  }

  const deletedPaths = previousStates
    .filter((state) => !currentPaths.has(state.filePath))
    .map((state) => state.filePath);
  // statePaths 是“当前仍存在”的 state.json 集合，不能用来判断已删除文件；
  // 按文件名拆分（仅删 state.json 时走精确删除补差记录，不触发全源重建）。
  const deletedStatePaths = deletedPaths.filter(
    (filePath) => path.basename(filePath) === "state.json",
  );
  const deletedJsonlPaths = deletedPaths.filter(
    (filePath) => path.basename(filePath) !== "state.json",
  );
  // JSONL 是 state.json 聚合依赖的输入：删除/截断/重写安全回退单来源重建
  //（v6 升级后 source_file NULL 时同样回退）。仅删除 state.json 不影响 JSONL
  // 溯源，按 record_id 精确删除补差记录即可，无需重建。
  if (deletedJsonlPaths.length > 0) {
    return fullImportDelta(discovery, stats);
  }

  const deleteSourceFiles = new Set<string>();
  const deletedCursorPaths = new Set<string>(deletedPaths);
  const deleteRecordIds: string[] = [];
  const upserts: DeltaRecordEntry[] = [];
  const changedCursors: UsageSessionLogState[] = [];
  const newFileIds: Array<{ filePath: string; recordIds: string[] }> = [];
  const cwdsBySession = new Map<string, string[]>();
  // 本轮 JSONL 新增/追加或出现新 cwd 的会话：即使 state.json 元数据未变，
  // 也必须重算该会话的补差记录，否则会双算或漏解密。
  const touchedSessions = new Set<string>();
  let skippedFiles = 0;

  // 删除 state.json：按 session 精确删除补差记录（JSONL 未动，无需重建）。
  for (const filePath of deletedStatePaths) {
    const sessionId = path.basename(path.dirname(filePath));
    deleteRecordIds.push(qoderStateRecordId(sessionId));
  }

  // jsonl 游标里的 cwd 候选跨轮携带，供本轮变化的 state.json 解密复用。
  for (const state of previousStates) {
    if (statePaths.has(state.filePath)) continue;
    const cursorState = decodeCursorState(state.parserStateJson);
    if (cursorState?.sessionId === undefined || cursorState.cwds === undefined) continue;
    appendSessionCwds(cwdsBySession, cursorState.sessionId, cursorState.cwds);
  }

  for (const file of discovery.files) {
    const previous = previousByPath.get(file.filePath);
    if (previous === undefined) {
      // 新增会话 JSONL：只解析新文件。
      try {
        const imported = await importWholeFile(file, stats);
        newFileIds.push({
          filePath: file.filePath,
          recordIds: imported.records.map((record) => record.id),
        });
        for (const record of imported.records) {
          touchedSessions.add(record.sessionId);
          upserts.push({
            record: canonicalRecord(record),
            sourceFile: file.filePath,
            overwrite: "if_missing",
          });
        }
        if (imported.cwds.sessionId !== undefined) {
          touchedSessions.add(imported.cwds.sessionId);
        }
        changedCursors.push(imported.cursor);
        appendSessionCwds(cwdsBySession, imported.cwds.sessionId, imported.cwds.cwds);
      } catch {
        skippedFiles += 1;
      }
      continue;
    }
    if (file.size === previous.fileSize && file.mtimeMs === previous.mtimeMs) {
      stats.unchangedFiles += 1;
      continue;
    }

    // 截断/同尺寸重写无法安全续读；Qoder JSONL 被 state.json 聚合依赖，回退重建。
    if (file.size <= previous.fileSize || file.size < previous.cursorOffset) {
      return fullImportDelta(discovery, stats);
    }
    const cursorState = decodeCursorState(previous.parserStateJson);
    if (!cursorState) return fullImportDelta(discovery, stats);

    try {
      let prefix: Buffer = Buffer.alloc(0);
      if (previous.cursorOffset > 0) {
        prefix = await readRange(
          file.filePath,
          Math.max(0, previous.cursorOffset - 64),
          previous.cursorOffset,
        );
        stats.verificationBytesRead += prefix.length;
        if (
          previous.tailFingerprint === null ||
          fingerprintAt(prefix, prefix.length) !== previous.tailFingerprint
        ) {
          return fullImportDelta(discovery, stats);
        }
      }

      const delta = await readRange(file.filePath, previous.cursorOffset, file.size);
      stats.bodyBytesRead += delta.length;
      stats.incrementalFilesRead += 1;
      const advanced = lastCompleteLineEnd(delta);
      const deltaText = delta.subarray(0, advanced).toString("utf8");
      const parsed = parseLines(deltaText, file, cursorState.lineCount);
      for (const record of parsed.records) {
        touchedSessions.add(record.sessionId);
        upserts.push({
          record: canonicalRecord(record),
          sourceFile: file.filePath,
          overwrite: "if_missing",
        });
      }

      const nextOffset = previous.cursorOffset + advanced;
      const basis = Buffer.concat([prefix, delta.subarray(0, advanced)]);
      const cwdState = mergeCwds(
        cursorState,
        deltaText.split(/\r?\n/),
        path.basename(file.name, ".jsonl"),
      );
      if (cwdState.sessionId !== undefined) {
        touchedSessions.add(cwdState.sessionId);
      }
      changedCursors.push(
        sessionLogState(
          "qoder",
          file,
          nextOffset,
          JSON.stringify({ lineCount: cursorState.lineCount + parsed.lineCount, ...cwdState } satisfies QoderCursorState),
          advanced > 0 ? fingerprintAt(basis, basis.length) : previous.tailFingerprint,
        ),
      );
      appendSessionCwds(cwdsBySession, cwdState.sessionId, cwdState.cwds);
    } catch (error) {
      if (error instanceof RebuildRequired) return fullImportDelta(discovery, stats);
      skippedFiles += 1;
    }
  }

  // state.json：变化即整文件重读并重算该会话补差记录。
  for (const meta of discovery.stateFiles) {
    const previous = previousByPath.get(meta.filePath);
    if (
      !touchedSessions.has(meta.sessionId) &&
      previous !== undefined &&
      meta.size === previous.fileSize &&
      meta.mtimeMs === previous.mtimeMs
    ) {
      stats.unchangedFiles += 1;
      continue;
    }
    try {
      const buffer = await readRange(meta.filePath, 0, meta.size);
      stats.bodyBytesRead += buffer.length;
      stats.incrementalFilesRead += 1;
      const existing = store.readNormalizedRecordsBySession("qoder", meta.sessionId);
      const merged = new Map<string, UsageRecord>();
      for (const record of existing) {
        if (isQoderStateRecord(record)) continue;
        merged.set(record.id, record);
      }
      for (const entry of upserts) {
        if (entry.record.sessionId !== meta.sessionId || isQoderStateRecord(entry.record)) {
          continue;
        }
        // if_missing 必须保留先见 winner；只有 always 才覆盖。
        if (entry.overwrite !== "always" && merged.has(entry.record.id)) continue;
        merged.set(entry.record.id, entry.record);
      }
      const { record, skipped } = stateRecordFor(
        meta,
        buffer,
        cwdsBySession.get(meta.sessionId),
        Array.from(merged.values()),
      );
      const recordId = qoderStateRecordId(meta.sessionId);
      if (record === null) {
        // 解不开 / 无需补差：删除已有补差记录（若存在）。
        if (existing.some((item) => item.id === recordId)) deleteRecordIds.push(recordId);
      } else {
        upserts.push({ record, sourceFile: meta.filePath, overwrite: "always" });
      }
      if (skipped) skippedFiles += 1;
      changedCursors.push(stateCursor(meta, buffer));
    } catch {
      skippedFiles += 1;
    }
  }

  if (
    newFilesRequireRebuild(
      store,
      "qoder",
      previousStates.map((state) => state.filePath),
      newFileIds,
    )
  ) {
    return fullImportDelta(discovery, stats);
  }

  if (
    upserts.length === 0 &&
    deleteSourceFiles.size === 0 &&
    deleteRecordIds.length === 0 &&
    changedCursors.length === 0
  ) {
    return {
      delta: {
        mode: "unchanged",
        harness: "qoder",
        sourceSummary: summaryOf(discovery, skippedFiles),
      },
      stats,
    };
  }

  return {
    delta: {
      mode: "incremental",
      harness: "qoder",
      upserts,
      deleteSourceFiles: Array.from(deleteSourceFiles),
      deleteRecordIds,
      sourceSummary: summaryOf(discovery, skippedFiles),
      changedCursors,
      deletedCursorPaths: Array.from(deletedCursorPaths),
    },
    stats,
  };
}

/** 兼容旧导出：轻量物化为完整记录集 + 等价游标事务。 */
export async function readQoderUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(store, await readQoderUsageDelta(store));
}
