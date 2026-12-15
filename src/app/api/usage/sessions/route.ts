import { connection } from "next/server";
import { parseSessionQueryParams } from "@/lib/usage-query";
import { getUsageStore } from "@/lib/usage-store";

export async function GET(request: Request) {
  await connection();
  try {
    const parsed = parseSessionQueryParams(new URL(request.url).searchParams);
    if (!parsed.ok) {
      return Response.json({ error: parsed.error }, { status: 400 });
    }
    const view = getUsageStore().querySessions(parsed.value.filters, parsed.value.query);
    return Response.json(view, {
      headers: {
        "Cache-Control": "no-store",
        "X-Usage-Revision": String(view.revision),
      },
    });
  } catch (error) {
    console.error("Failed to query usage sessions", error);
    return Response.json({ error: "无法聚合会话用量，请检查数据库状态" }, { status: 500 });
  }
}
