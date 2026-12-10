import { describe, expect, it } from "vitest";
import {
  kcodeModelFieldsFromPreset,
  presetInputFromKcodeModel,
  renderKcodePresetPreview,
} from "@/lib/harness-config/kcode-preset-adapter";
import {
  normalizeModelPresetInput,
  stripPresetForbiddenFields,
  type ModelPreset,
  type ModelPresetProtocol,
} from "@/lib/harness-config/model-presets";
import { PRESET_ADAPTERS } from "@/lib/harness-config/preset-adapters";

function presetOf(raw: unknown): ModelPreset {
  return {
    id: "p1",
    createdAt: 0,
    updatedAt: 0,
    ...normalizeModelPresetInput(raw),
  };
}

const FULL_KCODE_MODEL = {
  model: "glm-5.4",
  provider: "volc",
  display_name: "GLM 5.4",
  max_context_size: 200_000,
  max_input_size: 190_000,
  max_output_size: 98_304,
  capabilities: ["tool_use", "thinking", "image_in", "dynamically_loaded_tools"],
  support_efforts: ["low", "high"],
  default_effort: "high",
  off_effort: "none",
  protocol: "anthropic",
  adaptive_thinking: true,
  reasoning_key: "reasoning_content",
};

/** 能力词是一组开关而不是有序列表，通用结构里没有顺序可言，比较前统一排序。 */
function comparable(node: Record<string, unknown>): Record<string, unknown> {
  const capabilities = node.capabilities;
  return Array.isArray(capabilities)
    ? { ...node, capabilities: [...capabilities].sort() }
    : node;
}

/** 归属字段（provider / model）不属于预设翻译的结果，比较前先摘掉。 */
const FIELDS = stripPresetForbiddenFields(FULL_KCODE_MODEL);

describe("kcodeModelFieldsFromPreset", () => {
  it("通用预设翻译成 Kimi Code 模型字段", () => {
    expect(
      kcodeModelFieldsFromPreset(
        presetOf({
          name: "GLM-5.4",
          limits: { context: 200_000, input: 190_000, output: 98_304 },
          capabilities: { tools: true, input: ["image"] },
          reasoning: {
            mode: "switchable",
            levels: ["low", "high"],
            defaultLevel: "high",
            offLevel: "none",
          },
          protocol: "openai-chat",
          harness: {
            kcode: {
              capabilities: ["dynamically_loaded_tools"],
              fields: { adaptive_thinking: true },
            },
          },
        }),
      ),
    ).toEqual({
      max_context_size: 200_000,
      max_input_size: 190_000,
      max_output_size: 98_304,
      display_name: "GLM-5.4",
      capabilities: ["tool_use", "image_in", "thinking", "dynamically_loaded_tools"],
      support_efforts: ["low", "high"],
      default_effort: "high",
      off_effort: "none",
      protocol: "openai",
      adaptive_thinking: true,
    });
  });

  it("思考模式映射为 thinking / always_thinking，不支持思考不写档位", () => {
    const build = (mode: string) =>
      kcodeModelFieldsFromPreset(
        presetOf({
          name: "m",
          limits: { context: 128_000 },
          capabilities: {
            tools: false,
            input: ["video", "audio"],
          },
          reasoning: { mode, levels: ["low"] },
        }),
      );
    expect(build("always").capabilities).toEqual([
      "video_in",
      "audio_in",
      "always_thinking",
    ]);
    expect(build("switchable").capabilities).toEqual([
      "video_in",
      "audio_in",
      "thinking",
    ]);
    expect(build("none")).toEqual({
      max_context_size: 128_000,
      display_name: "m",
      capabilities: ["video_in", "audio_in"],
    });
  });

  it.each([
    ["openai-chat", "openai"],
    ["openai-responses", "openai_responses"],
    ["anthropic-messages", "anthropic"],
    ["google-generate-content", "google-genai"],
  ] as Array<[ModelPresetProtocol, string]>)(
    "协议 %s ↔ Kimi Code 的 %s 互为映射",
    (protocol, kcode) => {
      const fields = kcodeModelFieldsFromPreset(
        presetOf({ name: "m", limits: { context: 1 }, protocol }),
      );
      expect(fields.protocol).toBe(kcode);
      // 反向翻译把同一个 protocol 认回同一个通用协议。
      expect(
        presetInputFromKcodeModel("m", { ...fields, model: "m", provider: "p" })
          .protocol,
      ).toBe(protocol);
    },
  );

  it("专属字段不能夹带归属与凭证", () => {
    const fields = kcodeModelFieldsFromPreset({
      id: "p1",
      createdAt: 0,
      updatedAt: 0,
      name: "m",
      enabled: true,
      match: [],
      limits: { context: 1 },
      capabilities: { tools: true, input: [] },
      reasoning: { mode: "none", levels: [] },
      harness: {
        kcode: {
          fields: {
            provider: "evil",
            model: "evil",
            api_key: "sk-leak",
            beta_api: true,
          },
        },
      },
    });
    expect(fields).toEqual({
      max_context_size: 1,
      display_name: "m",
      capabilities: ["tool_use"],
      beta_api: true,
    });
  });

  it("预设名称只是模型 ID 兜底时不写 display_name，来回一趟不多出显示名", () => {
    const source = { model: "k3.1-pro", max_context_size: 1_048_576 };
    const preset = presetOf(presetInputFromKcodeModel("k3.1-pro", source));
    expect(preset.name).toBe("k3.1-pro");
    // 归属字段 model 由调用方补上，不属于翻译结果。
    expect(kcodeModelFieldsFromPreset(preset, "k3.1-pro")).toEqual(
      stripPresetForbiddenFields(source),
    );
    // 落到别的模型上时名称不是兜底，照常写显示名。
    expect(kcodeModelFieldsFromPreset(preset, "k3.1").display_name).toBe("k3.1-pro");
    // 大小写不同就是另一个名字，不算兜底。
    expect(
      kcodeModelFieldsFromPreset(presetOf({ name: "K3.1-pro", limits: { context: 1 } }), "k3.1-pro")
        .display_name,
    ).toBe("K3.1-pro");
  });

  it("想显式写一个与模型 ID 相同的显示名，用透传字段覆盖", () => {
    const preset = presetOf({
      name: "k3.1-pro",
      limits: { context: 1 },
      harness: { kcode: { fields: { display_name: "k3.1-pro" } } },
    });
    expect(kcodeModelFieldsFromPreset(preset, "k3.1-pro").display_name).toBe(
      "k3.1-pro",
    );
  });

  it("预览与写入同口径：名称是模型 ID 兜底时，预览里也没有 display_name", () => {
    const preview = renderKcodePresetPreview(
      presetInputFromKcodeModel("k3.1-pro", { model: "k3.1-pro", max_context_size: 1 }),
    );
    expect(preview.title).toBe('[models."<provider>/k3.1-pro"]');
    expect(preview.content).not.toContain("display_name");
    // 名称另有其名时（如 Step 3 ↔ step-3），预览照常带着显示名。
    const named = renderKcodePresetPreview(
      presetInputFromKcodeModel("step-3", {
        model: "step-3",
        display_name: "Step 3",
        max_context_size: 1,
      }),
    );
    expect(named.content).toContain('display_name = "Step 3"');
  });
});

describe("presetInputFromKcodeModel", () => {
  it("Kimi Code 模型配置收拢成预设，专属内容进 harness.kcode，凭证不进预设库", () => {
    const input = presetInputFromKcodeModel("glm-5.4", {
      ...FULL_KCODE_MODEL,
      api_key: "sk-secret",
      api_key_env: "OPENAI_API_KEY",
      has_api_key: true,
      api_key_masked: "sk-···cret",
    });
    expect(input).toEqual({
      name: "GLM 5.4",
      enabled: true,
      match: ["glm-5.4"],
      limits: { context: 200_000, input: 190_000, output: 98_304 },
      capabilities: { tools: true, input: ["image"] },
      reasoning: {
        mode: "switchable",
        levels: ["low", "high"],
        defaultLevel: "high",
        offLevel: "none",
      },
      protocol: "anthropic-messages",
      harness: {
        kcode: {
          capabilities: ["dynamically_loaded_tools"],
          fields: { adaptive_thinking: true, reasoning_key: "reasoning_content" },
        },
      },
    });
    expect(JSON.stringify(input)).not.toContain("sk-secret");
    expect(JSON.stringify(input)).not.toContain("OPENAI_API_KEY");
  });

  it("始终思考；没有显示名时用模型 ID 当名称", () => {
    expect(
      presetInputFromKcodeModel("k3.1-pro", {
        model: "k3.1-pro",
        provider: "managed:kimi-code",
        max_context_size: 1_048_576,
        capabilities: ["always_thinking", "tool_use"],
      }),
    ).toEqual({
      name: "k3.1-pro",
      enabled: true,
      match: ["k3.1-pro"],
      limits: { context: 1_048_576 },
      capabilities: { tools: true, input: [] },
      reasoning: { mode: "always", levels: [] },
    });
  });

  it("两个思考词同时出现时只表达始终思考，另一个归入专属词", () => {
    const input = presetInputFromKcodeModel("m", {
      model: "m",
      max_context_size: 1,
      capabilities: ["thinking", "always_thinking"],
    });
    expect(input.reasoning.mode).toBe("always");
    expect(input.harness).toEqual({ kcode: { capabilities: ["thinking"] } });
  });

  it("词表外的 protocol 留作专属字段透传", () => {
    expect(
      presetInputFromKcodeModel("m", {
        model: "m",
        max_context_size: 1,
        protocol: "some-future-protocol",
      }),
    ).toMatchObject({
      harness: { kcode: { fields: { protocol: "some-future-protocol" } } },
    });
  });

  it("来回一趟不丢配置", () => {
    const roundTrip = kcodeModelFieldsFromPreset(
      presetOf(presetInputFromKcodeModel("glm-5.4", FIELDS)),
    );
    expect(comparable(roundTrip)).toEqual(comparable(FIELDS));
  });
});

describe("PRESET_ADAPTERS", () => {
  it("注册表里的 Kimi Code 适配器就是上面这对翻译函数", () => {
    const preset = presetOf(presetInputFromKcodeModel("glm-5.4", FIELDS));
    expect(PRESET_ADAPTERS.kcode.harness).toBe("kcode");
    expect(comparable(PRESET_ADAPTERS.kcode.toModelFields(preset))).toEqual(
      comparable(FIELDS),
    );
  });
});
