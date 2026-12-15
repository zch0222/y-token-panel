import { describe, expect, it } from "vitest";
import {
  DEFAULT_ROUTE,
  parseDashboardRoute,
  serializeDashboardRoute,
  type DashboardRoute,
} from "@/lib/dashboard-url";

function route(overrides: Partial<DashboardRoute> = {}): DashboardRoute {
  return {
    view: overrides.view ?? DEFAULT_ROUTE.view,
    filters: { ...DEFAULT_ROUTE.filters, ...overrides.filters },
    performanceDimension: overrides.performanceDimension ?? DEFAULT_ROUTE.performanceDimension,
    tokensTab: overrides.tokensTab ?? DEFAULT_ROUTE.tokensTab,
    logs: { ...DEFAULT_ROUTE.logs, ...overrides.logs },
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
        filters: { ...DEFAULT_ROUTE.filters, range: "7d", harness: "claude", provider: "Anthropic", billing: "unbilled" },
      }),
      route({ view: "tokens", tokensTab: "calendar" }),
      route({
        view: "logs",
        logs: { sort: "costUsd", order: "asc", page: 3, pageSize: 50, status: "error" },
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
