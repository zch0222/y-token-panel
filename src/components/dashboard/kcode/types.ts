import {
  KCODE_PRESET_FIELD_LABELS,
  KCODE_PRESET_MANAGED_KEYS,
  kcodeModelFieldsFromPreset,
  presetInputFromKcodeModel,
  type KcodePresetField,
} from "@/lib/harness-config/kcode-preset-adapter";
import {
  modelPresetModeOf,
  resolveModelPreset,
  type ModelPreset,
  type ModelPresetBinding,
  type ModelPresetInput,
  type ModelPresetMatch,
  type ModelPresetMode,
} from "@/lib/harness-config/model-presets";

export type TomlValue = {
  [key: string]: unknown;
};

/** 一个供应商名下各模型的预设绑定：alias → 绑定；没出现的模型 = 自动匹配。 */
export type ModelBindings = Record<string, ModelPresetBinding>;

export interface ProviderView {
  id: string;
  official: boolean;
  provider: TomlValue & { has_api_key?: boolean; api_key_masked?: string };
  models: Record<string, TomlValue>;
}

export interface KcodeView {
  path: string;
  exists: boolean;
  defaultModel?: string;
  currentProvider?: string;
  providers: ProviderView[];
  thinking?: TomlValue;
  secondaryModel?: TomlValue;
  /** 供应商键 → 模型别名 → 预设绑定。 */
  modelBindings?: Record<string, ModelBindings>;
  readError?: string;
}

/** GET /api/harness/kcode/raw：磁盘原文，逐字节返回（审计审查用）。 */
export interface KcodeRawView {
  path: string;
  exists: boolean;
  content: string;
  mtimeMs?: number;
  size?: number;
}

export const PROVIDER_TYPES = [
  { value: "openai", label: "OpenAI Chat", hint: "OpenAI 兼容接口" },
  { value: "openai_responses", label: "OpenAI Responses", hint: "Responses API" },
  { value: "anthropic", label: "Anthropic", hint: "Messages API" },
  { value: "kimi", label: "Kimi", hint: "Moonshot / Kimi 协议" },
  { value: "google-genai", label: "Google GenAI", hint: "Gemini API" },
  { value: "vertexai", label: "Vertex AI", hint: "Google Cloud Vertex" },
  { value: "bedrock", label: "AWS Bedrock", hint: "Bedrock Runtime" },
] as const;

export const KNOWN_CAPABILITIES: {
  key: string;
  label: string;
  shortLabel: string;
  group: "reasoning" | "tools" | "multimodal";
}[] = [
  { key: "thinking", label: "思考模式", shortLabel: "思考", group: "reasoning" },
  { key: "always_thinking", label: "始终思考", shortLabel: "常驻思考", group: "reasoning" },
  { key: "tool_use", label: "工具调用", shortLabel: "工具", group: "tools" },
  {
    key: "dynamically_loaded_tools",
    label: "动态工具",
    shortLabel: "动态工具",
    group: "tools",
  },
  { key: "image_in", label: "图片输入", shortLabel: "图片", group: "multimodal" },
  { key: "video_in", label: "视频输入", shortLabel: "视频", group: "multimodal" },
  { key: "audio_in", label: "音频输入", shortLabel: "音频", group: "multimodal" },
];

export const MODEL_PROTOCOLS: { value: string; label: string }[] = [
  { value: "", label: "跟随供应商默认" },
  { value: "openai", label: "openai" },
  { value: "openai_responses", label: "openai_responses" },
  { value: "anthropic", label: "anthropic" },
  { value: "google-genai", label: "google-genai" },
];

export const CONTEXT_PRESETS: { label: string; value: number }[] = [
  { label: "128K", value: 131072 },
  { label: "200K", value: 200000 },
  { label: "256K", value: 262144 },
  { label: "1M", value: 1048576 },
];

export const COMMON_EFFORTS = ["low", "medium", "high", "max"] as const;

export const fieldInputClass =
  "h-9 w-full rounded-lg border border-border bg-background/70 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/55 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-60";

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function num(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

export function strList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export function formatContextSize(raw: unknown): string {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return "?";
  if (value === 1048576 || value === 1000000) return "1M";
  if (value === 2097152 || value === 2000000) return "2M";
  if (value >= 1000000) {
    const m = value / 1048576;
    return Number.isInteger(m) ? `${m}M` : `${(value / 1000000).toFixed(1)}M`;
  }
  if (value % 1024 === 0 && value >= 1024) {
    return `${value / 1024}K`;
  }
  if (value >= 1000) {
    const k = value / 1000;
    return Number.isInteger(k) ? `${k}K` : `${k.toFixed(1)}K`;
  }
  return String(value);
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

export function toggleInList(list: string[], item: string, on: boolean): string[] {
  return on ? [...new Set([...list, item])] : list.filter((x) => x !== item);
}

export async function kcodeApi<T = unknown>(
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

export type CredentialMode = "api_key" | "api_key_env";

export interface ProviderDraft {
  id: string;
  type: string;
  displayName: string;
  baseUrl: string;
  credentialMode: CredentialMode;
  apiKey: string; // 空串 = 编辑时沿用磁盘上的存储值
  apiKeyEnv: string;
}

export interface ModelDraft {
  uid: string; // 稳定前端渲染键，编辑 key 时不会丢失焦点
  key: string; // models 表键（alias）
  original?: TomlValue;
  autoKey: boolean; // 新建模型时，输入 model ID 自动补全 provider/model
  model: string;
  displayName: string;
  maxContextSize: string;
  maxInputSize: string;
  maxOutputSize: string;
  capabilities: string[];
  supportEfforts: string[];
  defaultEffort: string;
  offEffort: string;
  protocol: string;
  /** 预设匹配方式：auto 按模型名称自动匹配；manual 手动指定 presetId；none 不使用。 */
  presetMode: ModelPresetMode;
  /** presetMode = manual 时选中的预设。 */
  presetId?: string;
  /** 受管字段当前是由哪个预设自动套用的；只在本次编辑会话内有意义，不落盘。 */
  autoAppliedPresetId?: string;
}

let uidCounter = 0;
export function nextModelUid(): string {
  uidCounter += 1;
  return `m-${uidCounter}`;
}

export function providerDraftFrom(existing: ProviderView | null): ProviderDraft {
  if (existing === null) {
    return {
      id: "",
      type: "openai",
      displayName: "",
      baseUrl: "",
      credentialMode: "api_key",
      apiKey: "",
      apiKeyEnv: "",
    };
  }
  const apiKeyEnv = str(existing.provider.api_key_env);
  return {
    id: existing.id,
    type: str(existing.provider.type) || "openai",
    displayName: str(existing.provider.display_name),
    baseUrl: str(existing.provider.base_url),
    credentialMode:
      apiKeyEnv !== "" && existing.provider.has_api_key !== true
        ? "api_key_env"
        : "api_key",
    apiKey: "",
    apiKeyEnv,
  };
}

export function modelDraftFrom(
  key: string,
  node: TomlValue,
  binding?: ModelPresetBinding,
): ModelDraft {
  return {
    uid: `existing:${key}`,
    key,
    original: node,
    autoKey: false,
    model: str(node.model),
    displayName: str(node.display_name),
    maxContextSize: num(node.max_context_size),
    maxInputSize: num(node.max_input_size),
    maxOutputSize: num(node.max_output_size),
    capabilities: strList(node.capabilities),
    supportEfforts: strList(node.support_efforts),
    defaultEffort: str(node.default_effort),
    offEffort: str(node.off_effort),
    protocol: str(node.protocol),
    presetMode: modelPresetModeOf(binding),
    ...(binding?.mode === "manual" ? { presetId: binding.presetId } : {}),
  };
}

export function emptyModelDraft(providerId: string): ModelDraft {
  const prefix = providerId.trim() !== "" ? `${providerId.trim()}/` : "";
  return {
    uid: nextModelUid(),
    key: prefix,
    autoKey: true,
    model: "",
    displayName: "",
    maxContextSize: "131072",
    maxInputSize: "",
    maxOutputSize: "",
    capabilities: ["tool_use"],
    supportEfforts: [],
    defaultEffort: "",
    offEffort: "",
    protocol: "",
    presetMode: "auto",
  };
}

export function duplicateModelDraft(
  source: ModelDraft,
  existingKeys: Set<string>,
): ModelDraft {
  let candidate = `${source.key}-copy`;
  let suffix = 2;
  while (existingKeys.has(candidate)) {
    candidate = `${source.key}-copy-${suffix}`;
    suffix += 1;
  }
  return {
    ...source,
    uid: nextModelUid(),
    key: candidate,
    original: undefined,
    autoKey: false,
    capabilities: [...source.capabilities],
    supportEfforts: [...source.supportEfforts],
    // 复制出来的是另一条模型：预设关联不跟着带过去，回到按名称匹配。
    presetMode: "auto",
    presetId: undefined,
    autoAppliedPresetId: undefined,
  };
}

export function buildProviderNode(
  draft: ProviderDraft,
  original: (TomlValue & { has_api_key?: boolean; api_key_masked?: string }) | undefined,
): TomlValue {
  const base = { ...(original ?? {}) };
  delete base.has_api_key;
  delete base.api_key_masked;
  const node: TomlValue = { ...base, type: draft.type };

  if (draft.baseUrl.trim() === "") delete node.base_url;
  else node.base_url = draft.baseUrl.trim();

  if (draft.displayName.trim() === "") delete node.display_name;
  else node.display_name = draft.displayName.trim();

  if (draft.credentialMode === "api_key_env") {
    if (draft.apiKeyEnv.trim() === "") delete node.api_key_env;
    else node.api_key_env = draft.apiKeyEnv.trim();
    // 原先磁盘上有 api_key 时显式清为空串，避免服务端继承旧 key 与 api_key_env 冲突
    if (original?.has_api_key === true) node.api_key = "";
    else delete node.api_key;
  } else {
    delete node.api_key_env;
    if (draft.apiKey !== "") node.api_key = draft.apiKey;
    else if (original === undefined) node.api_key = "";
  }

  return node;
}

export function modelDraftToNode(draft: ModelDraft): TomlValue {
  const base = { ...(draft.original ?? {}) };
  delete base.has_api_key;
  delete base.api_key_masked;
  delete base.provider; // 服务端统一按供应商键重写 provider 归属。
  const node: TomlValue = { ...base, model: draft.model.trim() };
  node.max_context_size = Number(draft.maxContextSize);

  const optionalInt = (key: string, raw: string) => {
    if (raw.trim() === "") delete node[key];
    else node[key] = Number(raw);
  };
  optionalInt("max_input_size", draft.maxInputSize);
  optionalInt("max_output_size", draft.maxOutputSize);

  if (draft.displayName.trim() === "") delete node.display_name;
  else node.display_name = draft.displayName.trim();

  if (draft.capabilities.length === 0) delete node.capabilities;
  else node.capabilities = draft.capabilities;

  if (draft.supportEfforts.length === 0) delete node.support_efforts;
  else node.support_efforts = draft.supportEfforts;

  if (draft.defaultEffort.trim() === "") delete node.default_effort;
  else node.default_effort = draft.defaultEffort.trim();

  if (draft.offEffort.trim() === "") delete node.off_effort;
  else node.off_effort = draft.offEffort.trim();

  if (draft.protocol === "") delete node.protocol;
  else node.protocol = draft.protocol;

  return node;
}

export function serializeDraftSnapshot(
  draft: ProviderDraft,
  models: ModelDraft[],
): string {
  return JSON.stringify({
    draft,
    models: models.map((m) => ({
      key: m.key,
      model: m.model,
      displayName: m.displayName,
      maxContextSize: m.maxContextSize,
      maxInputSize: m.maxInputSize,
      maxOutputSize: m.maxOutputSize,
      capabilities: m.capabilities,
      supportEfforts: m.supportEfforts,
      defaultEffort: m.defaultEffort,
      offEffort: m.offEffort,
      protocol: m.protocol,
      // 匹配方式随保存落盘（手动选择 / 不使用），所以改它也算未保存修改。
      presetMode: m.presetMode,
      presetId: m.presetId,
    })),
  });
}

// ── 模型预设：匹配、套用与绑定 ────────────────────────────────

export interface ResolvedDraftPreset {
  preset: ModelPreset;
  /** auto 模式下命中的规则与比对名，用来解释「为什么是它」。 */
  match?: ModelPresetMatch;
}

/**
 * 模型当前对应的预设：manual 取选中的那个，auto 按真实模型 ID 匹配，none 没有。
 * 手动选中的预设已被删除时返回 null，页面按「未匹配」处理。
 */
export function resolveDraftPreset(
  draft: ModelDraft,
  presets: readonly ModelPreset[],
): ResolvedDraftPreset | null {
  if (draft.presetMode === "none") return null;
  if (draft.presetMode === "manual") {
    const preset = presets.find((item) => item.id === draft.presetId);
    return preset === undefined ? null : { preset };
  }
  const match = resolveModelPreset(presets, draft.model);
  return match === null ? null : { preset: match.preset, match };
}

function bindingOf(draft: ModelDraft): ModelPresetBinding | undefined {
  if (draft.presetMode === "manual" && draft.presetId !== undefined) {
    return { mode: "manual", presetId: draft.presetId };
  }
  return draft.presetMode === "none" ? { mode: "none" } : undefined;
}

/** 预设值之间的比较；能力词与档位是一组开关，不关心书写顺序。 */
function presetValueEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item) => b.includes(item));
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 受管字段里除预设驱动的那些之外的内容（harness 专属字段）原样留作底稿。 */
function passthroughBase(draft: ModelDraft): TomlValue {
  const base: TomlValue = { ...(draft.original ?? {}) };
  for (const key of KCODE_PRESET_MANAGED_KEYS) delete base[key];
  return base;
}

function rebuildDraft(
  draft: ModelDraft,
  node: TomlValue,
  extra: Pick<ModelDraft, "autoAppliedPresetId">,
): ModelDraft {
  return {
    ...modelDraftFrom(draft.key, node, bindingOf(draft)),
    // original 始终是磁盘上的那条：它标记「新模型 / 已有模型」，也是未保存判断的底稿。
    // 不能被套用预设后的内容顶掉，否则新模型会被当成已有模型（别名锁死、不再自动填充）。
    original: draft.original,
    uid: draft.uid,
    autoKey: draft.autoKey,
    ...extra,
  };
}

let untouchedNode: TomlValue | undefined;

/** 新模型在受管字段上的初始值（与「添加模型」给出的默认值一致）。 */
function untouchedManagedNode(): TomlValue {
  if (untouchedNode === undefined) {
    untouchedNode = modelDraftToNode(emptyModelDraft(""));
  }
  return untouchedNode;
}

/** 新模型还停在初始值上：此时输入模型 ID 才允许自动套用预设。 */
export function modelDraftIsUntouched(draft: ModelDraft): boolean {
  const current = modelDraftToNode(draft);
  const untouched = untouchedManagedNode();
  return KCODE_PRESET_MANAGED_KEYS.every((key) =>
    presetValueEqual(current[key], untouched[key]),
  );
}

/**
 * 把预设写进模型草稿里由它驱动的字段。别名键、真实模型 ID、预设匹配方式
 * 与 harness 专属字段都不动；调用方保存草稿时照常走原来的接口。
 */
export function applyPresetToModelDraft(
  draft: ModelDraft,
  preset: ModelPreset,
): ModelDraft {
  return rebuildDraft(
    draft,
    {
      ...passthroughBase(draft),
      ...kcodeModelFieldsFromPreset(preset, draft.model),
      model: draft.model.trim(),
    },
    { autoAppliedPresetId: preset.id },
  );
}

/**
 * 撤销套用：受管字段恢复成这条模型自己的底稿——已有模型是磁盘上的值，
 * 新模型是初始值；别名键与模型 ID 保留。
 */
export function resetPresetFields(draft: ModelDraft): ModelDraft {
  return rebuildDraft(
    draft,
    {
      ...passthroughBase(draft),
      ...(draft.original ?? untouchedManagedNode()),
      model: draft.model.trim(),
    },
    { autoAppliedPresetId: undefined },
  );
}

/** 当前草稿与预设不一致的字段（中文标签）；空数组 = 一致。 */
export function modelDraftPresetDiff(
  draft: ModelDraft,
  preset: ModelPreset,
): string[] {
  const target = kcodeModelFieldsFromPreset(preset, draft.model);
  const current = modelDraftToNode(draft);
  const labels: string[] = [];
  for (const key of new Set([...KCODE_PRESET_MANAGED_KEYS, ...Object.keys(target)])) {
    if (!presetValueEqual(current[key], target[key])) {
      labels.push(
        KCODE_PRESET_FIELD_LABELS[key as KcodePresetField] ?? key,
      );
    }
  }
  return labels;
}

/** 由一批模型草稿得出某个供应商的预设绑定表；auto 是缺省值，不需要落盘。 */
export function modelBindingsFromDrafts(
  models: readonly ModelDraft[],
): ModelBindings {
  const bindings: ModelBindings = {};
  for (const model of models) {
    const binding = bindingOf(model);
    const key = model.key.trim();
    if (binding !== undefined && key !== "") bindings[key] = binding;
  }
  return bindings;
}

export function modelBindingsEqual(a: ModelBindings, b: ModelBindings): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        JSON.stringify(a[key]) === JSON.stringify(b[key]),
    )
  );
}

/** 把当前模型草稿收拢成一条预设入参（「存为预设」）；真实模型 ID 作为名称兜底与匹配规则。 */
export function presetInputFromModelDraft(
  draft: ModelDraft,
): ModelPresetInput | null {
  const modelId = draft.model.trim();
  if (modelId === "") return null;
  return presetInputFromKcodeModel(modelId, modelDraftToNode(draft));
}

/** Kimi Code 里新模型的别名习惯：`<供应商键>/<模型 ID>`；官方订阅节点固定用 `kimi-code/` 前缀。 */
export function defaultKcodeModelAlias(providerId: string, modelId: string): string {
  return `${providerId === "managed:kimi-code" ? "kimi-code" : providerId}/${modelId.trim()}`;
}
