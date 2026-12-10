import { connection, NextResponse } from "next/server";
import { importModelPresetsFromHarness } from "@/lib/harness-config/model-preset-import";
import {
  ModelPresetError,
  readModelPresetLibrary,
} from "@/lib/harness-config/model-presets-store";

/**
 * 把 harness 里已有的模型配置收拢成预设（预设库的冷启动入口）：{ harness: "kcode" }。
 * 返回新建的预设、跳过的条数，以及导入后的整库。
 */
export async function POST(request: Request) {
  await connection();
  try {
    const body = (await request.json()) as { harness?: unknown };
    const harness = typeof body.harness === "string" ? body.harness.trim() : "";
    if (harness === "") {
      return NextResponse.json(
        { error: "请指定要从哪个 harness 导入" },
        { status: 400 },
      );
    }
    const result = await importModelPresetsFromHarness(harness);
    return NextResponse.json(
      { ...result, library: await readModelPresetLibrary() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof ModelPresetError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Failed to import model presets", error);
    return NextResponse.json({ error: "无法导入模型预设" }, { status: 500 });
  }
}
