import {
  normalizeModelPresetInput,
  validateModelPresetInput,
  type ModelPreset,
  type ModelPresetInput,
  type ModelPresetModality,
  type ModelPresetProtocol,
  type ModelPresetReasoningMode,
} from "@/lib/harness-config/model-presets";

/**
 * 预设编辑器的表单草稿与收发转换。数值、列表、JSON 都先以文本存放，
 * 输到一半不会因为格式不合法被截断；「能不能保存」统一由服务端同一套
 * 归一化 + 校验在客户端先跑一遍（normalizeModelPresetInput / validateModelPresetInput）。
 */

export interface PresetDraft {
  name: string;
  vendor: string;
  note: string;
  enabled: boolean;
  match: string[];
  context: string;
  maxInput: string;
  maxOutput: string;
  tools: boolean;
  input: ModelPresetModality[];
  reasoningMode: ModelPresetReasoningMode;
  levels: string[];
  defaultLevel: string;
  offLevel: string;
  protocol: ModelPresetProtocol | "";
  /** Kimi Code 专属补充：追加能力词（逗号分隔）与透传字段（JSON 文本）。 */
  kcodeCapabilities: string;
  kcodeFields: string;
}

export function presetDraftFrom(preset: ModelPreset | null): PresetDraft {
  if (preset === null) {
    return {
      name: "",
      vendor: "",
      note: "",
      enabled: true,
      match: [],
      context: "200000",
      maxInput: "",
      maxOutput: "",
      tools: true,
      input: [],
      reasoningMode: "none",
      levels: [],
      defaultLevel: "",
      offLevel: "",
      protocol: "",
      kcodeCapabilities: "",
      kcodeFields: "",
    };
  }
  const kcode = preset.harness?.kcode;
  return {
    name: preset.name,
    vendor: preset.vendor ?? "",
    note: preset.note ?? "",
    enabled: preset.enabled,
    match: [...preset.match],
    context: String(preset.limits.context),
    maxInput:
      preset.limits.input === undefined ? "" : String(preset.limits.input),
    maxOutput:
      preset.limits.output === undefined ? "" : String(preset.limits.output),
    tools: preset.capabilities.tools,
    input: [...preset.capabilities.input],
    reasoningMode: preset.reasoning.mode,
    levels: [...preset.reasoning.levels],
    defaultLevel: preset.reasoning.defaultLevel ?? "",
    offLevel: preset.reasoning.offLevel ?? "",
    protocol: preset.protocol ?? "",
    kcodeCapabilities: (kcode?.capabilities ?? []).join(", "),
    kcodeFields:
      kcode?.fields === undefined
        ? ""
        : JSON.stringify(kcode.fields, null, 2),
  };
}

/** 逗号 / 中文逗号 / 换行 / 空白分隔的列表文本 → 去空去重的数组。 */
export function splitListText(text: string): string[] {
  const items: string[] = [];
  for (const item of text.split(/[\s,，]+/)) {
    const trimmed = item.trim();
    if (trimmed !== "" && !items.includes(trimmed)) items.push(trimmed);
  }
  return items;
}

export interface PresetDraftConversion {
  /** 尽力归一化的结果；error 非空时不应当拿去保存。 */
  input: ModelPresetInput;
  error: string | null;
}

export function presetInputFromDraft(draft: PresetDraft): PresetDraftConversion {
  let kcodeFields: Record<string, unknown> = {};
  if (draft.kcodeFields.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(draft.kcodeFields);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return {
          input: normalizeModelPresetInput({}),
          error: "Kimi Code 透传字段必须是 JSON 对象",
        };
      }
      kcodeFields = parsed as Record<string, unknown>;
    } catch {
      return {
        input: normalizeModelPresetInput({}),
        error: "Kimi Code 透传字段不是合法的 JSON",
      };
    }
  }
  // 选填的数值填错了要报错，不能悄悄当成「没填」。
  for (const [label, raw] of [
    ["最大输入", draft.maxInput],
    ["最大输出", draft.maxOutput],
  ] as const) {
    if (raw.trim() !== "" && !/^\d+$/.test(raw.trim())) {
      return {
        input: normalizeModelPresetInput({}),
        error: `${label}必须是正整数`,
      };
    }
  }
  const kcodeCapabilities = splitListText(draft.kcodeCapabilities);
  const input = normalizeModelPresetInput({
    name: draft.name,
    vendor: draft.vendor,
    note: draft.note,
    enabled: draft.enabled,
    match: draft.match,
    limits: {
      context: draft.context.trim() === "" ? undefined : Number(draft.context),
      input: draft.maxInput.trim() === "" ? undefined : Number(draft.maxInput),
      output: draft.maxOutput.trim() === "" ? undefined : Number(draft.maxOutput),
    },
    capabilities: { tools: draft.tools, input: draft.input },
    reasoning: {
      mode: draft.reasoningMode,
      levels: draft.levels,
      defaultLevel: draft.defaultLevel,
      offLevel: draft.offLevel,
    },
    protocol: draft.protocol === "" ? undefined : draft.protocol,
    harness:
      kcodeCapabilities.length > 0 || Object.keys(kcodeFields).length > 0
        ? { kcode: { capabilities: kcodeCapabilities, fields: kcodeFields } }
        : undefined,
  });
  return { input, error: validateModelPresetInput(input) };
}
