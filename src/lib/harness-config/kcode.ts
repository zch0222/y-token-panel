import "server-only";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "@/lib/atomic-file";
import { maskApiKey } from "@/lib/balance";
import { kcodeRoot } from "@/lib/kcode";
import {
  parseKcodeToml,
  spliceKcodeToml,
  type TomlValue,
} from "@/lib/harness-config/kcode-toml";

/**
 * Kimi Code（kcode）本地配置管理：~/.kimi-code/config.toml。
 *
 * 字段口径全部对齐本机 Kimi Code Desktop 应用包（resources/app.asar 的 agent
 * core bundle）里的 zod schema，并按 cc-switch src-tauri/src/kimi_config.rs
 * 的语义实现读写与保护规则：
 *
 * - providers.<id>：type ∈ bundle lWn 枚举（kimi/openai/openai_responses/
 *   anthropic/bedrock/google-genai/vertexai）；base_url、api_key、api_key_env、
 *   oauth {storage,key,oauth_host}、custom_headers、env、display_name、
 *   model_source、default_model、search_url、feedback_url、source 透传。
 *   凭证三选一：api_key / oauth.key / api_key_env（与 api_key、oauth 互斥），
 *   或 env 里给出该协议的官方变量名（KIMI_API_KEY / ANTHROPIC_API_KEY /
 *   OPENAI_API_KEY / GOOGLE_API_KEY / VERTEXAI_API_KEY /
 *   AWS_BEARER_TOKEN_BEDROCK，即 bundle 内 fCt/pCt/mCt/hCt/VM/HM 映射）。
 * - models.<alias>：provider（归属供应商键）、model（真实模型 ID）、
 *   max_context_size（解析时必填正整数）、max_input_size、max_output_size、
 *   display_name、capabilities（image_in/video_in/audio_in/thinking/
 *   always_thinking/tool_use/dynamically_loaded_tools，未知能力透传）、
 *   support_efforts / default_effort / off_effort（思考强度档位，自由字符串，
 *   实际档值如 low/high/max）、adaptive_thinking、reasoning_key、protocol
 *   （anthropic/openai/openai_responses/google-genai）、beta_api、overrides、
 *   upgrade 等透传。
 * - 顶层 default_model 指向 models 表键；[secondary_model] 是子代理模型池
 *   {default_model, models: {alias: 显示名}, default_effort}；[thinking] 是
 *   {enabled, effort, forced_effort, keep}。
 * - managed:kimi-code 是官方 OAuth 节点（type kimi + oauth.key 非空）：编辑
 *   只准改模型，连接字段钉死；删除保留凭据并把 services 里指向它的 oauth
 *   引用回指向官方默认节点（cc-switch repoint_services 同款）。
 */

export const KCODE_PROVIDER_TYPES = [
  "kimi",
  "openai",
  "openai_responses",
  "anthropic",
  "bedrock",
  "google-genai",
  "vertexai",
] as const;
export type KcodeProviderType = (typeof KCODE_PROVIDER_TYPES)[number];

/** 编辑器管的能力词表；表里没有的能力一律透传不动（bundle 行为同款）。 */
export const KCODE_CAPABILITIES = [
  "image_in",
  "video_in",
  "audio_in",
  "thinking",
  "always_thinking",
  "tool_use",
  "dynamically_loaded_tools",
] as const;

export const KCODE_OFFICIAL_PROVIDER_ID = "managed:kimi-code";

const CREDENTIAL_ENV_KEYS = [
  "KIMI_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GOOGLE_API_KEY",
  "VERTEXAI_API_KEY",
  "AWS_BEARER_TOKEN_BEDROCK",
] as const;

export class KcodeConfigError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "KcodeConfigError";
    this.status = status;
  }
}

export function kcodeConfigPath(): string {
  return path.join(kcodeRoot(), "config.toml");
}

// ── 视图（api_key 脱敏回传，oauth 只是引用不含凭据本体，可透传） ──

export interface KcodeProviderView {
  id: string;
  official: boolean;
  provider: TomlValue & { has_api_key: boolean; api_key_masked?: string };
  models: Record<string, TomlValue>;
}

export interface KcodeConfigView {
  harness: "kcode";
  path: string;
  exists: boolean;
  defaultModel?: string;
  /** default_model 解析出的当前供应商（alias → models[alias].provider）。 */
  currentProvider?: string;
  providers: KcodeProviderView[];
  thinking?: TomlValue;
  secondaryModel?: TomlValue;
  /** config.toml 存在但解析失败时给出错误；此时 providers 为空。 */
  readError?: string;
}

function isOfficialProvider(provider: TomlValue | undefined): boolean {
  return (
    provider?.type === "kimi" &&
    typeof (provider.oauth as TomlValue | undefined)?.key === "string" &&
    ((provider.oauth as TomlValue).key as string).trim() !== ""
  );
}

function maskCredential(node: TomlValue): TomlValue & {
  has_api_key: boolean;
  api_key_masked?: string;
} {
  const { api_key, ...rest } = node;
  const key = typeof api_key === "string" ? api_key : "";
  return {
    ...rest,
    has_api_key: key.trim() !== "",
    ...(key.trim() !== "" ? { api_key_masked: maskApiKey(key) } : {}),
  };
}

function tableOf(value: unknown): TomlValue {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as TomlValue)
    : {};
}

async function readDocument(): Promise<{
  original: string;
  before: TomlValue;
  readError?: string;
}> {
  const filePath = kcodeConfigPath();
  let original = "";
  try {
    original = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { original, before: {} };
  }
  try {
    return { original, before: parseKcodeToml(original) };
  } catch (error) {
    return {
      original,
      before: {},
      readError: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 注意与 src/lib/kcode.ts 的 readKcodeConfig（Map 读取器）区分：这里出编辑视图。 */
export async function readKcodeConfigView(): Promise<KcodeConfigView> {
  const filePath = kcodeConfigPath();
  const { before, readError } = await readDocument();
  const providers = tableOf(before.providers);
  const models = tableOf(before.models);
  const defaultModel =
    typeof before.default_model === "string" && before.default_model !== ""
      ? before.default_model
      : undefined;
  // current_provider_in：经 default_model → models[alias].provider 解析。
  const providerId =
    defaultModel !== undefined
      ? tableOf(models[defaultModel]).provider
      : undefined;
  const currentProvider =
    typeof providerId === "string" && providers[providerId] !== undefined
      ? providerId
      : undefined;

  return {
    harness: "kcode",
    path: filePath,
    exists: readError !== undefined || Object.keys(before).length > 0,
    defaultModel,
    currentProvider,
    providers: Object.entries(providers).map(([id, node]) => {
      const provider = tableOf(node);
      return {
        id,
        official: isOfficialProvider(provider),
        provider: maskCredential(provider),
        models: Object.fromEntries(
          Object.entries(models)
            .filter(([, model]) => tableOf(model).provider === id)
            .map(([key, model]) => [key, maskCredential(tableOf(model))]),
        ),
      };
    }),
    thinking: isTableOrUndefined(before.thinking),
    secondaryModel: isTableOrUndefined(before.secondary_model),
    readError,
  };
}

function isTableOrUndefined(value: unknown): TomlValue | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as TomlValue)
    : undefined;
}

// ── 原始配置（面板实时展示用） ────────────────────────────────

export interface KcodeRawConfigView {
  path: string;
  exists: boolean;
  /** 磁盘原文逐字节返回，不做任何替换（审计审查用）。 */
  content: string;
  mtimeMs?: number;
  size?: number;
}

export async function readKcodeRawConfig(): Promise<KcodeRawConfigView> {
  const filePath = kcodeConfigPath();
  try {
    const [content, info] = await Promise.all([
      readFile(filePath, "utf8"),
      stat(filePath),
    ]);
    return {
      path: filePath,
      exists: true,
      content,
      mtimeMs: info.mtimeMs,
      size: info.size,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { path: filePath, exists: false, content: "" };
    }
    throw error;
  }
}

// ── 校验（kimi_config.rs validate_provider 移植） ──────────────

export interface KcodeProviderConfig {
  provider: TomlValue;
  models: Record<string, TomlValue>;
}

const MAX_CONTEXT_SIZE = Number.MAX_SAFE_INTEGER;

function validateProvider(id: string, config: KcodeProviderConfig): void {
  if (id.trim() === "" || [...id].some((ch) => ch.charCodeAt(0) < 0x20)) {
    throw new KcodeConfigError(400, "Enter a Kimi Code provider key");
  }
  const { provider } = config;
  if (
    typeof provider.type !== "string" ||
    !(KCODE_PROVIDER_TYPES as readonly string[]).includes(provider.type)
  ) {
    throw new KcodeConfigError(
      400,
      "Select a supported Kimi Code provider type",
    );
  }
  if (provider.base_url !== undefined) {
    const base = provider.base_url;
    let ok = false;
    if (typeof base === "string") {
      try {
        const url = new URL(base);
        ok =
          (url.protocol === "http:" || url.protocol === "https:") &&
          url.hostname !== "";
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      throw new KcodeConfigError(400, "Enter a valid Kimi Code endpoint URL");
    }
  }
  const oauthKey =
    typeof (provider.oauth as TomlValue | undefined)?.key === "string"
      ? ((provider.oauth as TomlValue).key as string)
      : "";
  const hasCredential =
    (typeof provider.api_key === "string" && provider.api_key.trim() !== "") ||
    oauthKey !== "" ||
    (typeof provider.api_key_env === "string" &&
      provider.api_key_env.trim() !== "") ||
    Object.entries(tableOf(provider.env)).some(
      ([key, value]) =>
        (CREDENTIAL_ENV_KEYS as readonly string[]).includes(key) &&
        typeof value === "string" &&
        value.trim() !== "",
    );
  if (!hasCredential) {
    throw new KcodeConfigError(
      400,
      "Enter an API key or keep the existing Kimi OAuth reference",
    );
  }
  if (
    provider.api_key_env !== undefined &&
    (provider.oauth !== undefined ||
      (typeof provider.api_key === "string" && provider.api_key !== ""))
  ) {
    throw new KcodeConfigError(
      400,
      "api_key_env cannot be combined with api_key or OAuth",
    );
  }
  const models = config.models;
  if (Object.keys(models).length === 0) {
    throw new KcodeConfigError(400, "Add at least one Kimi Code model");
  }
  for (const [key, model] of Object.entries(models)) {
    const contextSize = model.max_context_size;
    if (
      key.trim() === "" ||
      typeof model.model !== "string" ||
      model.model.trim() === "" ||
      typeof contextSize !== "number" ||
      !Number.isInteger(contextSize) ||
      contextSize <= 0 ||
      contextSize > MAX_CONTEXT_SIZE ||
      (model.provider !== undefined && model.provider !== id)
    ) {
      throw new KcodeConfigError(
        400,
        "Kimi Code models need a key, model ID, positive context size and matching provider",
      );
    }
    // 只校验形状不校验能力词表：面板不识别的能力（包括未来新增）原样透传。
    for (const caps of [
      model.capabilities,
      (model.overrides as TomlValue | undefined)?.capabilities,
    ]) {
      if (
        caps !== undefined &&
        (!Array.isArray(caps) ||
          caps.some((cap) => typeof cap !== "string"))
      ) {
        throw new KcodeConfigError(400, "Invalid Kimi Code model capabilities");
      }
    }
  }
}

// ── apply 语义（apply_provider / apply_provider_unchecked 移植） ──

function applyProvider(
  before: TomlValue,
  id: string,
  config: KcodeProviderConfig | undefined,
  create: boolean,
): TomlValue {
  const providers = tableOf(before.providers);
  const stored = isTableOrUndefined(providers[id]);
  const official = isOfficialProvider(stored) ? stored : undefined;
  let next = config;
  if (official !== undefined && next !== undefined) {
    next = { provider: official, models: next.models };
  }
  const after = applyProviderUnchecked(before, id, next, create);
  if (official !== undefined && next === undefined) {
    repointServices(before, after, id);
  }
  return after;
}

function applyProviderUnchecked(
  before: TomlValue,
  id: string,
  config: KcodeProviderConfig | undefined,
  create: boolean,
): TomlValue {
  if (config !== undefined) validateProvider(id, config);
  const document = structuredClone(before);
  const providers = tableOf(before.providers);
  const models = tableOf(before.models);
  if (config === undefined && providers[id] === undefined) return document;
  if (create && providers[id] !== undefined) {
    throw new KcodeConfigError(
      409,
      `Kimi Code provider key '${id}' already exists`,
    );
  }

  const selected =
    typeof document.default_model === "string" ? document.default_model : "";
  if (
    tableOf(models[selected]).provider === id &&
    config?.models[selected] === undefined
  ) {
    throw new KcodeConfigError(
      400,
      "Select another default model in Kimi Code before removing this model or provider",
    );
  }
  const removedModel = (key: string) =>
    tableOf(models[key]).provider === id && config?.models[key] === undefined;
  const secondary = isTableOrUndefined(document.secondary_model);
  if (
    (typeof secondary?.default_model === "string" &&
      removedModel(secondary.default_model)) ||
    Object.keys(tableOf(secondary?.models)).some(removedModel)
  ) {
    throw new KcodeConfigError(
      400,
      "Update the secondary model selection in Kimi Code before removing this model or provider",
    );
  }
  if (config !== undefined) {
    for (const key of Object.keys(config.models)) {
      if (
        models[key] !== undefined &&
        tableOf(models[key]).provider !== id
      ) {
        throw new KcodeConfigError(
          400,
          `Kimi Code model key '${key}' belongs to another provider`,
        );
      }
    }
  }

  if (document.providers === undefined) document.providers = {};
  if (document.models === undefined) document.models = {};
  const afterModels = document.models as TomlValue;
  for (const key of Object.keys(afterModels)) {
    if (tableOf(afterModels[key]).provider === id) delete afterModels[key];
  }
  if (config !== undefined) {
    (document.providers as TomlValue)[id] = config.provider;
    const entries = Object.entries(config.models);
    for (const [key, model] of entries) {
      afterModels[key] = { ...model, provider: id };
    }
    if (
      typeof document.default_model !== "string" ||
      document.default_model === ""
    ) {
      document.default_model = entries[0]?.[0];
    }
  } else {
    delete (document.providers as TomlValue)[id];
  }
  return document;
}

/** 服务（web search/fetch）里指向已删账号登录的 oauth 引用转回官方默认登录。 */
function repointServices(before: TomlValue, after: TomlValue, id: string) {
  const providers = tableOf(before.providers);
  const removed = (tableOf(providers[id]).oauth as TomlValue | undefined)?.key;
  if (typeof removed !== "string") return;
  const fallback = tableOf(tableOf(providers[KCODE_OFFICIAL_PROVIDER_ID]).oauth);
  if (id === KCODE_OFFICIAL_PROVIDER_ID || Object.keys(fallback).length === 0) {
    return;
  }
  const services = tableOf(after.services);
  for (const service of Object.values(services)) {
    if (isTableOrUndefined(service) && tableOf(service).oauth !== undefined) {
      const oauth = tableOf(tableOf(service).oauth);
      if (oauth.key === removed) {
        (service as TomlValue).oauth = fallback;
      }
    }
  }
}

// ── 写回（原子写 + 进程内写锁，对应 WRITE_LOCK + atomic_write_private） ──

let writeQueue: Promise<unknown> = Promise.resolve();

async function mutateKcodeConfig(
  mutate: (before: TomlValue) => TomlValue | undefined,
): Promise<void> {
  const task = writeQueue.then(async () => {
    const filePath = kcodeConfigPath();
    const { original, before, readError } = await readDocument();
    if (readError !== undefined) {
      throw new KcodeConfigError(500, `Invalid Kimi Code config: ${readError}`);
    }
    const after = mutate(before);
    if (after === undefined) return;
    const next = spliceKcodeToml(original, before, after);
    await writeFileAtomic(filePath, next);
  });
  writeQueue = task.catch(() => undefined);
  await task;
}

// ── 对外操作 ─────────────────────────────────────────────────

/**
 * 新增/更新一个供应商（含它的模型表）。create=true 时键冲突报 409。
 * 脱敏视图不写回 api_key：provider/model 上的 api_key 未传（undefined）时
 * 继承磁盘上的存储值，传空字符串才是显式清除。
 */
export async function saveKcodeProvider(
  id: string,
  config: KcodeProviderConfig,
  create: boolean,
): Promise<void> {
  await mutateKcodeConfig((before) => {
    const providers = tableOf(before.providers);
    const models = tableOf(before.models);
    const storedProvider = tableOf(providers[id]);
    const merged: KcodeProviderConfig = {
      provider: {
        ...(config.provider.api_key === undefined &&
        typeof storedProvider.api_key === "string"
          ? { api_key: storedProvider.api_key }
          : {}),
        ...config.provider,
      },
      models: Object.fromEntries(
        Object.entries(config.models).map(([key, model]) => {
          const storedModel = tableOf(models[key]);
          return [
            key,
            model.api_key === undefined &&
            typeof storedModel.api_key === "string"
              ? { ...model, api_key: storedModel.api_key }
              : model,
          ];
        }),
      ),
    };
    const after = applyProvider(before, id, merged, create);
    return tomlDocsEqual(before, after) ? undefined : after;
  });
}

export async function removeKcodeProvider(id: string): Promise<void> {
  await mutateKcodeConfig((before) => {
    const after = applyProvider(before, id, undefined, false);
    return tomlDocsEqual(before, after) ? undefined : after;
  });
}

/**
 * 在供应商名下新增或覆盖一个模型（预设「直接写入」入口用），键已存在即整条替换。
 * 连接字段一律沿用磁盘上的存储值 —— 调用方只需要给出 models.<alias> 的内容。
 */
export async function upsertKcodeModel(
  providerId: string,
  key: string,
  model: TomlValue,
): Promise<void> {
  await mutateKcodeConfig((before) => {
    const providers = tableOf(before.providers);
    const stored = isTableOrUndefined(providers[providerId]);
    if (stored === undefined) {
      throw new KcodeConfigError(400, `Unknown Kimi Code provider '${providerId}'`);
    }
    const models = tableOf(before.models);
    const owned: Record<string, TomlValue> = {};
    for (const [alias, node] of Object.entries(models)) {
      const parsed = tableOf(node);
      if (parsed.provider === providerId) owned[alias] = parsed;
    }
    owned[key] = model;
    const after = applyProvider(
      before,
      providerId,
      { provider: stored, models: owned },
      false,
    );
    return tomlDocsEqual(before, after) ? undefined : after;
  });
}

/** 把 default_model 指到任意已存在的 models 键（面板的「设为默认模型」）。 */
export async function setKcodeDefaultModel(alias: string): Promise<void> {
  await mutateKcodeConfig((before) => {
    const models = tableOf(before.models);
    if (models[alias] === undefined) {
      throw new KcodeConfigError(400, `Unknown Kimi Code model '${alias}'`);
    }
    if (before.default_model === alias) return undefined;
    const after = structuredClone(before);
    after.default_model = alias;
    return after;
  });
}

/** 选中某个供应商：default_model 保持其名下当前模型，否则改用第一个模型。 */
export async function switchKcodeProvider(id: string): Promise<void> {
  await mutateKcodeConfig((before) => {
    const providers = tableOf(before.providers);
    if (providers[id] === undefined) {
      throw new KcodeConfigError(400, `Unknown Kimi Code provider '${id}'`);
    }
    const models = tableOf(before.models);
    const belongs = (key: string) => tableOf(models[key]).provider === id;
    const selected =
      typeof before.default_model === "string" ? before.default_model : "";
    const alias = belongs(selected)
      ? selected
      : Object.keys(models).find(belongs);
    if (alias === undefined) {
      throw new KcodeConfigError(400, "The Kimi Code provider has no models");
    }
    if (before.default_model === alias) return undefined;
    const after = structuredClone(before);
    after.default_model = alias;
    return after;
  });
}

/**
 * 更新 [thinking] / [secondary_model]。null = 移除该节。
 * secondary_model 校验对齐 bundle：models 非空时 default_model 必须是其键，
 * 且池内每个键都得是顶层 [models] 里的真实条目。
 */
export async function updateKcodeSettings(patch: {
  thinking?: TomlValue | null;
  secondaryModel?: TomlValue | null;
}): Promise<void> {
  await mutateKcodeConfig((before) => {
    const after = structuredClone(before);
    let touched = false;
    if (patch.thinking !== undefined) {
      touched = true;
      if (patch.thinking === null) delete after.thinking;
      else after.thinking = patch.thinking;
    }
    if (patch.secondaryModel !== undefined) {
      touched = true;
      if (patch.secondaryModel === null) {
        delete after.secondary_model;
      } else {
        validateSecondaryModel(patch.secondaryModel, tableOf(after.models));
        after.secondary_model = patch.secondaryModel;
      }
    }
    return touched && !tomlDocsEqual(before, after) ? after : undefined;
  });
}

function validateSecondaryModel(section: TomlValue, models: TomlValue): void {
  const pool = tableOf(section.models);
  const defaultModel =
    typeof section.default_model === "string" ? section.default_model : undefined;
  if (Object.keys(pool).length > 0 && defaultModel === undefined) {
    throw new KcodeConfigError(
      400,
      "[secondary_model].default_model is required when [secondary_model.models] is configured",
    );
  }
  if (
    defaultModel !== undefined &&
    Object.keys(pool).length > 0 &&
    !Object.prototype.hasOwnProperty.call(pool, defaultModel)
  ) {
    throw new KcodeConfigError(
      400,
      `[secondary_model].default_model "${defaultModel}" is not a [secondary_model.models] key`,
    );
  }
  const pinned = defaultModel ?? (typeof section.model === "string" ? section.model : undefined);
  for (const key of Object.keys(pool)) {
    if (models[key] === undefined) {
      throw new KcodeConfigError(
        400,
        `[secondary_model].models key "${key}" is not a configured [models] entry`,
      );
    }
  }
  if (pinned !== undefined && models[pinned] === undefined) {
    throw new KcodeConfigError(
      400,
      `[secondary_model] default model "${pinned}" is not a configured [models] entry`,
    );
  }
}

function tomlDocsEqual(a: TomlValue, b: TomlValue): boolean {
  // splice 层有同款的按字段 deepEqual；这里整文档粗比较决定是否落盘。
  return JSON.stringify(a) === JSON.stringify(b);
}
