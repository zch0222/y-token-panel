import { connection, NextResponse } from "next/server";
import { KcodeConfigError, upsertKcodeModel } from "@/lib/harness-config/kcode";
import type { TomlValue } from "@/lib/harness-config/kcode-toml";

function isPlainObject(value: unknown): value is TomlValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function respond(error: unknown) {
  if (error instanceof KcodeConfigError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("Kimi Code model upsert failed", error);
  return NextResponse.json({ error: "无法写入模型" }, { status: 500 });
}

// 路由参数写内联类型而不用 RouteContext<>：那份全局类型由 next dev / build 生成，
// 新增的路由在类型重新生成之前会让 typecheck 失败。

/**
 * 新增或覆盖该供应商名下的一个模型（预设页「直接写入 Kimi Code」入口）：
 * { key: "provider/model", model: { model: "真实模型 ID", …[models.<alias>] 字段 } }。
 * 供应商的连接字段不动；写入的内容照样过 validateProvider。
 */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await params;
  try {
    const body = (await request.json()) as { key?: unknown; model?: unknown };
    if (
      typeof body.key !== "string" ||
      body.key.trim() === "" ||
      !isPlainObject(body.model)
    ) {
      return NextResponse.json(
        { error: "需要模型别名键与 model 节点" },
        { status: 400 },
      );
    }
    await upsertKcodeModel(id, body.key.trim(), body.model);
    return NextResponse.json(
      { saved: true, key: body.key.trim() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return respond(error);
  }
}
