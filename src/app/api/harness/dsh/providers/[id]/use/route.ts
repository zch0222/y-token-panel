import { connection, NextResponse } from "next/server";
import {
  DshConfigError,
  switchDshProvider,
  toDshConfigError,
} from "@/lib/harness-config/dsh";

/** 把新会话默认模型切到该供应商：保留它名下的当前模型，否则取模型列表第一个。 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  const { id } = await params;
  try {
    const selection = await switchDshProvider(id);
    return NextResponse.json(
      { switched: true, defaultSelection: selection },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof DshConfigError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("Failed to switch DSH provider", error);
    const mapped = toDshConfigError(error);
    return NextResponse.json({ error: mapped.message }, { status: mapped.status });
  }
}
