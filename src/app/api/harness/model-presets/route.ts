import { connection, NextResponse } from "next/server";
import {
  ModelPresetError,
  createModelPreset,
  readModelPresetLibrary,
} from "@/lib/harness-config/model-presets-store";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

function presetError(error: unknown, fallback: string) {
  if (error instanceof ModelPresetError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof SyntaxError) {
    return NextResponse.json({ error: "请求体不是合法的 JSON" }, { status: 400 });
  }
  console.error("Model preset API failed", error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

/** 模型预设库：与 harness 无关的通用预设清单（各 harness 页面按名称匹配时也读这里）。 */
export async function GET() {
  await connection();
  try {
    return NextResponse.json(await readModelPresetLibrary(), NO_STORE);
  } catch (error) {
    return presetError(error, "无法读取模型预设");
  }
}

/** 新建预设：入参为可编辑部分（name / match / limits / capabilities / reasoning / protocol / harness）。 */
export async function POST(request: Request) {
  await connection();
  try {
    const preset = await createModelPreset(await request.json());
    return NextResponse.json({ preset }, { status: 201, ...NO_STORE });
  } catch (error) {
    return presetError(error, "无法保存模型预设");
  }
}
