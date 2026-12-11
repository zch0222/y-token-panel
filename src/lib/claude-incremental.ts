import "server-only";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { claudeSource } from "@/lib/claude";
import {
  parseClaudeTranscriptIncremental,
  type ClaudeParseContext,
} from "@/lib/claude-session";
import {
  CLAUDE_LOOKBACK_BYTES,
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
  sameUsageRecord,
  sessionLogState,
  validCursorShape,
  type DeltaRecordEntry,
  type IncrementalDeltaResult,
  type IncrementalFileBase,
  type IncrementalStats,
  type IncrementalUsageResult,
} from "@/lib/incremental-core";
import type { UsageRecord } from "@/lib/usage";
import type { UsageSessionLogState, UsageStore } from "@/lib/usage-store";

interface ClaudeFile extends IncrementalFileBase {
  name: string;
  directory: string;
}

interface Discovery {
  source: string;
  files: ClaudeFile[];
  scannedFiles: number;
  skippedFiles: number;
}

/** 游标 parser state：文件级黏性的会话项目根（可 null 表示整文件推不出）。 */
interface ClaudeCursorState {
  sessionProject: string | null;
}

class RebuildRequired extends Error {}

function parseContextOf(file: ClaudeFile): ClaudeParseContext {
  return {
    directory: file.directory,
    sessionId: path.basename(file.filePath, ".jsonl"),
    file: file.name,
  };
}

function decodeCursorState(json: string | null): ClaudeCursorState | null {
  if (json === null) return null;
  try {
    const value = JSON.parse(json) as { sessionProject?: unknown };
    if (value === null || typeof value !== "object") return null;
    const { sessionProject } = value;
    if (sessionProject !== null && typeof sessionProject !== "string") return null;
    return { sessionProject: sessionProject ?? null };
  } catch {
    return null;
  }
}

/** 目录遍历与 readClaudeUsage 完全一致（主会话 / subagents / workflows 三层）。 */
async function discoverClaudeFiles(source: string): Promise<Discovery> {
  const files: ClaudeFile[] = [];
  let scannedFiles = 0;
  let skippedFiles = 0;

  const importEntry = async (filePath: string, directory: string) => {
    scannedFiles += 1;
    try {
      const metadata = await stat(filePath);
      files.push({ filePath, name: path.basename(filePath), directory, size: metadata.size, mtimeMs: metadata.mtimeMs });
    } catch {
      skippedFiles += 1;
    }
  };

  let projects;
  try {
    projects = await readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { source, files, scannedFiles, skippedFiles };
    }
    throw error;
  }

  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const projectDir = path.join(source, project.name);
    let entries;
    try {
      entries = await readdir(projectDir, { withFileTypes: true });
    } catch {
      skippedFiles += 1;
      continue;
    }

    for (const entry of entries) {
      const entryPath = path.join(projectDir, entry.name);
      if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        await importEntry(entryPath, project.name);
        continue;
      }
      if (!entry.isDirectory()) continue;

      const subagentsDir = path.join(entryPath, "subagents");
      let subagents;
      try {
        subagents = await readdir(subagentsDir, { withFileTypes: true });
      } catch {
        // 会话目录下没有 subagents 属正常（tool-results / memory 等）。
        continue;
      }

      for (const agent of subagents) {
        const agentPath = path.join(subagentsDir, agent.name);
        if (agent.isFile() && agent.name.endsWith(".jsonl")) {
          await importEntry(agentPath, project.name);
          continue;
        }
        if (!agent.isDirectory() || agent.name !== "workflows") continue;

        let workflows;
        try {
          workflows = await readdir(agentPath, { withFileTypes: true });
        } catch {
          skippedFiles += 1;
          continue;
        }
        for (const workflow of workflows) {
          if (!workflow.isDirectory()) continue;
          const workflowDir = path.join(agentPath, workflow.name);
          let workflowFiles;
          try {
            workflowFiles = await readdir(workflowDir, { withFileTypes: true });
          } catch {
            skippedFiles += 1;
            continue;
          }
          for (const file of workflowFiles) {
            if (file.isFile() && file.name.endsWith(".jsonl")) {
              await importEntry(path.join(workflowDir, file.name), project.name);
            }
          }
        }
      }
    }
  }
  files.sort((a, b) => a.filePath.localeCompare(b.filePath));
  return { source, files, scannedFiles, skippedFiles };
}

function summaryOf(discovery: Discovery, skippedFiles: number) {
  return {
    scannedFiles: discovery.scannedFiles,
    skippedFiles: discovery.skippedFiles + skippedFiles,
    source: discovery.source,
    sourceAvailable: true,
  };
}

async function importWholeFile(
  file: ClaudeFile,
  stats: IncrementalStats,
): Promise<{ records: UsageRecord[]; cursor: UsageSessionLogState }> {
  // discovery 的 size/mtime 是本轮游标元数据基准。只读该尺寸内的旧前缀，
  // 避免 stat 后 writer 追加内容使 cursorOffset 超过已记录的 fileSize；
  // 新追加部分会在下一轮按变化后的元数据续读。
  const buffer = await readRange(file.filePath, 0, file.size);
  stats.bodyBytesRead += buffer.length;
  stats.fullFilesRead += 1;
  // 只提交到最后一个完整 LF 行；尾部半行（writer 未写完）留到下一轮补齐。
  const cursorOffset = lastCompleteLineEnd(buffer);
  const parsed = parseClaudeTranscriptIncremental(
    buffer.subarray(0, cursorOffset).toString("utf8"),
    parseContextOf(file),
  );
  return {
    records: parsed.records,
    cursor: sessionLogState(
      "claude",
      file,
      cursorOffset,
      JSON.stringify({ sessionProject: parsed.sessionProject } satisfies ClaudeCursorState),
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
      harness: "claude",
      records,
      sourceSummary: summaryOf(discovery, skippedFiles),
      cursors,
      resetDedup: true,
    },
    stats,
  };
}

/**
 * 等输出快照的候选补齐判定：输出更大的一定是更新的块快照；等输出时只允许
 * 补充尚无耗时的记录，已有耗时的记录视为完整 winner，避免回看窗口截断把
 * 全量视角下的最终块劣化成窗口内候选。
 */
function claudeCandidateImproves(existing: UsageRecord, candidate: UsageRecord): boolean {
  if (candidate.outputTokens !== existing.outputTokens) {
    return candidate.outputTokens > existing.outputTokens;
  }
  if (existing.estimatedDurationMs !== undefined) return false;
  return !sameUsageRecord(existing, candidate);
}

/**
 * Claude 转录字节级 Delta 读取：未变化文件零正文读取；新增文件只解析新文件；
 * 追加文件先校验游标前 64B 指纹，再读取游标前至多 256KB 回看窗口重建对话链，
 * 仅按本轮候选 ID 查询已有记录执行补齐判定。安全来源的单文件删改局部生效。
 */
export async function readClaudeUsageDelta(store: UsageStore): Promise<IncrementalDeltaResult> {
  const source = claudeSource();
  let discovery: Discovery;
  try {
    discovery = await discoverClaudeFiles(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    discovery = { source, files: [], scannedFiles: 0, skippedFiles: 0 };
  }
  const stats = emptyIncrementalStats();

  // 保持旧 reader 的 sourceAvailable=false 语义；来源恢复后靠重建恢复记录。
  try {
    await stat(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return unavailableSourceDelta(store, "claude", source);
  }

  const previousStates = store.getSessionLogStates("claude");
  const currentPaths = new Set(discovery.files.map((file) => file.filePath));
  const previousByPath = new Map(previousStates.map((state) => [state.filePath, state]));
  if (previousStates.length === 0 || previousStates.some((state) => !validCursorShape(state))) {
    return fullImportDelta(discovery, stats);
  }

  const deletedPaths = previousStates
    .filter((state) => !currentPaths.has(state.filePath))
    .map((state) => state.filePath);
  if (deletedPaths.length > 0 && store.hasNullSourceFile("claude")) {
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

    const rewrite = file.size <= previous.fileSize || file.size < previous.cursorOffset;
    if (rewrite && store.hasNullSourceFile("claude")) {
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
      const cursorState = decodeCursorState(previous.parserStateJson);
      if (!cursorState) throw new RebuildRequired();

      const lookbackStart = Math.max(0, previous.cursorOffset - CLAUDE_LOOKBACK_BYTES);
      let lookback: Buffer = Buffer.alloc(0);
      if (previous.cursorOffset > 0) {
        lookback = await readRange(file.filePath, lookbackStart, previous.cursorOffset);
        stats.verificationBytesRead += lookback.length;
        stats.lookbackBytesRead = (stats.lookbackBytesRead ?? 0) + lookback.length;
        if (
          previous.tailFingerprint === null ||
          fingerprintAt(lookback, lookback.length) !== previous.tailFingerprint
        ) {
          throw new RebuildRequired();
        }
      }

      const delta = await readRange(file.filePath, previous.cursorOffset, file.size);
      stats.bodyBytesRead += delta.length;
      stats.incrementalFilesRead += 1;
      const advanced = lastCompleteLineEnd(delta);
      const nextOffset = previous.cursorOffset + advanced;

      // 回看窗口从第一个完整 LF 行对齐：窗口起点不是文件头时首行必是被截断
      // 的半行，跳过它；否则整段都是完整行，直接使用。
      const windowStart = lookbackStart === 0 ? 0 : lookback.indexOf(0x0a) + 1;
      const window =
        lookback.subarray(windowStart).toString("utf8") +
        delta.subarray(0, advanced).toString("utf8");
      const parsed = parseClaudeTranscriptIncremental(window, parseContextOf(file), {
        sessionProject: cursorState.sessionProject ?? undefined,
      });

      // 只按本轮候选 ID 查询已有记录，避免加载全部 Claude 历史。
      const candidates = parsed.records.map((record) => canonicalRecord(record));
      const existingById = store.readNormalizedRecordsByIds(
        "claude",
        candidates.map((candidate) => candidate.id),
      );
      for (const candidate of candidates) {
        const existing = existingById.get(candidate.id);
        if (existing !== undefined && !claudeCandidateImproves(existing, candidate)) continue;
        upserts.push({ record: candidate, sourceFile: file.filePath, overwrite: "always" });
      }

      const basis = Buffer.concat([lookback, delta.subarray(0, advanced)]);
      changedCursors.push(
        sessionLogState(
          "claude",
          file,
          nextOffset,
          JSON.stringify({ sessionProject: parsed.sessionProject } satisfies ClaudeCursorState),
          advanced > 0 ? fingerprintAt(basis, basis.length) : previous.tailFingerprint,
        ),
      );
    } catch (error) {
      if (error instanceof RebuildRequired) return fullImportDelta(discovery, stats);
      // 读取失败保留已提交进度：不推进该文件游标，也不删除其已有记录。
      skippedFiles += 1;
    }
  }

  if (
    newFilesRequireRebuild(
      store,
      "claude",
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
        harness: "claude",
        sourceSummary: summaryOf(discovery, skippedFiles),
      },
      stats,
    };
  }

  return {
    delta: {
      mode: "incremental",
      harness: "claude",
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
export async function readClaudeUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(store, await readClaudeUsageDelta(store));
}
