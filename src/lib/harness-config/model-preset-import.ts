import "server-only";
import { readKcodeConfigView } from "@/lib/harness-config/kcode";
import { getPresetAdapter } from "@/lib/harness-config/preset-adapters";
import {
  ModelPresetError,
  importModelPresets,
  type ModelPresetImportResult,
} from "@/lib/harness-config/model-presets-store";
import type { TomlValue } from "@/lib/harness-config/kcode-toml";

/**
 * 把某个 harness 里已有的模型配置收拢成预设（预设库的冷启动入口）。
 *
 * 模型 ID 已有专属预设的跳过，其余经适配器反向翻译后入库；入库的预设 match 规则
 * 就是该模型 ID 本身，所以导入完即可被同名模型按名称自动匹配到。
 * 「哪些 harness 能导入」跟着 preset-adapters.ts 的注册表走。
 */

interface HarnessModelSource {
  modelId: string;
  fields: TomlValue;
}

async function readHarnessModels(harness: string): Promise<HarnessModelSource[]> {
  switch (harness) {
    case "kcode": {
      const view = await readKcodeConfigView();
      if (view.readError !== undefined) {
        throw new ModelPresetError(
          500,
          `Kimi Code 配置无法解析，不能导入：${view.readError}`,
        );
      }
      const sources: HarnessModelSource[] = [];
      for (const provider of view.providers) {
        for (const model of Object.values(provider.models)) {
          const modelId =
            typeof model.model === "string" ? model.model.trim() : "";
          if (modelId !== "") sources.push({ modelId, fields: model });
        }
      }
      return sources;
    }
    default:
      throw new ModelPresetError(400, `不支持从「${harness}」导入模型预设`);
  }
}

export async function importModelPresetsFromHarness(
  harness: string,
): Promise<ModelPresetImportResult> {
  const adapter = getPresetAdapter(harness);
  if (adapter === undefined) {
    throw new ModelPresetError(400, `不支持从「${harness}」导入模型预设`);
  }
  const sources = await readHarnessModels(harness);
  return importModelPresets(
    sources.map((source) => ({
      modelId: source.modelId,
      preset: adapter.fromModelFields(source.modelId, source.fields),
    })),
  );
}
