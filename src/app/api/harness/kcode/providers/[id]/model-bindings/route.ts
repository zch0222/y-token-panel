import { connection, NextResponse } from "next/server";
import { parseModelPresetBinding } from "@/lib/harness-config/model-presets";
import {
  ModelPresetError,
  readModelPresetBindings,
  replaceModelPresetBindings,
  type ModelPresetScopeBindings,
} from "@/lib/harness-config/model-presets-store";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function respond(error: unknown, fallback: string) {
  if (error instanceof ModelPresetError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("Kimi Code model preset bindings failed", error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

// 路由参数写内联类型而不用 RouteContext<>：那份全局类型由 next dev / build 生成，
// 新增的路由在类型重新生成之前会让 typecheck 失败。

/** 该供应商名下各模型的预设绑定：{ "<models 表键>": 绑定 }；没出现的模型 = 自动匹配。 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await params;
  try {
    const bindings = (await readModelPresetBindings("kcode"))[id] ?? {};
    return NextResponse.json(
      { bindings },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return respond(error, "无法读取预设绑定");
  }
}

/**
 * 整体替换该供应商名下的绑定：{ bindings: { "<models 表键>": { mode: "manual", presetId } | { mode: "none" } } }。
 * 自动匹配是缺省值，不需要出现在入参里；传空对象即清空。
 */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await params;
  try {
    const body = (await request.json()) as { bindings?: unknown };
    if (!isPlainObject(body.bindings)) {
      return NextResponse.json(
        { error: "需要 bindings 表" },
        { status: 400 },
      );
    }
    const bindings: ModelPresetScopeBindings = {};
    for (const [key, value] of Object.entries(body.bindings)) {
      const binding = parseModelPresetBinding(value);
      if (binding === null) {
        return NextResponse.json(
          { error: `模型「${key}」的预设绑定不合法` },
          { status: 400 },
        );
      }
      bindings[key] = binding;
    }
    await replaceModelPresetBindings("kcode", id, bindings);
    return NextResponse.json(
      { bindings },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return respond(error, "无法保存预设绑定");
  }
}
