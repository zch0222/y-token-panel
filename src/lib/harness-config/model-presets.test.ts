import { describe, expect, it } from "vitest";
import {
  modelMatchCandidates,
  modelPresetMatchRules,
  modelPresetRuleMatches,
  normalizeModelPresetFile,
  normalizeModelPresetInput,
  parseModelPresetBinding,
  resolveModelPreset,
  validateModelPresetInput,
  type ModelPreset,
} from "@/lib/harness-config/model-presets";

let counter = 0;

function preset(patch: Partial<ModelPreset> = {}): ModelPreset {
  counter += 1;
  return {
    id: `preset-${counter}`,
    name: "GLM-5.4",
    enabled: true,
    match: [],
    limits: { context: 200_000 },
    capabilities: { tools: true, input: [] },
    reasoning: { mode: "none", levels: [] },
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

describe("normalizeModelPresetInput", () => {
  it("补齐缺省并丢弃空字段", () => {
    expect(normalizeModelPresetInput({ name: "  GLM-5.4 " })).toEqual({
      name: "GLM-5.4",
      enabled: true,
      match: [],
      limits: { context: 0 },
      capabilities: { tools: false, input: [] },
      reasoning: { mode: "none", levels: [] },
    });
  });

  it("匹配规则统一小写、去重并忽略非字符串", () => {
    expect(
      normalizeModelPresetInput({ match: [" GLM-5.4* ", "glm-5.4*", 42, ""] })
        .match,
    ).toEqual(["glm-5.4*"]);
  });

  it("输入模态按固定顺序输出，词表外的丢弃", () => {
    expect(
      normalizeModelPresetInput({
        capabilities: { tools: true, input: ["audio", "pdf", "Image", "video"] },
      }).capabilities,
    ).toEqual({ tools: true, input: ["image", "video", "audio"] });
  });

  it("不支持思考时档位一并清空", () => {
    expect(
      normalizeModelPresetInput({
        reasoning: {
          mode: "none",
          levels: ["high"],
          defaultLevel: "high",
          offLevel: "none",
        },
      }).reasoning,
    ).toEqual({ mode: "none", levels: [] });
    expect(
      normalizeModelPresetInput({
        reasoning: {
          mode: "switchable",
          levels: ["high", "high", " low "],
          defaultLevel: " high ",
        },
      }).reasoning,
    ).toEqual({
      mode: "switchable",
      levels: ["high", "low"],
      defaultLevel: "high",
    });
  });

  it("harness.kcode.fields 里的凭证与归属字段不会进入预设", () => {
    expect(
      normalizeModelPresetInput({
        harness: {
          kcode: {
            fields: {
              adaptive_thinking: true,
              api_key: "sk-secret",
              api_key_env: "OPENAI_API_KEY",
              has_api_key: true,
              api_key_masked: "sk-···cret",
              provider: "volc",
              model: "glm-5.4",
            },
          },
        },
      }).harness,
    ).toEqual({ kcode: { fields: { adaptive_thinking: true } } });
  });

  it("不认识的 harness 补充段原样保留", () => {
    expect(
      normalizeModelPresetInput({
        harness: { codex: { reasoning_summary: "auto" }, kcode: {} },
      }).harness,
    ).toEqual({ codex: { reasoning_summary: "auto" } });
  });
});

describe("validateModelPresetInput", () => {
  it("名称与最大上下文必填", () => {
    expect(validateModelPresetInput(normalizeModelPresetInput({}))).toBe(
      "请填写预设名称",
    );
    expect(
      validateModelPresetInput(normalizeModelPresetInput({ name: "x" })),
    ).toBe("最大上下文必须是正整数");
    expect(
      validateModelPresetInput(
        normalizeModelPresetInput({ name: "x", limits: { context: 200_000 } }),
      ),
    ).toBeNull();
  });

  it("上限必须是正整数", () => {
    const base = normalizeModelPresetInput({
      name: "x",
      limits: { context: 200_000 },
    });
    expect(
      validateModelPresetInput({ ...base, limits: { ...base.limits, output: -1 } }),
    ).toBe("最大输出必须是正整数");
    expect(
      validateModelPresetInput({ ...base, limits: { ...base.limits, input: 1.5 } }),
    ).toBe("最大输入必须是正整数");
  });

  it("默认档位必须落在思考档位列表里", () => {
    const input = normalizeModelPresetInput({
      name: "x",
      limits: { context: 1 },
      reasoning: { mode: "switchable", levels: ["low"], defaultLevel: "hgh" },
    });
    expect(validateModelPresetInput(input)).toBe(
      "默认档位「hgh」不在思考档位列表中",
    );
    expect(
      validateModelPresetInput({
        ...input,
        reasoning: { mode: "switchable", levels: [], defaultLevel: "high" },
      }),
    ).toBeNull();
  });
});

describe("normalizeModelPresetFile", () => {
  const stored = {
    id: "p1",
    name: "GLM-5.4",
    limits: { context: 200_000 },
    createdAt: 1,
    updatedAt: 2,
  };

  it("还原一条完整的预设", () => {
    expect(normalizeModelPresetFile({ version: 1, presets: [stored] })).toEqual({
      version: 1,
      presets: [
        {
          id: "p1",
          name: "GLM-5.4",
          enabled: true,
          match: [],
          limits: { context: 200_000 },
          capabilities: { tools: false, input: [] },
          reasoning: { mode: "none", levels: [] },
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    });
  });

  it("拒绝高于当前支持的版本", () => {
    expect(() => normalizeModelPresetFile({ version: 2, presets: [] })).toThrow(
      /版本 2/,
    );
  });

  it("拒绝重复的预设 id", () => {
    expect(() =>
      normalizeModelPresetFile({ version: 1, presets: [stored, stored] }),
    ).toThrow(/重复的预设 id「p1」/);
  });

  it("单条预设不合法时报出是哪一条", () => {
    expect(() =>
      normalizeModelPresetFile({
        version: 1,
        presets: [stored, { id: "p2", name: "坏的", limits: { context: 0 } }],
      }),
    ).toThrow(/「坏的」不合法：最大上下文必须是正整数/);
    expect(() => normalizeModelPresetFile({ presets: [{ name: "无 id" }] })).toThrow(
      /「无 id」不合法：缺少 id/,
    );
  });
});

describe("parseModelPresetBinding", () => {
  it("只接受手动绑定与不使用两种形状", () => {
    expect(parseModelPresetBinding({ mode: "none" })).toEqual({ mode: "none" });
    expect(
      parseModelPresetBinding({ mode: "manual", presetId: " p1 " }),
    ).toEqual({ mode: "manual", presetId: "p1" });
    expect(parseModelPresetBinding({ mode: "auto" })).toBeNull();
    expect(parseModelPresetBinding({ mode: "manual" })).toBeNull();
    expect(parseModelPresetBinding("manual")).toBeNull();
  });
});

describe("modelMatchCandidates", () => {
  it.each([
    ["GLM-5.4", ["glm-5.4"]],
    // 模型名自带的点不是命名空间
    ["k3.1-pro", ["k3.1-pro"]],
    ["openai/gpt-5.4", ["openai/gpt-5.4", "gpt-5.4"]],
    [
      "us.anthropic.claude-sonnet-4-5-20250929",
      [
        "us.anthropic.claude-sonnet-4-5-20250929",
        "claude-sonnet-4-5-20250929",
        "claude-sonnet-4-5",
      ],
    ],
    [
      "anthropic/claude-sonnet-4-5[1m]:thinking",
      [
        "anthropic/claude-sonnet-4-5[1m]:thinking",
        "anthropic/claude-sonnet-4-5",
        "claude-sonnet-4-5",
      ],
    ],
    ["gpt-5.4-2026-03-01", ["gpt-5.4-2026-03-01", "gpt-5.4"]],
    // 不像日期的数字尾巴不是日期
    ["qwen3-235b-a22b-20991340", ["qwen3-235b-a22b-20991340"]],
    ["  ", []],
  ])("%s → %j", (modelId, expected) => {
    expect(modelMatchCandidates(modelId)).toEqual(expected);
  });
});

describe("modelPresetRuleMatches", () => {
  it("? 只占一个字符，规则里的正则元字符按字面比较", () => {
    expect(modelPresetRuleMatches("glm-5.?", "glm-5.4")).toBe(true);
    expect(modelPresetRuleMatches("glm-5.?", "glm-5.44")).toBe(false);
    expect(modelPresetRuleMatches("gpt-5.4*", "gpt-5x4")).toBe(false);
    expect(modelPresetRuleMatches("GLM-5.4", "glm-5.4")).toBe(true);
  });
});

describe("resolveModelPreset", () => {
  it("没写规则的预设按名称做精确匹配", () => {
    const match = resolveModelPreset([preset()], "GLM-5.4");
    expect(match?.preset.name).toBe("GLM-5.4");
    expect(match?.source).toBe("name");
    expect(match?.exact).toBe(true);
    expect(resolveModelPreset([preset()], "glm-5.4-air")).toBeNull();
    expect(modelPresetMatchRules(preset({ match: ["glm-5.4"] }))).toEqual([
      { pattern: "glm-5.4", source: "pattern" },
    ]);
  });

  it("精确规则压过通配规则，更长的通配压过更短的", () => {
    const generic = preset({ name: "GLM 泛规则", match: ["glm-*"] });
    const family = preset({ name: "GLM-5 系列", match: ["glm-5*"] });
    const exact = preset({ name: "GLM-5.4", match: ["glm-5.4"] });
    expect(resolveModelPreset([generic, family, exact], "glm-5.4")?.preset).toBe(
      exact,
    );
    expect(resolveModelPreset([generic, family, exact], "glm-5.5")?.preset).toBe(
      family,
    );
    expect(resolveModelPreset([generic, family, exact], "glm-6")?.preset).toBe(
      generic,
    );
    expect(resolveModelPreset([generic, family, exact], "kimi-k3")).toBeNull();
  });

  it("同样具体时取库里靠前的预设", () => {
    const first = preset({ name: "第一个", match: ["glm-5.4"] });
    const second = preset({ name: "第二个", match: ["GLM-5.4"] });
    expect(resolveModelPreset([second, first], "glm-5.4")?.preset).toBe(second);
  });

  it("原始写法上的命中优先于归一化之后的命中", () => {
    const namespaced = preset({ name: "带命名空间", match: ["openai/gpt-5.4"] });
    const bare = preset({ name: "裸名", match: ["gpt-5.4"] });
    expect(
      resolveModelPreset([bare, namespaced], "openai/gpt-5.4")?.preset,
    ).toBe(namespaced);
    expect(resolveModelPreset([bare, namespaced], "gpt-5.4")?.preset).toBe(bare);
  });

  it("去日期后的精确命中压过原始写法上的通配命中", () => {
    const wildcard = preset({ name: "通配", match: ["us.anthropic.claude*"] });
    const exact = preset({ name: "Sonnet 4.5", match: ["claude-sonnet-4-5"] });
    const match = resolveModelPreset(
      [wildcard, exact],
      "us.anthropic.claude-sonnet-4-5-20250929",
    );
    expect(match?.preset).toBe(exact);
    expect(match?.candidate).toBe("claude-sonnet-4-5");
  });

  it("停用的预设不参与自动匹配，除非显式包含", () => {
    const disabled = preset({ name: "停用的", enabled: false, match: ["glm-5.4"] });
    expect(resolveModelPreset([disabled], "glm-5.4")).toBeNull();
    expect(
      resolveModelPreset([disabled], "glm-5.4", { includeDisabled: true })?.preset,
    ).toBe(disabled);
  });

  it("exactOnly 只认精确命中", () => {
    const wildcard = preset({ name: "通配", match: ["glm-5*"] });
    expect(
      resolveModelPreset([wildcard], "glm-5.4", { exactOnly: true }),
    ).toBeNull();
    expect(
      resolveModelPreset([wildcard], "glm-5.4", { exactOnly: false })?.exact,
    ).toBe(false);
  });

  it("空模型 ID 不匹配任何预设", () => {
    expect(resolveModelPreset([preset()], "   ")).toBeNull();
  });
});
