import { connection, NextResponse } from "next/server";
import {
  KcodeConfigError,
  removeKcodeProvider,
  saveKcodeProvider,
  type KcodeProviderConfig,
} from "@/lib/harness-config/kcode";
import { deleteModelPresetBindingsScope } from "@/lib/harness-config/model-presets-store";

function isPlainObject(value: unknown): value is KcodeProviderConfig["provider"] {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function respond(error: unknown) {
  if (error instanceof KcodeConfigError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("Kimi Code provider mutation failed", error);
  return NextResponse.json({ error: "无法更新供应商" }, { status: 500 });
}

/** 更新供应商：{provider, models}；未传 api_key 时保留磁盘上的存储值。 */
export async function PATCH(
  request: Request,
  ctx: RouteContext<"/api/harness/kcode/providers/[id]">,
) {
  await connection();
  const { id } = await ctx.params;
  try {
    const body = (await request.json()) as {
      provider?: KcodeProviderConfig["provider"];
      models?: KcodeProviderConfig["models"];
    };
    if (!isPlainObject(body.provider) || !isPlainObject(body.models)) {
      return NextResponse.json(
        { error: "需要 provider 节点与 models 表" },
        { status: 400 },
      );
    }
    await saveKcodeProvider(
      decodeURIComponent(id),
      { provider: body.provider, models: body.models },
      false,
    );
    return NextResponse.json(
      { saved: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return respond(error);
  }
}

export async function DELETE(
  _request: Request,
  ctx: RouteContext<"/api/harness/kcode/providers/[id]">,
) {
  await connection();
  const { id } = await ctx.params;
  try {
    await removeKcodeProvider(decodeURIComponent(id));
    // 供应商没了，它名下模型的预设绑定也不该留着。
    try {
      await deleteModelPresetBindingsScope("kcode", id);
    } catch (cleanupError) {
      // 绑定只是辅助信息：清理失败不该让「供应商已删除」看起来像失败。
      console.error("Failed to clean model preset bindings", cleanupError);
    }
    return NextResponse.json(
      { removed: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return respond(error);
  }
}
