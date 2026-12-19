/**
 * DeepSeek Harness（DSH）供应商配置的字段口径。
 *
 * 全部来自本机安装的 DSH 0.3.0-rc.4 源码（app.asar 内 @deepseek-ai 包）：
 * - 存储位置：dsh/docs/user/guide/providers.zh.md 与 dsh-app-boot：profile patch
 *   `$DSH_HOME/profiles/<profile>/cordis.patch.yml`；凭据库 `$DSH_HOME/.credentials.yaml`。
 * - pi-ai 供应商：dsh-llm-pi-ai/src/config.ts 的 `profile` / `modelProfile` /
 *   `modelFields` / `compatProfile`；协议枚举来自 src/provider.ts 的 PROTOCOLS；
 *   模态与思考档位来自 src/catalog.ts 的 MODALITIES / THINKING_LEVELS；校验拒绝规则
 *   来自 src/catalog.ts 的 resolveRouteModels / resolveModelReasoning。
 * - 默认模型：dsh-agent-default-model/src/index.ts 的 Config
 *   `{ provider, model, reasoningEffort? }`。
 * - 凭据：dsh-credentials/src/index.ts 的 REF_PATTERN、dsh-credentials-local/src/index.ts
 *   的 maskCredential、dsh-client-ui-settings-models/src/client/apiKey.ts 与 store.ts
 *   的 deriveKeyRef。
 * - 内置目录提供商 id：dsh-llm-pi-ai/src/provider-data.generated.ts 与
 *   dsh-llm-pi-ai/src/catalog.ts 的 catalogProviderIds（只取 pi-ai 实际列出的
 *   builtinProviders；provider-data 里多出的 google-ai-ultra 不属于可配置目录）。
 *
 * 本文件不依赖 Node API，前后端共用同一份字段与校验口径。
 */

export class DshConfigError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "DshConfigError";
    this.status = status;
  }
}

export const DSH_PATCH_FILE = "cordis.patch.yml";
export const DSH_CREDENTIALS_FILE = ".credentials.yaml";
export const DSH_PI_AI_ENTRY_ID = "llm-pi-ai";
export const DSH_PI_AI_PLUGIN = "@deepseek-ai/dsh-llm-pi-ai";
export const DSH_DEFAULT_MODEL_ENTRY_ID = "agent-default-model";
export const DSH_DEFAULT_MODEL_PLUGIN = "@deepseek-ai/dsh-agent-default-model";

/** dsh-llm-pi-ai/src/provider.ts：PROTOCOLS 的键，顺序即默认顺序。 */
export const DSH_PI_AI_PROTOCOLS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;
export type DshPiAiProtocol = (typeof DSH_PI_AI_PROTOCOLS)[number];

/** 产品名称取自 DSH 模型设置页 protocolLabel 对应文案；标识符就是写入配置的值。 */
export const DSH_PROTOCOL_LABELS: Record<DshPiAiProtocol, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
  "google-generative-ai": "Gemini API",
};

/** dsh-llm-pi-ai/src/catalog.ts：THINKING_LEVEL_GATE，按档位从低到高。 */
export const DSH_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type DshThinkingLevel = (typeof DSH_THINKING_LEVELS)[number];

/** dsh-client-ui-settings-models/src/client/protocol-rules.ts：GEMINI_LEVELS。 */
export const DSH_GEMINI_LEVELS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

/** dsh-llm-pi-ai/src/catalog.ts：MODALITIES。 */
export const DSH_MODALITIES = ["text", "image"] as const;
export type DshModality = (typeof DSH_MODALITIES)[number];

/** dsh-llm-pi-ai/src/config.ts 的默认值。 */
export const DSH_DEFAULT_CONTEXT_WINDOW = 1_000_000;
export const DSH_DEFAULT_MAX_TOKENS = 128_000;
export const DSH_DEFAULT_INPUT: readonly DshModality[] = ["text"];
export const DSH_DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;
export const DSH_DEFAULT_MAX_REQUEST_IMAGES = 50;
export const DSH_DEFAULT_IMAGE_OFFLOAD_COUNT_QUANTUM = 10;
export const DSH_DEFAULT_REQUEST_IMAGE_BUDGET_COUNT = 20;
export const DSH_DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 2048 * 2048;
export const DSH_DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000;

/**
 * dsh-llm-pi-ai/src/catalog.ts 的 catalogProviderIds（pi-ai 实际 builtinProviders）：
 * 只有这些路由可以省略 api / baseURL / models 并沿用已安装 pi-ai 目录。
 * 注意 provider-data.generated.ts 还列了 google-ai-ultra，但 pi-ai 的
 * builtinProviders() 明确不包含它，因此不能当作可继承目录的路由提供。
 */
export const DSH_CATALOG_PROVIDER_IDS = [
  "amazon-bedrock",
  "ant-ling",
  "anthropic",
  "azure",
  "baseten",
  "cerebras",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "deepseek",
  "fireworks",
  "github-copilot",
  "google",
  "google-vertex",
  "groq",
  "huggingface",
  "kimi-coding",
  "meta",
  "minimax",
  "minimax-cn",
  "mistral",
  "moonshotai",
  "moonshotai-cn",
  "nvidia",
  "openai",
  "openai-codex",
  "opencode",
  "opencode-go",
  "openrouter",
  "qwen-token-plan",
  "qwen-token-plan-cn",
  "qwen-token-plan-individual",
  "qwen-token-plan-individual-cn",
  "radius",
  "together",
  "typesafe",
  "vercel-ai-gateway",
  "xai",
  "xiaomi",
  "xiaomi-token-plan-ams",
  "xiaomi-token-plan-cn",
  "xiaomi-token-plan-sgp",
  "zai",
  "zai-coding-cn",
] as const;

const CATALOG_PROVIDER_SET = new Set<string>(DSH_CATALOG_PROVIDER_IDS);

export function isDshCatalogProvider(id: string): boolean {
  return CATALOG_PROVIDER_SET.has(id);
}

/** dsh-client-ui-settings-models/src/client/CustomProviderCard.tsx：ROUTE_PATTERN。 */
export const DSH_ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** dsh-credentials/src/index.ts：REF_PATTERN（POSIX shell 标识符）。 */
export const DSH_CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isDshCredentialRefName(value: string): boolean {
  return DSH_CREDENTIAL_REF_PATTERN.test(value);
}

/**
 * dsh-client-ui-settings-models/src/client/store.ts 的 deriveKeyRef：
 * 新增供应商输入密钥、但配置里还没有 apiKeyEnv 时，把密钥存到这个约定引用，
 * 并把引用写进 profile。
 */
export function deriveDshKeyRef(provider: string): string {
  return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
}

export type DshPatchRecord = Record<string, unknown>;

export interface DshModelEntry extends DshPatchRecord {
  id?: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
  reasoningEfforts?: false | Record<string, string | null>;
}

export interface DshProviderProfile extends DshPatchRecord {
  apiKeyEnv?: string;
  displayName?: string;
  api?: string;
  baseURL?: string;
  models?: DshModelEntry[];
  [key: string]: unknown;
}

export interface DshCredentialView {
  /** 生效的凭据引用：配置里的 apiKeyEnv，缺省时按 deriveKeyRef 推导。 */
  ref: string;
  /** apiKeyEnv 是否显式写在 profile 里。 */
  explicit: boolean;
  /** 配置未显式引用，当前 ref 由路由键推导。 */
  derived: boolean;
  /** 该 ref 是否已存在于 $DSH_HOME/.credentials.yaml 的 refs 中。 */
  stored: boolean;
  /** 与 DSH maskCredential 同款的只读预览，绝不是明文。 */
  masked?: string;
}

export interface DshProviderView {
  id: string;
  /** 磁盘上的原始 profile（不含任何密钥字面量；DSH 配置只存引用）。 */
  profile: DshProviderProfile;
  /** profile.models 的显式模型列表；省略或空数组在 DSH 语义里等于沿用内置目录。 */
  models: DshModelEntry[];
  /** profile.models 是否给出了非空列表（是否替换内置目录）。 */
  hasExplicitModels: boolean;
  /** 路由键是否是已安装 pi-ai 目录？决定哪些字段可省略。 */
  catalog: boolean;
  credential: DshCredentialView;
}

export interface DshDefaultSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface DshConfigView {
  harness: "dsh";
  /** $DSH_HOME/profiles 下的 profile 名。 */
  profile: string;
  path: string;
  exists: boolean;
  providers: DshProviderView[];
  /** profile 中 agent-default-model 行的配置；缺省沿用 DSH 组合层默认值。 */
  defaultSelection?: DshDefaultSelection;
  /** defaultSelection.provider 在受管 pi-ai 供应商列表里时的 id。 */
  currentProvider?: string;
  /** llm-pi-ai 行本身是否被 disabled。 */
  entryDisabled?: boolean;
  /** 文件解析失败时的错误；此时不写回、不覆盖。 */
  readError?: string;
  credentialsPath?: string;
  /** 凭据库无法解析时的提示；不影响配置文件的读取与编辑。 */
  credentialsError?: string;
}

export interface DshRawConfigView {
  path: string;
  exists: boolean;
  /** 磁盘原文逐字节返回（与 Kimi Code 原始配置面板同款审计用途）。 */
  content: string;
  mtimeMs?: number;
  size?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname !== ""
    );
  } catch {
    return false;
  }
}

function validateReasoningEfforts(
  modelId: string,
  value: unknown,
  routeApi: string | undefined,
): string | undefined {
  if (value === undefined || value === false) return undefined;
  if (!isRecord(value) || Array.isArray(value)) {
    return `模型「${modelId}」的 reasoningEfforts 必须是 false 或档位映射`;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) {
    return `模型「${modelId}」的 reasoningEfforts 不能为空；非推理模型请设为 false，继承目录能力请删除该字段`;
  }
  for (const [level, wire] of entries) {
    if (!(DSH_THINKING_LEVELS as readonly string[]).includes(level)) {
      return `模型「${modelId}」的 reasoningEfforts 含未知档位「${level}」；可用档位：${DSH_THINKING_LEVELS.join("、")}`;
    }
    if (typeof wire === "string" && wire.length === 0) {
      return `模型「${modelId}」的 reasoningEfforts.${level} 不能是空字符串`;
    }
    if (wire !== null && typeof wire !== "string") {
      return `模型「${modelId}」的 reasoningEfforts.${level} 必须是字符串${level === "off" ? "或留空" : ""}`;
    }
    if (wire === null && level !== "off") {
      return `模型「${modelId}」的 reasoningEfforts.${level} 必须填写要发送给端点的值；只有 off 可以留空`;
    }
  }
  if (!entries.some(([level]) => level !== "off")) {
    return `模型「${modelId}」的 reasoningEfforts 至少需要一个 off 以外的思考档位；非推理模型请设为 false`;
  }
  // protocol-rules.ts：Gemini 协议只接受固定的 minimal/low/medium/high/xhigh，且值必须与档位同名。
  if (routeApi === "google-generative-ai") {
    for (const [level, wire] of entries) {
      if (
        !(DSH_GEMINI_LEVELS as readonly string[]).includes(level) ||
        wire !== level
      ) {
        return `模型「${modelId}」使用 Gemini API 时，reasoningEfforts 只能声明 ${DSH_GEMINI_LEVELS.join("、")}，且每个档位的 API 值必须与档位同名`;
      }
    }
  }
  return undefined;
}

function validateModelFields(
  provider: string,
  entry: unknown,
  routeApi: string | undefined,
  options: { requireId: boolean; index?: number; overrideId?: string },
): string | undefined {
  const label =
    options.overrideId !== undefined
      ? `modelOverrides.${options.overrideId}`
      : `第 ${(options.index ?? 0) + 1} 个模型`;
  if (!isRecord(entry)) return `${label} 必须是对象`;
  const id =
    options.overrideId !== undefined
      ? options.overrideId
      : typeof entry.id === "string"
        ? entry.id.trim()
        : "";
  if (options.overrideId === undefined && "id" in entry && typeof entry.id !== "string") {
    return `${label} 的 id 必须是字符串`;
  }
  if (options.requireId && options.overrideId === undefined && id === "") {
    return `${label}缺少模型 ID`;
  }
  if (options.overrideId !== undefined && "id" in entry) {
    return `modelOverrides.${options.overrideId} 不应再写 id（id 是字典键）`;
  }
  const modelLabel = `模型「${id || options.overrideId || (options.index ?? 0) + 1}」`;
  if (entry.name !== undefined && (typeof entry.name !== "string" || entry.name.length === 0)) {
    return `${modelLabel}的 name 必须是非空字符串`;
  }
  for (const key of ["contextWindow", "maxTokens"] as const) {
    if (entry[key] !== undefined && !isPositiveSafeInteger(entry[key])) {
      return `${modelLabel}的 ${key} 必须是正整数`;
    }
  }
  if (entry.input !== undefined) {
    if (!Array.isArray(entry.input)) return `${modelLabel}的 input 必须是数组`;
    for (const modality of entry.input) {
      if (typeof modality !== "string" || !(DSH_MODALITIES as readonly string[]).includes(modality)) {
        return `${modelLabel}的 input 只能包含 ${DSH_MODALITIES.join("、")}`;
      }
    }
  }
  if (entry.reasoningEfforts !== undefined) {
    const failure = validateReasoningEfforts(
      id || options.overrideId || String((options.index ?? 0) + 1),
      entry.reasoningEfforts,
      routeApi,
    );
    if (failure !== undefined) return failure;
  }
  if (entry.compat !== undefined && !isRecord(entry.compat)) {
    return `${modelLabel}的 compat 必须是对象`;
  }
  if (entry.compat !== undefined) {
    const compatFailure = validateCompat(entry.compat, routeApi);
    if (compatFailure !== undefined) {
      return `${modelLabel}的 compat 无效：${compatFailure}`;
    }
  }
  return undefined;
}

/**
 * 校验一个 llm-pi-ai 供应商 profile，口径对齐 dsh-llm-pi-ai 的 Config schema、
 * resolveProfiles 与 resolveRouteModels（写配置走 strict）。返回第一条错误，undefined 表示通过。
 */
export function validateDshProviderProfile(
  id: string,
  profileInput: unknown,
  options: { allowLegacyRouteId?: boolean } = {},
): string | undefined {
  const route = id.trim();
  if (route === "") return "请填写供应商路由键（Provider ID）";
  if (route !== id) return "供应商路由键首尾不能有空白";
  if (!isRecord(profileInput) || Array.isArray(profileInput)) {
    return "供应商 profile 必须是对象";
  }
  const profile = profileInput as DshProviderProfile;
  if (!options.allowLegacyRouteId && !DSH_ROUTE_PATTERN.test(route)) {
    return "Provider ID 只能是小写字母、数字与连字符，且以字母开头（如 acme-gateway）";
  }
  // config.ts rejectRemovedFields 与 resolveProfiles 的迁移拒绝项。
  if ("provider" in profile) {
    return `供应商「${route}」不应再在 profile 内写 provider；provider 已移到 providers 字典键`;
  }
  if ("maxRetries" in profile || "maxRetryDelayMs" in profile) {
    return `供应商「${route}」的 maxRetries / maxRetryDelayMs 已移除；重试由 retryPolicy 配置`;
  }
  if ("imageTargetBytes" in profile) {
    return `供应商「${route}」的 imageTargetBytes 不可配置；pi 以请求的单图上限为目标`;
  }
  if ("maxImageBytes" in profile) {
    return `供应商「${route}」应使用 requestImageMaxBytes 设置单图上限，maxImageBytes 是内部字段`;
  }

  if (profile.apiKeyEnv !== undefined) {
    if (
      typeof profile.apiKeyEnv !== "string" ||
      !isDshCredentialRefName(profile.apiKeyEnv)
    ) {
      return "凭据引用 apiKeyEnv 必须匹配 POSIX 环境变量名（字母或下划线开头，仅字母、数字、下划线）";
    }
  }
  if (profile.displayName !== undefined && !isNonEmptyString(profile.displayName)) {
    return "显示名称 displayName 不能为空字符串；留空请删除该字段";
  }
  if (
    profile.api !== undefined &&
    (typeof profile.api !== "string" ||
      !(DSH_PI_AI_PROTOCOLS as readonly string[]).includes(profile.api))
  ) {
    return `不支持的 API 协议；可用协议：${DSH_PI_AI_PROTOCOLS.join("、")}`;
  }
  if (profile.baseURL !== undefined) {
    if (!isNonEmptyString(profile.baseURL)) return "Base URL 不能为空字符串；留空请删除该字段";
    if (!isHttpUrl(profile.baseURL)) return "Base URL 必须是有效的 HTTP(S) 地址";
  }
  if (profile.headers !== undefined) {
    if (!isRecord(profile.headers)) return "headers 必须是字符串映射";
    for (const [name, value] of Object.entries(profile.headers)) {
      if (typeof value !== "string") return `请求头 ${name} 的值必须是字符串`;
      try {
        new Headers([[name, value]]);
      } catch {
        return `请求头 ${name} 的格式对 Fetch 无效`;
      }
    }
  }
  if (profile.compat !== undefined) {
    if (!isRecord(profile.compat)) return "路由级 compat 必须是对象";
    const compatFailure = validateCompat(profile.compat, profile.api);
    if (compatFailure !== undefined) {
      return `路由级 compat 无效：${compatFailure}`;
    }
  }
  if (profile.reasoning !== undefined) {
    if (
      typeof profile.reasoning !== "string" ||
      !(DSH_THINKING_LEVELS as readonly string[]).includes(profile.reasoning)
    ) {
      return `路由级 reasoning 必须是 ${DSH_THINKING_LEVELS.join("、")} 之一`;
    }
  }
  if (profile.cacheRetention !== undefined && !["none", "short", "long"].includes(profile.cacheRetention as string)) {
    return "cacheRetention 只能是 none、short 或 long";
  }
  if (
    profile.transport !== undefined &&
    !["sse", "websocket", "websocket-cached", "auto"].includes(profile.transport as string)
  ) {
    return "transport 只能是 sse、websocket、websocket-cached 或 auto";
  }
  for (const key of ["timeoutMs", "websocketConnectTimeoutMs"] as const) {
    if (profile[key] !== undefined && !isNonNegativeSafeInteger(profile[key])) {
      return `${key} 必须是非负整数`;
    }
  }
  if (profile.streamIdleTimeoutMs !== undefined) {
    const value = profile.streamIdleTimeoutMs;
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value <= 0 ||
      value > 2_147_483_647
    ) {
      return "streamIdleTimeoutMs 必须是正数，且不超过 2147483647";
    }
  }
  for (const key of [
    "defaultContextWindow",
    "defaultMaxTokens",
    "maxRequestImageBytes",
    "maxRequestImages",
    "imageOffloadCountQuantum",
    "requestImageBudgetCount",
    "requestImagePixelBudget",
    "requestImageMaxDimension",
    "requestImageMaxBytes",
  ] as const) {
    if (profile[key] !== undefined && !isPositiveSafeInteger(profile[key])) {
      return `${key} 必须是正整数`;
    }
  }
  if (profile.defaultInput !== undefined) {
    if (!Array.isArray(profile.defaultInput) || profile.defaultInput.length === 0) {
      return "defaultInput 必须是非空数组，元素只能是 text、image";
    }
    for (const modality of profile.defaultInput) {
      if (typeof modality !== "string" || !(DSH_MODALITIES as readonly string[]).includes(modality)) {
        return "defaultInput 只能包含 text、image";
      }
    }
  }
  if (profile.thinkingBudgets !== undefined) {
    if (!isRecord(profile.thinkingBudgets)) return "thinkingBudgets 必须是对象";
    for (const [level, value] of Object.entries(profile.thinkingBudgets)) {
      if (!["minimal", "low", "medium", "high"].includes(level)) {
        return `thinkingBudgets 含未知键 ${level}`;
      }
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return `thinkingBudgets.${level} 必须是数字`;
      }
    }
  }
  if (profile.retryPolicy !== undefined && !isRecord(profile.retryPolicy)) {
    return "retryPolicy 必须是对象";
  }

  // resolveProfiles 的图文预算联动约束。
  const maxImageBytes = (profile.maxRequestImageBytes as number | undefined) ??
    DSH_DEFAULT_MAX_REQUEST_IMAGE_BYTES;
  const budgetCount = (profile.requestImageBudgetCount as number | undefined) ??
    DSH_DEFAULT_REQUEST_IMAGE_BUDGET_COUNT;
  if (budgetCount > Math.floor(maxImageBytes / 4)) {
    return `maxRequestImageBytes 必须至少为 requestImageBudgetCount 的 4 倍（当前 ${maxImageBytes} / ${budgetCount}）`;
  }
  const maxImages = (profile.maxRequestImages as number | undefined) ??
    DSH_DEFAULT_MAX_REQUEST_IMAGES;
  if (
    typeof profile.imageOffloadCountQuantum === "number" &&
    profile.imageOffloadCountQuantum > maxImages
  ) {
    return "imageOffloadCountQuantum 不能大于 maxRequestImages";
  }

  const catalogRoute = isDshCatalogProvider(route);
  if (profile.models !== undefined) {
    if (!Array.isArray(profile.models)) return "models 必须是数组";
    if (!catalogRoute && profile.models.length === 0) {
      return `自定义供应商「${route}」至少需要声明 1 个模型；内置目录路由可省略 models 以继承目录`;
    }
  }
  if (!catalogRoute) {
    if (profile.api === undefined) {
      return `自定义供应商「${route}」必须声明 api 协议（${DSH_PI_AI_PROTOCOLS.join("、")}）`;
    }
    if (profile.baseURL === undefined) {
      return `自定义供应商「${route}」必须声明 baseURL`;
    }
    if (!Array.isArray(profile.models) || profile.models.length === 0) {
      return `自定义供应商「${route}」的 models 必须是非空数组`;
    }
  }

  if (Array.isArray(profile.models)) {
    const seen = new Set<string>();
    for (let index = 0; index < profile.models.length; index += 1) {
      const entry = profile.models[index];
      const failure = validateModelFields(route, entry, profile.api, {
        requireId: true,
        index,
      });
      if (failure !== undefined) return failure;
      const modelId = (entry as DshModelEntry).id?.trim() ?? "";
      if (seen.has(modelId)) return `模型 ID「${modelId}」重复`;
      seen.add(modelId);
    }
  }

  if (profile.modelOverrides !== undefined) {
    if (!isRecord(profile.modelOverrides)) return "modelOverrides 必须是对象";
    const overrideIds = Object.keys(profile.modelOverrides);
    if (overrideIds.length > 0) {
      if (!catalogRoute) {
        return `自定义供应商「${route}」不能在 modelOverrides 里声明模型；请写进 models 列表`;
      }
      if (Array.isArray(profile.models) && profile.models.length > 0) {
        return "modelOverrides 不能与显式 models 列表同时使用；显式 models 已整体替换目录";
      }
      for (const overrideId of overrideIds) {
        if (overrideId.length === 0) return "modelOverrides 的模型 ID 不能为空";
        const failure = validateModelFields(
          route,
          profile.modelOverrides[overrideId],
          profile.api,
          { requireId: false, overrideId },
        );
        if (failure !== undefined) return failure;
      }
    }
  }
  return undefined;
}

/** dsh-client-ui-settings-models/src/client/store.ts + protocol-rules.ts。 */
export function needsDshApiKey(protocol: string | undefined): boolean {
  return protocol === "google-generative-ai";
}

/**
 * 模型是否只能声明受协议限制的推理档位（Gemini 固定档位同名值）。
 * 只有路由已显式声明 google-generative-ai 时才能确定；内置目录未覆盖协议的模型
 * 由 pi-ai 目录各自决定，面板不擅自收窄。
 */
export function dshReasoningLevelsFor(
  protocol: string | undefined,
): { levels: readonly string[]; fixedValues: boolean } {
  if (protocol === "google-generative-ai") {
    return { levels: DSH_GEMINI_LEVELS, fixedValues: true };
  }
  return { levels: DSH_THINKING_LEVELS, fixedValues: false };
}

// ── dsh-llm-pi-ai/src/config.ts compatProfile 与 catalog.ts COMPAT_GATES ──

/** catalog.ts 中各协议 gate 标记为 'offer' 的字段；withheld 字段与未知字段一律拒绝。 */
const DSH_COMPAT_GATES: Readonly<Record<string, ReadonlySet<string>>> = {
  "openai-completions": new Set([
    "supportsStore",
    "supportsDeveloperRole",
    "supportsReasoningEffort",
    "supportsUsageInStreaming",
    "supportsFinishReason",
    "maxTokensField",
    "requiresToolResultName",
    "requiresAssistantAfterToolResult",
    "requiresNonNullAssistantContent",
    "requiresToolsWithToolHistory",
    "requiresThinkingAsText",
    "requiresReasoningContentOnAssistantMessages",
    "thinkingFormat",
    "chatTemplateKwargs",
    "chatTemplateArgs",
    "supportsThinkingTokenBudget",
    "thinkingTokenBudgetField",
    "vllmPriority",
    "supportsStrictMode",
    "cacheControlFormat",
    "promptCacheKeyMode",
    "supportsLongCacheRetention",
  ]),
  "openai-responses": new Set([
    "supportsDeveloperRole",
    "supportsMaxOutputTokens",
    "supportsStrictMode",
    "promptCacheKeyMode",
    "supportsLongCacheRetention",
  ]),
  "anthropic-messages": new Set([
    "supportsEagerToolInputStreaming",
    "supportsLongCacheRetention",
    "supportsCacheControlOnTools",
    "supportsTemperature",
    "forceAdaptiveThinking",
    "allowEmptySignature",
    "supportsStrictTools",
    "supportsMessageThreads",
    "supportsMidConvoSystemMessages",
    "supportsMidConvoToolChanges",
  ]),
  "google-generative-ai": new Set(["supportsStrictMode"]),
};

const DSH_COMPAT_BOOLEAN_FIELDS = new Set([
  "supportsStore",
  "supportsDeveloperRole",
  "supportsReasoningEffort",
  "supportsUsageInStreaming",
  "supportsFinishReason",
  "requiresToolResultName",
  "requiresAssistantAfterToolResult",
  "requiresNonNullAssistantContent",
  "requiresToolsWithToolHistory",
  "requiresThinkingAsText",
  "requiresReasoningContentOnAssistantMessages",
  "supportsThinkingTokenBudget",
  "supportsMaxOutputTokens",
  "supportsStrictMode",
  "supportsLongCacheRetention",
  "supportsEagerToolInputStreaming",
  "supportsCacheControlOnTools",
  "supportsTemperature",
  "forceAdaptiveThinking",
  "allowEmptySignature",
  "supportsStrictTools",
  "supportsMessageThreads",
  "supportsMidConvoSystemMessages",
  "supportsMidConvoToolChanges",
]);

const DSH_MAX_TOKENS_FIELDS = ["max_completion_tokens", "max_tokens"] as const;
const DSH_THINKING_FORMATS = [
  "openai",
  "deepseek",
  "openrouter",
  "together",
  "baseten",
  "zai",
  "qwen",
  "chat-template",
  "qwen-chat-template",
  "string-thinking",
  "ant-ling",
] as const;
const DSH_THINKING_TOKEN_BUDGET_FIELDS = [
  "thinking_token_budget",
  "thinking_budget",
  "thinking_budget_tokens",
] as const;
const DSH_CACHE_CONTROL_FORMATS = ["anthropic"] as const;
const DSH_PROMPT_CACHE_KEY_MODES = ["auto", "enabled", "disabled"] as const;
const DSH_CHAT_TEMPLATE_VARS = [
  "thinking.enabled",
  "thinking.effort",
  "thinking.budget",
] as const;

const DSH_ALL_OFFERED_COMPAT_FIELDS = new Set(
  Object.values(DSH_COMPAT_GATES).flatMap((fields) => [...fields]),
);

function validateChatTemplateDict(value: unknown): string | undefined {
  if (!isRecord(value) || Array.isArray(value)) return "必须是对象";
  for (const item of Object.values(value)) {
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "boolean" ||
      (typeof item === "number" && Number.isFinite(item))
    ) {
      continue;
    }
    if (isRecord(item) && !Array.isArray(item)) {
      if (
        typeof item.$var !== "string" ||
        !(DSH_CHAT_TEMPLATE_VARS as readonly string[]).includes(item.$var)
      ) {
        return "占位符的 $var 必须是 thinking.enabled / thinking.effort / thinking.budget";
      }
      if (item.omitWhenOff !== undefined && typeof item.omitWhenOff !== "boolean") {
        return "占位符的 omitWhenOff 必须是布尔值";
      }
      continue;
    }
    return "每个值只能是字符串、数字、布尔、null 或 { $var, omitWhenOff? } 占位符";
  }
  return undefined;
}

/**
 * 校验 compat 开关。对齐 catalog.ts assertOfferedCompatFields（未知/withheld/无值拒绝）
 * 与 config.ts compatProfile 的类型；路由已显式声明 api（或模型所在路由的 api）时，
 * 再按 COMPAT_GATES 拒绝该协议不接受的开关。目录路由未显式声明 api 时协议由内置目录
 * 逐模型决定，面板不擅自按猜测的协议收窄，但名字与值类型仍严格校验。
 */
function validateCompat(
  value: unknown,
  protocol: string | undefined,
): string | undefined {
  if (!isRecord(value) || Array.isArray(value)) return "必须是对象";
  for (const [field, fieldValue] of Object.entries(value)) {
    if (!DSH_ALL_OFFERED_COMPAT_FIELDS.has(field)) {
      return `含未知或未开放配置的 compat 字段「${field}」`;
    }
    if (fieldValue === null || fieldValue === undefined) {
      return `compat.${field} 没有值；请给出值，或删除该键以沿用目录/自动检测`;
    }
    if (protocol !== undefined && !DSH_COMPAT_GATES[protocol]?.has(field)) {
      return `当前 API 协议「${protocol}」不接受 compat.${field}`;
    }
    if (DSH_COMPAT_BOOLEAN_FIELDS.has(field)) {
      if (typeof fieldValue !== "boolean") return `compat.${field} 必须是布尔值`;
      continue;
    }
    if (field === "maxTokensField") {
      if (
        typeof fieldValue !== "string" ||
        !(DSH_MAX_TOKENS_FIELDS as readonly string[]).includes(fieldValue)
      ) {
        return `compat.maxTokensField 只能是 ${DSH_MAX_TOKENS_FIELDS.join(" 或 ")}`;
      }
      continue;
    }
    if (field === "thinkingFormat") {
      if (
        typeof fieldValue !== "string" ||
        !(DSH_THINKING_FORMATS as readonly string[]).includes(fieldValue)
      ) {
        return `compat.thinkingFormat 不受支持；可用值：${DSH_THINKING_FORMATS.join("、")}`;
      }
      continue;
    }
    if (field === "thinkingTokenBudgetField") {
      if (
        typeof fieldValue !== "string" ||
        !(DSH_THINKING_TOKEN_BUDGET_FIELDS as readonly string[]).includes(fieldValue)
      ) {
        return `compat.thinkingTokenBudgetField 只能是 ${DSH_THINKING_TOKEN_BUDGET_FIELDS.join("、")}`;
      }
      continue;
    }
    if (field === "cacheControlFormat") {
      if (
        typeof fieldValue !== "string" ||
        !(DSH_CACHE_CONTROL_FORMATS as readonly string[]).includes(fieldValue)
      ) {
        return "compat.cacheControlFormat 只能是 anthropic";
      }
      continue;
    }
    if (field === "promptCacheKeyMode") {
      if (
        typeof fieldValue !== "string" ||
        !(DSH_PROMPT_CACHE_KEY_MODES as readonly string[]).includes(fieldValue)
      ) {
        return `compat.promptCacheKeyMode 只能是 ${DSH_PROMPT_CACHE_KEY_MODES.join("、")}`;
      }
      continue;
    }
    if (field === "vllmPriority") {
      if (typeof fieldValue !== "number" || !Number.isSafeInteger(fieldValue)) {
        return "compat.vllmPriority 必须是整数";
      }
      continue;
    }
    if (field === "chatTemplateKwargs" || field === "chatTemplateArgs") {
      const failure = validateChatTemplateDict(fieldValue);
      if (failure !== undefined) return `compat.${field} ${failure}`;
    }
  }
  return undefined;
}

/** 仅用于 UI 提示：模型继承输入模态时的回退值（模型自身 input → 路由 defaultInput → text）。 */
export function dshFallbackInput(
  defaultInput: unknown,
): DshModality[] {
  if (Array.isArray(defaultInput)) {
    const picked = defaultInput.filter(
      (item): item is DshModality =>
        typeof item === "string" &&
        (DSH_MODALITIES as readonly string[]).includes(item),
    );
    if (picked.length > 0) return Array.from(new Set(picked));
  }
  return [...DSH_DEFAULT_INPUT];
}

const ENV_LINE = /^[A-Z][A-Z0-9_]*=[^=]/;

function isQuoted(value: string): boolean {
  const first = value[0];
  if (first !== '"' && first !== "'" && first !== "`") return false;
  return value.length > 1 && value.endsWith(first);
}

export type DshApiKeyDraftFailure = "blank" | "illegal";

/**
 * 对齐 dsh-client-ui-settings-models/src/client/apiKey.ts 的 apiKeyFailure。
 * 空字符串表示“不输入新密钥”，不是错误；仅空白或整行 NAME=value、引号包裹等非法输入报错。
 */
export function dshApiKeyDraftFailure(
  draft: string,
): DshApiKeyDraftFailure | undefined {
  if (draft.length === 0) return undefined;
  const value = draft.trim();
  if (value.length === 0) return "blank";
  if (ENV_LINE.test(value) || isQuoted(value)) return "illegal";
  if (!/^[\x21-\x7E]+$/.test(value)) return "illegal";
  return undefined;
}

/** dsh-credentials-local/src/index.ts 的 maskCredential，按 Unicode 码点处理。 */
export function maskDshCredential(value: string): string {
  const chars = Array.from(value);
  const providerEnd = chars.findIndex((char) => char === "-" || char === "_") + 1;
  const hidden = chars.length - providerEnd - 5 - 4;
  return hidden < 8
    ? "•".repeat(chars.length)
    : `${chars.slice(0, providerEnd + 5).join("")}${"•".repeat(hidden)}${chars.slice(-4).join("")}`;
}
