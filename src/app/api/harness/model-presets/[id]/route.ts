import { connection, NextResponse } from "next/server";
import {
  ModelPresetError,
  deleteModelPreset,
  updateModelPreset,
} from "@/lib/harness-config/model-presets-store";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

function presetError(error: unknown, fallback: string) {
  if (error instanceof ModelPresetError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof SyntaxError) {
    return NextResponse.json({ error: "请求体不是合法的 JSON" }, { status: 400 });
  }
  console.error("Model preset mutation failed", error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

// 路由参数写内联类型而不用 RouteContext<>：那份全局类型由 next dev / build 生成，
// 新增的路由在类型重新生成之前会让 typecheck 失败。

/** 整体替换一条预设的可编辑部分；id、创建时间与库内位置不变。 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await params;
  try {
    const preset = await updateModelPreset(id, await request.json());
    return NextResponse.json({ preset }, NO_STORE);
  } catch (error) {
    return presetError(error, "无法更新模型预设");
  }
}

/** 删除预设；手动绑定到它的 harness 模型随之回到按名称自动匹配。 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await params;
  try {
    const deleted = await deleteModelPreset(id);
    if (!deleted) {
      return NextResponse.json({ error: "模型预设不存在" }, { status: 404 });
    }
    return NextResponse.json({ deleted: true }, NO_STORE);
  } catch (error) {
    return presetError(error, "无法删除模型预设");
  }
}
