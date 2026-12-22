import { connection, NextResponse } from "next/server";
import { getUsageStore } from "@/lib/usage-store";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function POST(request: Request) {
  await connection();
  try {
    const body = (await request.json()) as { modelId?: string; targetModelId?: string };
    const result = getUsageStore().bindModelPricing(body.modelId ?? "", body.targetModelId ?? "");
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  await connection();
  try {
    const modelId = new URL(request.url).searchParams.get("modelId") ?? "";
    const deleted = getUsageStore().unbindModelPricing(modelId);
    return NextResponse.json({ deleted }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}
