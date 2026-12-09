import { describe, expect, it } from "vitest";
import {
  parseKcodeToml,
  spliceKcodeToml,
  splitTomlKey,
} from "@/lib/harness-config/kcode-toml";

const SAMPLE = `default_model = "kimi-code/k3.1-pro"

# 供应商注释要留住
[providers."managed:kimi-code"]
base_url = "https://api.kimi.com/coding/v1"
type = "kimi"
api_key = ""

[providers."managed:kimi-code".oauth]
storage = "file"
key = "oauth/kimi-code"

[providers.custom]
type = "openai"
base_url = "https://example.com/v1"
api_key = "sk-x"
# 行内注释也留住

[models."kimi-code/k3.1-pro"]
provider = "managed:kimi-code"
model = "k3.1-pro"
max_context_size = 1048576
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use", "dynamically_loaded_tools" ]
display_name = "K3.1 Pro"
support_efforts = [ "low", "high", "max" ]
default_effort = "high"

[models."custom/model"]
provider = "custom"
model = "model-v1"
max_context_size = 32000

[thinking]
enabled = true

[experimental.desktop]
context_inspector = true
prompt_prediction = true
`;

describe("splitTomlKey", () => {
  it("splits dotted keys respecting quotes", () => {
    expect(splitTomlKey('providers."managed:kimi-code".oauth')).toEqual([
      "providers",
      "managed:kimi-code",
      "oauth",
    ]);
    expect(splitTomlKey('models."a.b/c"')).toEqual(["models", "a.b/c"]);
    expect(splitTomlKey("providers.simple")).toEqual(["providers", "simple"]);
    expect(splitTomlKey('models."字节agent/k3"')).toEqual([
      "models",
      "字节agent/k3",
    ]);
  });
});

describe("spliceKcodeToml", () => {
  it("rewrites one provider in place and keeps everything else verbatim", () => {
    const before = parseKcodeToml(SAMPLE);
    const after = structuredClone(before);
    (after.providers as Record<string, { base_url: string }>)["custom"].base_url =
      "https://new.example/v1";
    const text = spliceKcodeToml(SAMPLE, before, after);
    expect(text).toContain("# 供应商注释要留住");
    expect(text).toContain("# 行内注释也留住");
    expect(text).toContain('base_url = "https://new.example/v1"');
    expect(text).toContain('[providers."managed:kimi-code".oauth]');
    expect(text).toContain("[experimental.desktop]");
    expect(text).toContain("[thinking]\nenabled = true");
    // 未变部分保持原样（含 kimi 的数组排版）。
    expect(text).toContain(
      'capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use", "dynamically_loaded_tools" ]',
    );
    const reparsed = parseKcodeToml(text);
    expect(reparsed).toEqual(after);
  });

  it("appends a new provider block after the last providers region", () => {
    const before = parseKcodeToml(SAMPLE);
    const after = structuredClone(before);
    (after.providers as Record<string, unknown>)["new-api"] = {
      type: "openai",
      base_url: "https://api.example.com/v1",
      api_key: "sk-1",
    };
    const text = spliceKcodeToml(SAMPLE, before, after);
    const providersIdx = text.indexOf("[providers.custom]");
    const modelsIdx = text.indexOf('[models."kimi-code/k3.1-pro"]');
    // 合法裸键不带引号，与真实 config.toml 的 [providers.new-api] 一致。
    const newIdx = text.indexOf("[providers.new-api]");
    expect(newIdx).toBeGreaterThan(providersIdx);
    expect(newIdx).toBeLessThan(modelsIdx);
    const reparsed = parseKcodeToml(text);
    expect(reparsed).toEqual(after);
  });

  it("removes a provider and its models cleanly", () => {
    const before = parseKcodeToml(SAMPLE);
    const after = structuredClone(before);
    delete (after.providers as Record<string, unknown>)["custom"];
    delete (after.models as Record<string, unknown>)["custom/model"];
    const text = spliceKcodeToml(SAMPLE, before, after);
    expect(text).not.toContain("[providers.custom]");
    expect(text).not.toContain("custom/model");
    expect(text).toContain("# 行内注释也留住"); // 注释随块保留
    expect(parseKcodeToml(text)).toEqual(after);
  });

  it("updates default_model in the preamble", () => {
    const before = parseKcodeToml(SAMPLE);
    const after = structuredClone(before);
    after.default_model = "custom/model";
    const text = spliceKcodeToml(SAMPLE, before, after);
    expect(text).toContain('default_model = "custom/model"');
    expect(text).not.toContain('default_model = "kimi-code/k3.1-pro"');
    expect(parseKcodeToml(text)).toEqual(after);
  });

  it("adds default_model before the first table when missing", () => {
    const original = `[providers.x]\ntype = "openai"\napi_key = "k"\n`;
    const before = parseKcodeToml(original);
    const after = structuredClone(before);
    after.default_model = "x/m";
    const text = spliceKcodeToml(original, before, after);
    const defIdx = text.indexOf("default_model");
    const tableIdx = text.indexOf("[providers.x]");
    expect(defIdx).toBeGreaterThanOrEqual(0);
    expect(defIdx).toBeLessThan(tableIdx);
    expect(parseKcodeToml(text)).toEqual(after);
  });

  it("replaces a changed single table and its sub-tables as one block", () => {
    const original = `${SAMPLE}\n[secondary_model]\ndefault_model = "custom/model"\n\n[secondary_model.models]\n"custom/model" = "标签"\n`;
    const before = parseKcodeToml(original);
    const after = structuredClone(before);
    after.secondary_model = {
      default_model: "kimi-code/k3.1-pro",
      models: { "kimi-code/k3.1-pro": "K3.1" },
      default_effort: "high",
    };
    const text = spliceKcodeToml(original, before, after);
    expect(text.match(/\[secondary_model\.models\]/g)).toHaveLength(1);
    expect(parseKcodeToml(text)).toEqual(after);
  });

  it("strips preamble inline managed keys when the prefix changes", () => {
    const original = `providers = {}\ndefault_model = "x/m"\n\n[models."x/m"]\nprovider = "x"\nmodel = "m"\nmax_context_size = 1\n`;
    const before = parseKcodeToml(original);
    const after = structuredClone(before);
    after.providers = { x: { type: "openai", api_key: "k" } };
    const text = spliceKcodeToml(original, before, after);
    expect(text).not.toContain("providers = {}");
    expect(text).toContain("[providers.x]");
    expect(parseKcodeToml(text)).toEqual(after);
  });

  it("normalizes array-of-tables providers into standard tables", () => {
    const original = `default_model = "x/m"\n\n[[providers.x]]\ntype = "openai"\napi_key = "k"\n`;
    // smol-toml 把 [[providers.x]] 解析成数组元素；这里 x 变数组，视为异常形状，
    // 但 after 侧是正常对象，整块重写后必须是合法 TOML。
    const before = parseKcodeToml(original);
    const after = {
      default_model: "x/m",
      providers: { x: { type: "openai", api_key: "k" } },
      models: { "x/m": { provider: "x", model: "m", max_context_size: 1 } },
    };
    const text = spliceKcodeToml(original, before, after);
    expect(parseKcodeToml(text)).toEqual(after);
  });
});
