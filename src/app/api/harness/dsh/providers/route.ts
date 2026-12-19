import { connection, NextResponse } from "next/server";
import {
  DshConfigError,
  saveDshProvider,
  toDshConfigError,
} from "@/lib/harness-config/dsh";
import { isPlainRecord } from "@/lib/harness-config/dsh-patch";

function respond(error: unknown) {
  if (error instanceof DshConfigError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("Failed to save DSH provider", error);
  const mapped = toDshConfigError(error);
  return NextResponse.json(
    { error: mapped.status === 500 ? "无法创建 DeepSeek Harness 供应商" : mapped.message },
    { status: mapped.status },
  );
}

/**
 * 新建 llm-pi-ai 供应商：
 * { id, provider: <完整 PiAiProviderProfile>, apiKey?, clearApiKey? }
 * 路由键冲突返回 409；apiKey 只写入 $DSH_HOME/.credentials.yaml，绝不写进 cordis.patch.yml。
 */
export async function POST(request: Request) {
  await connection();
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (
      typeof body.id !== "string" ||
      body.id.trim() === "" ||
      !isPlainRecord(body.provider) ||
      Array.isArray(body.provider)
    ) {
      return NextResponse.json(
        { error: "需要供应商路由键 id 与 provider 配置对象" },
        { status: 400 },
      );
    }
    if (
      body.apiKey !== undefined &&
      typeof body.apiKey !== "string"
    ) {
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
    await saveDshProvider(body.id, body.provider, true, {
      ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
      ...(body.clearApiKey === true ? { clearApiKey: true } : {}),
    });
    return NextResponse.json(
      { saved: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return respond(error);
  }
}
