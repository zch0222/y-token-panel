import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROUTE,
  normalizeDashboardRoute,
  parseDashboardRoute,
  serializeDashboardRoute,
  type DashboardRoute,
} from "@/lib/dashboard-url";

function route(overrides: Partial<DashboardRoute> = {}): DashboardRoute {
  return {
    view: overrides.view ?? DEFAULT_ROUTE.view,
    filters: { ...DEFAULT_ROUTE.filters, ...overrides.filters },
    performanceDimension: overrides.performanceDimension ?? DEFAULT_ROUTE.performanceDimension,
    performanceGranularity: overrides.performanceGranularity ?? DEFAULT_ROUTE.performanceGranularity,
    tokensTab: overrides.tokensTab ?? DEFAULT_ROUTE.tokensTab,
    logs: { ...DEFAULT_ROUTE.logs, ...overrides.logs },
    sessions: { ...DEFAULT_ROUTE.sessions, ...overrides.sessions },
    session: overrides.session === undefined ? DEFAULT_ROUTE.session : overrides.session,
  };
}

describe("parseDashboardRoute 旧视图映射", () => {
  it.each([
    ["view=analysis", "models", "provider"],
    ["view=analysis&dimension=model", "models", "provider"],
    ["view=analysis&dimension=models", "models", "provider"],
    ["view=analysis&dimension=provider", "tokens", "provider"],
    ["view=analysis&dimension=providers", "tokens", "provider"],
    ["view=analysis&dimension=harness", "tokens", "harness"],
    ["view=analysis&dimension=harnesses", "tokens", "harness"],
    ["view=analysis&dimension=project", "tokens", "project"],
    ["view=analysis&dimension=projects", "tokens", "project"],
    ["view=analysis&dimension=bad", "models", "provider"],
    ["view=calendar", "tokens", "calendar"],
    ["view=stats", "tokens", "calendar"],
    ["view=models", "models", "provider"],
    ["view=projects", "tokens", "project"],
    ["view=harnesses", "tokens", "harness"],
  ])("%s", (search, view, tab) => {
    const parsed = parseDashboardRoute(search);
    expect(parsed.view).toBe(view);
    expect(parsed.tokensTab).toBe(tab);
  });
});

describe("parseDashboardRoute 非法输入回落", () => {
  it("未知视图、非法枚举、越界分页与超长文本都回落默认", () => {
    const parsed = parseDashboardRoute(
      `view=nope&range=90d&harness=nope&project=${"x".repeat(301)}&provider=&model=m&billing=free&sort=id&order=sideways&page=-1&pageSize=30&status=other`,
    );
    expect(parsed).toEqual(route({
      view: "overview",
      filters: { ...DEFAULT_ROUTE.filters, model: "m" },
    }));
  });

  it("custom 缺合法整数边界时 range 回落 today 且丢弃 start/end", () => {
    for (const search of [
      "range=custom",
      "range=custom&start=200&end=100",
      "range=custom&start=-1&end=100",
      "range=custom&start=1.5&end=100",
      "range=custom&end=200",
    ]) {
      const parsed = parseDashboardRoute(search);
      expect(parsed.filters.range).toBe("today");
      expect(parsed.filters.start).toBeUndefined();
      expect(parsed.filters.end).toBeUndefined();
    }
    expect(parseDashboardRoute("range=custom&start=100&end=200").filters).toMatchObject({
      range: "custom",
      start: 100,
      end: 200,
    });
  });

  it("performance dimension 与 tokens tab 独立校验", () => {
    expect(parseDashboardRoute("view=performance&dimension=harness")).toMatchObject({
      view: "performance",
      performanceDimension: "harness",
    });
    expect(parseDashboardRoute("view=performance&dimension=project").performanceDimension).toBe("model");
    expect(parseDashboardRoute("view=tokens&tab=calendar").tokensTab).toBe("calendar");
    expect(parseDashboardRoute("view=tokens&tab=bad").tokensTab).toBe("provider");
  });

  it("性能趋势刻度独立校验，缺省自动", () => {
    expect(parseDashboardRoute("view=overview").performanceGranularity).toBe("auto");
    expect(parseDashboardRoute("view=overview&granularity=minute").performanceGranularity).toBe("minute");
    expect(parseDashboardRoute("view=performance&granularity=hour").performanceGranularity).toBe("hour");
    expect(parseDashboardRoute("view=overview&granularity=day").performanceGranularity).toBe("day");
    expect(parseDashboardRoute("view=overview&granularity=second").performanceGranularity).toBe("auto");
  });
});

describe("serializeDashboardRoute", () => {
  it("只写非默认状态", () => {
    expect(serializeDashboardRoute(route())).toBe("/?view=overview");
    expect(serializeDashboardRoute(route({ view: "performance" }))).toBe("/?view=performance");
    expect(serializeDashboardRoute(route({ view: "tokens" }))).toBe("/?view=tokens");
    expect(serializeDashboardRoute(route({
      view: "logs",
      logs: { sort: "timestamp", order: "desc", page: 0, pageSize: 20 },
    }))).toBe("/?view=logs");
  });

  it("多个路由 parse(serialize(route)) 深等于原路由", () => {
    const routes: DashboardRoute[] = [
      route(),
      route({
        view: "performance",
        performanceDimension: "harness",
        performanceGranularity: "minute",
        filters: { ...DEFAULT_ROUTE.filters, range: "7d", harness: "claude", provider: "Anthropic", billing: "unbilled" },
      }),
      route({ view: "tokens", tokensTab: "calendar" }),
      route({
        view: "logs",
        logs: { sort: "costUsd", order: "asc", page: 3, pageSize: 50, status: "error" },
      }),
      route({
        view: "sessions",
        sessions: { sort: "cacheRate", order: "asc", page: 2, pageSize: 50 },
      }),
      route({
        view: "sessions",
        session: { harness: "claude", id: "session-abc-123" },
        sessions: { sort: "tokens", order: "desc", page: 1, pageSize: 10 },
      }),
      route({
        view: "models",
        filters: { ...DEFAULT_ROUTE.filters, range: "custom", start: 1000, end: 2000, project: "项目 中文", model: "gpt-5" },
      }),
    ];
    for (const item of routes) {
      expect(parseDashboardRoute(serializeDashboardRoute(item))).toEqual(item);
    }
  });
});

describe("parseDashboardRoute 会话路由", () => {
  it("sessions 视图解析独立排序/分页，详情经 sessionHarness+session 定位", () => {
    const parsed = parseDashboardRoute(
      "view=sessions&sort=cacheRate&order=asc&page=2&pageSize=50",
    );
    expect(parsed.sessions).toEqual({ sort: "cacheRate", order: "asc", page: 2, pageSize: 50 });
    expect(parsed.session).toBeNull();
    // sessions 视图的排序参数不进入日志状态。
    expect(parsed.logs).toEqual(route().logs);

    const detail = parseDashboardRoute(
      "view=sessions&sessionHarness=claude&session=session-abc-123",
    );
    expect(detail.session).toEqual({ harness: "claude", id: "session-abc-123" });
  });

  it("非法会话参数回落默认", () => {
    expect(parseDashboardRoute("view=sessions&sort=totalTokens&order=sideways&page=-1&pageSize=30").sessions)
      .toEqual({ sort: "lastActive", order: "desc", page: 0, pageSize: 20 });
    for (const search of [
      "view=sessions&sessionHarness=nope&session=s1",
      "view=sessions&sessionHarness=claude",
      `view=sessions&sessionHarness=claude&session=${"x".repeat(301)}`,
      "view=sessions&sessionHarness=claude&session=",
    ]) {
      expect(parseDashboardRoute(search).session).toBeNull();
    }
    // 非 sessions 视图不接收详情参数，日志照常解析。
    const logs = parseDashboardRoute("view=logs&sort=totalTokens&order=asc&sessionHarness=claude&session=s1");
    expect(logs.session).toBeNull();
    expect(logs.logs.sort).toBe("totalTokens");
    expect(logs.sessions).toEqual(route().sessions);
  });
});

describe("normalizeDashboardRoute", () => {
  it("会话详情只属于会话页，切到其他页面时清掉 session", () => {
    const detail = parseDashboardRoute("view=sessions&sessionHarness=claude&session=s1");
    expect(detail.session).toEqual({ harness: "claude", id: "s1" });
    expect(normalizeDashboardRoute(detail).session).toEqual({ harness: "claude", id: "s1" });
    const onOverview = normalizeDashboardRoute({ ...detail, view: "overview" });
    expect(onOverview.session).toBeNull();
  });
});
