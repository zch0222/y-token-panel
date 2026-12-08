import { connection } from "next/server";
import { assertLocalRequest } from "@/lib/cloud/local-guard";
import { getCloudRuntime } from "@/lib/cloud/runtime";

export async function GET(request: Request) {
  await connection();
  const guard = assertLocalRequest(request);
  if (guard) return guard;
  try {
    return Response.json(getCloudRuntime().service.getStatus(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("Failed to read cloud sync status", error);
    return Response.json({ error: "无法读取云同步状态" }, { status: 500 });
  }
}
