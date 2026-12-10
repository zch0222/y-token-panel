import {
  modelPresetMatchRules,
  type ModelPreset,
  type ModelPresetModality,
  type ModelPresetProtocol,
} from "@/lib/harness-config/model-presets";
import { formatContextSize } from "@/components/dashboard/kcode/types";

/**
 * 预设页与各 harness 模型行共用的展示工具：只做格式化，不含状态。
 * 方向是 presets → kcode/types（那边不能再反向依赖这里）。
 */

export const PRESET_PROTOCOL_SHORT_LABELS: Record<ModelPresetProtocol, string> = {
  "openai-chat": "OpenAI Chat",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic",
  "google-generate-content": "Gemini",
};

export const PRESET_MODALITY_LABELS: Record<ModelPresetModality, string> = {
  image: "图片输入",
  video: "视频输入",
  audio: "音频输入",
};

const MODALITY_SHORT_LABELS: Record<ModelPresetModality, string> = {
  image: "图片",
  video: "视频",
  audio: "音频",
};

/** 一行式概要，如「200K · 工具 · 图片 · 思考 low/high/max · Anthropic」。 */
export function formatPresetSummary(preset: ModelPreset): string {
  const parts = [formatContextSize(preset.limits.context)];
  if (preset.capabilities.tools) parts.push("工具");
  for (const modality of preset.capabilities.input) {
    parts.push(MODALITY_SHORT_LABELS[modality]);
  }
  const { reasoning } = preset;
  if (reasoning.mode === "always") parts.push("始终思考");
  else if (reasoning.mode === "switchable") {
    parts.push(
      reasoning.levels.length > 0
        ? `思考 ${reasoning.levels.join("/")}`
        : "思考",
    );
  }
  if (preset.protocol) {
    parts.push(PRESET_PROTOCOL_SHORT_LABELS[preset.protocol]);
  }
  return parts.join(" · ");
}

/** 预设参与匹配的全部规则（没写规则时即名称），用于列表里的一行展示。 */
export function formatPresetRules(preset: ModelPreset): string {
  return modelPresetMatchRules(preset)
    .map((rule) => rule.pattern)
    .join(", ");
}
