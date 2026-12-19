import "server-only";
import { readFile, stat } from "node:fs/promises";
import { writeFileAtomic } from "@/lib/atomic-file";
import {
  DSH_DEFAULT_MODEL_ENTRY_ID,
  DSH_PI_AI_ENTRY_ID,
  DshConfigError,
  deriveDshKeyRef,
  dshApiKeyDraftFailure,
  isDshCatalogProvider,
  isDshCredentialRefName,
  maskDshCredential,
  validateDshProviderProfile,
  type DshConfigView,
  type DshDefaultSelection,
  type DshModelEntry,
  type DshProviderProfile,
  type DshProviderView,
  type DshRawConfigView,
} from "@/lib/harness-config/dsh-schema";
import {
  dshConfigPath,
  dshCredentialsPath,
  dshProfileName,
} from "@/lib/harness-config/dsh-paths";
import {
  readDshCredentialStore,
  setDshStoredCredential,
  unsetDshStoredCredential,
} from "@/lib/harness-config/dsh-credentials";
import { withDshFileLock } from "@/lib/harness-config/dsh-lock";
import {
  createEmptyDshPatchDocument,
  dshProviderHasDynamicYaml,
  dshPatchRows,
  isPlainRecord,
  parseDshPatchDocument,
  renderDshPatchDocument,
  setDshDefaultSelectionInDocument,
  setDshProvidersInDocument,
  type DshYamlDocument,
} from "@/lib/harness-config/dsh-patch";

export { DshConfigError } from "@/lib/harness-config/dsh-schema";

/**
 * DeepSeek Harness（DSH）供应商配置管理。
 *
 * 与 DSH 自身模型设置页写同一份文件：
 *   $DSH_HOME/profiles/<profile>/cordis.patch.yml
 *     - id: llm-pi-ai
 *       config:
 *         providers:
 *           <route>:
 *             apiKeyEnv?: ...        # 只存凭据引用
 *             displayName?: ...
 *             api?: openai-completions | openai-responses | anthropic-messages | google-generative-ai
 *             baseURL?: ...
 *             models?: [{ id, name?, contextWindow?, maxTokens?, input?, reasoningEfforts?, compat? }]
 *             ...（其余 schema 字段原样透传保留）
 *     - id: agent-default-model
 *       config: { provider, model, reasoningEffort? }
 *   $DSH_HOME/.credentials.yaml
 *     version: 1
 *     refs:
 *       <apiKeyEnv>: <write-only secret>
 *
 * 可写字段、默认值与拒绝规则见 dsh-schema.ts 的来源注释；读写逻辑对应本地
 * DSH 0.3.0-rc.4 源码，未引入 DSH schema 之外的字段。
 */

interface PatchReadState {
  path: string;
  exists: boolean;
  document?: DshYamlDocument;
  error?: string;
}

interface ExtractedPatchState {
  providers: Record<string, DshProviderProfile>;
  defaultSelection?: DshDefaultSelection;
  entryDisabled: boolean;
}

async function readPatchForEdit(): Promise<PatchReadState> {
  const patchPath = dshConfigPath();
  let text: string;
  try {
    text = await readFile(patchPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        path: patchPath,
        exists: false,
        document: createEmptyDshPatchDocument(),
      };
    }
    throw error;
  }
  try {
    return {
      path: patchPath,
      exists: true,
      document: parseDshPatchDocument(text),
    };
  } catch (error) {
    return {
      path: patchPath,
      exists: true,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function plainModelsOf(profile: DshProviderProfile): DshModelEntry[] {
  if (profile.models === undefined) return [];
  if (!Array.isArray(profile.models)) {
    throw new Error("providers 条目的 models 必须是数组");
  }
  return profile.models.map((entry, index) => {
    if (!isPlainRecord(entry)) {
      throw new Error(`providers 条目的第 ${index + 1} 个模型必须是对象`);
    }
    return entry as DshModelEntry;
  });
}

function extractPatchState(rows: unknown): ExtractedPatchState {
  if (!Array.isArray(rows)) {
    throw new Error("cordis.patch.yml 顶层必须是补丁数组（YAML 列表）");
  }
  let providers: Record<string, DshProviderProfile> = {};
  let defaultSelection: DshDefaultSelection | undefined;
  let entryDisabled = false;

  for (const row of rows) {
    if (!isPlainRecord(row)) continue;
    if (row.id === DSH_PI_AI_ENTRY_ID) {
      const config = row.config;
      if (config !== undefined && config !== null && !isPlainRecord(config)) {
        throw new Error("llm-pi-ai 覆盖项的 config 必须是映射");
      }
      const configRecord = isPlainRecord(config) ? config : {};
      const rawProviders = configRecord.providers;
      if (rawProviders === undefined || rawProviders === null) {
        providers = {};
      } else if (!isPlainRecord(rawProviders)) {
        throw new Error("llm-pi-ai.config.providers 必须是以路由键为键的映射");
      } else {
        providers = {};
        for (const [id, rawProfile] of Object.entries(rawProviders)) {
          if (!isPlainRecord(rawProfile)) {
            throw new Error(`供应商「${id}」的 profile 必须是对象`);
          }
          providers[id] = rawProfile as DshProviderProfile;
        }
      }
      entryDisabled = row.disabled === true;
    }
    if (row.id === DSH_DEFAULT_MODEL_ENTRY_ID && isPlainRecord(row.config)) {
      const { provider, model, reasoningEffort } = row.config;
      if (
        typeof provider === "string" &&
        provider.trim() !== "" &&
        typeof model === "string" &&
        model.trim() !== ""
      ) {
        defaultSelection = {
          provider: provider.trim(),
          model: model.trim(),
          ...(typeof reasoningEffort === "string" && reasoningEffort.trim() !== ""
            ? { reasoningEffort: reasoningEffort.trim() }
            : {}),
        };
      }
    }
  }
  return { providers, defaultSelection, entryDisabled };
}

function providerView(
  id: string,
  profile: DshProviderProfile,
  refs: Record<string, string>,
): DshProviderView {
  const models = plainModelsOf(profile);
  const explicitRef =
    typeof profile.apiKeyEnv === "string" && profile.apiKeyEnv.length > 0
      ? profile.apiKeyEnv
      : undefined;
  const derived = explicitRef === undefined;
  const ref = explicitRef ?? deriveDshKeyRef(id);
  const stored = Object.prototype.hasOwnProperty.call(refs, ref);
  return {
    id,
    // 返回纯数据副本，避免 YAML 节点引用泄漏到 API 之外的调用方状态。
    profile: structuredClone(profile),
    models: structuredClone(models),
    hasExplicitModels: models.length > 0,
    catalog: isDshCatalogProvider(id),
    credential: {
      ref,
      explicit: !derived,
      derived,
      stored,
      ...(stored ? { masked: maskDshCredential(refs[ref]) } : {}),
    },
  };
}

/** 读取当前 profile 的 DSH 供应商、默认选择与凭据引用状态（密钥只回传脱敏预览）。 */
export async function readDshConfigView(): Promise<DshConfigView> {
  const profile = dshProfileName();
  const configPath = dshConfigPath(profile);
  const credentialsPath = dshCredentialsPath();
  const [patch, credentials] = await Promise.all([
    readPatchForEdit(),
    readDshCredentialStore(),
  ]);

  const base: DshConfigView = {
    harness: "dsh",
    profile,
    path: configPath,
    exists: patch.exists,
    providers: [],
    credentialsPath,
    ...(credentials.error !== undefined
      ? { credentialsError: credentials.error }
      : {}),
  };

  if (patch.error !== undefined || patch.document === undefined) {
    return { ...base, readError: patch.error ?? "无法读取 cordis.patch.yml" };
  }

  try {
    const state = extractPatchState(dshPatchRows(patch.document));
    const providers = Object.entries(state.providers).map(([id, stored]) =>
      providerView(id, stored, credentials.refs),
    );
    const currentProvider =
      state.defaultSelection !== undefined &&
      Object.prototype.hasOwnProperty.call(state.providers, state.defaultSelection.provider)
        ? state.defaultSelection.provider
        : undefined;
    return {
      ...base,
      providers,
      ...(state.defaultSelection !== undefined
        ? { defaultSelection: state.defaultSelection }
        : {}),
      ...(currentProvider !== undefined ? { currentProvider } : {}),
      ...(state.entryDisabled ? { entryDisabled: true } : {}),
    };
  } catch (error) {
    return {
      ...base,
      readError: error instanceof Error ? error.message : String(error),
    };
  }
}

/** cordis.patch.yml 的磁盘原文，逐字节返回，供「原始配置」面板实时展示。 */
export async function readDshRawConfig(): Promise<DshRawConfigView> {
  const configPath = dshConfigPath();
  try {
    const [content, info] = await Promise.all([
      readFile(configPath, "utf8"),
      stat(configPath),
    ]);
    return {
      path: configPath,
      exists: true,
      content,
      mtimeMs: info.mtimeMs,
      size: info.size,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { path: configPath, exists: false, content: "" };
    }
    throw error;
  }
}

let patchWriteQueue: Promise<unknown> = Promise.resolve();

interface PatchEditContext {
  document: DshYamlDocument;
  providers: Record<string, DshProviderProfile>;
  defaultSelection?: DshDefaultSelection;
  path: string;
}

/**
 * 串行化配置文件写入：每次从磁盘重读，避免覆盖同时发生的其他修改。
 * 返回 undefined 的 mutate 表示没有变化、不落盘。
 */
async function mutatePatch<T>(
  mutate: (context: PatchEditContext) => T | undefined,
): Promise<T | undefined> {
  const task = patchWriteQueue.then(async () => {
    const patchPath = dshConfigPath();
    // 与 DSH config-editor 相同，持有 <file>.lock 期间完成重读、变更与原子替换；
    // DSH 正在保存设置时会等待锁，避免用旧快照覆盖它刚写入的内容。
    return withDshFileLock(patchPath, async () => {
      const patch = await readPatchForEdit();
      if (patch.error !== undefined || patch.document === undefined) {
        throw new DshConfigError(
          500,
          `无法写入 DSH 配置：cordis.patch.yml 解析失败：${patch.error ?? "未知错误"}（不会覆盖损坏的文件）`,
        );
      }
      const extracted = extractPatchState(dshPatchRows(patch.document));
      const result = mutate({
        document: patch.document,
        providers: extracted.providers,
        defaultSelection: extracted.defaultSelection,
        path: patch.path,
      });
      if (result === undefined) return undefined;
      const next = renderDshPatchDocument(patch.document);
      await writeFileAtomic(patch.path, next);
      return result;
    });
  });
  patchWriteQueue = task.catch(() => undefined);
  return task;
}

export interface DshProviderSaveOptions {
  /** 新输入的 API 密钥（明文只用于写入凭据库，绝不进入 cordis.patch.yml）。 */
  apiKey?: string;
  /** 仅清除该凭据引用在凭据库中的已存值；省略 apiKey 时生效。 */
  clearApiKey?: boolean;
}

function validatedInputApiKey(raw: string): string {
  const failure = dshApiKeyDraftFailure(raw);
  if (failure === "blank") {
    throw new DshConfigError(400, "API 密钥不能只包含空白字符");
  }
  if (failure === "illegal") {
    throw new DshConfigError(
      400,
      "API 密钥只能包含可打印 ASCII 字符（不含空格），且不能是 NAME=value 或带引号的粘贴文本",
    );
  }
  return raw.trim();
}

function dynamicProviderError(id: string): DshConfigError {
  return new DshConfigError(
    409,
    `供应商「${id}」的配置含 !!js 表达式或 YAML 别名，面板无法在不改变语义的前提下重写它；请直接在 cordis.patch.yml 中编辑（其他供应商仍可在此管理）`,
  );
}

function effectiveCredentialRef(
  id: string,
  profile: DshProviderProfile,
): string {
  const explicit =
    typeof profile.apiKeyEnv === "string" && profile.apiKeyEnv.length > 0
      ? profile.apiKeyEnv
      : undefined;
  return explicit ?? deriveDshKeyRef(id);
}

/**
 * 新增/更新一个 llm-pi-ai 供应商。
 * - create=true 时路由键冲突 409，并要求 Provider ID 符合 DSH 自定义路由格式；
 * - apiKey 非空时，若 profile 未写 apiKeyEnv，按 deriveKeyRef 推导并写回 profile，
 *   然后写入 $DSH_HOME/.credentials.yaml 的 refs.<ref>；
 * - clearApiKey=true 清除该引用的已存密钥（不删 records、其他 refs）；
 * - 省略 apiKey/clearApiKey 保留已存密钥，profile 中原样保留未展示的高级字段。
 */
export async function saveDshProvider(
  idInput: string,
  profileInput: unknown,
  create: boolean,
  options: DshProviderSaveOptions = {},
): Promise<void> {
  const id = idInput.trim();
  if (id === "") throw new DshConfigError(400, "请填写供应商路由键（Provider ID）");
  if (!isPlainRecord(profileInput) || Array.isArray(profileInput)) {
    throw new DshConfigError(400, "供应商 profile 必须是对象");
  }
  const profile = structuredClone(profileInput) as DshProviderProfile;

  const rawKey = options.apiKey ?? "";
  if (options.clearApiKey === true && rawKey !== "") {
    throw new DshConfigError(400, "不能同时输入新 API 密钥并清除已保存密钥");
  }
  let keyToStore: string | undefined;
  if (rawKey !== "") {
    keyToStore = validatedInputApiKey(rawKey);
    if (
      typeof profile.apiKeyEnv !== "string" ||
      profile.apiKeyEnv.length === 0
    ) {
      const derived = deriveDshKeyRef(id);
      if (!isDshCredentialRefName(derived)) {
        throw new DshConfigError(
          400,
          "无法从该路由键推导合法凭据引用，请显式填写 apiKeyEnv",
        );
      }
      profile.apiKeyEnv = derived;
    }
  }
  let refToClear: string | undefined;
  if (options.clearApiKey === true) {
    refToClear = effectiveCredentialRef(id, profile);
    if (!isDshCredentialRefName(refToClear)) {
      throw new DshConfigError(400, "当前凭据引用名不合法，无法清除已存密钥");
    }
  }

  // 含 !!js / 别名的既有供应商只读保护：读出的 JS 值不是可安全写回的配置，
  // 在纯字段校验之前就拒绝，避免把表达式当普通字符串校验或写回时丢标签。
  if (!create) {
    const currentPatch = await readPatchForEdit();
    if (currentPatch.error !== undefined || currentPatch.document === undefined) {
      throw new DshConfigError(
        500,
        `无法写入 DSH 配置：cordis.patch.yml 解析失败：${currentPatch.error ?? "未知错误"}（不会覆盖损坏的文件）`,
      );
    }
    if (dshProviderHasDynamicYaml(currentPatch.document, id)) {
      throw dynamicProviderError(id);
    }
  }

  // 编辑历史手工配置时允许非约定格式的路由键；新建自定义路由仍按 DSH 页面规则校验。
  const validation = validateDshProviderProfile(id, profile, {
    allowLegacyRouteId: !create,
  });
  if (validation !== undefined) throw new DshConfigError(400, validation);
  if (
    profile.api === "google-generative-ai" &&
    (typeof profile.apiKeyEnv !== "string" || profile.apiKeyEnv === "")
  ) {
    throw new DshConfigError(
      400,
      "Gemini API 协议需要 API 密钥：请输入密钥，或先填写 apiKeyEnv 凭据引用",
    );
  }

  // 先确认凭据库可读且可写，再改 profile；损坏/不支持的凭据文件在这里直接拒绝，
  // 不会留下「供应商已建但密钥写入失败、重试又报 409」的半提交状态。
  if (keyToStore !== undefined || refToClear !== undefined) {
    try {
      const store = await readDshCredentialStore();
      if (store.error !== undefined) {
        throw new DshConfigError(
          500,
          `凭据库无法写入：${store.error}（供应商配置未改动，请先修复 .credentials.yaml）`,
        );
      }
    } catch (error) {
      if (error instanceof DshConfigError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new DshConfigError(
        500,
        `无法检查凭据库：${reason}（供应商配置未改动）`,
      );
    }
  }

  await mutatePatch((context) => {
    const existing = context.providers[id];
    if (create && existing !== undefined) {
      throw new DshConfigError(409, `供应商路由键「${id}」已存在`);
    }
    if (!create && existing === undefined) {
      throw new DshConfigError(404, `未找到供应商「${id}」`);
    }
    if (!create && dshProviderHasDynamicYaml(context.document, id)) {
      throw dynamicProviderError(id);
    }
    const nextProviders = {
      ...context.providers,
      [id]: profile,
    };
    setDshProvidersInDocument(context.document, nextProviders);
    return { previous: existing };
  });

  if (keyToStore !== undefined) {
    const ref = effectiveCredentialRef(id, profile);
    try {
      await setDshStoredCredential(ref, keyToStore);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new DshConfigError(
        500,
        `供应商配置已保存，但 API 密钥写入凭据库失败：${reason}`,
      );
    }
  } else if (refToClear !== undefined) {
    try {
      await unsetDshStoredCredential(refToClear);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new DshConfigError(
        500,
        `供应商配置已保存，但清除已存 API 密钥失败：${reason}`,
      );
    }
  }
}

/**
 * 删除一个 llm-pi-ai 供应商。
 * 与 DSH 模型页一致：仅当该路由使用的引用恰是约定派生名 <ROUTE>_API_KEY 时，
 * 才顺带清除凭据库里对应的派生密钥；自定义引用与环境变量由用户自行保留。
 * 默认模型指向被删路由时与 DSH 一样保留选择，由用户重新指定。
 */
export async function removeDshProvider(id: string): Promise<{
  removed: boolean;
  credentialCleared: boolean;
}> {
  // 对齐 DSH ModelsSection.removeProviderProfile：
  // 1) 仅当 profile 显式声明的 apiKeyEnv 恰好等于 <ROUTE>_API_KEY 时，才清理该派生凭据；
  //    未声明 apiKeyEnv 的 profile 即使 refs 中存在同名键也不动它（那是用户自己的引用）。
  // 2) 凭据先清理、profile 后删除：第一步失败时供应商仍保留，重试是幂等的。
  const snapshot = await readDshConfigView();
  if (snapshot.readError !== undefined) {
    throw new DshConfigError(
      500,
      `无法删除供应商：cordis.patch.yml 解析失败：${snapshot.readError}`,
    );
  }
  const target = snapshot.providers.find((provider) => provider.id === id);
  if (target === undefined) {
    return { removed: false, credentialCleared: false };
  }
  let credentialCleared = false;
  const derivedRef = deriveDshKeyRef(id);
  const explicitRef =
    typeof target.profile.apiKeyEnv === "string"
      ? target.profile.apiKeyEnv
      : undefined;
  if (
    explicitRef !== undefined &&
    explicitRef === derivedRef &&
    isDshCredentialRefName(explicitRef)
  ) {
    try {
      const store = await readDshCredentialStore();
      if (store.error !== undefined) {
        throw new DshConfigError(500, store.error);
      }
      if (Object.prototype.hasOwnProperty.call(store.refs, explicitRef)) {
        await unsetDshStoredCredential(explicitRef);
        credentialCleared = true;
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new DshConfigError(
        error instanceof DshConfigError && error.status !== 500 ? error.status : 500,
        `清理派生凭据失败，供应商配置保持不变：${reason}`,
      );
    }
  }
  const removed = await mutatePatch((context) => {
    if (!Object.prototype.hasOwnProperty.call(context.providers, id)) {
      return undefined;
    }
    const nextProviders = { ...context.providers };
    delete nextProviders[id];
    setDshProvidersInDocument(context.document, nextProviders);
    return { removed: true };
  });
  if (removed === undefined) {
    return { removed: false, credentialCleared };
  }
  return { removed: true, credentialCleared };
}

function normalizeSelection(input: unknown): DshDefaultSelection {
  if (!isPlainRecord(input)) {
    throw new DshConfigError(400, "需要默认模型选择对象 { provider, model, reasoningEffort? }");
  }
  const provider = typeof input.provider === "string" ? input.provider.trim() : "";
  const model = typeof input.model === "string" ? input.model.trim() : "";
  if (provider === "" || model === "") {
    throw new DshConfigError(400, "默认模型需要非空的 provider 与 model");
  }
  let reasoningEffort: string | undefined;
  if (input.reasoningEffort !== undefined && input.reasoningEffort !== null) {
    if (typeof input.reasoningEffort !== "string") {
      throw new DshConfigError(400, "reasoningEffort 必须是字符串");
    }
    const trimmed = input.reasoningEffort.trim();
    if (trimmed !== "") reasoningEffort = trimmed;
  }
  return {
    provider,
    model,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
  };
}

/**
 * 设置新会话默认模型：写入 profile 的 agent-default-model 行，形式对齐
 * dsh-agent-default-model 的 saveSelection({provider, model, reasoningEffort?})。
 * 省略 reasoningEffort 会删除该字段，让适配器采用自己的默认档位。
 */
export async function setDshDefaultSelection(input: unknown): Promise<DshDefaultSelection> {
  const selection = normalizeSelection(input);
  const saved = await mutatePatch((context) => {
    const profile = context.providers[selection.provider];
    if (profile === undefined) {
      throw new DshConfigError(
        400,
        `未知的 llm-pi-ai 供应商「${selection.provider}」`,
      );
    }
    const models = plainModelsOf(profile);
    if (
      models.length > 0 &&
      !models.some(
        (entry) =>
          typeof entry.id === "string" && entry.id.trim() === selection.model,
      )
    ) {
      throw new DshConfigError(
        400,
        `供应商「${selection.provider}」的 models 中没有模型「${selection.model}」`,
      );
    }
    const current = context.defaultSelection;
    if (
      current !== undefined &&
      current.provider === selection.provider &&
      current.model === selection.model &&
      current.reasoningEffort === selection.reasoningEffort
    ) {
      return undefined;
    }
    setDshDefaultSelectionInDocument(context.document, selection);
    return selection;
  });
  return saved ?? selection;
}

/**
 * 把默认供应商切到 id：保留其名下当前默认模型；否则取 models 列表的第一个模型。
 * 若默认选择本就指向该供应商且模型仍有效，则不改写文件（保留已选思考档位）。
 */
export async function switchDshProvider(id: string): Promise<DshDefaultSelection> {
  const next = await mutatePatch((context) => {
    const profile = context.providers[id];
    if (profile === undefined) {
      throw new DshConfigError(400, `未知的 llm-pi-ai 供应商「${id}」`);
    }
    const models = plainModelsOf(profile);
    if (models.length === 0) {
      throw new DshConfigError(
        400,
        "该供应商未显式声明 models（沿用内置目录），请直接添加模型或在 DSH 模型选择器中选择默认模型",
      );
    }
    const current = context.defaultSelection;
    if (
      current !== undefined &&
      current.provider === id &&
      models.some(
        (entry) =>
          typeof entry.id === "string" && entry.id.trim() === current.model,
      )
    ) {
      return undefined;
    }
    const firstId = models[0]?.id;
    const model = typeof firstId === "string" ? firstId.trim() : "";
    if (model === "") {
      throw new DshConfigError(400, "该供应商的第一个模型缺少有效 ID，无法设为默认");
    }
    const selection: DshDefaultSelection = { provider: id, model };
    setDshDefaultSelectionInDocument(context.document, selection);
    return selection;
  });
  if (next !== undefined) return next;
  // 未写盘说明当前默认值已经指向该供应商的有效模型；从磁盘读取它（含 reasoningEffort）。
  const view = await readDshConfigView();
  if (view.defaultSelection !== undefined) return view.defaultSelection;
  throw new DshConfigError(400, "该供应商没有可设为默认的模型");
}

/** 供 API 路由复用的配置绝对路径（测试/展示）。 */
export function dshConfigAbsolutePath(): string {
  return dshConfigPath();
}

/** 统一把异常转成带 HTTP 状态码的 DSH 配置错误。 */
export function toDshConfigError(error: unknown): DshConfigError {
  if (error instanceof DshConfigError) return error;
  return new DshConfigError(
    500,
    error instanceof Error ? error.message : "无法读写 DeepSeek Harness 配置",
  );
}
