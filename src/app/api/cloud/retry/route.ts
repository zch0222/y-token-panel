import { connection } from "next/server";
import { assertLocalRequest } from "@/lib/cloud/local-guard";
import { getCloudRuntime } from "@/lib/cloud/runtime";

export async function POST(request: Request) {
  await connection();
  const guard = assertLocalRequest(request, { mutating: true });
  if (guard) return guard;
  try {
    const status = await getCloudRuntime().service.retry();
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Failed to retry cloud sync", error);
    return Response.json(
      {
        error: "retry_failed",
        message: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
