import {
  kcodeModelFieldsFromPreset,
  presetInputFromKcodeModel,
  renderKcodePresetPreview,
} from "@/lib/harness-config/kcode-preset-adapter";
import type { TomlValue } from "@/lib/harness-config/kcode-toml";
import type {
  ModelPreset,
  ModelPresetInput,
} from "@/lib/harness-config/model-presets";

/**
 * 预设适配器注册表：每个受管 harness 注册一对双向翻译函数，把通用模型预设
 * （model-presets.ts）翻译成自己的模型配置，或把自己的模型配置收拢回预设。
 *
 * 需要遍历「所有支持预设的 harness」的场合（预设页的生成结果预览、导入入口、
 * 绑定视图）按注册表走；接入新 harness 只需在此追加一项。
 */
export interface HarnessPresetPreview {
  /** 这段配置在 harness 配置文件里的位置，如 [models."<provider>/<id>"]。 */
  title: string;
  content: string;
}

export interface HarnessPresetAdapter {
  /** harness 标识，与侧栏「Harness 管理」里的条目一致（如 kcode）。 */
  harness: string;
  label: string;
  /**
   * 通用预设 → 该 harness 的模型配置字段（不含 provider / 模型 ID 这类实例字段）。
   * modelId 是预设要落到的真实模型 ID：翻译可以据此收尾，比如省略与模型 ID 相同的显示名，
   * 保证「从 harness 导入 → 再套用」来回一趟不凭空多出差异。
   */
  toModelFields: (preset: ModelPreset, modelId?: string) => TomlValue;
  /** 该 harness 的模型配置 → 通用预设输入（导入 / 存为预设）。 */
  fromModelFields: (modelId: string, fields: TomlValue) => ModelPresetInput;
  /** 预设页「生成结果预览」：把翻译结果渲染成该 harness 配置文件里的样子。 */
  renderPreview: (preset: ModelPresetInput) => HarnessPresetPreview;
}

export const PRESET_ADAPTERS = {
  kcode: {
    harness: "kcode",
    label: "Kimi Code",
    toModelFields: kcodeModelFieldsFromPreset,
    fromModelFields: presetInputFromKcodeModel,
    renderPreview: renderKcodePresetPreview,
  },
} satisfies Record<string, HarnessPresetAdapter>;

export type PresetAdapterId = keyof typeof PRESET_ADAPTERS;

export function listPresetAdapters(): HarnessPresetAdapter[] {
  return Object.values(PRESET_ADAPTERS);
}

export function getPresetAdapter(
  harness: string,
): HarnessPresetAdapter | undefined {
  return listPresetAdapters().find((adapter) => adapter.harness === harness);
}
