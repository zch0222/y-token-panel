import { describe, expect, it } from "vitest";
import {
  applyPresetToModelDraft,
  defaultKcodeModelAlias,
  duplicateModelDraft,
  emptyModelDraft,
  modelBindingsEqual,
  modelBindingsFromDrafts,
  modelDraftFrom,
  modelDraftIsUntouched,
  modelDraftPresetDiff,
  modelDraftToNode,
  presetInputFromModelDraft,
  providerDraftFrom,
  resetPresetFields,
  resolveDraftPreset,
  serializeDraftSnapshot,
  type ModelDraft,
} from "@/components/dashboard/kcode/types";
import {
  normalizeModelPresetInput,
  type ModelPreset,
  type ModelPresetMode,
} from "@/lib/harness-config/model-presets";

function presetOf(raw: unknown): ModelPreset {
  return {
    id: "p1",
    createdAt: 0,
    updatedAt: 0,
    ...normalizeModelPresetInput(raw),
  };
}

const GLM = presetOf({
  name: "GLM-5.4",
  match: ["glm-5.4", "glm-5.4*"],
  limits: { context: 200_000, output: 98_304 },
  capabilities: { tools: true, input: ["image"] },
  reasoning: { mode: "switchable", levels: ["low", "high"], defaultLevel: "high" },
  protocol: "anthropic-messages",
});

const withMode = (
  draft: ModelDraft,
  presetMode: ModelPresetMode,
  presetId?: string,
): ModelDraft => ({ ...draft, presetMode, presetId });

describe("applyPresetToModelDraft", () => {
  it("新模型套用预设后仍是新模型：original 不被套用后的内容顶掉", () => {
    const draft = { ...emptyModelDraft("stepcode"), model: "glm-5.4" };
    const applied = applyPresetToModelDraft(draft, GLM);
    // original === undefined 是「新模型」的判定依据：别名跟随模型 ID、别名可编辑、
    // 能继续自动填充都靠它。
    expect(applied.original).toBeUndefined();
    expect(applied.uid).toBe(draft.uid);
    expect(applied.autoKey).toBe(true);
    expect(applied.key).toBe("stepcode/");
    expect(applied.model).toBe("glm-5.4");
    expect(applied.presetMode).toBe("auto");
    expect(applied.autoAppliedPresetId).toBe(GLM.id);
    expect(applied.maxContextSize).toBe("200000");
    expect(applied.maxOutputSize).toBe("98304");
    expect(applied.displayName).toBe("GLM-5.4");
    expect(applied.capabilities).toEqual(["tool_use", "image_in", "thinking"]);
    expect(applied.supportEfforts).toEqual(["low", "high"]);
    expect(applied.defaultEffort).toBe("high");
    expect(applied.protocol).toBe("anthropic");
    expect(modelDraftPresetDiff(applied, GLM)).toEqual([]);
  });

  it("已有模型套用预设：original 仍是磁盘上那条，专属字段保留", () => {
    const stored = { model: "glm-5.4", max_context_size: 1, adaptive_thinking: true };
    const draft = modelDraftFrom("stepcode/glm-5.4", stored);
    const applied = applyPresetToModelDraft(draft, GLM);
    expect(applied.original).toBe(stored);
    expect(applied.autoKey).toBe(false);
    expect(applied.key).toBe("stepcode/glm-5.4");
    expect(applied.autoAppliedPresetId).toBe(GLM.id);
    expect(modelDraftToNode(applied)).toEqual({
      model: "glm-5.4",
      max_context_size: 200_000,
      adaptive_thinking: true,
      max_output_size: 98_304,
      display_name: "GLM-5.4",
      capabilities: ["tool_use", "image_in", "thinking"],
      support_efforts: ["low", "high"],
      default_effort: "high",
      protocol: "anthropic",
    });
  });

  it("套用预设不改别名、真实模型 ID 与匹配方式", () => {
    const draft = withMode(
      { ...emptyModelDraft("p"), key: "p/custom-alias", model: "some-id" },
      "manual",
      GLM.id,
    );
    const applied = applyPresetToModelDraft(draft, GLM);
    expect(applied.key).toBe("p/custom-alias");
    expect(applied.model).toBe("some-id");
    expect(applied.presetMode).toBe("manual");
    expect(applied.presetId).toBe(GLM.id);
  });
});

describe("resetPresetFields", () => {
  it("撤销自动套用：受管字段回到初始值，别名与模型 ID 保留", () => {
    const draft = {
      ...emptyModelDraft("stepcode"),
      key: "stepcode/glm-5.4-air",
      model: "glm-5.4-air",
    };
    const reset = resetPresetFields(applyPresetToModelDraft(draft, GLM));
    expect(reset.original).toBeUndefined();
    expect(reset.autoAppliedPresetId).toBeUndefined();
    expect(reset.key).toBe("stepcode/glm-5.4-air");
    expect(reset.model).toBe("glm-5.4-air");
    expect(reset.maxContextSize).toBe("131072");
    expect(reset.capabilities).toEqual(["tool_use"]);
    expect(modelDraftIsUntouched(reset)).toBe(true);
  });

  it("已有模型撤销后恢复的是磁盘上的值，不是新模型的初始值", () => {
    const draft = modelDraftFrom("p/m", { model: "m", max_context_size: 4096 });
    const reset = resetPresetFields(applyPresetToModelDraft(draft, GLM));
    expect(reset.maxContextSize).toBe("4096");
    expect(reset.original).toBe(draft.original);
  });
});

describe("modelDraftIsUntouched", () => {
  it("新模型的初始值算未改动；真实模型 ID 不算受管字段", () => {
    expect(modelDraftIsUntouched(emptyModelDraft("stepcode"))).toBe(true);
    expect(
      modelDraftIsUntouched({ ...emptyModelDraft("stepcode"), model: "glm-5.4" }),
    ).toBe(true);
  });

  it.each([
    ["显示名称", { displayName: "x" }],
    ["最大上下文", { maxContextSize: "1" }],
    ["最大输入", { maxInputSize: "1" }],
    ["最大输出", { maxOutputSize: "1" }],
    ["支持能力", { capabilities: [] }],
    ["思考档位", { supportEfforts: ["low"] }],
    ["默认档位", { defaultEffort: "low" }],
    ["关闭档位", { offEffort: "none" }],
    ["协议覆盖", { protocol: "openai" }],
  ] as Array<[string, Partial<ModelDraft>]>)("动过%s就不算未改动", (_label, patch) => {
    expect(modelDraftIsUntouched({ ...emptyModelDraft("stepcode"), ...patch })).toBe(
      false,
    );
  });
});

describe("modelDraftPresetDiff", () => {
  it("套用后没有差异；改了哪处就报哪处", () => {
    const applied = applyPresetToModelDraft(emptyModelDraft("p"), GLM);
    expect(modelDraftPresetDiff(applied, GLM)).toEqual([]);
    expect(modelDraftPresetDiff({ ...applied, maxContextSize: "1" }, GLM)).toEqual([
      "最大上下文",
    ]);
    expect(modelDraftPresetDiff({ ...applied, protocol: "" }, GLM)).toEqual([
      "协议覆盖",
    ]);
  });

  it("能力词与档位是一组开关，不计书写顺序", () => {
    const applied = applyPresetToModelDraft(emptyModelDraft("p"), GLM);
    expect(
      modelDraftPresetDiff(
        {
          ...applied,
          capabilities: ["image_in", "thinking", "tool_use"],
          supportEfforts: ["high", "low"],
        },
        GLM,
      ),
    ).toEqual([]);
  });
});

describe("resolveDraftPreset", () => {
  const auto: ModelDraft = { ...emptyModelDraft("p"), model: "GLM-5.4-AIR" };

  it("auto 按名称匹配，并解释命中的是哪条规则", () => {
    const resolved = resolveDraftPreset(auto, [GLM]);
    expect(resolved?.preset.id).toBe(GLM.id);
    expect(resolved?.match?.pattern).toBe("glm-5.4*");
    expect(resolveDraftPreset({ ...auto, model: "nope" }, [GLM])).toBeNull();
    expect(resolveDraftPreset(auto, [])).toBeNull();
  });

  it("manual 取选中的那条，预设已被删除时按未匹配处理", () => {
    expect(resolveDraftPreset(withMode(auto, "manual", GLM.id), [GLM])?.preset.id).toBe(
      GLM.id,
    );
    expect(resolveDraftPreset(withMode(auto, "manual", "gone"), [GLM])).toBeNull();
  });

  it("none 不匹配预设", () => {
    expect(resolveDraftPreset(withMode(auto, "none"), [GLM])).toBeNull();
  });
});

describe("modelBindingsFromDrafts", () => {
  it("只记手动选择与不使用；自动匹配是缺省值，不落盘", () => {
    const base = emptyModelDraft("p");
    const bindings = modelBindingsFromDrafts([
      { ...base, key: "p/m1" },
      withMode({ ...base, key: "p/m2" }, "manual", GLM.id),
      withMode({ ...base, key: "p/m3" }, "none"),
    ]);
    expect(bindings).toEqual({
      "p/m2": { mode: "manual", presetId: GLM.id },
      "p/m3": { mode: "none" },
    });
    expect(modelBindingsEqual(bindings, { ...bindings })).toBe(true);
    expect(
      modelBindingsEqual(bindings, { "p/m2": { mode: "manual", presetId: GLM.id } }),
    ).toBe(false);
    // 改选了另一条预设也算不同。
    expect(
      modelBindingsEqual(bindings, {
        "p/m2": { mode: "manual", presetId: "p2" },
        "p/m3": { mode: "none" },
      }),
    ).toBe(false);
  });
});

describe("modelDraftFrom", () => {
  it("绑定还原进草稿：手动选择带着 presetId，没有绑定就是自动匹配", () => {
    const manual = modelDraftFrom("p/m", { model: "m" }, { mode: "manual", presetId: "p1" });
    expect(manual.presetMode).toBe("manual");
    expect(manual.presetId).toBe("p1");
    expect(manual.autoAppliedPresetId).toBeUndefined();
    expect(modelDraftFrom("p/m", { model: "m" }, { mode: "none" }).presetMode).toBe("none");
    expect(modelDraftFrom("p/m", { model: "m" }).presetMode).toBe("auto");
  });

  it("复制出的模型是另一条：回到按名称匹配，并且是新模型", () => {
    const manual = modelDraftFrom("p/m", { model: "m" }, { mode: "manual", presetId: "p1" });
    const copy = duplicateModelDraft(manual, new Set(["p/m"]));
    expect(copy.presetMode).toBe("auto");
    expect(copy.presetId).toBeUndefined();
    expect(copy.autoAppliedPresetId).toBeUndefined();
    expect(copy.original).toBeUndefined();
    expect(copy.key).toBe("p/m-copy");
    expect(modelBindingsFromDrafts([copy])).toEqual({});
  });
});

describe("serializeDraftSnapshot", () => {
  it("匹配方式与手动选择计入未保存判断，自动填充的痕迹不计入", () => {
    const base = emptyModelDraft("p");
    const snapshot = (models: ModelDraft[]) =>
      serializeDraftSnapshot(providerDraftFrom(null), models);
    expect(snapshot([{ ...base, autoAppliedPresetId: GLM.id }])).toBe(snapshot([base]));
    expect(snapshot([withMode(base, "manual", GLM.id)])).not.toBe(snapshot([base]));
    expect(snapshot([withMode(base, "none")])).not.toBe(snapshot([base]));
    expect(snapshot([withMode(base, "manual", "p2")])).not.toBe(
      snapshot([withMode(base, "manual", GLM.id)]),
    );
  });
});

describe("presetInputFromModelDraft", () => {
  it("模型 ID 为空时存不了预设", () => {
    expect(presetInputFromModelDraft(emptyModelDraft("p"))).toBeNull();
  });

  it("真实模型 ID 作为名称兜底与匹配规则", () => {
    const draft = {
      ...emptyModelDraft("p"),
      model: "kimi-custom-x",
      maxContextSize: "333333",
    };
    expect(presetInputFromModelDraft(draft)).toMatchObject({
      name: "kimi-custom-x",
      match: ["kimi-custom-x"],
      limits: { context: 333_333 },
    });
  });

  it("没有显示名的模型存成预设后，与这条预设没有差异", () => {
    const draft: ModelDraft = {
      ...emptyModelDraft("p"),
      key: "p/kimi-custom-x",
      model: "kimi-custom-x",
      maxContextSize: "333333",
    };
    const input = presetInputFromModelDraft(draft);
    const preset: ModelPreset = {
      id: "p9",
      createdAt: 0,
      updatedAt: 0,
      ...normalizeModelPresetInput(input ?? {}),
    };
    expect(preset.name).toBe("kimi-custom-x");
    expect(modelDraftPresetDiff(draft, preset)).toEqual([]);
    expect(applyPresetToModelDraft(draft, preset).displayName).toBe("");
  });
});

describe("defaultKcodeModelAlias", () => {
  it("别名习惯是 <供应商键>/<模型 ID>，官方订阅节点用 kimi-code/ 前缀", () => {
    expect(defaultKcodeModelAlias("stepcode", "glm-5.4")).toBe("stepcode/glm-5.4");
    expect(defaultKcodeModelAlias("managed:kimi-code", "k3.1-pro")).toBe(
      "kimi-code/k3.1-pro",
    );
  });
});
