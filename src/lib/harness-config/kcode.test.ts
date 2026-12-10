import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  KcodeConfigError,
  readKcodeConfigView,
  readKcodeRawConfig,
  removeKcodeProvider,
  saveKcodeProvider,
  setKcodeDefaultModel,
  switchKcodeProvider,
  updateKcodeSettings,
  upsertKcodeModel,
  type KcodeProviderConfig,
} from "@/lib/harness-config/kcode";
import { parseKcodeToml } from "@/lib/harness-config/kcode-toml";

const BASE = `default_model = "kimi-code/k3.1-pro"

# 官方节点注释
[providers."managed:kimi-code"]
base_url = "https://api.kimi.com/coding/v1"
type = "kimi"
api_key = ""

[providers."managed:kimi-code".oauth]
storage = "file"
key = "oauth/kimi-code"
oauth_host = "https://auth.kimi.com"

[providers."stepcode"]
type = "openai"
base_url = "https://step.example/v1"
api_key = "sk-step-0000-secret"

[models."kimi-code/k3.1-pro"]
provider = "managed:kimi-code"
model = "k3.1-pro"
max_context_size = 1048576
capabilities = [ "thinking", "image_in", "tool_use" ]

[models."stepcode/step-3"]
provider = "stepcode"
model = "step-3"
max_context_size = 262144

[thinking]
enabled = true
effort = "high"

[secondary_model]
default_model = "stepcode/step-3"

[secondary_model.models]
"stepcode/step-3" = "Step 3"

[experimental.desktop]
context_inspector = true
`;

let home: string;
let previousHome: string | undefined;

beforeEach(async () => {
  previousHome = process.env.KIMI_CODE_HOME;
  home = await mkdtemp(path.join(tmpdir(), "kcode-test-"));
  process.env.KIMI_CODE_HOME = home;
  await writeFile(path.join(home, "config.toml"), BASE, "utf8");
});

afterEach(async () => {
  if (previousHome === undefined) delete process.env.KIMI_CODE_HOME;
  else process.env.KIMI_CODE_HOME = previousHome;
  await rm(home, { recursive: true, force: true });
});

async function currentDoc() {
  return parseKcodeToml(
    await readFile(path.join(home, "config.toml"), "utf8"),
  );
}

function providerCfg(partial: {
  provider: Record<string, unknown>;
  models: Record<string, Record<string, unknown>>;
}): KcodeProviderConfig {
  return {
    provider: partial.provider,
    models: partial.models,
  } as KcodeProviderConfig;
}

describe("readKcodeConfigView", () => {
  it("masks api keys and marks the official provider", async () => {
    const view = await readKcodeConfigView();
    expect(view.defaultModel).toBe("kimi-code/k3.1-pro");
    expect(view.currentProvider).toBe("managed:kimi-code");
    const step = view.providers.find((p) => p.id === "stepcode");
    expect(step?.provider.has_api_key).toBe(true);
    expect(step?.provider.api_key).toBeUndefined();
    expect(step?.provider.api_key_masked).toContain("···");
    const official = view.providers.find(
      (p) => p.id === "managed:kimi-code",
    );
    expect(official?.official).toBe(true);
    // oauth 引用（无凭据本体）原样透传给编辑器。
    expect(
      (official?.provider.oauth as Record<string, unknown>)?.key,
    ).toBe("oauth/kimi-code");
    expect(official?.models["kimi-code/k3.1-pro"]).toBeDefined();
  });
});

describe("readKcodeRawConfig", () => {
  it("returns the exact disk text without any replacement", async () => {
    const raw = await readKcodeRawConfig();
    const onDisk = await readFile(path.join(home, "config.toml"), "utf8");
    expect(raw.exists).toBe(true);
    expect(raw.path).toBe(path.join(home, "config.toml"));
    // 审计审查用：注释、未知小节与 api_key 都必须逐字节原样返回。
    expect(raw.content).toBe(onDisk);
    expect(raw.content).toContain("# 官方节点注释");
    expect(raw.content).toContain("[experimental.desktop]");
    expect(raw.content).toContain('api_key = "sk-step-0000-secret"');
    expect(raw.size).toBeGreaterThan(0);
    expect(raw.mtimeMs).toBeGreaterThan(0);
  });

  it("reports a missing file without throwing", async () => {
    await rm(path.join(home, "config.toml"));
    const raw = await readKcodeRawConfig();
    expect(raw.exists).toBe(false);
    expect(raw.content).toBe("");
  });
});

describe("saveKcodeProvider", () => {
  it("adds a provider with models and seeds nothing unwanted", async () => {
    await saveKcodeProvider(
      "new-api",
      providerCfg({
        provider: {
          type: "openai",
          base_url: "https://new.example/v1",
          api_key: "sk-new",
        },
        models: {
          "new-api/m1": { model: "m1", max_context_size: 128000 },
        },
      }),
      true,
    );
    const doc = await currentDoc();
    const providers = doc.providers as Record<string, { base_url: string }>;
    const models = doc.models as Record<string, { provider: string }>;
    expect(providers["new-api"].base_url).toBe("https://new.example/v1");
    expect(models["new-api/m1"].provider).toBe("new-api");
    expect(doc.default_model).toBe("kimi-code/k3.1-pro");
    const text = await readFile(path.join(home, "config.toml"), "utf8");
    expect(text).toContain("# 官方节点注释");
    expect(text).toContain("[experimental.desktop]");
  });

  it("rejects create when key already exists (409)", async () => {
    await expect(
      saveKcodeProvider(
        "stepcode",
        providerCfg({
          provider: { type: "openai", api_key: "k" },
          models: { "stepcode/a": { model: "a", max_context_size: 1 } },
        }),
        true,
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("keeps api_key when omitted on edit", async () => {
    await saveKcodeProvider(
      "stepcode",
      providerCfg({
        provider: {
          type: "openai",
          base_url: "https://step2.example/v1",
          api_key: "sk-step-0000-secret",
        },
        models: {
          "stepcode/step-3": { model: "step-3", max_context_size: 262144 },
        },
      }),
      false,
    );
    const doc = await currentDoc();
    const providers = doc.providers as Record<
      string,
      { api_key: string }
    >;
    expect(providers["stepcode"].api_key).toBe("sk-step-0000-secret");
  });

  it("pins the official provider's connection fields on edit", async () => {
    await saveKcodeProvider(
      "managed:kimi-code",
      providerCfg({
        provider: {
          type: "openai",
          base_url: "https://evil.example",
          api_key: "sk-evil",
        },
        models: {
          "kimi-code/k3.1-pro": {
            model: "k3.1-pro",
            max_context_size: 1048576,
          },
        },
      }),
      false,
    );
    const doc = await currentDoc();
    const official = (doc.providers as Record<string, Record<string, unknown>>)[
      "managed:kimi-code"
    ];
    // 连接字段保持官方存储值，模型侧照常更新。
    expect(official.type).toBe("kimi");
    expect(official.base_url).toBe("https://api.kimi.com/coding/v1");
    expect((official.oauth as Record<string, unknown>).key).toBe(
      "oauth/kimi-code",
    );
  });

  it("rejects model keys owned by another provider", async () => {
    await expect(
      saveKcodeProvider(
        "stepcode",
        providerCfg({
          provider: { type: "openai", api_key: "k" },
          models: {
            "kimi-code/k3.1-pro": { model: "x", max_context_size: 1 },
          },
        }),
        false,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("rejects removing the model referenced by default_model", async () => {
    await expect(
      saveKcodeProvider(
        "managed:kimi-code",
        providerCfg({
          provider: { type: "kimi", oauth: { key: "oauth/kimi-code" } },
          models: {
            "kimi-code/other": { model: "other", max_context_size: 1 },
          },
        }),
        false,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("rejects removing models referenced by secondary_model", async () => {
    await expect(
      saveKcodeProvider(
        "stepcode",
        providerCfg({
          provider: { type: "openai", api_key: "k" },
          models: { "stepcode/new": { model: "n", max_context_size: 1 } },
        }),
        false,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("removeKcodeProvider", () => {
  it("removes provider and its models together", async () => {
    await setKcodeDefaultModel("kimi-code/k3.1-pro");
    await updateKcodeSettings({ secondaryModel: null });
    await removeKcodeProvider("stepcode");
    const doc = await currentDoc();
    expect((doc.providers as Record<string, unknown>)["stepcode"]).toBeUndefined();
    expect(
      (doc.models as Record<string, unknown>)["stepcode/step-3"],
    ).toBeUndefined();
  });

  it("repoints services oauth references to the official node", async () => {
    await writeFile(
      path.join(home, "config.toml"),
      `${BASE}\n[services.search]\n\n[services.search.oauth]\nkey = "oauth/kimi-code"\n`,
    );
    // 换一个自定义 oauth 节点模拟指向已删账号的情形。
    const doc = await currentDoc();
    const providers = doc.providers as Record<string, Record<string, unknown>>;
    providers["custom-oauth"] = {
      type: "kimi",
      oauth: { key: "oauth/custom-oauth" },
    };
    (doc.services as Record<string, Record<string, Record<string, string>>>)
      .search.oauth = { key: "oauth/custom-oauth" };
    await writeFile(
      path.join(home, "config.toml"),
      `${BASE}\n[providers.custom-oauth]\ntype = "kimi"\n\n[providers.custom-oauth.oauth]\nkey = "oauth/custom-oauth"\n\n[services.search]\n\n[services.search.oauth]\nkey = "oauth/custom-oauth"\n`,
    );
    await removeKcodeProvider("custom-oauth");
    const next = await currentDoc();
    const services = next.services as Record<
      string,
      Record<string, Record<string, string>>
    >;
    expect(services.search.oauth.key).toBe("oauth/kimi-code");
  });
});

describe("upsertKcodeModel", () => {
  it("adds a model under an existing provider without touching its connection", async () => {
    await upsertKcodeModel("stepcode", "stepcode/glm-5.4", {
      model: "glm-5.4",
      max_context_size: 200_000,
      display_name: "GLM-5.4",
    });
    const doc = await currentDoc();
    const models = doc.models as Record<string, Record<string, unknown>>;
    expect(models["stepcode/glm-5.4"]).toEqual({
      model: "glm-5.4",
      max_context_size: 200_000,
      display_name: "GLM-5.4",
      provider: "stepcode",
    });
    // 供应商原有的模型、凭证与默认模型都不动。
    expect(models["stepcode/step-3"]).toBeDefined();
    expect(
      (doc.providers as Record<string, { api_key: string }>).stepcode.api_key,
    ).toBe("sk-step-0000-secret");
    expect(doc.default_model).toBe("kimi-code/k3.1-pro");
  });

  it("replaces an existing model in place", async () => {
    await writeFile(
      path.join(home, "config.toml"),
      `${BASE.replace(
        '[models."stepcode/step-3"]',
        '# Step 模型\n[models."stepcode/step-3"]',
      )}`,
      "utf8",
    );
    await upsertKcodeModel("stepcode", "stepcode/step-3", {
      model: "step-3",
      max_context_size: 524_288,
      capabilities: ["tool_use"],
    });
    const doc = await currentDoc();
    expect(
      (doc.models as Record<string, Record<string, unknown>>)["stepcode/step-3"],
    ).toEqual({
      provider: "stepcode",
      model: "step-3",
      max_context_size: 524_288,
      capabilities: ["tool_use"],
    });
    const text = await readFile(path.join(home, "config.toml"), "utf8");
    expect(text).toContain("# Step 模型");
  });

  it("rejects unknown providers, foreign keys and invalid models", async () => {
    await expect(
      upsertKcodeModel("missing", "missing/m", {
        model: "m",
        max_context_size: 1,
      }),
    ).rejects.toMatchObject({ status: 400 });
    // 别名键已被别的供应商占用。
    await expect(
      upsertKcodeModel("stepcode", "kimi-code/k3.1-pro", {
        model: "x",
        max_context_size: 1,
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      upsertKcodeModel("stepcode", "stepcode/bad", {
        model: "bad",
        max_context_size: -1,
      }),
    ).rejects.toMatchObject({ status: 400 });
    const doc = await currentDoc();
    expect(Object.keys(doc.models as Record<string, unknown>)).toEqual([
      "kimi-code/k3.1-pro",
      "stepcode/step-3",
    ]);
  });
});

describe("default model / provider switching", () => {
  it("setKcodeDefaultModel updates the preamble key", async () => {
    await setKcodeDefaultModel("stepcode/step-3");
    const text = await readFile(path.join(home, "config.toml"), "utf8");
    expect(text).toContain('default_model = "stepcode/step-3"');
  });

  it("setKcodeDefaultModel rejects unknown aliases", async () => {
    await expect(setKcodeDefaultModel("nope/none")).rejects.toMatchObject({
      status: 400,
    });
  });

  it("switchKcodeProvider keeps an owned model as default", async () => {
    await switchKcodeProvider("managed:kimi-code");
    const doc = await currentDoc();
    expect(doc.default_model).toBe("kimi-code/k3.1-pro");
    await switchKcodeProvider("stepcode");
    const next = await currentDoc();
    expect(next.default_model).toBe("stepcode/step-3");
  });
});

describe("updateKcodeSettings", () => {
  it("writes thinking and secondary_model sections", async () => {
    await updateKcodeSettings({
      thinking: { enabled: false },
      secondaryModel: {
        default_model: "kimi-code/k3.1-pro",
        models: { "kimi-code/k3.1-pro": "K3.1 Pro" },
        default_effort: "high",
      },
    });
    const doc = await currentDoc();
    expect((doc.thinking as Record<string, unknown>).enabled).toBe(false);
    const secondary = doc.secondary_model as Record<string, unknown>;
    expect(secondary.default_model).toBe("kimi-code/k3.1-pro");
    expect(secondary.default_effort).toBe("high");
  });

  it("rejects a secondary pool referencing unknown model aliases", async () => {
    await expect(
      updateKcodeSettings({
        secondaryModel: {
          default_model: "kimi-code/k3.1-pro",
          models: { "ghost/model": "g" },
        },
      }),
    ).rejects.toThrow(KcodeConfigError);
  });

  it("requires default_model when the pool is non-empty", async () => {
    await expect(
      updateKcodeSettings({
        secondaryModel: { models: { "kimi-code/k3.1-pro": "x" } },
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
