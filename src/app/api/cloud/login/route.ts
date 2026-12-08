import { connection } from "next/server";
import { assertLocalRequest } from "@/lib/cloud/local-guard";
import { getCloudRuntime } from "@/lib/cloud/runtime";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function POST(request: Request) {
  await connection();
  const guard = assertLocalRequest(request, { mutating: true });
  if (guard) return guard;
  try {
    const status = await getCloudRuntime().service.startLogin();
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Failed to start cloud login", error);
    return Response.json(
      { error: "login_failed", message: errorMessage(error) },
      { status: 502 },
    );
  }
}

export async function DELETE(request: Request) {
  await connection();
  const guard = assertLocalRequest(request, { mutating: true });
  if (guard) return guard;
  try {
    return Response.json(getCloudRuntime().service.cancelLogin(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return Response.json(
      { error: "cancel_failed", message: errorMessage(error) },
      { status: 500 },
    );
  }
}
