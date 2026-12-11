import "server-only";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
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
  type HarnessSourceSummary,
  type IncrementalDeltaResult,
  type IncrementalFileBase,
  type IncrementalStats,
  type IncrementalUsageResult,
} from "@/lib/incremental-core";
import { codeBuddySource } from "@/lib/codebuddy";
import { parseSessionFile } from "@/lib/codebuddy-session";
import { readdir } from "node:fs/promises";
import {
  applyPiDesktopProjectLabels,
  isPiDesktopTranscriptFile,
  readPiDesktopProjectLabels,
  resolvePiDesktopDataDir,
  resolvePiDesktopSessionsDir,
} from "@/lib/pi-desktop";
import { parsePiDesktopSession } from "@/lib/pi-desktop-session";
import { kcodeRoot } from "@/lib/kcode";
import {
  KCODE_PARSER_MARKER,
  KCODE_PARSER_VERSION,
  parseKcodeConfigFile,
  parseKcodeProjectsFile,
  parseKcodeWireFile,
  resolveKcodeProjectName,
  type KcodeConfiguredModel,
  type KcodeWireContext,
} from "@/lib/kcode-session";
import { workBuddySource } from "@/lib/workbuddy";
import { parseWorkBuddySession } from "@/lib/workbuddy-session";
import { getProjectLabel, type HarnessId, type UsageRecord } from "@/lib/usage";
import type {
  UsageSessionLogState,
  UsageStore,
} from "@/lib/usage-store";

class RebuildRequired extends Error {}

/**
 * 不直接产记录、但影响记录口径的伴随文件（KCode projects.json 的项目注册
 * 表）。出现、消失或内容变化都触发来源级重建——注册表变化会改写所有记录
 * 的 project 归组，靠逐文件替换无法补齐未变化文件的旧标签。
 */
export interface WholeFileAuxiliary {
  filePath: string;
  size: number | null;
  mtimeMs: number | null;
  fingerprint: string | null;
}

export interface WholeFileDiscovery<F extends IncrementalFileBase> {
  source: string;
  files: F[];
  scannedFiles: number;
  skippedFiles: number;
  auxiliaries: WholeFileAuxiliary[];
}

export interface WholeFileHarnessConfig<F extends IncrementalFileBase> {
  harness: HarnessId;
  discover(): Promise<WholeFileDiscovery<F>>;
  parseFile(file: F, content: string): UsageRecord[];
  /** 存在跨文件 fork/依赖副本（StepCode）：单文件删改安全回退单源重建。 */
  crossFile?: boolean;
  /** 项目名来自文件外元数据（Antigravity）：未变化文件也可能需要重贴标签。 */
  sessionProjectOf?(file: F): { sessionId: string; project: string } | undefined;
}

function auxiliaryCursor(
  harness: HarnessId,
  aux: WholeFileAuxiliary,
): UsageSessionLogState {
  return {
    harness,
    filePath: aux.filePath,
    fileSize: aux.size ?? 0,
    mtimeMs: aux.mtimeMs ?? 0,
    cursorOffset: aux.size ?? 0,
    parserStateJson: null,
    tailFingerprint: aux.fingerprint,
    lastError: null,
    updatedAt: 0,
  };
}

function sourceSummaryOf<F extends IncrementalFileBase>(
  discovery: WholeFileDiscovery<F>,
  skippedFiles: number,
): HarnessSourceSummary {
  return {
    scannedFiles: discovery.scannedFiles,
    skippedFiles: discovery.skippedFiles + skippedFiles,
    source: discovery.source,
    sourceAvailable: true,
  };
}

/** 伴随文件与上一轮一致才放行；出现 / 消失 / 变化都来源级重建。 */
function verifyAuxiliaries(
  previousByPath: Map<string, UsageSessionLogState>,
  auxiliaries: WholeFileAuxiliary[],
): void {
  for (const aux of auxiliaries) {
    const previous = previousByPath.get(aux.filePath);
    if (aux.size === null) {
      if (previous) throw new RebuildRequired();
      continue;
    }
    if (
      !previous ||
      previous.fileSize !== aux.size ||
      previous.mtimeMs !== aux.mtimeMs ||
      previous.tailFingerprint !== aux.fingerprint
    ) {
      throw new RebuildRequired();
    }
  }
}

/** 读取并解析单个文件；读取或解析失败返回 null（由调用方按 skipped 处理）。 */
async function loadWholeFile<F extends IncrementalFileBase>(
  config: WholeFileHarnessConfig<F>,
  file: F,
  stats: IncrementalStats,
): Promise<{ records: UsageRecord[]; cursor: UsageSessionLogState }> {
  // 只读 stat 尺寸内的旧前缀（与字节游标来源同口径）：stat 后 writer 追加的
  // 字节下一轮按变化后的元数据补入，否则 cursorOffset 会超过已记录的 fileSize。
  const buffer = await readRange(file.filePath, 0, file.size);
  stats.bodyBytesRead += buffer.length;
  stats.fullFilesRead += 1;
  const parsed = config.parseFile(file, buffer.toString("utf8"));
  // 游标语义与字节游标来源一致：只认到最后一个完整 LF 行；变化文件下一轮
  // 整文件重读，尾部半行会被 parser 正常解析（与全量 reader 口径一致）。
  const cursorOffset = lastCompleteLineEnd(buffer);
  return {
    records: parsed,
    cursor: sessionLogState(
      config.harness,
      file,
      cursorOffset,
      null,
      fingerprintAt(buffer, cursorOffset),
    ),
  };
}

/** 冷导入 / 来源级重建：仅替换该 1 个来源，每条记录携带 sourceFile。 */
async function fullImportDelta<F extends IncrementalFileBase>(
  config: WholeFileHarnessConfig<F>,
  discovery: WholeFileDiscovery<F>,
  stats: IncrementalStats,
): Promise<IncrementalDeltaResult> {
  const loaded = await mapBounded(discovery.files, FILE_IO_CONCURRENCY, async (file) => {
    try {
      return { file, ...(await loadWholeFile(config, file, stats)) };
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
  for (const aux of discovery.auxiliaries) {
    if (aux.size === null) continue;
    cursors.push(auxiliaryCursor(config.harness, aux));
  }
  stats.rebuilds += 1;
  return {
    delta: {
      mode: "replace_source",
      harness: config.harness,
      records,
      sourceSummary: sourceSummaryOf(discovery, skippedFiles),
      cursors,
      resetDedup: true,
    },
    stats,
  };
}

/**
 * 整读型 Delta 引擎：未变化文件零读取；新增文件只解析新文件（不再全源重建）；
 * 变化文件整文件重读（parser 依赖游标前的父链 / last-wins / 状态机上下文）；
 * 安全来源的单文件删除/重写按 source_file 局部删除 + 重读，跨文件依赖来源
 * （StepCode）安全回退单来源 replace_source。伴随文件变化仍触发单来源重建。
 */
export async function readWholeFileUsageDelta<F extends IncrementalFileBase>(
  store: UsageStore,
  config: WholeFileHarnessConfig<F>,
): Promise<IncrementalDeltaResult> {
  const discovery = await config.discover();
  const stats = emptyIncrementalStats();

  try {
    await stat(discovery.source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return unavailableSourceDelta(store, config.harness, discovery.source);
  }

  const previousStates = store.getSessionLogStates(config.harness);
  const auxPaths = new Set(discovery.auxiliaries.map((aux) => aux.filePath));
  const previousByPath = new Map(previousStates.map((state) => [state.filePath, state]));
  const currentPaths = new Set(discovery.files.map((file) => file.filePath));
  const previousFileStates = previousStates.filter((state) => !auxPaths.has(state.filePath));

  if (previousStates.length > 0) {
    try {
      verifyAuxiliaries(previousByPath, discovery.auxiliaries);
    } catch (error) {
      if (!(error instanceof RebuildRequired)) throw error;
      return fullImportDelta(config, discovery, stats);
    }
  }

  if (previousStates.length === 0) return fullImportDelta(config, discovery, stats);
  if (previousFileStates.some((state) => !validCursorShape(state))) {
    return fullImportDelta(config, discovery, stats);
  }

  const deletedPaths = previousFileStates
    .filter((state) => !currentPaths.has(state.filePath))
    .map((state) => state.filePath);
  // 跨文件依赖来源或 v6 升级后首次删改（source_file 仍为 NULL）：
  // 安全回退单来源重建，顺便补齐溯源列。
  if (
    deletedPaths.length > 0 &&
    (config.crossFile === true || store.hasNullSourceFile(config.harness))
  ) {
    return fullImportDelta(config, discovery, stats);
  }

  const deleteSourceFiles = new Set<string>(deletedPaths);
  const deletedCursorPaths = new Set<string>(deletedPaths);
  const upserts: DeltaRecordEntry[] = [];
  const changedCursors: UsageSessionLogState[] = [];
  const newFileIds: Array<{ filePath: string; recordIds: string[] }> = [];
  let skippedFiles = 0;

  const parseAndCollect = (file: F, buffer: Buffer, overwrite: "if_missing" | "always"): string[] => {
    const ids: string[] = [];
    for (const record of config.parseFile(file, buffer.toString("utf8"))) {
      const canonical = canonicalRecord(record);
      ids.push(canonical.id);
      upserts.push({ record: canonical, sourceFile: file.filePath, overwrite });
    }
    return ids;
  };

  for (const file of discovery.files) {
    const previous = previousByPath.get(file.filePath);
    if (previous === undefined) {
      // 新增会话文件（日常 99% 的文件集变更）：只解析该文件，不触发全源重建。
      try {
        const buffer = await readRange(file.filePath, 0, file.size);
        stats.bodyBytesRead += buffer.length;
        stats.fullFilesRead += 1;
        newFileIds.push({
          filePath: file.filePath,
          recordIds: parseAndCollect(file, buffer, "if_missing"),
        });
        const cursorOffset = lastCompleteLineEnd(buffer);
        changedCursors.push(
          sessionLogState(
            config.harness,
            file,
            cursorOffset,
            null,
            fingerprintAt(buffer, cursorOffset),
          ),
        );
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
    if (!rewrite && previous.cursorOffset > 0) {
      try {
        const prefix = await readRange(
          file.filePath,
          Math.max(0, previous.cursorOffset - 64),
          previous.cursorOffset,
        );
        stats.verificationBytesRead += prefix.length;
        if (
          previous.tailFingerprint === null ||
          fingerprintAt(prefix, prefix.length) !== previous.tailFingerprint
        ) {
          rewrite = true;
        }
      } catch {
        // 前缀校验瞬时读失败：保留已提交进度，下一轮重试。
        skippedFiles += 1;
        continue;
      }
    }
    if (rewrite && (config.crossFile === true || store.hasNullSourceFile(config.harness))) {
      return fullImportDelta(config, discovery, stats);
    }

    try {
      const buffer = await readRange(file.filePath, 0, file.size);
      stats.bodyBytesRead += buffer.length;
      stats.incrementalFilesRead += 1;
      // 重写文件删除旧记录后以 if_missing 重插，避免覆写归属其他文件的 winner。
      parseAndCollect(file, buffer, rewrite ? "if_missing" : "always");
      // 读取与解析成功后才允许删除该文件的旧记录（瞬时失败不能清空历史）。
      if (rewrite) deleteSourceFiles.add(file.filePath);
      const cursorOffset = lastCompleteLineEnd(buffer);
      changedCursors.push(
        sessionLogState(
          config.harness,
          file,
          cursorOffset,
          null,
          fingerprintAt(buffer, cursorOffset),
        ),
      );
    } catch {
      skippedFiles += 1;
    }
  }

  // 项目名来自文件外元数据的来源（Antigravity）：未变化文件也可能需要重贴标签。
  // 本轮已解析（新增/追加/重写）或已删除的文件必须以新解析结果/删除为准，
  // 不能用提交前的旧 DB 记录覆盖。
  if (config.sessionProjectOf !== undefined) {
    const parsedPaths = new Set(changedCursors.map((cursor) => cursor.filePath));
    const projects = store.readSessionProjects(config.harness);
    for (const file of discovery.files) {
      if (
        parsedPaths.has(file.filePath) ||
        deleteSourceFiles.has(file.filePath) ||
        deletedCursorPaths.has(file.filePath)
      ) {
        continue;
      }
      const info = config.sessionProjectOf(file);
      if (!info) continue;
      const existing = projects.get(info.sessionId);
      if (
        !existing ||
        existing.length === 0 ||
        existing.every((project) => project === info.project)
      ) {
        continue;
      }
      for (const record of store.readNormalizedRecordsBySession(config.harness, info.sessionId)) {
        if (record.project === info.project) continue;
        upserts.push({
          record: { ...record, project: info.project },
          sourceFile: file.filePath,
          overwrite: "always",
        });
      }
    }
  }

  if (
    newFilesRequireRebuild(
      store,
      config.harness,
      previousFileStates.map((state) => state.filePath),
      newFileIds,
    )
  ) {
    return fullImportDelta(config, discovery, stats);
  }

  if (upserts.length === 0 && deleteSourceFiles.size === 0 && changedCursors.length === 0) {
    return {
      delta: {
        mode: "unchanged",
        harness: config.harness,
        sourceSummary: sourceSummaryOf(discovery, skippedFiles),
      },
      stats,
    };
  }

  return {
    delta: {
      mode: "incremental",
      harness: config.harness,
      upserts,
      deleteSourceFiles: Array.from(deleteSourceFiles),
      deleteRecordIds: [],
      sourceSummary: sourceSummaryOf(discovery, skippedFiles),
      changedCursors,
      deletedCursorPaths: Array.from(deletedCursorPaths),
    },
    stats,
  };
}

/** 兼容旧导出：轻量物化为完整记录集 + 等价游标事务。 */
export async function readWholeFileUsageIncremental<F extends IncrementalFileBase>(
  store: UsageStore,
  config: WholeFileHarnessConfig<F>,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(store, await readWholeFileUsageDelta(store, config));
}

// ---------------------------------------------------------------------------
// CodeBuddy
// ---------------------------------------------------------------------------

interface CodeBuddyFile extends IncrementalFileBase {
  name: string;
  project: string;
}

async function discoverCodeBuddyFiles(): Promise<WholeFileDiscovery<CodeBuddyFile>> {
  const source = codeBuddySource();
  const files: CodeBuddyFile[] = [];
  let scannedFiles = 0;
  let skippedFiles = 0;

  let projects;
  try {
    projects = await readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { source, files, scannedFiles, skippedFiles, auxiliaries: [] };
  }

  for (const project of projects) {
    if (!project.isDirectory()) continue;
    const directory = path.join(source, project.name);
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      skippedFiles += 1;
      continue;
    }
    for (const file of entries) {
      if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
      scannedFiles += 1;
      const filePath = path.join(directory, file.name);
      try {
        const metadata = await stat(filePath);
        files.push({
          filePath,
          name: file.name,
          project: getProjectLabel(project.name),
          size: metadata.size,
          mtimeMs: metadata.mtimeMs,
        });
      } catch {
        skippedFiles += 1;
      }
    }
  }
  return { source, files, scannedFiles, skippedFiles, auxiliaries: [] };
}

export function readCodeBuddyUsageDelta(store: UsageStore): Promise<IncrementalDeltaResult> {
  return readWholeFileUsageDelta(store, {
    harness: "codebuddy",
    discover: discoverCodeBuddyFiles,
    parseFile: (file, content) => parseSessionFile(content, file.project, file.name),
  });
}

export async function readCodeBuddyUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(store, await readCodeBuddyUsageDelta(store));
}

// ---------------------------------------------------------------------------
// WorkBuddy
// ---------------------------------------------------------------------------

interface WorkBuddyFile extends IncrementalFileBase {
  name: string;
}

async function discoverWorkBuddyFiles(): Promise<WholeFileDiscovery<WorkBuddyFile>> {
  const source = workBuddySource();
  const files: WorkBuddyFile[] = [];
  let scannedFiles = 0;
  let skippedFiles = 0;

  const collect = async (filePath: string) => {
    scannedFiles += 1;
    try {
      const metadata = await stat(filePath);
      files.push({
        filePath,
        name: path.basename(filePath),
        size: metadata.size,
        mtimeMs: metadata.mtimeMs,
      });
    } catch {
      skippedFiles += 1;
    }
  };

  let projects;
  try {
    projects = await readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { source, files, scannedFiles, skippedFiles, auxiliaries: [] };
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
      if (entry.isDirectory()) {
        // 子 agent 会话：<sessionId>/subagents/*.jsonl
        const subagentsDir = path.join(entryPath, "subagents");
        let subagents;
        try {
          subagents = await readdir(subagentsDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const subagent of subagents) {
          if (subagent.isFile() && subagent.name.endsWith(".jsonl")) {
            await collect(path.join(subagentsDir, subagent.name));
          }
        }
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      // 主会话文件；agent- 前缀的遗留宿主文件跳过（官方扫描口径）。
      if (entry.name.startsWith("agent-")) continue;
      await collect(entryPath);
    }
  }
  return { source, files, scannedFiles, skippedFiles, auxiliaries: [] };
}

export function readWorkBuddyUsageDelta(store: UsageStore): Promise<IncrementalDeltaResult> {
  return readWholeFileUsageDelta(store, {
    harness: "workbuddy",
    discover: discoverWorkBuddyFiles,
    parseFile: (file, content) => parseWorkBuddySession(content, file.name),
  });
}

export async function readWorkBuddyUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(store, await readWorkBuddyUsageDelta(store));
}

// ---------------------------------------------------------------------------
// KCode
// ---------------------------------------------------------------------------

interface KcodeFile extends IncrementalFileBase {
  context: KcodeWireContext;
}

async function readKcodeAuxiliary<V>(
  filePath: string,
  empty: Map<string, V>,
  parse: (content: string) => Map<string, V>,
): Promise<{ auxiliary: WholeFileAuxiliary; value: Map<string, V> }> {
  try {
    const [metadata, content] = await Promise.all([stat(filePath), readFile(filePath)]);
    let value = empty;
    try {
      value = parse(content.toString("utf8"));
    } catch {
      // 注册表/配置内容损坏时退回默认映射（与全量 reader 一致）。
    }
    return {
      auxiliary: {
        filePath,
        size: metadata.size,
        mtimeMs: metadata.mtimeMs,
        fingerprint: createHash("sha256").update(content).digest("hex"),
      },
      value,
    };
  } catch {
    return {
      auxiliary: { filePath, size: null, mtimeMs: null, fingerprint: null },
      value: empty,
    };
  }
}

async function discoverKcodeFiles(): Promise<WholeFileDiscovery<KcodeFile>> {
  const root = kcodeRoot();
  const source = path.join(root, "sessions");
  const files: KcodeFile[] = [];
  let scannedFiles = 0;
  let skippedFiles = 0;

  // projects.json（project 归组）与 config.toml（第三方供应商与真实模型名）均影响全部记录，与解析器版本一并纳入重建触发。
  const [projectsAux, configAux] = await Promise.all([
    readKcodeAuxiliary(path.join(root, "projects.json"), new Map<string, string>(), parseKcodeProjectsFile),
    readKcodeAuxiliary(path.join(root, "config.toml"), new Map<string, KcodeConfiguredModel>(), parseKcodeConfigFile),
  ]);
  const auxiliaries: WholeFileAuxiliary[] = [
    projectsAux.auxiliary,
    configAux.auxiliary,
    {
      filePath: KCODE_PARSER_MARKER,
      size: KCODE_PARSER_VERSION,
      mtimeMs: 0,
      fingerprint: `kcode-parser-v${KCODE_PARSER_VERSION}`,
    },
  ];
  const projectNames = projectsAux.value;
  const configuredModels = configAux.value;

  let workspaces;
  try {
    workspaces = await readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { source, files, scannedFiles, skippedFiles, auxiliaries };
  }

  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue;
    const workspaceDir = path.join(source, workspace.name);
    const project = resolveKcodeProjectName(workspace.name, projectNames);
    let sessions;
    try {
      sessions = await readdir(workspaceDir, { withFileTypes: true });
    } catch {
      skippedFiles += 1;
      continue;
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue;
      // 主 agent 与每个子 agent（agents/agent-N 等）各写一份 wire。
      let agents;
      try {
        agents = await readdir(path.join(workspaceDir, session.name, "agents"), {
          withFileTypes: true,
        });
      } catch {
        skippedFiles += 1;
        continue;
      }
      for (const agent of agents) {
        if (!agent.isDirectory()) continue;
        const wirePath = path.join(workspaceDir, session.name, "agents", agent.name, "wire.jsonl");
        scannedFiles += 1;
        try {
          const metadata = await stat(wirePath);
          files.push({
            filePath: wirePath,
            size: metadata.size,
            mtimeMs: metadata.mtimeMs,
            context: {
              project,
              sessionId: session.name,
              agent: agent.name,
              file: wirePath,
              models: configuredModels,
            },
          });
        } catch {
          skippedFiles += 1;
        }
      }
    }
  }
  return { source, files, scannedFiles, skippedFiles, auxiliaries };
}

export function readKcodeUsageDelta(store: UsageStore): Promise<IncrementalDeltaResult> {
  return readWholeFileUsageDelta(store, {
    harness: "kcode",
    discover: discoverKcodeFiles,
    parseFile: (file, content) => parseKcodeWireFile(content, file.context),
  });
}

export async function readKcodeUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(store, await readKcodeUsageDelta(store));
}

// ---------------------------------------------------------------------------
// PI-Desktop
// ---------------------------------------------------------------------------

interface PiDesktopFile extends IncrementalFileBase {
  name: string;
}

async function discoverPiDesktopFiles(): Promise<WholeFileDiscovery<PiDesktopFile>> {
  const source = await resolvePiDesktopSessionsDir();
  const files: PiDesktopFile[] = [];
  let scannedFiles = 0;
  let skippedFiles = 0;

  let entries;
  try {
    entries = await readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { source, files, scannedFiles, skippedFiles, auxiliaries: [] };
  }

  for (const entry of entries) {
    if (!entry.isFile() || !isPiDesktopTranscriptFile(entry.name)) continue;
    scannedFiles += 1;
    const filePath = path.join(source, entry.name);
    try {
      const metadata = await stat(filePath);
      files.push({
        filePath,
        name: entry.name,
        size: metadata.size,
        mtimeMs: metadata.mtimeMs,
      });
    } catch {
      skippedFiles += 1;
    }
  }
  return { source, files, scannedFiles, skippedFiles, auxiliaries: [] };
}

export async function readPiDesktopUsageDelta(
  store: UsageStore,
): Promise<IncrementalDeltaResult> {
  // 项目名只存于 pi.sqlite：解析时直接应用标签，冷导入与增量新建/追加都不会
  // 落成“未知项目”；库暂时不可读时 labels 为空，保留原标签。
  const labels = await readPiDesktopProjectLabels(await resolvePiDesktopDataDir());
  const result = await readWholeFileUsageDelta(store, {
    harness: "pidesktop",
    discover: discoverPiDesktopFiles,
    parseFile: (file, content) =>
      applyPiDesktopProjectLabels(parsePiDesktopSession(content, file.name), labels),
  });
  if (!result.delta.sourceSummary.sourceAvailable || labels.size === 0) return result;
  // replace_source 的记录已由 parseFile 应用标签，无需再次重贴。
  if (result.delta.mode === "replace_source") return result;

  // 仅对“本轮未变化且未删除”的会话比对旧 DB 标签并局部重贴；本轮已解析
  // 的文件以新解析结果为准，删除的会话绝不能借 relabels 复活。
  const touchedPaths = new Set<string>();
  if (result.delta.mode === "incremental") {
    for (const filePath of result.delta.deleteSourceFiles) touchedPaths.add(filePath);
    for (const filePath of result.delta.deletedCursorPaths) touchedPaths.add(filePath);
    for (const cursor of result.delta.changedCursors) touchedPaths.add(cursor.filePath);
  }
  const projects = store.readSessionProjects("pidesktop");
  const cursors = store.getSessionLogStates("pidesktop");
  const relabels: DeltaRecordEntry[] = [];
  for (const [sessionId, label] of labels) {
    const existing = projects.get(sessionId);
    if (!existing || existing.length === 0 || existing.every((project) => project === label)) {
      continue;
    }
    const cursor = cursors.find((state) =>
      state.filePath.endsWith(`${sessionId}.jsonl`),
    );
    if (cursor === undefined || touchedPaths.has(cursor.filePath)) continue;
    for (const record of store.readNormalizedRecordsBySession("pidesktop", sessionId)) {
      if (record.project === label) continue;
      relabels.push({
        record: { ...record, project: label },
        sourceFile: cursor.filePath,
        overwrite: "always",
      });
    }
  }
  if (relabels.length === 0) return result;

  if (result.delta.mode === "unchanged") {
    return {
      stats: result.stats,
      delta: {
        mode: "incremental",
        harness: "pidesktop",
        upserts: relabels,
        deleteSourceFiles: [],
        deleteRecordIds: [],
        sourceSummary: result.delta.sourceSummary,
        changedCursors: [],
        deletedCursorPaths: [],
      },
    };
  }
  result.delta.upserts.push(...relabels);
  return result;
}

export async function readPiDesktopUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(store, await readPiDesktopUsageDelta(store));
}
