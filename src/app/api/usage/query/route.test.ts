import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { UsageRecord, UsageResponse } from "@/lib/usage";
import { getUsageStore } from "@/lib/usage-store";
import { GET as queryUsageView } from "@/app/api/usage/query/route";
import { GET as queryUsageTrend } from "@/app/api/usage/trend/route";
import { GET as queryUsageStats } from "@/app/api/usage/stats/route";
import { GET as queryUsageRecords } from "@/app/api/usage/records/route";
import { GET as queryRecordDetail } from "@/app/api/usage/records/detail/route";
import { GET as exportUsageRecords } from "@/app/api/usage/export/route";
import { GET as queryUsageSessions } from "@/app/api/usage/sessions/route";
import { GET as querySessionDetail } from "@/app/api/usage/sessions/detail/route";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const root = mkdtempSync(path.join(tmpdir(), "y-token-usage-query-route-"));
vi.stubEnv("USAGE_DB_PATH", path.join(root, "usage.sqlite"));

function record(id: string, timestamp: number, patch: Partial<UsageRecord> = {}): UsageRecord {
  return {
    id,
    requestId: `request-${id}`,
    sessionId: "session-1",
    harness: "claude",
    project: "project-a",
    model: "claude-sonnet",
    provider: "Anthropic",
    timestamp,
    inputTokens: 100,
    outputTokens: 300,
    cacheReadTokens: 50,
    cacheCreationTokens: 20,
    totalTokens: 470,
    inputTokenSemantics: "fresh",
    hasTokenUsage: true,
    credits: 1.5,
    hasCredit: true,
    estimatedDurationMs: 2500,
    status: "success",
    ...patch,
  };
}

afterAll(() => {
  getUsageStore().close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("M6 查询 API", () => {
  it("聚合视图返回筛选汇总、趋势、分组与 facet，并带 revision 头", async () => {
    const store = getUsageStore();
    // 用真实当前时间锚定：路由按服务器当前时间计算范围边界。
    const now = Date.now();
    const usage: UsageResponse = {
      records: [
        record("m1", now - 60_000),
        record("m2", now - 120_000, { harness: "qoder" as UsageRecord["harness"], credits: 2 }),
        // 落在 7d 之外的记录不参与 today 查询。
        record("m3", now - 8 * 24 * 60 * 60 * 1000, { project: "project-old" }),
      ],
      sources: [
        { harness: "claude", recordCount: 2, scannedFiles: 2, skippedFiles: 0, source: "/a", sourceAvailable: true },
        { harness: "qoder", recordCount: 1, scannedFiles: 1, skippedFiles: 1, source: "/b", sourceAvailable: true },
      ],
      scannedFiles: 3,
      skippedFiles: 1,
      syncedAt: now,
    };
    store.markSyncStarted(now - 5_000);
    store.commitSnapshot(usage, now);

    const response = await queryUsageView(
      new Request("http://localhost/api/usage/query?range=today&harness=all"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Usage-Revision")).toBe("1");
    const view = (await response.json()) as Record<string, unknown> & {
      summary: { requests: number };
      todaySummary: { requests: number };
      filteredCount: number;
      facets: { projects: Array<{ value: string; count: number }> };
      groups: { harness: unknown[] };
      trend: unknown[];
    };
    expect(view.snapshotAvailable).toBe(true);
    expect(view.summary.requests).toBe(2);
    expect(view.todaySummary.requests).toBe(2);
    expect(view.filteredCount).toBe(2);
    expect(view.facets.projects).toEqual([
      { value: "project-a", count: 2 },
      { value: "project-old", count: 0 },
    ]);
    expect(view.groups.harness.length).toBe(2);
    expect(Array.isArray(view.trend)).toBe(true);
    expect(view.sources).toHaveLength(2);
  });

  it("非法 range 返回 400", async () => {
    const response = await queryUsageView(
      new Request("http://localhost/api/usage/query?range=someDay"),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "range 参数非法" });
  });

  it("custom 时间段按毫秒区间过滤并按分钟分桶；非法区间返回 400", async () => {
    // m1 / m2 落在首轮用例的“现在”附近；用宽裕的窗口覆盖，8 天前的 m3 排除。
    const now = Date.now();
    const start = now - 3_600_000;
    const end = now + 60_000;
    const response = await queryUsageView(
      new Request(`http://localhost/api/usage/query?range=custom&start=${start}&end=${end}`),
    );
    expect(response.status).toBe(200);
    const view = (await response.json()) as {
      summary: { requests: number };
      filteredCount: number;
      trend: Array<{ key: string }>;
    };
    expect(view.summary.requests).toBe(2);
    expect(view.filteredCount).toBe(2);
    // 跨度约 61 分钟 → 分钟桶，从起点整分钟铺到终点。
    expect(view.trend.length).toBe(62);
    expect(view.trend[0].key).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

    const missingEnd = await queryUsageView(
      new Request("http://localhost/api/usage/query?range=custom&start=1000"),
    );
    expect(missingEnd.status).toBe(400);
    expect(await missingEnd.json()).toEqual({ error: "start/end 参数非法" });

    const inverted = await queryUsageView(
      new Request("http://localhost/api/usage/query?range=custom&start=2000&end=1000"),
    );
    expect(inverted.status).toBe(400);
    expect(await inverted.json()).toEqual({ error: "自定义时间段 start 需早于 end" });
  });

  it("趋势接口支持显式分钟刻度，缺省保持自动口径，非法刻度返回 400", async () => {
    const requestedAt = new Date();
    const minuteResponse = await queryUsageTrend(
      new Request("http://localhost/api/usage/trend?range=today&harness=all&granularity=minute"),
    );
    expect(minuteResponse.status).toBe(200);
    expect(minuteResponse.headers.get("Cache-Control")).toBe("no-store");
    expect(minuteResponse.headers.get("X-Usage-Revision")).toBe("1");
    const minute = (await minuteResponse.json()) as {
      revision: number;
      snapshotAvailable: boolean;
      granularity: string;
      trend: Array<{ key: string; label: string; fullLabel: string; requests: number }>;
    };
    expect(minute.revision).toBe(1);
    expect(minute.snapshotAvailable).toBe(true);
    expect(minute.granularity).toBe("minute");
    // 今天 00:00 到当前分钟逐分钟铺桶；请求恰好跨分钟时允许比请求时刻多一个桶。
    const minimumBuckets = requestedAt.getHours() * 60 + requestedAt.getMinutes() + 1;
    expect(minute.trend.length).toBeGreaterThanOrEqual(minimumBuckets);
    expect(minute.trend.length).toBeLessThanOrEqual(minimumBuckets + 1);
    expect(minute.trend[0].key).toMatch(/^\d{4}-\d{2}-\d{2} 00:00$/);
    expect(minute.trend[0]).toMatchObject({ label: "00:00" });
    expect(minute.trend.reduce((sum, point) => sum + point.requests, 0)).toBe(2);
    expect(minute.trend.some((point) => point.requests > 0 && point.key.endsWith(":00") === false)).toBe(true);

    const autoResponse = await queryUsageTrend(
      new Request("http://localhost/api/usage/trend?range=today&harness=all"),
    );
    expect(autoResponse.status).toBe(200);
    const auto = (await autoResponse.json()) as { granularity: string; trend: unknown[] };
    expect(auto.granularity).toBe("hour");
    expect(auto.trend.length).toBeGreaterThanOrEqual(requestedAt.getHours() + 1);
    expect(auto.trend.length).toBeLessThanOrEqual(requestedAt.getHours() + 2);

    const bad = await queryUsageTrend(
      new Request("http://localhost/api/usage/trend?range=today&granularity=second"),
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "granularity 参数非法" });
  });

  it("日志分页受控且页大小钳制，非法页码返回 400", async () => {
    const ok = await queryUsageRecords(
      new Request("http://localhost/api/usage/records?page=1&pageSize=1"),
    );
    expect(ok.status).toBe(200);
    const page = (await ok.json()) as { page: number; pageSize: number; total: number; records: unknown[] };
    expect(page.pageSize).toBe(1);
    expect(page.page).toBe(1);
    expect(page.records).toHaveLength(1);

    const clamped = await queryUsageRecords(
      new Request("http://localhost/api/usage/records?pageSize=99999"),
    );
    expect(((await clamped.json()) as { pageSize: number }).pageSize).toBe(100);

    const invalid = await queryUsageRecords(
      new Request("http://localhost/api/usage/records?page=nope"),
    );
    expect(invalid.status).toBe(400);
  });

  it("单条详情按 ID 查询，缺失返回 404，非法参数返回 400", async () => {
    const store = getUsageStore();
    const target = store.readNormalizedRecords("claude")[0];

    const found = await queryRecordDetail(
      new Request(
        `http://localhost/api/usage/records/detail?harness=claude&recordId=${encodeURIComponent(target.id)}`,
      ),
    );
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual(target);

    const missing = await queryRecordDetail(
      new Request("http://localhost/api/usage/records/detail?harness=claude&recordId=missing"),
    );
    expect(missing.status).toBe(404);

    const invalid = await queryRecordDetail(
      new Request("http://localhost/api/usage/records/detail?harness=nope&recordId=x"),
    );
    expect(invalid.status).toBe(400);
  });

  it("统计接口返回日/月与日×模型聚合，并带 revision 头", async () => {
    const response = await queryUsageStats(
      new Request("http://localhost/api/usage/stats?range=all"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Usage-Revision")).toBe("1");
    const stats = (await response.json()) as {
      snapshotAvailable: boolean;
      daily: Array<{ key: string; requests: number; tokens: number }>;
      monthly: Array<{ key: string; requests: number }>;
      dailyModels: Array<{ day: string; model: string; requests: number }>;
      dailyModelsTruncated: boolean;
      monthlyModels: Array<{ month: string; model: string; requests: number }>;
    };
    expect(stats.snapshotAvailable).toBe(true);
    // 首轮用例提交了 3 条记录；跨桶合计恒等于 3，不受日期/月界影响。
    expect(stats.daily.reduce((sum, bucket) => sum + bucket.requests, 0)).toBe(3);
    expect(stats.monthly.reduce((sum, bucket) => sum + bucket.requests, 0)).toBe(3);
    expect(stats.dailyModels.reduce((sum, row) => sum + row.requests, 0)).toBe(3);
    expect(stats.dailyModelsTruncated).toBe(false);
    expect(stats.monthlyModels.reduce((sum, row) => sum + row.requests, 0)).toBe(3);
    for (const row of stats.monthlyModels) expect(row.month).toMatch(/^\d{4}-\d{2}$/);
    for (const bucket of stats.daily) expect(bucket.key).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const bucket of stats.monthly) expect(bucket.key).toMatch(/^\d{4}-\d{2}$/);

    const invalid = await queryUsageStats(
      new Request("http://localhost/api/usage/stats?range=nope"),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "range 参数非法" });
  });

  it("CSV 导出与筛选共用参数并返回附件响应头", async () => {
    const response = await exportUsageRecords(
      new Request("http://localhost/api/usage/export?range=all"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="ai-harness-usage-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    // BOM 以原始字节校验：response.text() 解码时会按编码标准剥掉前导 BOM。
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csv = new TextDecoder().decode(bytes.slice(3));
    expect(csv).toContain("时间");
    expect(csv).toContain("session-1");
    // 3 条记录 + 表头。
    expect(csv.trimEnd().split("\r\n")).toHaveLength(4);

    const invalid = await exportUsageRecords(
      new Request("http://localhost/api/usage/export?billing=xyz"),
    );
    expect(invalid.status).toBe(400);
  });

  it("会话列表返回聚合、概览与 revision 头，非法排序返回 400", async () => {
    const response = await queryUsageSessions(
      new Request("http://localhost/api/usage/sessions?range=all"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Usage-Revision")).toBe("1");
    const view = (await response.json()) as {
      snapshotAvailable: boolean;
      overview: { sessionCount: number; cacheRateBuckets: unknown[] };
      total: number;
      sessions: Array<{ key: string; harness: string; sessionId: string; requests: number }>;
    };
    expect(view.snapshotAvailable).toBe(true);
    // 3 条记录共享 session-1，但跨两个 harness：(claude, session-1) 与 (qoder, session-1)。
    expect(view.overview.sessionCount).toBe(2);
    expect(view.total).toBe(2);
    expect(view.overview.cacheRateBuckets).toHaveLength(10);
    expect(view.sessions.map((session) => session.key).sort()).toEqual([
      "claude:session-1",
      "qoder:session-1",
    ]);
    const claude = view.sessions.find((session) => session.harness === "claude")!;
    expect(claude.requests).toBe(2);

    const invalid = await queryUsageSessions(
      new Request("http://localhost/api/usage/sessions?sort=nope"),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "sort 参数非法" });
  });

  it("会话详情返回整会话聚合，缺失返回 404，非法参数返回 400", async () => {
    const found = await querySessionDetail(
      new Request(
        "http://localhost/api/usage/sessions/detail?harness=claude&sessionId=session-1",
      ),
    );
    expect(found.status).toBe(200);
    expect(found.headers.get("X-Usage-Revision")).toBe("1");
    const detail = (await found.json()) as {
      session: { requests: number; sessionId: string };
      timeline: Array<{ timestamp: number }>;
      models: unknown[];
    };
    expect(detail.session.sessionId).toBe("session-1");
    expect(detail.session.requests).toBe(2);
    expect(detail.timeline).toHaveLength(2);
    expect(detail.models.length).toBeGreaterThan(0);

    const missing = await querySessionDetail(
      new Request(
        "http://localhost/api/usage/sessions/detail?harness=claude&sessionId=missing",
      ),
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "未找到该会话" });

    const badHarness = await querySessionDetail(
      new Request(
        "http://localhost/api/usage/sessions/detail?harness=nope&sessionId=session-1",
      ),
    );
    expect(badHarness.status).toBe(400);
    const emptyId = await querySessionDetail(
      new Request(
        "http://localhost/api/usage/sessions/detail?harness=claude&sessionId=",
      ),
    );
    expect(emptyId.status).toBe(400);
  });
});
