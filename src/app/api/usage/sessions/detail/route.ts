import { connection } from "next/server";
import { HARNESS_OPTIONS, type HarnessId } from "@/lib/usage";
import { getUsageStore } from "@/lib/usage-store";

const HARNESS_IDS = new Set<string>(HARNESS_OPTIONS.map((option) => option.id));
const MAX_SESSION_ID_LENGTH = 300;

export async function GET(request: Request) {
  await connection();
  try {
    const params = new URL(request.url).searchParams;
    const harness = params.get("harness");
    const sessionId = params.get("sessionId");
    if (harness === null || !HARNESS_IDS.has(harness)) {
      return Response.json({ error: "harness 参数非法" }, { status: 400 });
    }
    if (sessionId === null || sessionId === "" || sessionId.length > MAX_SESSION_ID_LENGTH) {
      return Response.json({ error: "sessionId 参数非法" }, { status: 400 });
    }
    const detail = getUsageStore().querySessionDetail(harness as HarnessId, sessionId);
    if (detail === null) {
      return Response.json({ error: "未找到该会话" }, { status: 404 });
    }
    return Response.json(detail, {
      headers: {
        "Cache-Control": "no-store",
        "X-Usage-Revision": String(detail.revision),
      },
    });
  } catch (error) {
    console.error("Failed to query usage session detail", error);
    return Response.json({ error: "无法查询会话详情，请检查数据库状态" }, { status: 500 });
  }
}
