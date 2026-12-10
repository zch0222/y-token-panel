/**
 * 模型预设：与具体 harness 无关的模型元数据 —— 上下文/输出上限、工具与多模态
 * 能力、思考模式与档位、接口协议，外加一份「按模型名称匹配」的规则。
 *
 * 这是各 harness 配置的公共来源：适配器（见 preset-adapters.ts）把通用结构翻译成
 * 各自的模型配置（如 Kimi Code 的 [models.<alias>]），反过来也能把某个 harness 里
 * 已有的模型配置收拢成预设。本文件只放类型、归一化/校验与匹配的纯逻辑，不碰文件
 * 系统，服务端路由与客户端组件共用同一份实现（口径只有一处）。
 *
 * 存储：~/.y-token-panel/model-presets.json（见 model-presets-store.ts）。
 */

export const MODEL_PRESET_FILE_VERSION = 1;

export const MODEL_PRESET_MODALITIES = ["image", "video", "audio"] as const;
export type ModelPresetModality = (typeof MODEL_PRESET_MODALITIES)[number];

/**
 * 接口协议的中立名称。各 harness 的叫法不同（Kimi Code 叫 openai /
 * openai_responses，Codex 叫 chat / responses…），映射写在各自的适配器里。
 */
export const MODEL_PRESET_PROTOCOLS = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "google-generate-content",
] as const;
export type ModelPresetProtocol = (typeof MODEL_PRESET_PROTOCOLS)[number];

export const MODEL_PRESET_PROTOCOL_LABELS: Record<ModelPresetProtocol, string> = {
  "openai-chat": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
  "google-generate-content": "Google Gemini",
};

export const MODEL_PRESET_REASONING_MODES = [
  "none",
  "switchable",
  "always",
] as const;
export type ModelPresetReasoningMode =
  (typeof MODEL_PRESET_REASONING_MODES)[number];

export const MODEL_PRESET_REASONING_MODE_LABELS: Record<
  ModelPresetReasoningMode,
  string
> = {
  none: "不支持思考",
  switchable: "可开关思考",
  always: "始终思考",
};

/** 字段长度上限：预设文件可能被手改，也避免把整段配置误粘进单个字段。 */
export const MODEL_PRESET_NAME_MAX_LENGTH = 100;
export const MODEL_PRESET_VENDOR_MAX_LENGTH = 60;
export const MODEL_PRESET_NOTE_MAX_LENGTH = 500;
export const MODEL_PRESET_MATCH_RULES_MAX_ITEMS = 50;
export const MODEL_PRESET_MATCH_RULE_MAX_LENGTH = 200;
export const MODEL_PRESET_LEVELS_MAX_ITEMS = 20;
export const MODEL_PRESET_LEVEL_MAX_LENGTH = 40;

export interface ModelPresetLimits {
  /** 上下文窗口（tokens）。 */
  context: number;
  /** 最大输入（tokens）；缺省由 harness 自己推断。 */
  input?: number;
  /** 最大输出（tokens）；缺省由 harness 自己推断。 */
  output?: number;
}

export interface ModelPresetCapabilities {
  /** 是否支持工具调用。 */
  tools: boolean;
  /** 文本之外支持的输入模态（文本恒有，不列）。 */
  input: ModelPresetModality[];
}

export interface ModelPresetReasoning {
  /** none = 不支持思考；switchable = 可开关；always = 始终思考。 */
  mode: ModelPresetReasoningMode;
  /** 支持的思考强度档位（各协议的自由字符串，如 low / medium / high / max）。 */
  levels: string[];
  /** 默认档位。 */
  defaultLevel?: string;
  /** 「关闭思考」对应的档位值（部分协议用 none / off 表示）。 */
  offLevel?: string;
}

/** Kimi Code 专属补充：通用结构表达不了、但要写进 [models.<alias>] 的内容。 */
export interface ModelPresetKcodeOverride {
  /** 追加进 capabilities 的能力词（如 dynamically_loaded_tools）。 */
  capabilities?: string[];
  /** 原样写入 [models.<alias>] 的其他字段；provider / model / 凭证字段会被忽略。 */
  fields?: Record<string, unknown>;
}

export interface ModelPresetHarnessOverrides {
  kcode?: ModelPresetKcodeOverride;
  /** 预留给后续 harness：面板不认识的键原样保留，不因读写而丢失。 */
  [harness: string]: unknown;
}

/** 用户可编辑的部分（新建 / 更新 / 导入的入参）；id 与时间戳由存储层维护。 */
export interface ModelPresetInput {
  name: string;
  /** 厂商（可选，仅用于列表展示与筛选）。 */
  vendor?: string;
  note?: string;
  /** 停用后不参与自动匹配，仍可手动选择。 */
  enabled: boolean;
  /** 模型 ID 匹配规则：大小写不敏感，支持 * 与 ?；留空 = 按名称精确匹配。 */
  match: string[];
  limits: ModelPresetLimits;
  capabilities: ModelPresetCapabilities;
  reasoning: ModelPresetReasoning;
  /** 缺省 = 跟随 harness 里供应商的默认协议。 */
  protocol?: ModelPresetProtocol;
  harness?: ModelPresetHarnessOverrides;
}

export interface ModelPreset extends ModelPresetInput {
  id: string;
  createdAt: number;
  updatedAt: number;
}

export interface ModelPresetFile {
  version: number;
  presets: ModelPreset[];
}

// ── harness 模型与预设的关联 ─────────────────────────────────

/**
 * harness 里某个模型的预设匹配方式。auto 是缺省值（不落盘）：
 * 「手动选择」与「不使用」才需要记住，否则重新打开页面就只剩按名称匹配的结果。
 */
export const MODEL_PRESET_MODES = ["auto", "manual", "none"] as const;
export type ModelPresetMode = (typeof MODEL_PRESET_MODES)[number];

export const MODEL_PRESET_MODE_LABELS: Record<ModelPresetMode, string> = {
  auto: "自动匹配",
  manual: "手动选择",
  none: "不使用",
};

export type ModelPresetBinding =
  | { mode: "manual"; presetId: string }
  | { mode: "none" };

export function modelPresetModeOf(
  binding: ModelPresetBinding | undefined,
): ModelPresetMode {
  return binding?.mode ?? "auto";
}

/** 形状不合法返回 null（接口入参据此报 400，文件里的坏条目据此丢弃）。 */
export function parseModelPresetBinding(raw: unknown): ModelPresetBinding | null {
  if (!isTable(raw)) return null;
  if (raw.mode === "none") return { mode: "none" };
  if (raw.mode === "manual" && typeof raw.presetId === "string") {
    const presetId = raw.presetId.trim();
    if (presetId !== "") return { mode: "manual", presetId };
  }
  return null;
}

// ── 归一化与校验 ─────────────────────────────────────────────

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function textList(
  value: unknown,
  maxItems: number,
  maxLength: number,
): string[] {
  if (!Array.isArray(value)) return [];
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, maxLength);
    if (trimmed !== "" && !items.includes(trimmed)) items.push(trimmed);
    if (items.length >= maxItems) break;
  }
  return items;
}

/** 正的安全整数才算有效；其余一律视为「未设置」，交给校验报错。 */
function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function isModelPresetProtocol(value: unknown): value is ModelPresetProtocol {
  return (
    typeof value === "string" &&
    (MODEL_PRESET_PROTOCOLS as readonly string[]).includes(value)
  );
}

function isModelPresetReasoningMode(
  value: unknown,
): value is ModelPresetReasoningMode {
  return (
    typeof value === "string" &&
    (MODEL_PRESET_REASONING_MODES as readonly string[]).includes(value)
  );
}

/** 匹配规则统一小写保存：比较本来就不分大小写，落盘前归一免得出现仅大小写不同的重复规则。 */
function normalizeMatchRules(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const rules: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const rule = item
      .trim()
      .toLowerCase()
      .slice(0, MODEL_PRESET_MATCH_RULE_MAX_LENGTH);
    if (rule !== "" && !rules.includes(rule)) rules.push(rule);
    if (rules.length >= MODEL_PRESET_MATCH_RULES_MAX_ITEMS) break;
  }
  return rules;
}

function normalizeLimits(raw: unknown): ModelPresetLimits {
  const value = isTable(raw) ? raw : {};
  const limits: ModelPresetLimits = {
    context: positiveInteger(value.context) ?? 0,
  };
  const input = positiveInteger(value.input);
  const output = positiveInteger(value.output);
  if (input !== undefined) limits.input = input;
  if (output !== undefined) limits.output = output;
  return limits;
}

function normalizeCapabilities(raw: unknown): ModelPresetCapabilities {
  const value = isTable(raw) ? raw : {};
  const declared = Array.isArray(value.input)
    ? value.input
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().toLowerCase())
    : [];
  return {
    tools: value.tools === true,
    // 按固定顺序输出，且只保留词表内的模态。
    input: MODEL_PRESET_MODALITIES.filter((modality) =>
      declared.includes(modality),
    ),
  };
}

function normalizeReasoning(raw: unknown): ModelPresetReasoning {
  const value = isTable(raw) ? raw : {};
  const mode = isModelPresetReasoningMode(value.mode) ? value.mode : "none";
  // 不支持思考的模型没有档位可言，档位字段一并清空，避免适配器写出自相矛盾的配置。
  if (mode === "none") return { mode, levels: [] };
  const reasoning: ModelPresetReasoning = {
    mode,
    levels: textList(
      value.levels,
      MODEL_PRESET_LEVELS_MAX_ITEMS,
      MODEL_PRESET_LEVEL_MAX_LENGTH,
    ),
  };
  const defaultLevel = text(value.defaultLevel, MODEL_PRESET_LEVEL_MAX_LENGTH);
  const offLevel = text(value.offLevel, MODEL_PRESET_LEVEL_MAX_LENGTH);
  if (defaultLevel !== "") reasoning.defaultLevel = defaultLevel;
  if (offLevel !== "") reasoning.offLevel = offLevel;
  return reasoning;
}

/**
 * 永远不该进入预设库的键：预设是可分享、可跨 harness 复用的数据，
 * 凭证与实例归属（哪个供应商、真实模型 ID）留在各 harness 自己的配置里。
 */
const PRESET_FORBIDDEN_FIELD_KEYS = new Set([
  "provider",
  "model",
  "api_key",
  "api_key_env",
  "has_api_key",
  "api_key_masked",
]);

export function isPresetForbiddenField(key: string): boolean {
  return PRESET_FORBIDDEN_FIELD_KEYS.has(key);
}

export function stripPresetForbiddenFields(
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(([key]) => !isPresetForbiddenField(key)),
  );
}

function normalizeHarnessOverrides(
  raw: unknown,
): ModelPresetHarnessOverrides | undefined {
  if (!isTable(raw)) return undefined;
  const overrides: ModelPresetHarnessOverrides = {};
  for (const [harness, value] of Object.entries(raw)) {
    if (harness !== "kcode") overrides[harness] = value;
  }
  if (isTable(raw.kcode)) {
    const kcode: ModelPresetKcodeOverride = {};
    const capabilities = textList(raw.kcode.capabilities, 20, 60);
    if (capabilities.length > 0) kcode.capabilities = capabilities;
    if (isTable(raw.kcode.fields)) {
      const fields = stripPresetForbiddenFields(raw.kcode.fields);
      if (Object.keys(fields).length > 0) kcode.fields = fields;
    }
    if (Object.keys(kcode).length > 0) overrides.kcode = kcode;
  }
  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

/** 把任意 JSON 收拢成规范形状；形状不对的字段回落为空值，是否可保存由校验决定。 */
export function normalizeModelPresetInput(raw: unknown): ModelPresetInput {
  const value = isTable(raw) ? raw : {};
  const input: ModelPresetInput = {
    name: text(value.name, MODEL_PRESET_NAME_MAX_LENGTH),
    enabled: value.enabled !== false,
    match: normalizeMatchRules(value.match),
    limits: normalizeLimits(value.limits),
    capabilities: normalizeCapabilities(value.capabilities),
    reasoning: normalizeReasoning(value.reasoning),
  };
  const vendor = text(value.vendor, MODEL_PRESET_VENDOR_MAX_LENGTH);
  const note = text(value.note, MODEL_PRESET_NOTE_MAX_LENGTH);
  if (vendor !== "") input.vendor = vendor;
  if (note !== "") input.note = note;
  if (isModelPresetProtocol(value.protocol)) input.protocol = value.protocol;
  const harness = normalizeHarnessOverrides(value.harness);
  if (harness !== undefined) input.harness = harness;
  return input;
}

/** 返回给用户看的错误文案；null 表示可以保存。入参应是归一化之后的结构。 */
export function validateModelPresetInput(
  input: ModelPresetInput,
): string | null {
  if (input.name === "") return "请填写预设名称";
  if (
    !Number.isSafeInteger(input.limits.context) ||
    input.limits.context <= 0
  ) {
    return "最大上下文必须是正整数";
  }
  const optionalSizes: Array<[string, number | undefined]> = [
    ["最大输入", input.limits.input],
    ["最大输出", input.limits.output],
  ];
  for (const [label, size] of optionalSizes) {
    if (size !== undefined && (!Number.isSafeInteger(size) || size <= 0)) {
      return `${label}必须是正整数`;
    }
  }
  const { levels, defaultLevel } = input.reasoning;
  if (
    defaultLevel !== undefined &&
    levels.length > 0 &&
    !levels.includes(defaultLevel)
  ) {
    return `默认档位「${defaultLevel}」不在思考档位列表中`;
  }
  return null;
}

function timestamp(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
}

/** 文件里的一条预设：除可编辑部分外还带 id 与时间戳，任何一项不合法都抛错。 */
export function normalizeModelPreset(raw: unknown): ModelPreset {
  const value = isTable(raw) ? raw : {};
  const input = normalizeModelPresetInput(value);
  const id = text(value.id, 100);
  const error = validateModelPresetInput(input);
  const problems = [id === "" ? "缺少 id" : null, error].filter(
    (problem): problem is string => problem !== null,
  );
  if (problems.length > 0) {
    throw new Error(
      `模型预设「${input.name || id || "未命名"}」不合法：${problems.join("；")}`,
    );
  }
  return {
    id,
    ...input,
    createdAt: timestamp(value.createdAt),
    updatedAt: timestamp(value.updatedAt),
  };
}

export function emptyModelPresetFile(): ModelPresetFile {
  return { version: MODEL_PRESET_FILE_VERSION, presets: [] };
}

export function normalizeModelPresetFile(raw: unknown): ModelPresetFile {
  const value = isTable(raw) ? raw : {};
  const version =
    typeof value.version === "number" ? value.version : MODEL_PRESET_FILE_VERSION;
  if (version > MODEL_PRESET_FILE_VERSION) {
    throw new Error(
      `model-presets.json 版本 ${version} 高于当前支持版本 ${MODEL_PRESET_FILE_VERSION}`,
    );
  }
  if (value.presets !== undefined && !Array.isArray(value.presets)) {
    throw new Error("model-presets.json 的 presets 必须是数组");
  }
  const presets = ((value.presets ?? []) as unknown[]).map(normalizeModelPreset);
  const seen = new Set<string>();
  for (const preset of presets) {
    if (seen.has(preset.id)) {
      throw new Error(`model-presets.json 存在重复的预设 id「${preset.id}」`);
    }
    seen.add(preset.id);
  }
  return { version: MODEL_PRESET_FILE_VERSION, presets };
}

// ── 按名称匹配 ───────────────────────────────────────────────

export interface ModelPresetMatchRule {
  pattern: string;
  /** pattern = 写在 match 里的规则；name = 预设没写规则，按名称兜底。 */
  source: "pattern" | "name";
}

/** 预设实际参与匹配的规则：没写 match 时用名称（小写）做精确匹配。 */
export function modelPresetMatchRules(
  preset: Pick<ModelPreset, "name" | "match">,
): ModelPresetMatchRule[] {
  if (preset.match.length > 0) {
    return preset.match.map((pattern) => ({ pattern, source: "pattern" as const }));
  }
  const name = preset.name.trim().toLowerCase();
  return name === "" ? [] : [{ pattern: name, source: "name" }];
}

/**
 * 预设对应的示例模型 ID：第一条不含通配符的规则，没有就用名称。
 * 生成结果预览拿它当占位，「写入 harness」拿它当模型 ID 的默认值。
 */
export function modelPresetSampleModelId(
  preset: Pick<ModelPreset, "name" | "match">,
): string {
  const literal = modelPresetMatchRules(preset).find(
    (rule) => !isModelPresetGlob(rule.pattern),
  );
  return literal?.pattern ?? preset.name.trim().toLowerCase();
}

/**
 * Bedrock / Vertex / OpenRouter 这类写法里会出现的厂商命名空间（点号分隔）。
 * 只认这份词表：模型名自己带的点（k3.1-pro、gpt-5.4）不能被当成命名空间切掉。
 */
const KNOWN_DOTTED_NAMESPACES = new Set([
  "anthropic",
  "openai",
  "google",
  "moonshotai",
  "moonshot",
  "meta",
  "mistral",
  "mistralai",
  "cohere",
  "deepseek",
  "zai",
  "zhipuai",
  "zhipu",
  "qwen",
  "alibaba",
  "xai",
  "minimax",
  "stepfun",
  "amazon",
  "bedrock",
  "vertex",
  "azure",
  "openrouter",
  "perplexity",
  "ai21",
  "groq",
]);

/** 工具链挂在模型名尾部的标注：Claude Code 的 [1m]、OpenRouter 的 :thinking / :free。 */
function stripVariantMarkers(value: string): string {
  return value.replace(/\[[^\[\]]*\]/g, "").replace(/:.*$/, "");
}

function stripSlashNamespace(value: string): string {
  const slash = value.lastIndexOf("/");
  return slash >= 0 ? value.slice(slash + 1) : value;
}

function stripDottedNamespace(value: string): string {
  const segments = value.split(".");
  for (let index = segments.length - 2; index >= 0; index -= 1) {
    if (KNOWN_DOTTED_NAMESPACES.has(segments[index])) {
      return segments.slice(index + 1).join(".");
    }
  }
  return value;
}

/** 年份已由正则限定在 19xx / 20xx，这里再挡掉 -20991340 这类碰巧像日期的版本号。 */
function isPlausibleDate(month: string, day: string): boolean {
  const monthNumber = Number(month);
  const dayNumber = Number(day);
  return (
    monthNumber >= 1 && monthNumber <= 12 && dayNumber >= 1 && dayNumber <= 31
  );
}

/** Anthropic 的模型 ID 带发布日期（claude-sonnet-4-5-20250929），预设按去掉日期的主名写。 */
function stripDateSuffix(value: string): string {
  const iso = /^(.*)-((?:19|20)\d{2})-(\d{2})-(\d{2})$/.exec(value);
  if (iso?.[1] && isPlausibleDate(iso[3], iso[4])) return iso[1];
  const compact = /^(.*)-((?:19|20)\d{2})(\d{2})(\d{2})$/.exec(value);
  if (compact?.[1] && isPlausibleDate(compact[3], compact[4])) {
    return compact[1];
  }
  return value;
}

/**
 * 模型 ID → 逐层归一化的候选名（小写）。每一步都作用在上一步的结果上，
 * 越靠前的候选剥得越少、越具体：
 *
 *   us.anthropic.claude-sonnet-4-5-20250929:v1
 *   → us.anthropic.claude-sonnet-4-5-20250929     去工具链标注
 *   → claude-sonnet-4-5-20250929                 去厂商命名空间
 *   → claude-sonnet-4-5                          去发布日期
 */
export function modelMatchCandidates(modelId: string): string[] {
  const candidates: string[] = [];
  const push = (value: string) => {
    if (value !== "" && !candidates.includes(value)) candidates.push(value);
  };
  const base = modelId.trim().toLowerCase();
  push(base);
  let current = base;
  const step = (next: string) => {
    if (next === current) return;
    current = next;
    push(next);
  };
  step(stripVariantMarkers(current));
  step(stripSlashNamespace(current));
  step(stripDottedNamespace(current));
  step(stripDateSuffix(current));
  return candidates;
}

const globCache = new Map<string, RegExp>();

function globRegExp(glob: string): RegExp {
  const cached = globCache.get(glob);
  if (cached !== undefined) return cached;
  const source = Array.from(glob, (char) =>
    char === "*" ? ".*" : char === "?" ? "." : char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  ).join("");
  const expression = new RegExp(`^${source}$`);
  globCache.set(glob, expression);
  return expression;
}

export function isModelPresetGlob(pattern: string): boolean {
  return /[*?]/.test(pattern);
}

/** 规则不含通配符时按字面比较；含 * / ? 时按通配比较。两边都不分大小写。 */
export function modelPresetRuleMatches(rule: string, candidate: string): boolean {
  const pattern = rule.trim().toLowerCase();
  return isModelPresetGlob(pattern)
    ? globRegExp(pattern).test(candidate)
    : pattern === candidate;
}

export interface ModelPresetMatch {
  preset: ModelPreset;
  /** 命中的规则（已归一为小写）。 */
  pattern: string;
  /** 实际比较所用的候选名。 */
  candidate: string;
  /** pattern = 写在 match 里的规则；name = 预设没写规则，按名称兜底。 */
  source: "pattern" | "name";
  /** 精确命中（规则不含通配符）。 */
  exact: boolean;
}

export interface ModelPresetMatchOptions {
  /** 默认跳过 enabled=false 的预设。 */
  includeDisabled?: boolean;
  /** 只接受精确命中：导入时用它判断「这个模型是否已有专属预设」。 */
  exactOnly?: boolean;
}

/**
 * 按模型名称找出最合适的预设。多条规则同时命中时，依次按以下顺序决出胜者：
 * ① 精确规则 > 通配规则；② 剥得少的候选名 > 剥得多的；③ 规则更长（更具体）；
 * ④ 预设在库里靠前。所以给某个模型单独建的预设总会压过 glm-* 这类泛规则。
 */
export function resolveModelPreset(
  presets: readonly ModelPreset[],
  modelId: string,
  options: ModelPresetMatchOptions = {},
): ModelPresetMatch | null {
  const candidates = modelMatchCandidates(modelId);
  if (candidates.length === 0) return null;
  let best: ModelPresetMatch | null = null;
  let bestRank: number[] | null = null;
  presets.forEach((preset, index) => {
    if (!preset.enabled && !options.includeDisabled) return;
    for (const rule of modelPresetMatchRules(preset)) {
      const exact = !isModelPresetGlob(rule.pattern);
      if (!exact && options.exactOnly) continue;
      candidates.forEach((candidate, candidateIndex) => {
        if (!modelPresetRuleMatches(rule.pattern, candidate)) return;
        const rank = [exact ? 0 : 1, candidateIndex, -rule.pattern.length, index];
        if (bestRank === null || compareRanks(rank, bestRank) < 0) {
          bestRank = rank;
          best = {
            preset,
            pattern: rule.pattern,
            candidate,
            source: rule.source,
            exact,
          };
        }
      });
    }
  });
  return best;
}

function compareRanks(a: number[], b: number[]): number {
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}
