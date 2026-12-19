import { connection, NextResponse } from "next/server";
import {
  DshConfigError,
  readDshConfigView,
  setDshDefaultSelection,
  toDshConfigError,
} from "@/lib/harness-config/dsh";

function respond(error: unknown, fallback: string) {
  if (error instanceof DshConfigError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("DeepSeek Harness config API failed", error);
  const mapped = toDshConfigError(error);
  return NextResponse.json(
    { error: mapped.status === 500 ? fallback : mapped.message },
    { status: mapped.status },
  );
}

/**
 * DeepSeek Harness 本地配置视图：profile patch 里的 llm-pi-ai providers、
 * agent-default-model 选择，以及每个供应商凭据引用的脱敏状态（不含密钥明文）。
 */
export async function GET() {
  await connection();
  try {
    return NextResponse.json(await readDshConfigView(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return respond(error, "无法读取 DeepSeek Harness 配置");
  }
}

/**
 * 设置新会话默认模型：{ defaultSelection: { provider, model, reasoningEffort? } }
 * （也接受直接把这三个字段放在顶层）。返回刷新后的完整视图。
 */
export async function PUT(request: Request) {
  await connection();
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const raw =
      typeof body === "object" && body !== null && "defaultSelection" in body
        ? body.defaultSelection
        : body;
    await setDshDefaultSelection(raw);
    return NextResponse.json(await readDshConfigView(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return respond(error, "无法更新 DeepSeek Harness 默认模型");
  }
}
