import {
  DSH_CATALOG_PROVIDER_IDS,
  DSH_DEFAULT_CONTEXT_WINDOW,
  DSH_DEFAULT_INPUT,
  DSH_DEFAULT_MAX_TOKENS,
  DSH_GEMINI_LEVELS,
  DSH_MODALITIES,
  DSH_PI_AI_PROTOCOLS,
  DSH_PROTOCOL_LABELS,
  DSH_ROUTE_PATTERN,
  DSH_THINKING_LEVELS,
  deriveDshKeyRef,
  dshApiKeyDraftFailure,
  dshFallbackInput,
  dshReasoningLevelsFor,
  isDshCatalogProvider,
  needsDshApiKey,
  validateDshProviderProfile,
  type DshConfigView,
  type DshDefaultSelection,
  type DshModelEntry,
  type DshProviderProfile,
  type DshProviderView,
  type DshRawConfigView,
} from "@/lib/harness-config/dsh-schema";

export {
  DSH_CATALOG_PROVIDER_IDS,
  DSH_DEFAULT_CONTEXT_WINDOW,
  DSH_DEFAULT_INPUT,
  DSH_DEFAULT_MAX_TOKENS,
  DSH_GEMINI_LEVELS,
  DSH_MODALITIES,
  DSH_PI_AI_PROTOCOLS,
  DSH_PROTOCOL_LABELS,
  DSH_ROUTE_PATTERN,
  DSH_THINKING_LEVELS,
  deriveDshKeyRef,
  dshApiKeyDraftFailure,
  dshFallbackInput,
  dshReasoningLevelsFor,
  isDshCatalogProvider,
  needsDshApiKey,
};
export type {
  DshConfigView,
  DshDefaultSelection,
  DshModelEntry,
  DshProviderProfile,
  DshProviderView,
  DshRawConfigView,
};

/** 一个正在编辑的 llm-pi-ai 供应商草稿。 */
export interface ProviderDraft {
  id: string;
  displayName: string;
  /** 空串 = 沿用已安装目录的默认协议（只对内置目录路由合法）。 */
  api: string;
  baseUrl: string;
  apiKeyEnv: string;
  /** 新输入的密钥草稿；空串表示保留磁盘上的已存密钥（或没有密钥）。 */
  apiKey: string;
  /** 是否在保存时清除凭据库中当前引用的已存值。 */
  clearApiKey: boolean;
}

export type ReasoningEffortsDraft =
  | undefined
  | false
  | Record<string, string | null>;

/** 一条 model 的草稿；DSH 的 models 是数组，靠 uid 稳定行身份。 */
export interface ModelDraft {
  uid: string;
  original?: DshModelEntry;
  id: string;
  name: string;
  /** 原始文本，支持 256K / 1M 简写；空串 = 不写该字段，沿用路由/目录默认值。 */
  contextWindow: string;
  maxTokens: string;
  /** 显示用输入模态；未显式声明时展示继承来的文本/图片。 */
  input: string[];
  /** 原配置是否写了非空 input，或用户本次改过复选框。false 时不向 YAML 写 input。 */
  inputExplicit: boolean;
  /** undefined = 未声明（继承目录 / 手写模型默认不推理）；false = 显式关闭；对象 = 声明档位。 */
  reasoningEfforts: ReasoningEffortsDraft;
}

export const fieldInputClass =
  "h-9 w-full rounded-lg border border-border bg-background/70 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/55 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-60";

/** 与 dsh-client-ui-settings-models/src/client/DeepSeekModelsEditor.tsx 的 parseCapacity 一致。 */
const CAPACITY_PATTERN = /^(\d+(?:\.\d+)?)([km])?$/i;
const CAPACITY_SCALE = { k: 1_000, m: 1_000_000 } as const;

export function parseCapacity(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  const match = CAPACITY_PATTERN.exec(trimmed);
  if (match === null) return Number.NaN;
  const suffix = match[2]?.toLowerCase();
  const scale = suffix === "k" || suffix === "m" ? CAPACITY_SCALE[suffix] : 1;
  const scaled = Number(match[1]) * scale;
  const rounded = Math.round(scaled);
  return Math.abs(scaled - rounded) < 1e-6 ? rounded : scaled;
}

export function formatCapacity(value: number): string {
  if (!Number.isInteger(value) || value <= 0) return String(value);
  if (value % CAPACITY_SCALE.m === 0) return `${String(value / CAPACITY_SCALE.m)}M`;
  if (value % CAPACITY_SCALE.k === 0) return `${String(value / CAPACITY_SCALE.k)}K`;
  return String(value);
}

/** 展示用容量简写：1,048,576 → 1M，262144 → 256K 近似展示；原文仍在草稿里。 */
export function formatCapacityShort(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "继承";
  if (value === 1_048_576 || value === 1_000_000) return "1M";
  if (value === 128_000 || value === 131_072) return "128K";
  if (value >= 1_000_000) {
    const m = value / 1_048_576;
    return Number.isInteger(m)
      ? `${m}M`
      : `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1000) {
    const k = value / 1000;
    return Number.isInteger(k) ? `${k}K` : `${(value / 1024).toFixed(0)}K`;
  }
  return String(value);
}

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function extractHost(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).host;
  } catch {
    return trimmed;
  }
}

export async function dshApi<T = unknown>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const payload = (await response.json().catch(() => null)) as
    | ({ error?: string } & T)
    | null;
  if (!response.ok) {
    throw new Error(payload?.error ?? `请求失败（${response.status}）`);
  }
  return payload as T;
}

let uidCounter = 0;
export function nextModelUid(): string {
  uidCounter += 1;
  return `dsh-m-${uidCounter}`;
}

export function providerDraftFrom(existing: DshProviderView | null): ProviderDraft {
  if (existing === null) {
    return {
      id: "",
      displayName: "",
      api: "openai-completions",
      baseUrl: "",
      apiKeyEnv: "",
      apiKey: "",
      clearApiKey: false,
    };
  }
  const profile = existing.profile;
  return {
    id: existing.id,
    displayName: str(profile.displayName),
    api: str(profile.api),
    baseUrl: str(profile.baseURL),
    apiKeyEnv: str(profile.apiKeyEnv),
    apiKey: "",
    clearApiKey: false,
  };
}

function normalizeReasoningDraft(value: unknown): ReasoningEffortsDraft {
  if (value === undefined) return undefined;
  if (value === false) return false;
  if (value === null) return {};
  if (typeof value === "object" && !Array.isArray(value)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([level, wire]) => [
        level,
        typeof wire === "string" ? wire : null,
      ]),
    );
  }
  return {};
}

export function modelDraftFrom(
  entry: DshModelEntry,
  routeDefaultInput: unknown,
): ModelDraft {
  const rawInput = Array.isArray(entry.input)
    ? entry.input.filter(
        (item): item is string =>
          typeof item === "string" &&
          (DSH_MODALITIES as readonly string[]).includes(item),
      )
    : [];
  const inputExplicit = rawInput.length > 0;
  return {
    uid: nextModelUid(),
    original: structuredClone(entry),
    id: str(entry.id),
    name: str(entry.name),
    contextWindow:
      typeof entry.contextWindow === "number"
        ? formatCapacity(entry.contextWindow)
        : "",
    maxTokens:
      typeof entry.maxTokens === "number" ? formatCapacity(entry.maxTokens) : "",
    input: inputExplicit ? rawInput : dshFallbackInput(routeDefaultInput),
    inputExplicit,
    reasoningEfforts: normalizeReasoningDraft(entry.reasoningEfforts),
  };
}

export function emptyModelDraft(routeDefaultInput?: unknown): ModelDraft {
  return {
    uid: nextModelUid(),
    id: "",
    name: "",
    contextWindow: "",
    maxTokens: "",
    input: dshFallbackInput(routeDefaultInput),
    inputExplicit: false,
    reasoningEfforts: undefined,
  };
}

export function duplicateModelDraft(
  source: ModelDraft,
  existingIds: Set<string>,
): ModelDraft {
  const base = source.id.trim() || "model";
  let candidate = `${base}-copy`;
  let suffix = 2;
  while (existingIds.has(candidate)) {
    candidate = `${base}-copy-${suffix}`;
    suffix += 1;
  }
  return {
    ...source,
    uid: nextModelUid(),
    original: undefined,
    id: candidate,
    input: [...source.input],
    reasoningEfforts:
      source.reasoningEfforts === undefined || source.reasoningEfforts === false
        ? source.reasoningEfforts
        : { ...source.reasoningEfforts },
  };
}

export function modelDraftToEntry(draft: ModelDraft): DshModelEntry {
  const entry: DshModelEntry = structuredClone(draft.original ?? {});
  entry.id = draft.id.trim();
  const name = draft.name.trim();
  if (name === "") delete entry.name;
  else entry.name = name;
  const contextWindow = parseCapacity(draft.contextWindow);
  if (contextWindow === undefined) delete entry.contextWindow;
  else entry.contextWindow = contextWindow;
  const maxTokens = parseCapacity(draft.maxTokens);
  if (maxTokens === undefined) delete entry.maxTokens;
  else entry.maxTokens = maxTokens;

  if (draft.inputExplicit) {
    entry.input = [...draft.input];
  } else {
    delete entry.input;
  }

  if (draft.reasoningEfforts === undefined) {
    delete entry.reasoningEfforts;
  } else if (draft.reasoningEfforts === false) {
    entry.reasoningEfforts = false;
  } else {
    entry.reasoningEfforts = Object.fromEntries(
      Object.entries(draft.reasoningEfforts).map(([level, wire]) => [
        level,
        wire === "" ? (level === "off" ? null : "") : wire,
      ]),
    );
  }
  return entry;
}

/** 将表单可见字段合入磁盘上的原始 profile，未知高级字段（compat/headers/retryPolicy 等）原样保留。 */
export function buildProviderProfile(
  draft: ProviderDraft,
  existing: DshProviderView | null,
  models: ModelDraft[],
): DshProviderProfile {
  const profile = structuredClone(existing?.profile ?? {}) as DshProviderProfile;
  const displayName = draft.displayName.trim();
  if (displayName === "") delete profile.displayName;
  else profile.displayName = displayName;
  const api = draft.api.trim();
  if (api === "") delete profile.api;
  else profile.api = api;
  const baseUrl = draft.baseUrl.trim();
  if (baseUrl === "") delete profile.baseURL;
  else profile.baseURL = baseUrl;
  const apiKeyEnv = draft.apiKeyEnv.trim();
  if (apiKeyEnv === "") delete profile.apiKeyEnv;
  else profile.apiKeyEnv = apiKeyEnv;
  const entries = models.map(modelDraftToEntry);
  if (entries.length === 0) delete profile.models;
  else profile.models = entries;
  return profile;
}

/**
 * 前端预检与后端共用 validateDshProviderProfile；同时模拟“输入新密钥时自动写入
 * 派生 apiKeyEnv”的效果，避免把合法新路由误报成缺少引用。
 */
export function validateProviderDraft(
  draft: ProviderDraft,
  existing: DshProviderView | null,
  models: ModelDraft[],
): string | undefined {
  const id = draft.id.trim();
  if (id === "") return "请填写供应商路由键（Provider ID）";
  if (draft.apiKey.length > 0) {
    const failure = dshApiKeyDraftFailure(draft.apiKey);
    if (failure === "blank") return "API 密钥不能只包含空白字符";
    if (failure === "illegal") {
      return "API 密钥只能包含可打印 ASCII 字符（不含空格），且不能是 NAME=value 或带引号的粘贴文本";
    }
  }
  if (draft.clearApiKey && draft.apiKey.length > 0) {
    return "不能同时输入新 API 密钥并清除已保存密钥";
  }
  const profile = buildProviderProfile(draft, existing, models);
  if (draft.apiKey.length > 0 && !profile.apiKeyEnv) {
    const derived = deriveDshKeyRef(id);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(derived)) {
      return "无法从该路由键推导合法凭据引用，请显式填写 apiKeyEnv";
    }
    profile.apiKeyEnv = derived;
  }
  if (
    profile.api === "google-generative-ai" &&
    !(typeof profile.apiKeyEnv === "string" && profile.apiKeyEnv.length > 0)
  ) {
    return "Gemini API 协议需要 API 密钥：请输入密钥，或填写 apiKeyEnv 凭据引用";
  }
  return validateDshProviderProfile(id, profile, {
    allowLegacyRouteId: existing !== null,
  });
}

export function serializeDraftSnapshot(
  draft: ProviderDraft,
  models: ModelDraft[],
): string {
  return JSON.stringify({
    draft: {
      id: draft.id,
      displayName: draft.displayName,
      api: draft.api,
      baseUrl: draft.baseUrl,
      apiKeyEnv: draft.apiKeyEnv,
      apiKey: draft.apiKey,
      clearApiKey: draft.clearApiKey,
    },
    models: models.map((model) => ({
      id: model.id,
      name: model.name,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      input: model.input,
      inputExplicit: model.inputExplicit,
      reasoningEfforts: model.reasoningEfforts,
    })),
  });
}

// ── 推理档位草稿操作 ──────────────────────────────────────────

export function reasoningEnabled(model: ModelDraft): boolean {
  return model.reasoningEfforts !== undefined && model.reasoningEfforts !== false;
}

/** 打开开关时 DSH 模型页的初始档位；Gemini 协议只接受固定档位。 */
export function enableReasoning(
  model: ModelDraft,
  protocol: string | undefined,
): ModelDraft {
  if (reasoningEnabled(model)) return model;
  const allowed = dshReasoningLevelsFor(protocol).levels;
  const initial = ["low", "medium", "high"].filter((level) =>
    allowed.includes(level),
  );
  const record: Record<string, string | null> = {};
  for (const level of initial) record[level] = level;
  return { ...model, reasoningEfforts: record };
}

/** 关闭开关会删除 reasoningEfforts（包括已存的 false，保存后回到继承）。 */
export function disableReasoning(model: ModelDraft): ModelDraft {
  return { ...model, reasoningEfforts: undefined };
}

export function changeReasoningLevel(
  record: Record<string, string | null>,
  oldLevel: string,
  nextLevel: string,
): Record<string, string | null> {
  if (oldLevel === nextLevel) return record;
  const next: Record<string, string | null> = {};
  for (const [level, wire] of Object.entries(record)) {
    if (level !== oldLevel) {
      next[level] = wire;
      continue;
    }
    if (nextLevel === "off") next[nextLevel] = null;
    else if (
      oldLevel === "off" ||
      wire === null ||
      wire === oldLevel ||
      wire === ""
    ) {
      next[nextLevel] = nextLevel;
    }
    else {
      next[nextLevel] = wire;
    }
  }
  return next;
}

export function changeReasoningWire(
  record: Record<string, string | null>,
  level: string,
  wire: string,
): Record<string, string | null> {
  return { ...record, [level]: level === "off" ? null : wire };
}

export function addReasoningLevel(
  record: Record<string, string | null>,
  level: string,
): Record<string, string | null> {
  if (Object.prototype.hasOwnProperty.call(record, level)) return record;
  return { ...record, [level]: level === "off" ? null : level };
}

export function removeReasoningLevel(
  record: Record<string, string | null>,
  level: string,
): Record<string, string | null> {
  const next = { ...record };
  delete next[level];
  return next;
}
