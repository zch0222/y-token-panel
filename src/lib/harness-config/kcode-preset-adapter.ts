import { stringify as stringifyToml } from "smol-toml";
import {
  isPresetForbiddenField,
  MODEL_PRESET_MODALITIES,
  modelPresetSampleModelId,
  stripPresetForbiddenFields,
  type ModelPreset,
  type ModelPresetInput,
  type ModelPresetModality,
  type ModelPresetProtocol,
  type ModelPresetReasoningMode,
} from "@/lib/harness-config/model-presets";
import type { HarnessPresetPreview } from "@/lib/harness-config/preset-adapters";
import type { TomlValue } from "@/lib/harness-config/kcode-toml";

/**
 * 模型预设 ↔ Kimi Code [models.<alias>] 的双向翻译。
 *
 * 正向（预设 → Kimi Code）：通用结构表达得了的字段按下面的对照落成 models 表字段；
 * 表达不了的由预设的 harness.kcode 补充段原样带过去。
 *
 *   limits.context         → max_context_size
 *   limits.input           → max_input_size
 *   limits.output          → max_output_size
 *   name                   → display_name（名称只是模型 ID 兜底时不写，见函数注释）
 *   capabilities.tools     → capabilities 里的 tool_use
 *   capabilities.input     → image_in / video_in / audio_in
 *   reasoning.mode         → thinking（可开关）/ always_thinking（始终）
 *   reasoning.levels       → support_efforts
 *   reasoning.defaultLevel → default_effort
 *   reasoning.offLevel     → off_effort
 *   protocol               → protocol
 *
 * 反向（Kimi Code → 预设）用于「存为预设 / 从 Kimi Code 导入」：能对应回通用结构的
 * 收拢进通用字段；dynamically_loaded_tools 这类 Kimi Code 专属能力词、adaptive_thinking
 * 等其余字段放进 harness.kcode，保证来回一趟不丢配置。凭证（api_key）与归属
 * （provider / model）永远不进预设库。
 *
 * 字段口径见 kcode.ts 文件头。
 */

/** 通用预设能直接驱动的 models 表字段 → 中文标签（列「与预设有何差异」时用）。 */
export const KCODE_PRESET_FIELD_LABELS = {
  display_name: "显示名称",
  max_context_size: "最大上下文",
  max_input_size: "最大输入",
  max_output_size: "最大输出",
  capabilities: "支持能力",
  support_efforts: "思考档位",
  default_effort: "默认档位",
  off_effort: "关闭档位",
  protocol: "协议覆盖",
} as const;

export type KcodePresetField = keyof typeof KCODE_PRESET_FIELD_LABELS;

/** 这些之外的字段一律视为 harness 专属内容，由 harness.kcode.fields 透传。 */
export const KCODE_PRESET_MANAGED_KEYS = Object.keys(
  KCODE_PRESET_FIELD_LABELS,
) as KcodePresetField[];

const KCODE_PROTOCOL_BY_PRESET: Record<ModelPresetProtocol, string> = {
  "openai-chat": "openai",
  "openai-responses": "openai_responses",
  "anthropic-messages": "anthropic",
  "google-generate-content": "google-genai",
};

/** 上表的反向映射；两张表必须互为逆映射（单测里会对拍）。 */
const PRESET_PROTOCOL_BY_KCODE: Record<string, ModelPresetProtocol> = {
  openai: "openai-chat",
  openai_responses: "openai-responses",
  anthropic: "anthropic-messages",
  "google-genai": "google-generate-content",
};

const KCODE_CAPABILITY_BY_MODALITY: Record<ModelPresetModality, string> = {
  image: "image_in",
  video: "video_in",
  audio: "audio_in",
};

/** 通用结构能表达的 Kimi Code 能力词；反向翻译时从 capabilities 里认领，剩下的算专属词。 */
const KCODE_GENERIC_CAPABILITIES = new Set([
  "tool_use",
  "thinking",
  "always_thinking",
  ...Object.values(KCODE_CAPABILITY_BY_MODALITY),
]);

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

/**
 * 通用预设 → 写进 [models.<alias>] 的字段（不含 provider / model / 凭证）。
 *
 * modelId 是这条预设要落到的真实模型 ID。反向翻译在没有 display_name 时拿模型 ID
 * 当预设名称，所以名称与模型 ID 相同时这里不再写 display_name——否则「从 Kimi Code
 * 导入 → 再套用」会平白多出一个显示名，刚导入的模型就带着一处差异。
 * 确实想写一个与模型 ID 相同的显示名，放进预设的透传字段即可（透传最后合并，能覆盖）。
 */
export function kcodeModelFieldsFromPreset(
  preset: ModelPreset,
  modelId?: string,
): TomlValue {
  const fields: TomlValue = { max_context_size: preset.limits.context };
  if (preset.limits.input !== undefined) {
    fields.max_input_size = preset.limits.input;
  }
  if (preset.limits.output !== undefined) {
    fields.max_output_size = preset.limits.output;
  }
  if (modelId === undefined || preset.name !== modelId.trim()) {
    fields.display_name = preset.name;
  }

  const capabilities: string[] = [];
  if (preset.capabilities.tools) capabilities.push("tool_use");
  for (const modality of preset.capabilities.input) {
    capabilities.push(KCODE_CAPABILITY_BY_MODALITY[modality]);
  }
  if (preset.reasoning.mode === "always") capabilities.push("always_thinking");
  else if (preset.reasoning.mode === "switchable") {
    capabilities.push("thinking");
  }
  capabilities.push(...(preset.harness?.kcode?.capabilities ?? []));
  if (capabilities.length > 0) {
    fields.capabilities = Array.from(new Set(capabilities));
  }

  if (preset.reasoning.levels.length > 0) {
    fields.support_efforts = [...preset.reasoning.levels];
  }
  if (preset.reasoning.defaultLevel !== undefined) {
    fields.default_effort = preset.reasoning.defaultLevel;
  }
  if (preset.reasoning.offLevel !== undefined) {
    fields.off_effort = preset.reasoning.offLevel;
  }
  if (preset.protocol !== undefined) {
    fields.protocol = KCODE_PROTOCOL_BY_PRESET[preset.protocol];
  }

  // 专属补充字段最后合并，允许覆盖上面生成的同名字段（比如手写了更细的 protocol）。
  // 入库时已滤过一道，这里再挡一次：调用方可能拿着未经归一化的预设直接翻译。
  if (preset.harness?.kcode?.fields) {
    Object.assign(fields, stripPresetForbiddenFields(preset.harness.kcode.fields));
  }
  return fields;
}

/**
 * Kimi Code 的一个模型配置 → 预设输入（未经归一化，入库前还要过
 * normalizeModelPresetInput + validateModelPresetInput）。match 规则就是模型 ID 本身，
 * 所以存下来的预设立刻能被同名模型按名称匹配到。
 */
export function presetInputFromKcodeModel(
  modelId: string,
  model: TomlValue,
): ModelPresetInput {
  const capabilities = stringList(model.capabilities);
  const alwaysThinking = capabilities.includes("always_thinking");
  const thinking = capabilities.includes("thinking");
  const mode: ModelPresetReasoningMode = alwaysThinking
    ? "always"
    : thinking
      ? "switchable"
      : "none";
  // 两个思考词同时出现时通用结构只能表达「始终思考」，多出的 thinking 归入专属词。
  const ownCapabilities = capabilities.filter(
    (capability) =>
      !KCODE_GENERIC_CAPABILITIES.has(capability) ||
      (capability === "thinking" && alwaysThinking),
  );

  // 归通用结构管的字段已在上面逐项读取；归属与凭证不进预设；其余原样收进专属字段。
  const fields: TomlValue = {};
  for (const [key, value] of Object.entries(model)) {
    if (
      (KCODE_PRESET_MANAGED_KEYS as readonly string[]).includes(key) ||
      isPresetForbiddenField(key)
    ) {
      continue;
    }
    fields[key] = value;
  }
  // 面板认识、但通用协议词表里没有的 protocol：留作专属字段透传。
  const kcodeProtocol = text(model.protocol);
  const protocol = kcodeProtocol
    ? PRESET_PROTOCOL_BY_KCODE[kcodeProtocol]
    : undefined;
  if (kcodeProtocol !== "" && protocol === undefined) {
    fields.protocol = kcodeProtocol;
  }

  const limits: ModelPresetInput["limits"] = {
    context:
      typeof model.max_context_size === "number" ? model.max_context_size : 0,
  };
  const input = positiveInteger(model.max_input_size);
  const output = positiveInteger(model.max_output_size);
  if (input !== undefined) limits.input = input;
  if (output !== undefined) limits.output = output;

  const reasoning: ModelPresetInput["reasoning"] =
    mode === "none"
      ? { mode, levels: [] }
      : {
          mode,
          levels: stringList(model.support_efforts).map((level) => level.trim()),
        };
  if (mode !== "none") {
    const defaultLevel = text(model.default_effort);
    const offLevel = text(model.off_effort);
    if (defaultLevel !== "") reasoning.defaultLevel = defaultLevel;
    if (offLevel !== "") reasoning.offLevel = offLevel;
  }

  const id = modelId.trim();
  const kcode: NonNullable<ModelPresetInput["harness"]>["kcode"] = {};
  if (ownCapabilities.length > 0) kcode.capabilities = ownCapabilities;
  if (Object.keys(fields).length > 0) kcode.fields = fields;

  return {
    name: text(model.display_name) || id,
    enabled: true,
    match: id !== "" ? [id.toLowerCase()] : [],
    limits,
    capabilities: {
      tools: capabilities.includes("tool_use"),
      input: MODEL_PRESET_MODALITIES.filter((modality) =>
        capabilities.includes(KCODE_CAPABILITY_BY_MODALITY[modality]),
      ),
    },
    reasoning,
    ...(protocol !== undefined ? { protocol } : {}),
    ...(Object.keys(kcode).length > 0 ? { harness: { kcode } } : {}),
  };
}

/**
 * 预设页「生成结果预览」：以 `<provider>/<模型 ID>` 为占位别名，把预设渲染成一个
 * [models.<alias>] 条目。走的是「写入」时同一段翻译代码，预览即所得。
 */
export function renderKcodePresetPreview(
  preset: ModelPresetInput,
): HarnessPresetPreview {
  const modelId = modelPresetSampleModelId(preset) || "<模型 ID>";
  return {
    title: `[models."<provider>/${modelId}"]`,
    content: stringifyToml({
      models: {
        [`<provider>/${modelId}`]: {
          provider: "<provider>",
          model: modelId,
          ...kcodeModelFieldsFromPreset(
            { id: "", createdAt: 0, updatedAt: 0, ...preset },
            modelId,
          ),
        },
      },
    }),
  };
}
