import { connection } from "next/server";
import { assertLocalRequest } from "@/lib/cloud/local-guard";
import { getCloudRuntime } from "@/lib/cloud/runtime";

export async function GET(request: Request) {
  await connection();
  const guard = assertLocalRequest(request);
  if (guard) return guard;
  try {
    const status = await getCloudRuntime().service.pollLogin();
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Failed to poll cloud login", error);
    return Response.json(
      {
        error: "poll_failed",
        message: error instanceof Error ? error.message : String(error),
      },
      { status: 502 },
    );
  }
}
