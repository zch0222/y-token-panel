import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseDocument } from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readDshConfigView,
  readDshRawConfig,
  removeDshProvider,
  saveDshProvider,
  setDshDefaultSelection,
  switchDshProvider,
} from "@/lib/harness-config/dsh";
import {
  DSH_CATALOG_PROVIDER_IDS,
  deriveDshKeyRef,
  dshApiKeyDraftFailure,
  maskDshCredential,
  validateDshProviderProfile,
  type DshProviderProfile,
} from "@/lib/harness-config/dsh-schema";

const BASE_PATCH = `# 用户自己写的头部注释
- id: ui-chat
  name: "@deepseek-ai/dsh-client-ui-chat"
  config:
    transcriptView: standard
  disabled: false
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      team-gateway:
        displayName: Team Gateway
        apiKeyEnv: TEAM_GATEWAY_API_KEY
        api: openai-completions
        baseURL: https://gateway.example/v1
        headers:
          X-Custom: keep-me
        compat:
          thinkingFormat: deepseek
        retryPolicy:
          mode: normal
          maxRetries: 3
        models:
          - id: acme-think
            name: Acme Think
            contextWindow: 262144
            maxTokens: 32768
            input: [text, image]
            reasoningEfforts:
              off:
              low: low
              high: high
              max: max
            compat:
              thinkingFormat: deepseek
            extraField: preserved
      openai:
        apiKeyEnv: OPENAI_API_KEY
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: team-gateway
    model: acme-think
    reasoningEffort: high
- id: hmr
  name: "@deepseek-ai/dsh-hmr"
  disabled: !!js "!ctx.get('profileContext')"
`;

const BASE_CREDENTIALS = `version: 1
# 凭据文件注释
refs:
  TEAM_GATEWAY_API_KEY: sk-team-0123456789-secret
  OTHER_API_KEY: sk-other-secret
records:
  llm-pi-ai/openai-codex:
    kind: grant
    payload:
      type: oauth
      access: opaque-token
`;

let home: string;
let profileDir: string;
let patchPath: string;
let credentialsPath: string;
const previousEnv = new Map<string, string | undefined>();

async function currentPatch(): Promise<Record<string, unknown>[]> {
  const text = await readFile(patchPath, "utf8");
  const doc = parseDocument(text);
  expect(doc.errors).toEqual([]);
  return doc.toJS() as Record<string, unknown>[];
}

async function currentCredentials(): Promise<Record<string, unknown>> {
  const text = await readFile(credentialsPath, "utf8");
  const doc = parseDocument(text);
  expect(doc.errors).toEqual([]);
  return doc.toJS() as Record<string, unknown>;
}

function providerRow(rows: Record<string, unknown>[]): Record<string, unknown> {
  return (
    rows.find((row) => row.id === "llm-pi-ai") as {
      config: { providers: Record<string, unknown> };
    }
  ).config.providers as Record<string, unknown>;
}

beforeEach(async () => {
  for (const key of ["DSH_HOME", "DSH_PROFILE"]) {
    if (!previousEnv.has(key)) previousEnv.set(key, process.env[key]);
  }
  home = await mkdtemp(path.join(tmpdir(), "dsh-config-test-"));
  profileDir = path.join(home, "profiles", "desktop");
  patchPath = path.join(profileDir, "cordis.patch.yml");
  credentialsPath = path.join(home, ".credentials.yaml");
  await mkdir(profileDir, { recursive: true });
  await writeFile(patchPath, BASE_PATCH, "utf8");
  await writeFile(credentialsPath, BASE_CREDENTIALS, "utf8");
  process.env.DSH_HOME = home;
  process.env.DSH_PROFILE = "desktop";
});

afterEach(async () => {
  for (const key of ["DSH_HOME", "DSH_PROFILE"]) {
    const previous = previousEnv.get(key);
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  previousEnv.clear();
  await rm(home, { recursive: true, force: true });
});

describe("DSH 路径、字段与凭据预览口径", () => {
  it("deriveDshKeyRef / maskDshCredential / apiKeyFailure 对齐 DSH 源码", () => {
    expect(deriveDshKeyRef("minimax-cn")).toBe("MINIMAX_CN_API_KEY");
    expect(maskDshCredential("sk-team-0123456789-secret")).toBe(
      "sk-team-•••••••••••••cret",
    );
    expect(maskDshCredential("short-key")).toBe("•••••••••");
    expect(maskDshCredential("sk-1234567890")).toBe("•••••••••••••");
    expect(dshApiKeyDraftFailure("")).toBeUndefined();
    expect(dshApiKeyDraftFailure("   ")).toBe("blank");
    expect(dshApiKeyDraftFailure("FOO=sk-bar")).toBe("illegal");
    expect(dshApiKeyDraftFailure('"sk-bar"')).toBe("illegal");
    expect(dshApiKeyDraftFailure("sk-has space")).toBe("illegal");
    expect(dshApiKeyDraftFailure("sk-valid_123")).toBeUndefined();
  });

  it("读取视图：只回传脱敏凭据，保留高级字段并解析默认选择", async () => {
    const view = await readDshConfigView();
    expect(view.harness).toBe("dsh");
    expect(view.profile).toBe("desktop");
    expect(view.path).toBe(patchPath);
    expect(view.credentialsPath).toBe(credentialsPath);
    expect(view.exists).toBe(true);
    expect(view.readError).toBeUndefined();
    expect(view.credentialsError).toBeUndefined();
    expect(view.currentProvider).toBe("team-gateway");
    expect(view.defaultSelection).toEqual({
      provider: "team-gateway",
      model: "acme-think",
      reasoningEffort: "high",
    });
    expect(view.providers.map((item) => item.id)).toEqual([
      "team-gateway",
      "openai",
    ]);

    const team = view.providers[0];
    expect(team.catalog).toBe(false);
    expect(team.hasExplicitModels).toBe(true);
    expect(team.models).toHaveLength(1);
    expect(team.models[0]).toMatchObject({
      id: "acme-think",
      name: "Acme Think",
      contextWindow: 262144,
      maxTokens: 32768,
      input: ["text", "image"],
      extraField: "preserved",
    });
    expect(team.models[0].reasoningEfforts).toEqual({
      off: null,
      low: "low",
      high: "high",
      max: "max",
    });
    expect(team.profile.headers).toEqual({ "X-Custom": "keep-me" });
    expect(team.profile.retryPolicy).toEqual({ mode: "normal", maxRetries: 3 });
    expect(team.credential).toEqual({
      ref: "TEAM_GATEWAY_API_KEY",
      explicit: true,
      derived: false,
      stored: true,
      masked: "sk-team-•••••••••••••cret",
    });
    expect(JSON.stringify(view)).not.toContain("sk-team-0123456789-secret");
    expect(JSON.stringify(view)).not.toContain("sk-other-secret");

    const builtIn = view.providers[1];
    expect(builtIn.catalog).toBe(true);
    expect(builtIn.hasExplicitModels).toBe(false);
    expect(builtIn.models).toEqual([]);
    expect(builtIn.credential).toEqual({
      ref: "OPENAI_API_KEY",
      explicit: true,
      derived: false,
      stored: false,
    });
  });

  it("原始配置逐字节返回，包括注释与 !!js 标签；缺失文件不抛错", async () => {
    const raw = await readDshRawConfig();
    expect(raw.exists).toBe(true);
    expect(raw.content).toBe(BASE_PATCH);
    expect(raw.path).toBe(patchPath);
    expect(raw.size).toBeGreaterThan(0);
    expect(raw.mtimeMs).toBeGreaterThan(0);

    await rm(patchPath);
    const missing = await readDshRawConfig();
    expect(missing).toEqual({ path: patchPath, exists: false, content: "" });
    const view = await readDshConfigView();
    expect(view.exists).toBe(false);
    expect(view.providers).toEqual([]);
    expect(view.readError).toBeUndefined();
  });

  it("损坏的 cordis.patch.yml 报告 readError 且保存不会覆盖", async () => {
    const broken = "- id: llm-pi-ai\n  config: [unclosed\n";
    await writeFile(patchPath, broken, "utf8");
    const view = await readDshConfigView();
    expect(view.readError).toBeTruthy();
    expect(view.providers).toEqual([]);
    // 原始配置面板在解析失败时仍能读到原文。
    expect((await readDshRawConfig()).content).toBe(broken);
    await expect(
      saveDshProvider(
        "new-gateway",
        {
          api: "openai-completions",
          baseURL: "https://new.example/v1",
          models: [{ id: "m1" }],
        },
        true,
      ),
    ).rejects.toMatchObject({ status: 500 });
    expect(await readFile(patchPath, "utf8")).toBe(broken);
  });

  it("凭据库损坏时只给安全提示，不影响配置读取，更不回显值", async () => {
    const secret = "sk-super-secret-must-not-leak";
    await writeFile(credentialsPath, `version: 1\nrefs:\n  A: [${secret}\n`, "utf8");
    const view = await readDshConfigView();
    expect(view.readError).toBeUndefined();
    expect(view.credentialsError).toMatch(/解析失败/);
    expect(view.credentialsError).not.toContain(secret);
    expect(view.providers[0].credential.stored).toBe(false);
  });

  it("旧版无 version 扁平布局与非法 records 被拒绝写入，原文件保持不变", async () => {
    const flat = "DEEPSEEK_API_KEY: sk-old-flat-0123456789\n";
    await writeFile(credentialsPath, flat, "utf8");
    let view = await readDshConfigView();
    expect(view.readError).toBeUndefined();
    expect(view.credentialsError).toMatch(/version/);
    expect(view.providers[0].credential.stored).toBe(false);
    await expect(
      saveDshProvider(
        "flat-guard-gateway",
        {
          api: "openai-completions",
          baseURL: "https://flat.example/v1",
          models: [{ id: "m1" }],
        },
        true,
        { apiKey: "sk-new-flat-0123456789-secret" },
      ),
    ).rejects.toMatchObject({ status: 500 });
    expect(await readFile(credentialsPath, "utf8")).toBe(flat);
    expect(await readFile(patchPath, "utf8")).toBe(BASE_PATCH);

    // records 形状错误（未知字段）同样拒绝；诊断只点名键与字段，不泄露 payload/token。
    const badRecord = `version: 1\n# comment\nrefs:\n  TEAM_GATEWAY_API_KEY: sk-team-0123456789-secret\nrecords:\n  llm-pi-ai/openai-codex:\n    kind: grant\n    payload:\n      access: sk-record-secret-must-not-leak\n    extra: forbidden\n`;
    await writeFile(credentialsPath, badRecord, "utf8");
    view = await readDshConfigView();
    expect(view.credentialsError).toMatch(/未知字段/);
    expect(view.credentialsError).not.toContain("sk-record-secret-must-not-leak");
    const team = view.providers.find((item) => item.id === "team-gateway")!;
    await expect(
      saveDshProvider("team-gateway", team.profile, false, {
        apiKey: "sk-replace-0123456789-secret",
      }),
    ).rejects.toMatchObject({ status: 500 });
    expect(await readFile(credentialsPath, "utf8")).toBe(badRecord);
    expect(await readFile(patchPath, "utf8")).toBe(BASE_PATCH);

    // refs/records 为 null 在 DSH 里等同空节，允许读取并写入。
    await writeFile(credentialsPath, "version: 1\nrefs: null\nrecords: null\n", "utf8");
    view = await readDshConfigView();
    expect(view.credentialsError).toBeUndefined();
    expect(view.providers[0].credential.stored).toBe(false);
    await saveDshProvider("team-gateway", team.profile, false, {
      apiKey: "sk-null-sections-0123456789-secret",
    });
    const creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBe(
      "sk-null-sections-0123456789-secret",
    );
    expect(creds.records).toBeNull();
  });
});

describe("DSH 供应商校验（来自 dsh-llm-pi-ai schema 与 catalog 规则）", () => {
  const custom = (
    overrides: Partial<DshProviderProfile> = {},
  ): DshProviderProfile => ({
    api: "openai-completions",
    baseURL: "https://gateway.example/v1",
    models: [{ id: "m1" }],
    ...overrides,
  });

  it("自定义路由必须声明 api、baseURL 与非空 models；内置目录路由可继承", () => {
    expect(
      validateDshProviderProfile("acme-gateway", custom({})),
    ).toBeUndefined();
    expect(
      validateDshProviderProfile("acme-gateway", custom({ api: undefined })),
    ).toMatch(/api/);
    expect(
      validateDshProviderProfile("acme-gateway", custom({ baseURL: undefined })),
    ).toMatch(/baseURL/);
    expect(
      validateDshProviderProfile("acme-gateway", custom({ models: [] })),
    ).toMatch(/模型/);
    expect(
      validateDshProviderProfile("openai", { apiKeyEnv: "OPENAI_API_KEY" }),
    ).toBeUndefined();
    expect(
      validateDshProviderProfile("openai", { apiKeyEnv: "OPENAI_API_KEY", models: [] }),
    ).toBeUndefined();
  });

  it("拒绝不受支持的协议、非法 URL、非法凭据引用与迁移遗留字段", () => {
    expect(
      validateDshProviderProfile("acme", custom({ api: "openai" })),
    ).toMatch(/协议/);
    expect(
      validateDshProviderProfile("acme", custom({ baseURL: "ftp://gateway" })),
    ).toMatch(/HTTP/);
    expect(
      validateDshProviderProfile("acme", custom({ apiKeyEnv: "bad-ref" })),
    ).toMatch(/apiKeyEnv/);
    expect(
      validateDshProviderProfile("acme", { ...custom({}), provider: "acme" }),
    ).toMatch(/provider/);
    expect(
      validateDshProviderProfile("acme", { ...custom({}), maxRetries: 3 }),
    ).toMatch(/maxRetries/);
    expect(
      validateDshProviderProfile("acme", { ...custom({}), maxImageBytes: 1 }),
    ).toMatch(/requestImageMaxBytes/);
    expect(validateDshProviderProfile("Acme_Bad", custom())).toMatch(/Provider ID/);
  });

  it("校验模型字段：ID 必填且不重复，容量正整数，input 仅 text/image", () => {
    expect(
      validateDshProviderProfile("acme", custom({ models: [{ id: " " }] })),
    ).toMatch(/模型 ID/);
    expect(
      validateDshProviderProfile("acme", custom({ models: [{ id: "m1" }, { id: "m1" }] })),
    ).toMatch(/重复/);
    expect(
      validateDshProviderProfile("acme", custom({ models: [{ id: "m1", contextWindow: 0 }] })),
    ).toMatch(/contextWindow/);
    expect(
      validateDshProviderProfile("acme", custom({ models: [{ id: "m1", maxTokens: 1.5 }] })),
    ).toMatch(/maxTokens/);
    expect(
      validateDshProviderProfile("acme", custom({ models: [{ id: "m1", input: ["audio"] }] })),
    ).toMatch(/input/);
    expect(
      validateDshProviderProfile("acme", custom({ models: [{ id: "m1", input: [] }] })),
    ).toBeUndefined();
  });

  it("校验 reasoningEfforts：false 或非空档位映射；只有 off 可留空且至少一个思考档位", () => {
    const withEfforts = (reasoningEfforts: unknown) =>
      validateDshProviderProfile(
        "acme",
        custom({ models: [{ id: "m1", reasoningEfforts: reasoningEfforts as never }] }),
      );
    expect(withEfforts(false)).toBeUndefined();
    expect(withEfforts({ low: "low", high: "high" })).toBeUndefined();
    expect(withEfforts({ off: null, low: "low", max: "xhigh" })).toBeUndefined();
    expect(withEfforts(undefined)).toBeUndefined();
    expect(withEfforts({})).toMatch(/不能为空/);
    expect(withEfforts(null)).toMatch(/false 或档位映射/);
    expect(withEfforts({ low: null })).toMatch(/只有 off/);
    expect(withEfforts({ high: "" })).toMatch(/不能是空字符串/);
    expect(withEfforts({ off: null })).toMatch(/至少需要一个/);
    expect(withEfforts({ ultra: "ultra" })).toMatch(/未知档位/);
    // Gemini 协议只能 minimal/low/medium/high/xhigh 且值与档位同名。
    expect(
      validateDshProviderProfile(
        "gemini-gateway",
        custom({
          api: "google-generative-ai",
          baseURL: "https://generativelanguage.googleapis.com/v1beta",
          models: [{ id: "gemini-x", reasoningEfforts: { low: "low", high: "high" } }],
        }),
      ),
    ).toBeUndefined();
    expect(
      validateDshProviderProfile(
        "gemini-gateway",
        custom({
          api: "google-generative-ai",
          baseURL: "https://generativelanguage.googleapis.com/v1beta",
          models: [{ id: "gemini-x", reasoningEfforts: { off: null, low: "low" } }],
        }),
      ),
    ).toMatch(/Gemini/);
  });

  it("校验图文预算联动与未展示字段的形状", () => {
    expect(
      validateDshProviderProfile(
        "acme",
        custom({ maxRequestImageBytes: 40, requestImageBudgetCount: 20 }),
      ),
    ).toMatch(/4 倍/);
    expect(
      validateDshProviderProfile(
        "acme",
        custom({
          maxRequestImages: 5,
          imageOffloadCountQuantum: 6,
        }),
      ),
    ).toMatch(/imageOffloadCountQuantum/);
    expect(
      validateDshProviderProfile("acme", custom({ defaultInput: [] })),
    ).toMatch(/defaultInput/);
    expect(
      validateDshProviderProfile("acme", custom({ headers: { "bad header": "v" } })),
    ).toMatch(/请求头/);
    expect(
      validateDshProviderProfile("acme", custom({ reasoning: "turbo" })),
    ).toMatch(/reasoning/);
    expect(
      validateDshProviderProfile("acme", custom({ compat: { thinkingFormat: "deepseek" } })),
    ).toBeUndefined();
  });

  it("compat 按 DSH COMPAT_GATES 与 config.ts 类型校验；google-ai-ultra 不属于内置目录", () => {
    expect(DSH_CATALOG_PROVIDER_IDS).not.toContain("google-ai-ultra");
    expect(
      validateDshProviderProfile("google-ai-ultra", {}),
    ).toMatch(/api/);
    const withCompat = (compat: unknown, api = "openai-completions") =>
      validateDshProviderProfile(
        "acme",
        custom({ api, compat: compat as never }),
      );
    expect(withCompat({ thinkingFormat: "deepseek" })).toBeUndefined();
    expect(withCompat({ maxTokensField: "max_tokens" })).toBeUndefined();
    expect(
      withCompat({
        chatTemplateKwargs: {
          enable_thinking: true,
          thinking: { $var: "thinking.effort", omitWhenOff: false },
        },
      }),
    ).toBeUndefined();
    expect(withCompat({ supportsDeveloperRole: null })).toMatch(/没有值/);
    expect(withCompat({ supportsStore: "yes" })).toMatch(/布尔值/);
    expect(withCompat({ maxTokensField: "max_output_tokens" })).toMatch(/maxTokensField/);
    expect(withCompat({ thinkingFormat: "vendor-magic" })).toMatch(/thinkingFormat/);
    expect(withCompat({ chatTemplateKwargs: { x: { $var: "thinking.nope" } } })).toMatch(/thinking\.enabled/);
    expect(withCompat({ openRouterRouting: {} })).toMatch(/未知或未开放/);
    // Responses-only 开关放到 openai-completions 上必须被拒绝。
    expect(
      withCompat({ supportsMaxOutputTokens: false }, "openai-completions"),
    ).toMatch(/不接受/);
    expect(
      withCompat({ supportsMaxOutputTokens: false }, "openai-responses"),
    ).toBeUndefined();
    // Anthropic 不接受 completions 的 thinkingFormat。
    expect(
      withCompat({ thinkingFormat: "deepseek" }, "anthropic-messages"),
    ).toMatch(/不接受/);
    // 模型级 compat 与路由显式 api 同样按协议 gate 校验。
    expect(
      validateDshProviderProfile(
        "acme",
        custom({
          api: "anthropic-messages",
          models: [{ id: "m1", compat: { supportsStrictMode: true } }],
        }),
      ),
    ).toMatch(/不接受/);
    expect(
      validateDshProviderProfile(
        "acme",
        custom({
          api: "openai-completions",
          models: [{ id: "m1", compat: { thinkingFormat: "deepseek" } }],
        }),
      ),
    ).toBeUndefined();
    // 内置目录路由未显式声明 api 时不猜协议，但字段名与类型仍严格校验。
    expect(
      validateDshProviderProfile("openai", {
        models: [{ id: "gpt-x", compat: { supportsStrictMode: true } }],
      }),
    ).toBeUndefined();
    expect(
      validateDshProviderProfile("openai", {
        models: [{ id: "gpt-x", compat: { notARealSwitch: true } }],
      }),
    ).toMatch(/未知或未开放/);
  });
});

describe("DSH 供应商写入、凭据与默认模型", () => {
  it("新增供应商并写入派生凭据引用：patch 不出现密钥字面量，其他内容保留", async () => {
    const payload: DshProviderProfile = {
      displayName: "New Gateway",
      api: "openai-completions",
      baseURL: "https://new.example/v1",
      models: [{ id: "new-model", name: "New Model", contextWindow: 131072 }],
    };
    await saveDshProvider("new-gateway", payload, true, {
      apiKey: "sk-new-0123456789-secret",
    });

    const patchText = await readFile(patchPath, "utf8");
    expect(patchText).toContain("# 用户自己写的头部注释");
    expect(patchText).toContain('!!js "!ctx.get(\'profileContext\')"');
    expect(patchText).not.toContain("sk-new-0123456789-secret");
    const rows = await currentPatch();
    const providers = providerRow(rows);
    expect(providers["new-gateway"]).toMatchObject({
      displayName: "New Gateway",
      apiKeyEnv: "NEW_GATEWAY_API_KEY",
      api: "openai-completions",
      baseURL: "https://new.example/v1",
      models: [{ id: "new-model", name: "New Model", contextWindow: 131072 }],
    });
    expect(providers["team-gateway"]).toMatchObject({
      displayName: "Team Gateway",
      headers: { "X-Custom": "keep-me" },
    });

    const creds = await currentCredentials();
    expect(creds.version).toBe(1);
    expect((creds.refs as Record<string, string>).NEW_GATEWAY_API_KEY).toBe(
      "sk-new-0123456789-secret",
    );
    expect((creds.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBe(
      "sk-team-0123456789-secret",
    );
    expect((creds.refs as Record<string, string>).OTHER_API_KEY).toBe(
      "sk-other-secret",
    );
    expect(creds.records).toEqual({
      "llm-pi-ai/openai-codex": {
        kind: "grant",
        payload: { type: "oauth", access: "opaque-token" },
      },
    });
    expect(await readFile(credentialsPath, "utf8")).toContain("# 凭据文件注释");

    const view = await readDshConfigView();
    const created = view.providers.find((item) => item.id === "new-gateway");
    expect(created?.credential).toMatchObject({
      ref: "NEW_GATEWAY_API_KEY",
      explicit: true,
      derived: false,
      stored: true,
    });
    expect(JSON.stringify(view)).not.toContain("sk-new-0123456789-secret");
  });

  it("新增时显式 apiKeyEnv 优先，密钥写入该引用；缺少密钥的 Gemini 自定义路由被拒绝", async () => {
    await saveDshProvider(
      "explicit-ref-gateway",
      {
        apiKeyEnv: "MY_CUSTOM_REF",
        api: "anthropic-messages",
        baseURL: "https://explicit.example/v1",
        models: [{ id: "claude-x" }],
      },
      true,
      { apiKey: "sk-explicit-0123456789-secret" },
    );
    const creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).MY_CUSTOM_REF).toBe(
      "sk-explicit-0123456789-secret",
    );
    const view = await readDshConfigView();
    expect(view.providers.find((item) => item.id === "explicit-ref-gateway")?.credential)
      .toMatchObject({ ref: "MY_CUSTOM_REF", explicit: true, derived: false, stored: true });

    await expect(
      saveDshProvider(
        "gemini-gateway",
        {
          api: "google-generative-ai",
          baseURL: "https://generativelanguage.googleapis.com/v1beta",
          models: [{ id: "gemini-x" }],
        },
        true,
      ),
    ).rejects.toMatchObject({ status: 400 });
    // 没有写入任何配置或凭据。
    expect(Object.keys(providerRow(await currentPatch()))).not.toContain("gemini-gateway");
  });

  it("新建冲突 409，空路由键/非法路由键/非法密钥输入 400，且不改变磁盘", async () => {
    await expect(
      saveDshProvider(
        "team-gateway",
        {
          api: "openai-completions",
          baseURL: "https://x.example/v1",
          models: [{ id: "m" }],
        },
        true,
      ),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      saveDshProvider(
        "Bad_Route",
        { api: "openai-completions", baseURL: "https://x.example/v1", models: [{ id: "m" }] },
        true,
      ),
    ).rejects.toMatchObject({ status: 400 });
    for (const badKey of ["   ", "sk-has space", "FOO=bar", '"sk-quoted"', "sk-\u4e2d"]) {
      await expect(
        saveDshProvider(
          "key-check",
          { api: "openai-completions", baseURL: "https://x.example/v1", models: [{ id: "m" }] },
          true,
          { apiKey: badKey },
        ),
      ).rejects.toMatchObject({ status: 400 });
    }
    await expect(
      saveDshProvider(
        "key-check",
        { api: "openai-completions", baseURL: "https://x.example/v1", models: [{ id: "m" }] },
        true,
        { apiKey: "sk-valid", clearApiKey: true },
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(await readFile(patchPath, "utf8")).toBe(BASE_PATCH);
    expect(await readFile(credentialsPath, "utf8")).toBe(BASE_CREDENTIALS);
  });

  it("编辑时保留高级字段与已存密钥；可显式清除或替换密钥；不会触碰其他 refs/records", async () => {
    const view = await readDshConfigView();
    const team = view.providers.find((item) => item.id === "team-gateway");
    expect(team).toBeDefined();
    const edited = structuredClone(team!.profile);
    edited.displayName = "Team Gateway Renamed";
    await saveDshProvider("team-gateway", edited, false);
    let creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBe(
      "sk-team-0123456789-secret",
    );
    const stored = providerRow(await currentPatch())["team-gateway"] as DshProviderProfile;
    expect(stored.displayName).toBe("Team Gateway Renamed");
    expect(stored.headers).toEqual({ "X-Custom": "keep-me" });
    expect(stored.compat).toEqual({ thinkingFormat: "deepseek" });
    expect(stored.retryPolicy).toEqual({ mode: "normal", maxRetries: 3 });
    expect((stored.models?.[0] as Record<string, unknown>).extraField).toBe("preserved");
    expect(stored.models?.[0].reasoningEfforts).toEqual({
      off: null,
      low: "low",
      high: "high",
      max: "max",
    });

    // 不清除时即使模型改动而密钥为空，也保留已存值。
    const afterEdit = await readDshConfigView();
    const teamAgain = afterEdit.providers.find((item) => item.id === "team-gateway")!;
    await saveDshProvider("team-gateway", teamAgain.profile, false, { apiKey: "" });
    creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBe(
      "sk-team-0123456789-secret",
    );

    await saveDshProvider("team-gateway", teamAgain.profile, false, {
      clearApiKey: true,
    });
    creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBeUndefined();
    expect((creds.refs as Record<string, string>).OTHER_API_KEY).toBe("sk-other-secret");
    expect(creds.records).toBeDefined();
    let updatedView = await readDshConfigView();
    expect(updatedView.providers[0].credential).toMatchObject({
      ref: "TEAM_GATEWAY_API_KEY",
      explicit: true,
      stored: false,
    });
    expect(JSON.stringify(updatedView)).not.toContain("sk-other-secret");

    await saveDshProvider("team-gateway", teamAgain.profile, false, {
      apiKey: "sk-team-replaced-0123456789",
    });
    creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBe(
      "sk-team-replaced-0123456789",
    );
    expect((creds.refs as Record<string, string>).OTHER_API_KEY).toBe("sk-other-secret");
    updatedView = await readDshConfigView();
    expect(updatedView.providers[0].credential.stored).toBe(true);
    expect(updatedView.providers[0].credential.masked).toBe(
      "sk-team-•••••••••••••••6789",
    );
  });

  it("更新不存在的供应商返回 404；传入非法 profile 400 且不落盘", async () => {
    await expect(
      saveDshProvider(
        "missing",
        { api: "openai-completions", baseURL: "https://x.example/v1", models: [{ id: "m" }] },
        false,
      ),
    ).rejects.toMatchObject({ status: 404 });
    const view = await readDshConfigView();
    await expect(
      saveDshProvider(
        "team-gateway",
        { ...view.providers[0].profile, models: [{ id: "m1" }, { id: "m1" }] },
        false,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(await readFile(patchPath, "utf8")).toBe(BASE_PATCH);
  });

  it("删除供应商保留其他行，清理约定派生引用；自定义引用对应的密钥保留", async () => {
    const before = await currentPatch();
    const team = (providerRow(before)["team-gateway"] ?? {}) as DshProviderProfile;
    expect(team.apiKeyEnv).toBe("TEAM_GATEWAY_API_KEY");

    // TEAM_GATEWAY_API_KEY 正是 deriveKeyRef("team-gateway")，删除时清理该派生密钥。
    const removed = await removeDshProvider("team-gateway");
    expect(removed).toEqual({ removed: true, credentialCleared: true });
    const after = await currentPatch();
    expect(Object.keys(providerRow(after))).toEqual(["openai"]);
    expect(after.find((row) => row.id === "agent-default-model")).toEqual(
      before.find((row) => row.id === "agent-default-model"),
    );
    const credsAfter = await currentCredentials();
    expect((credsAfter.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBeUndefined();
    expect((credsAfter.refs as Record<string, string>).OTHER_API_KEY).toBe("sk-other-secret");
    const text = await readFile(patchPath, "utf8");
    expect(text).toContain("# 用户自己写的头部注释");
    expect(text).toContain('!!js "!ctx.get(\'profileContext\')"');
    expect(text).not.toContain("retryPolicy:");
    // 删除不存在的供应商是幂等的。
    expect(await removeDshProvider("ghost")).toEqual({
      removed: false,
      credentialCleared: false,
    });

    // 自定义引用名不等于派生名：删除供应商时保留共享凭据。
    await saveDshProvider(
      "custom-ref-gateway",
      {
        apiKeyEnv: "SHARED_GATEWAY_SECRET",
        api: "openai-completions",
        baseURL: "https://shared.example/v1",
        models: [{ id: "m1" }],
      },
      true,
      { apiKey: "sk-shared-0123456789-secret" },
    );
    expect(await removeDshProvider("custom-ref-gateway")).toEqual({
      removed: true,
      credentialCleared: false,
    });
    const credsAgain = await currentCredentials();
    expect((credsAgain.refs as Record<string, string>).SHARED_GATEWAY_SECRET).toBe(
      "sk-shared-0123456789-secret",
    );
    expect((credsAgain.refs as Record<string, string>).OTHER_API_KEY).toBe("sk-other-secret");
  });

  it("删除派生引用的供应商时清理对应密钥，不触碰其他凭据", async () => {
    await saveDshProvider(
      "disposable-gateway",
      {
        apiKeyEnv: "DISPOSABLE_GATEWAY_API_KEY",
        api: "openai-completions",
        baseURL: "https://disposable.example/v1",
        models: [{ id: "m1" }],
      },
      true,
      { apiKey: "sk-disposable-0123456789" },
    );
    let creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).DISPOSABLE_GATEWAY_API_KEY).toBe(
      "sk-disposable-0123456789",
    );
    const removed = await removeDshProvider("disposable-gateway");
    expect(removed).toEqual({ removed: true, credentialCleared: true });
    creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).DISPOSABLE_GATEWAY_API_KEY).toBeUndefined();
    expect((creds.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBe(
      "sk-team-0123456789-secret",
    );
    expect((creds.refs as Record<string, string>).OTHER_API_KEY).toBe("sk-other-secret");
  });

  it("设置默认模型写入 agent-default-model；省略 reasoningEffort 时移除该字段", async () => {
    const saved = await setDshDefaultSelection({
      provider: "openai",
      model: "gpt-x",
    });
    expect(saved).toEqual({ provider: "openai", model: "gpt-x" });
    let rows = await currentPatch();
    let row = rows.find((item) => item.id === "agent-default-model") as {
      config: Record<string, unknown>;
    };
    expect(row.config).toEqual({ provider: "openai", model: "gpt-x" });
    let view = await readDshConfigView();
    expect(view.currentProvider).toBe("openai");
    expect(view.defaultSelection).toEqual({ provider: "openai", model: "gpt-x" });

    await setDshDefaultSelection({
      provider: "team-gateway",
      model: "acme-think",
      reasoningEffort: "max",
    });
    view = await readDshConfigView();
    expect(view.currentProvider).toBe("team-gateway");
    expect(view.defaultSelection).toEqual({
      provider: "team-gateway",
      model: "acme-think",
      reasoningEffort: "max",
    });
    // 未知供应商/模型、非法字段不写盘。
    const before = await readFile(patchPath, "utf8");
    await expect(
      setDshDefaultSelection({ provider: "unknown", model: "m" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      setDshDefaultSelection({ provider: "team-gateway", model: "missing" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      setDshDefaultSelection({ provider: "team-gateway", model: "" }),
    ).rejects.toMatchObject({ status: 400 });
    expect(await readFile(patchPath, "utf8")).toBe(before);
    rows = await currentPatch();
    row = rows.find((item) => item.id === "agent-default-model") as {
      config: Record<string, unknown>;
    };
    expect(row.config).toEqual({
      provider: "team-gateway",
      model: "acme-think",
      reasoningEffort: "max",
    });
  });

  it("设为当前供应商：保留本供应商当前模型；否则取第一个模型；无显式模型的目录路由拒绝", async () => {
    // 初始默认已指向 team-gateway/acme-think(reasoningEffort=high)：保持不动。
    const kept = await switchDshProvider("team-gateway");
    expect(kept).toEqual({
      provider: "team-gateway",
      model: "acme-think",
      reasoningEffort: "high",
    });
    await setDshDefaultSelection({ provider: "openai", model: "gpt-x" });
    const switched = await switchDshProvider("team-gateway");
    expect(switched).toEqual({ provider: "team-gateway", model: "acme-think" });
    const view = await readDshConfigView();
    expect(view.defaultSelection).toEqual({
      provider: "team-gateway",
      model: "acme-think",
    });
    await expect(switchDshProvider("openai")).rejects.toMatchObject({
      status: 400,
    });
    await expect(switchDshProvider("ghost")).rejects.toMatchObject({ status: 400 });
  });

  it("缺失 patch 时新增会创建 profiles/<profile>/cordis.patch.yml 并保留身份设置", async () => {
    await rm(patchPath);
    await saveDshProvider(
      "first-gateway",
      {
        api: "openai-responses",
        baseURL: "https://first.example/v1",
        models: [{ id: "m1", reasoningEfforts: { low: "low", high: "high" } }],
      },
      true,
      { apiKey: "sk-first-0123456789-secret" },
    );
    const view = await readDshConfigView();
    expect(view.exists).toBe(true);
    expect(view.providers.map((item) => item.id)).toEqual(["first-gateway"]);
    expect(view.providers[0].credential).toMatchObject({
      ref: "FIRST_GATEWAY_API_KEY",
      stored: true,
    });
    const text = await readFile(patchPath, "utf8");
    expect(text).toContain("llm-pi-ai");
    expect(text).not.toContain("sk-first-0123456789-secret");
    await setDshDefaultSelection({ provider: "first-gateway", model: "m1" });
    const rows = await currentPatch();
    expect(rows.find((row) => row.id === "agent-default-model")).toMatchObject({
      name: "@deepseek-ai/dsh-agent-default-model",
      config: { provider: "first-gateway", model: "m1" },
    });
  });

  it("凭据文件不存在时保存密钥会新建 version:1 + refs；未知顶层大整数保持不变", async () => {
    await rm(credentialsPath);
    await saveDshProvider(
      "first-credential-gateway",
      {
        api: "openai-completions",
        baseURL: "https://cred.example/v1",
        models: [{ id: "m1" }],
      },
      true,
      { apiKey: "sk-first-credential-0123456789" },
    );
    let creds = await currentCredentials();
    expect(creds.version).toBe(1);
    expect((creds.refs as Record<string, string>).FIRST_CREDENTIAL_GATEWAY_API_KEY).toBe(
      "sk-first-credential-0123456789",
    );

    const big = "123456789012345678901234567890";
    await writeFile(
      credentialsPath,
      `version: 1\nforeign_big: ${big}\nrefs:\n  TEAM_GATEWAY_API_KEY: sk-team-0123456789-secret\n`,
      "utf8",
    );
    await setDshDefaultSelection({
      provider: "first-credential-gateway",
      model: "m1",
    });
    const view = await readDshConfigView();
    const first = view.providers.find((item) => item.id === "first-credential-gateway")!;
    await saveDshProvider("first-credential-gateway", first.profile, false, {
      apiKey: "sk-replaced-0123456789-secret",
    });
    const text = await readFile(credentialsPath, "utf8");
    expect(text).toContain(`foreign_big: ${big}`);
    creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).FIRST_CREDENTIAL_GATEWAY_API_KEY).toBe(
      "sk-replaced-0123456789-secret",
    );
    expect((creds.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBe(
      "sk-team-0123456789-secret",
    );
  });

  it("providers 内部的注释与 !!js 在编辑其他供应商/其他字段时按 AST 节点保留", async () => {
    const rich = `# 头部注释
- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      js-gateway:
        # providers 内部注释：js-gateway 的显示名来自环境表达式
        displayName: !!js "process.env.GW_NAME || 'JS Gateway'"
        apiKeyEnv: JS_GATEWAY_API_KEY
        api: openai-completions
        # 基础地址同样是 !!js 表达式，注释与标签都必须保留
        baseURL: !!js "process.env.GW_URL || 'https://js.example/v1'" # 行尾注释
        models:
          - id: js-model
            name: !!js "'JS Model'"
            contextWindow: 131072
      plain-gateway:
        apiEnvPlaceholder: keep-me
- id: hmr
  name: "@deepseek-ai/dsh-hmr"
  disabled: !!js "!ctx.get('profileContext')"
`;
    await writeFile(patchPath, rich, "utf8");
    const initial = await readDshConfigView();
    expect(initial.readError).toBeUndefined();
    const jsGateway = initial.providers.find((item) => item.id === "js-gateway")!;
    expect(jsGateway.profile.displayName).toBe("process.env.GW_NAME || 'JS Gateway'");
    expect(jsGateway.profile.baseURL).toBe("process.env.GW_URL || 'https://js.example/v1'");

    // 1) 编辑另一个供应商：js-gateway 整段 AST 原样保留（包括 providers 内的注释与 !!js）。
    await saveDshProvider(
      "plain-gateway",
      {
        api: "openai-completions",
        baseURL: "https://plain.example/v1",
        models: [{ id: "plain-model" }],
      },
      false,
    );
    let text = await readFile(patchPath, "utf8");
    expect(text).toContain("# providers 内部注释：js-gateway 的显示名来自环境表达式");
    expect(text).toContain('displayName: !!js "process.env.GW_NAME || \'JS Gateway\'"');
    expect(text).toContain("# 基础地址同样是 !!js 表达式，注释与标签都必须保留");
    expect(text).toContain(
      'baseURL: !!js "process.env.GW_URL || \'https://js.example/v1\'" # 行尾注释',
    );
    expect(text).toContain('name: !!js "\'JS Model\'"');
    expect(text).toContain('!!js "!ctx.get(\'profileContext\')"');

    // 2) 直接编辑含 !!js 的 js-gateway：面板明确拒绝重写，文件逐字节不动。
    //    （读出的表达式字符串不是可安全回写的配置值，不能假装它是普通 baseURL/models。）
    const refreshed = await readDshConfigView();
    const toEdit = structuredClone(
      refreshed.providers.find((item) => item.id === "js-gateway")!.profile,
    );
    toEdit.models = [{ ...toEdit.models![0], contextWindow: 262144 }];
    const beforeRejectedEdit = await readFile(patchPath, "utf8");
    await expect(
      saveDshProvider("js-gateway", toEdit, false),
    ).rejects.toMatchObject({ status: 409 });
    text = await readFile(patchPath, "utf8");
    expect(text).toBe(beforeRejectedEdit);
    expect(text).toContain("# providers 内部注释：js-gateway 的显示名来自环境表达式");
    expect(text).toContain('displayName: !!js "process.env.GW_NAME || \'JS Gateway\'"');
    expect(text).toContain("# 基础地址同样是 !!js 表达式，注释与标签都必须保留");
    expect(text).toContain(
      'baseURL: !!js "process.env.GW_URL || \'https://js.example/v1\'" # 行尾注释',
    );
    expect(text).not.toContain("contextWindow: 262144");
    const after = await readDshConfigView();
    expect(after.readError).toBeUndefined();
  });

  it("删除时：仅显式 apiKeyEnv 等于派生名才清理；未声明 apiKeyEnv 的隐式同名 ref 保留", async () => {
    // 先通过正常保存创建带派生密钥的供应商，再把 profile 的 apiKeyEnv 手工去掉，
    // 模拟“refs 里有 <ROUTE>_API_KEY，但 profile 未显式引用”的旧/手工配置。
    await saveDshProvider(
      "implicit-gateway",
      {
        api: "openai-completions",
        baseURL: "https://implicit.example/v1",
        models: [{ id: "m1" }],
      },
      true,
      { apiKey: "sk-implicit-0123456789-secret" },
    );
    let text = await readFile(patchPath, "utf8");
    text = text.replace(/^\s+apiKeyEnv: IMPLICIT_GATEWAY_API_KEY\n/m, "");
    await writeFile(patchPath, text, "utf8");
    const view = await readDshConfigView();
    const implicit = view.providers.find((item) => item.id === "implicit-gateway")!;
    expect(implicit.credential).toMatchObject({
      ref: "IMPLICIT_GATEWAY_API_KEY",
      explicit: false,
      derived: true,
      stored: true,
    });
    const removed = await removeDshProvider("implicit-gateway");
    expect(removed).toEqual({ removed: true, credentialCleared: false });
    expect(
      (await currentCredentials()).refs as Record<string, string>,
    ).toHaveProperty("IMPLICIT_GATEWAY_API_KEY", "sk-implicit-0123456789-secret");
    expect(Object.keys(providerRow(await currentPatch()))).not.toContain("implicit-gateway");
  });

  it("删除时先清理派生凭据再改配置：凭据清理失败则供应商保留且可重试", async () => {
    const before = await readFile(patchPath, "utf8");
    const brokenCredentials = "version: 1\nrefs: [broken\n";
    await writeFile(credentialsPath, brokenCredentials, "utf8");
    await expect(removeDshProvider("team-gateway")).rejects.toMatchObject({
      status: 500,
    });
    // 第一步清理凭据失败：profile 原样不动，凭据文件也不会被覆盖。
    expect(await readFile(patchPath, "utf8")).toBe(before);
    expect(await readFile(credentialsPath, "utf8")).toBe(brokenCredentials);

    // 修复凭据库后重试：先清理 TEAM_GATEWAY_API_KEY，再删除 profile（幂等重试）。
    await writeFile(credentialsPath, BASE_CREDENTIALS, "utf8");
    expect(await removeDshProvider("team-gateway")).toEqual({
      removed: true,
      credentialCleared: true,
    });
    const creds = await currentCredentials();
    expect((creds.refs as Record<string, string>).TEAM_GATEWAY_API_KEY).toBeUndefined();
    expect((creds.refs as Record<string, string>).OTHER_API_KEY).toBe("sk-other-secret");
    expect(Object.keys(providerRow(await currentPatch()))).not.toContain("team-gateway");
  });
});
