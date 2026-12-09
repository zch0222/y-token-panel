import { connection, NextResponse } from "next/server";
import {
  KcodeConfigError,
  saveKcodeProvider,
  type KcodeProviderConfig,
} from "@/lib/harness-config/kcode";

function isPlainObject(value: unknown): value is KcodeProviderConfig["provider"] {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 新建供应商：{id, provider, models}；键冲突由领域层报 409。 */
export async function POST(request: Request) {
  await connection();
  try {
    const body = (await request.json()) as {
      id?: string;
      provider?: KcodeProviderConfig["provider"];
      models?: KcodeProviderConfig["models"];
    };
    if (
      typeof body.id !== "string" ||
      body.id.trim() === "" ||
      !isPlainObject(body.provider) ||
      !isPlainObject(body.models)
    ) {
      return NextResponse.json(
        { error: "需要供应商键、provider 节点与 models 表" },
        { status: 400 },
      );
    }
    await saveKcodeProvider(
      body.id,
      { provider: body.provider, models: body.models },
      true,
    );
    return NextResponse.json(
      { saved: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof KcodeConfigError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("Failed to save kcode provider", error);
    return NextResponse.json({ error: "无法保存供应商" }, { status: 500 });
  }
}
