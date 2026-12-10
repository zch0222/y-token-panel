import { connection, NextResponse } from "next/server";
import {
  KcodeConfigError,
  readKcodeConfigView,
  setKcodeDefaultModel,
  updateKcodeSettings,
} from "@/lib/harness-config/kcode";
import type { TomlValue } from "@/lib/harness-config/kcode-toml";
import { readModelPresetBindings } from "@/lib/harness-config/model-presets-store";

function kcodeError(error: unknown) {
  if (error instanceof KcodeConfigError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("Kimi Code config API failed", error);
  return NextResponse.json({ error: "无法读写 Kimi Code 配置" }, { status: 500 });
}

function isPlainObject(value: unknown): value is TomlValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Kimi Code（kcode）本地配置视图：providers/models/thinking/secondary_model，
 * 外加各供应商下模型的预设绑定（modelBindings；没出现的模型 = 按名称自动匹配）。
 */
export async function GET() {
  await connection();
  try {
    const [view, modelBindings] = await Promise.all([
      readKcodeConfigView(),
      readModelPresetBindings("kcode"),
    ]);
    return NextResponse.json(
      { ...view, modelBindings },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    return kcodeError(error);
  }
}

/**
 * 顶层设置：{defaultModel?, thinking?, secondaryModel?}。
 * thinking/secondaryModel 传 null 表示移除该节。
 */
export async function PUT(request: Request) {
  await connection();
  try {
    const body = (await request.json()) as {
      defaultModel?: string;
      thinking?: TomlValue | null;
      secondaryModel?: TomlValue | null;
    };
    if (typeof body.defaultModel === "string" && body.defaultModel !== "") {
      await setKcodeDefaultModel(body.defaultModel);
    }
    const patch: { thinking?: TomlValue | null; secondaryModel?: TomlValue | null } = {};
    if ("thinking" in body) {
      patch.thinking = isPlainObject(body.thinking) ? body.thinking : null;
    }
    if ("secondaryModel" in body) {
      patch.secondaryModel = isPlainObject(body.secondaryModel)
        ? body.secondaryModel
        : null;
    }
    if ("thinking" in patch || "secondaryModel" in patch) {
      await updateKcodeSettings(patch);
    }
    return NextResponse.json(await readKcodeConfigView(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return kcodeError(error);
  }
}
