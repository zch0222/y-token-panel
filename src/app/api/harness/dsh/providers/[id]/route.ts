import { connection, NextResponse } from "next/server";
import {
  DshConfigError,
  removeDshProvider,
  saveDshProvider,
  toDshConfigError,
} from "@/lib/harness-config/dsh";
import { isPlainRecord } from "@/lib/harness-config/dsh-patch";

function respond(error: unknown, fallback: string) {
  if (error instanceof DshConfigError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("DeepSeek Harness provider mutation failed", error);
  const mapped = toDshConfigError(error);
  return NextResponse.json(
    { error: mapped.status === 500 ? fallback : mapped.message },
    { status: mapped.status },
  );
}

// 路由参数写内联类型而不用 RouteContext<>：那份全局类型由 next dev / build 生成，
// 新增的路由在类型重新生成之前会让 typecheck 失败。

/**
 * 更新供应商：{ provider, apiKey?, clearApiKey? }。
 * 未传 apiKey 时保留凭据库中的已存值；profile 里的未知高级字段原样保留。
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await params;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (!isPlainRecord(body.provider) || Array.isArray(body.provider)) {
      return NextResponse.json(
        { error: "需要 provider 配置对象" },
        { status: 400 },
      );
    }
    if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
      return NextResponse.json({ error: "apiKey 必须是字符串" }, { status: 400 });
    }
    if (
      body.clearApiKey !== undefined &&
      typeof body.clearApiKey !== "boolean"
    ) {
      return NextResponse.json(
        { error: "clearApiKey 必须是布尔值" },
        { status: 400 },
      );
    }
    await saveDshProvider(id, body.provider, false, {
      ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
      ...(body.clearApiKey === true ? { clearApiKey: true } : {}),
    });
    return NextResponse.json(
      { saved: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return respond(error, "无法更新 DeepSeek Harness 供应商");
  }
}

/** 删除 llm-pi-ai 供应商；仅按 DSH 口径清理约定派生引用对应的已存密钥。 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await params;
  try {
    const result = await removeDshProvider(id);
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return respond(error, "无法删除 DeepSeek Harness 供应商");
  }
}
