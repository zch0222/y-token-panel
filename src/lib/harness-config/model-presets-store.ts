import "server-only";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { writeFileAtomic } from "@/lib/atomic-file";
import {
  emptyModelPresetFile,
  normalizeModelPresetFile,
  normalizeModelPresetInput,
  parseModelPresetBinding,
  resolveModelPreset,
  validateModelPresetInput,
  type ModelPreset,
  type ModelPresetBinding,
  type ModelPresetFile,
  type ModelPresetInput,
} from "@/lib/harness-config/model-presets";

/**
 * 模型预设库 + harness 模型绑定的持久化层。
 *
 * 存储（风格同 balance-store.ts / model-pricing-file.ts，根目录可用
 * Y_TOKEN_PANEL_DATA_DIR 替换 ~/.y-token-panel）：
 * - model-presets.json —— 预设库本身：通用结构，可导出、可跨 harness 复用；
 * - harness-model-bindings.json —— 各 harness 里「哪个模型手动绑定了哪个预设」。
 *   这是本机的配置状态（跟着各 harness 的供应商走），所以与预设库分文件存放。
 *
 * 两个文件的读改写共用一条写队列；文件存在但解析失败时拒绝写入（不覆盖用户手改
 * 坏的文件），读取接口把 readError 原样带回，由页面提示。
 */

export class ModelPresetError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ModelPresetError";
    this.status = status;
  }
}

/** 一个作用域（Kimi Code = 一个供应商）名下：模型键 → 绑定。 */
export type ModelPresetScopeBindings = Record<string, ModelPresetBinding>;
/** harness → 作用域 → 模型键 → 绑定。Kimi Code：作用域 = 供应商键，模型键 = models 表键。 */
export type ModelPresetBindings = Record<
  string,
  Record<string, ModelPresetScopeBindings>
>;

function panelDataRoot(): string {
  return process.env.Y_TOKEN_PANEL_DATA_DIR
    ? path.resolve(process.env.Y_TOKEN_PANEL_DATA_DIR)
    : path.join(homedir(), ".y-token-panel");
}

export function getModelPresetsFilePath(): string {
  return path.join(panelDataRoot(), "model-presets.json");
}

export function getModelPresetBindingsFilePath(): string {
  return path.join(panelDataRoot(), "harness-model-bindings.json");
}

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

// 预设库与绑定文件的读改写串行执行；删除预设时的级联解绑也在同一段任务里完成。
let writeQueue: Promise<unknown> = Promise.resolve();

async function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task);
  writeQueue = run.catch(() => undefined);
  return run;
}

// ── 预设库 ───────────────────────────────────────────────────

export interface ModelPresetLibraryView {
  path: string;
  exists: boolean;
  presets: ModelPreset[];
  /** 文件存在但无法解析：presets 为空，且所有写操作被拒绝。 */
  readError?: string;
}

interface LoadedPresets {
  file: ModelPresetFile;
  exists: boolean;
  readError?: string;
}

async function readPresetsFile(): Promise<LoadedPresets> {
  let content: string;
  try {
    content = await readFile(getModelPresetsFilePath(), "utf8");
  } catch (error) {
    if (isMissingFile(error)) {
      return { file: emptyModelPresetFile(), exists: false };
    }
    throw error;
  }
  try {
    return {
      file: normalizeModelPresetFile(JSON.parse(content) as unknown),
      exists: true,
    };
  } catch (error) {
    return {
      file: emptyModelPresetFile(),
      exists: true,
      readError: errorMessage(error),
    };
  }
}

function writePresetsFile(file: ModelPresetFile): Promise<void> {
  return writeFileAtomic(
    getModelPresetsFilePath(),
    `${JSON.stringify(
      { version: file.version, presets: file.presets },
      null,
      2,
    )}\n`,
  );
}

async function loadPresetsForWrite(): Promise<ModelPresetFile> {
  const { file, readError } = await readPresetsFile();
  if (readError !== undefined) {
    throw new ModelPresetError(
      500,
      `模型预设文件无法解析，已阻止写入：${readError}`,
    );
  }
  return file;
}

function toPresetInput(raw: unknown): ModelPresetInput {
  const input = normalizeModelPresetInput(raw);
  const error = validateModelPresetInput(input);
  if (error !== null) throw new ModelPresetError(400, error);
  return input;
}

/** 读取预设库；文件不存在时返回空库，但不主动创建。 */
export async function readModelPresetLibrary(): Promise<ModelPresetLibraryView> {
  const { file, exists, readError } = await readPresetsFile();
  return {
    path: getModelPresetsFilePath(),
    exists,
    presets: file.presets,
    ...(readError !== undefined ? { readError } : {}),
  };
}

export async function createModelPreset(raw: unknown): Promise<ModelPreset> {
  const input = toPresetInput(raw);
  return enqueue(async () => {
    const file = await loadPresetsForWrite();
    // 新预设排在库尾：匹配优先级靠规则的具体程度决定，列表顺序只是最后的兜底。
    const now = Date.now();
    const preset: ModelPreset = {
      id: randomUUID(),
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    file.presets.push(preset);
    await writePresetsFile(file);
    return preset;
  });
}

/** 整体替换可编辑部分（PATCH 带全量入参）；id、createdAt 与库内位置不变。 */
export async function updateModelPreset(
  id: string,
  raw: unknown,
): Promise<ModelPreset> {
  const input = toPresetInput(raw);
  return enqueue(async () => {
    const file = await loadPresetsForWrite();
    const index = file.presets.findIndex((preset) => preset.id === id);
    if (index === -1) throw new ModelPresetError(404, "模型预设不存在");
    const next: ModelPreset = {
      id,
      ...input,
      createdAt: file.presets[index].createdAt,
      updatedAt: Date.now(),
    };
    file.presets[index] = next;
    await writePresetsFile(file);
    return next;
  });
}

/**
 * 删除预设，并把手动绑定到它的 harness 模型一并解绑（那些模型回到按名称自动匹配）。
 * 返回 false 表示预设不存在。
 */
export async function deleteModelPreset(id: string): Promise<boolean> {
  return enqueue(async () => {
    const file = await loadPresetsForWrite();
    const index = file.presets.findIndex((preset) => preset.id === id);
    if (index === -1) return false;
    file.presets.splice(index, 1);
    await writePresetsFile(file);
    await detachBindingsFromPreset(id);
    return true;
  });
}

export interface ModelPresetImportCandidate {
  modelId: string;
  preset: unknown;
}

export interface ModelPresetImportResult {
  created: ModelPreset[];
  /** 已有专属预设（或与同批的另一个条目重复）而跳过的条数。 */
  skipped: number;
}

/**
 * 批量导入（从 harness 配置收拢预设用）。同一个模型 ID 已有专属预设 —— 精确命中某条
 * 规则或某个预设名称 —— 的跳过；任何一条不合法则整批不入。
 */
export async function importModelPresets(
  candidates: readonly ModelPresetImportCandidate[],
): Promise<ModelPresetImportResult> {
  const prepared = candidates.map((candidate) => ({
    modelId: candidate.modelId.trim(),
    preset: toPresetInput(candidate.preset),
  }));
  if (prepared.length === 0) return { created: [], skipped: 0 };
  return enqueue(async () => {
    const file = await loadPresetsForWrite();
    const created: ModelPreset[] = [];
    const seen = new Set<string>();
    let skipped = 0;
    for (const { modelId, preset } of prepared) {
      // 同一批里重复出现的模型 ID（多个供应商配了同一个模型）只入库一次。
      if (seen.has(modelId)) {
        skipped += 1;
        continue;
      }
      seen.add(modelId);
      const covered =
        modelId !== "" &&
        resolveModelPreset([...file.presets, ...created], modelId, {
          exactOnly: true,
          includeDisabled: true,
        }) !== null;
      if (covered) {
        skipped += 1;
        continue;
      }
      const now = Date.now();
      created.push({
        id: randomUUID(),
        ...preset,
        createdAt: now,
        updatedAt: now,
      });
    }
    if (created.length > 0) {
      file.presets.push(...created);
      await writePresetsFile(file);
    }
    return { created, skipped };
  });
}

// ── harness 模型绑定 ─────────────────────────────────────────

function emptyBindings(): ModelPresetBindings {
  return {};
}

/** 结构坏了（不是对象、版本过高）算文件损坏；单条绑定不合法只是丢弃该条。 */
function normalizeBindingsFile(raw: unknown): ModelPresetBindings {
  if (!isTable(raw)) {
    throw new Error("harness-model-bindings.json 必须是 JSON 对象");
  }
  if (typeof raw.version === "number" && raw.version > 1) {
    throw new Error(
      `harness-model-bindings.json 版本 ${raw.version} 高于当前支持版本 1`,
    );
  }
  const bindings = emptyBindings();
  if (!isTable(raw.bindings)) return bindings;
  for (const [harness, scopes] of Object.entries(raw.bindings)) {
    if (!isTable(scopes)) continue;
    for (const [scope, models] of Object.entries(scopes)) {
      if (!isTable(models)) continue;
      for (const [key, value] of Object.entries(models)) {
        const binding = parseModelPresetBinding(value);
        if (binding === null) continue;
        const harnessBindings = bindings[harness] ?? (bindings[harness] = {});
        const scopeBindings = harnessBindings[scope] ?? (harnessBindings[scope] = {});
        scopeBindings[key] = binding;
      }
    }
  }
  return bindings;
}

interface LoadedBindings {
  bindings: ModelPresetBindings;
  readError?: string;
}

async function readBindingsFile(): Promise<LoadedBindings> {
  let content: string;
  try {
    content = await readFile(getModelPresetBindingsFilePath(), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { bindings: emptyBindings() };
    throw error;
  }
  try {
    return { bindings: normalizeBindingsFile(JSON.parse(content) as unknown) };
  } catch (error) {
    return { bindings: emptyBindings(), readError: errorMessage(error) };
  }
}

function writeBindingsFile(bindings: ModelPresetBindings): Promise<void> {
  return writeFileAtomic(
    getModelPresetBindingsFilePath(),
    `${JSON.stringify({ version: 1, bindings }, null, 2)}\n`,
  );
}

function loadBindingsForWrite(): Promise<ModelPresetBindings> {
  return readBindingsFile().then(({ bindings, readError }) => {
    if (readError !== undefined) {
      throw new ModelPresetError(
        500,
        `预设绑定文件无法解析，已阻止写入：${readError}`,
      );
    }
    return bindings;
  });
}

/** 某个 harness 下全部作用域的绑定（合并进该 harness 的配置视图）。 */
export async function readModelPresetBindings(
  harness: string,
): Promise<Record<string, ModelPresetScopeBindings>> {
  const { bindings } = await readBindingsFile();
  return bindings[harness] ?? {};
}

/** 整体替换一个作用域（Kimi Code = 一个供应商）名下的绑定；传空对象即清空。 */
export async function replaceModelPresetBindings(
  harness: string,
  scope: string,
  bindings: ModelPresetScopeBindings,
): Promise<void> {
  const normalized: ModelPresetScopeBindings = {};
  for (const [key, value] of Object.entries(bindings)) {
    const binding = parseModelPresetBinding(value);
    if (binding !== null) normalized[key] = binding;
  }
  await enqueue(async () => {
    const current = await loadBindingsForWrite();
    const scopes = { ...(current[harness] ?? {}) };
    if (Object.keys(normalized).length === 0) delete scopes[scope];
    else scopes[scope] = normalized;
    if (Object.keys(scopes).length === 0) delete current[harness];
    else current[harness] = scopes;
    await writeBindingsFile(current);
  });
}

/** 作用域本身被删除时调用（如删除一个 Kimi Code 供应商）。 */
export async function deleteModelPresetBindingsScope(
  harness: string,
  scope: string,
): Promise<void> {
  await replaceModelPresetBindings(harness, scope, {});
}

/** 只在写队列内的任务里调用：预设已删，把它在所有 harness 里的手动绑定摘掉。 */
async function detachBindingsFromPreset(presetId: string): Promise<void> {
  // 读失败时内存里本来就没有可清理的绑定，按空文件处理。
  const { bindings } = await readBindingsFile();
  let changed = false;
  for (const [harness, scopes] of Object.entries(bindings)) {
    for (const [scope, models] of Object.entries(scopes)) {
      for (const [key, binding] of Object.entries(models)) {
        if (binding.mode === "manual" && binding.presetId === presetId) {
          delete models[key];
          changed = true;
        }
      }
      if (Object.keys(models).length === 0) delete scopes[scope];
    }
    if (Object.keys(scopes).length === 0) delete bindings[harness];
  }
  if (changed) await writeBindingsFile(bindings);
}
