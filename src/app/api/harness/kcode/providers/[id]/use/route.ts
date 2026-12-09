import { connection, NextResponse } from "next/server";
import { KcodeConfigError, switchKcodeProvider } from "@/lib/harness-config/kcode";

/** 切换到该供应商：default_model 指到它名下的模型。 */
export async function POST(
  _request: Request,
  ctx: RouteContext<"/api/harness/kcode/providers/[id]/use">,
) {
  await connection();
  const { id } = await ctx.params;
  try {
    await switchKcodeProvider(decodeURIComponent(id));
    return NextResponse.json(
      { switched: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof KcodeConfigError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("Failed to switch kcode provider", error);
    return NextResponse.json({ error: "无法切换供应商" }, { status: 500 });
  }
}
