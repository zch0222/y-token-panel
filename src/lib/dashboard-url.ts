import {
  BILLING_OPTIONS,
  DEFAULT_USAGE_FILTERS,
  HARNESS_OPTIONS,
  RANGE_OPTIONS,
  type BillingFilter,
  type HarnessFilter,
  type HarnessId,
  type RangeKey,
  type RecordSortKey,
  type SessionSortKey,
  type SortOrder,
  type TrendGranularity,
  type UsageQueryFilters,
} from "@/lib/usage";

export type DashboardView =
  | "overview"
  | "performance"
  | "tokens"
  | "models"
  | "sessions"
  | "logs"
  | "pricing"
  | "balance"
  | "presets"
  | "kcode"
  | "dsh";
export type PerformanceDimension = "model" | "provider" | "harness";
export type TokensTab = "provider" | "harness" | "project" | "calendar";
/** 性能趋势刻度：auto 沿用范围自适应，其余为显式聚合粒度。 */
export type PerformanceGranularity = "auto" | TrendGranularity;

export interface DashboardRoute {
  view: DashboardView;
  filters: UsageQueryFilters;
  performanceDimension: PerformanceDimension;
  performanceGranularity: PerformanceGranularity;
  tokensTab: TokensTab;
  logs: {
    sort: RecordSortKey;
    order: SortOrder;
    page: number;
    pageSize: number;
    status?: "success" | "error";
  };
  sessions: {
    sort: SessionSortKey;
    order: SortOrder;
    page: number;
    pageSize: number;
  };
  /** 打开的会话详情；null 时显示会话列表。 */
  session: { harness: HarnessId; id: string } | null;
}

export const DEFAULT_ROUTE: DashboardRoute = {
  view: "overview",
  filters: DEFAULT_USAGE_FILTERS,
  performanceDimension: "model",
  performanceGranularity: "auto",
  tokensTab: "provider",
  logs: { sort: "timestamp", order: "desc", page: 0, pageSize: 20 },
  sessions: { sort: "lastActive", order: "desc", page: 0, pageSize: 20 },
  session: null,
};

const RECORD_SORT_KEYS = new Set<RecordSortKey>([
  "timestamp",
  "harness",
  "project",
  "model",
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "totalTokens",
  "costUsd",
  "speed",
  "firstToken",
  "credits",
  "status",
]);
const PERFORMANCE_DIMENSIONS = new Set<PerformanceDimension>(["model", "provider", "harness"]);
const PERFORMANCE_GRANULARITIES = new Set<PerformanceGranularity>(["auto", "minute", "hour", "day"]);
const TOKENS_TABS = new Set<TokensTab>(["provider", "harness", "project", "calendar"]);
const SESSION_SORT_KEYS = new Set<SessionSortKey>([
  "lastActive",
  "startedAt",
  "duration",
  "requests",
  "tokens",
  "cacheRate",
  "costUsd",
  "speed",
]);
const VIEWS = new Set<DashboardView>([
  "overview",
  "performance",
  "tokens",
  "models",
  "sessions",
  "logs",
  "pricing",
  "balance",
  "presets",
  "kcode",
  "dsh",
]);
const PAGE_SIZES = new Set([10, 20, 50, 100]);

function parseFilters(params: URLSearchParams): UsageQueryFilters {
  const filters: UsageQueryFilters = { ...DEFAULT_USAGE_FILTERS };
  const range = params.get("range") as RangeKey | null;
  if (range !== null && RANGE_OPTIONS.some((option) => option.value === range)) filters.range = range;
  const harness = params.get("harness") as HarnessFilter | null;
  if (harness === "all" || HARNESS_OPTIONS.some((option) => option.id === harness)) {
    filters.harness = harness as HarnessFilter;
  }
  for (const key of ["project", "provider", "model"] as const) {
    const value = params.get(key);
    if (value !== null && value.length > 0 && value.length <= 300) filters[key] = value;
  }
  const billing = params.get("billing") as BillingFilter | null;
  if (billing !== null && BILLING_OPTIONS.some((option) => option.value === billing)) {
    filters.billing = billing;
  }
  if (filters.range === "custom") {
    const startText = params.get("start");
    const endText = params.get("end");
    const start = Number(startText);
    const end = Number(endText);
    if (startText !== null && endText !== null && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start < end) {
      filters.start = start;
      filters.end = end;
    } else {
      filters.range = "today";
    }
  }
  return filters;
}

function legacyAnalysisTarget(dimension: string | null): DashboardRoute {
  const route = copyRoute(DEFAULT_ROUTE);
  if (dimension === "provider" || dimension === "providers") {
    route.view = "tokens";
    route.tokensTab = "provider";
  } else if (dimension === "harness" || dimension === "harnesses") {
    route.view = "tokens";
    route.tokensTab = "harness";
  } else if (dimension === "project" || dimension === "projects") {
    route.view = "tokens";
    route.tokensTab = "project";
  } else {
    route.view = "models";
  }
  return route;
}

function copyRoute(route: DashboardRoute): DashboardRoute {
  return {
    view: route.view,
    filters: { ...route.filters },
    performanceDimension: route.performanceDimension,
    performanceGranularity: route.performanceGranularity,
    tokensTab: route.tokensTab,
    logs: { ...route.logs },
    sessions: { ...route.sessions },
    session: route.session === null ? null : { ...route.session },
  };
}

function parseView(params: URLSearchParams): Pick<DashboardRoute, "view" | "performanceDimension" | "tokensTab"> {
  const requested = params.get("view") ?? "overview";
  if (requested === "analysis") return legacyAnalysisTarget(params.get("dimension"));
  if (requested === "calendar" || requested === "stats") {
    return { view: "tokens", performanceDimension: "model", tokensTab: "calendar" };
  }
  if (requested === "projects") {
    return { view: "tokens", performanceDimension: "model", tokensTab: "project" };
  }
  if (requested === "harnesses") {
    return { view: "tokens", performanceDimension: "model", tokensTab: "harness" };
  }
  const view = VIEWS.has(requested as DashboardView) ? requested as DashboardView : "overview";
  const dimension = params.get("dimension") as PerformanceDimension | null;
  const tab = params.get("tab") as TokensTab | null;
  return {
    view,
    performanceDimension: dimension !== null && PERFORMANCE_DIMENSIONS.has(dimension) ? dimension : "model",
    tokensTab: tab !== null && TOKENS_TABS.has(tab) ? tab : "provider",
  };
}

export function parseDashboardRoute(search: string): DashboardRoute {
  const query = search.includes("?") ? search.slice(search.indexOf("?") + 1) : search;
  const params = new URLSearchParams(query);
  const viewState = parseView(params);
  const sort = params.get("sort");
  const order = params.get("order") as SortOrder | null;
  const page = Number(params.get("page") ?? "0");
  const pageSize = Number(params.get("pageSize") ?? "20");
  const status = params.get("status");
  const granularity = params.get("granularity") as PerformanceGranularity | null;
  const isSessions = viewState.view === "sessions";
  const route: DashboardRoute = {
    ...copyRoute(DEFAULT_ROUTE),
    ...viewState,
    performanceGranularity:
      granularity !== null && PERFORMANCE_GRANULARITIES.has(granularity) ? granularity : "auto",
    filters: parseFilters(params),
    logs: {
      sort: !isSessions && sort !== null && RECORD_SORT_KEYS.has(sort as RecordSortKey) ? sort as RecordSortKey : "timestamp",
      order: !isSessions && (order === "asc" || order === "desc") ? order : "desc",
      page: !isSessions && Number.isSafeInteger(page) && page >= 0 ? page : 0,
      pageSize: !isSessions && PAGE_SIZES.has(pageSize) ? pageSize : 20,
      ...(!isSessions && (status === "success" || status === "error") ? { status } : {}),
    },
    sessions: {
      sort: isSessions && sort !== null && SESSION_SORT_KEYS.has(sort as SessionSortKey) ? sort as SessionSortKey : "lastActive",
      order: isSessions && (order === "asc" || order === "desc") ? order : "desc",
      page: isSessions && Number.isSafeInteger(page) && page >= 0 ? page : 0,
      pageSize: isSessions && PAGE_SIZES.has(pageSize) ? pageSize : 20,
    },
    session: null as DashboardRoute["session"],
  };
  if (isSessions) {
    const sessionHarness = params.get("sessionHarness");
    const sessionId = params.get("session");
    if (
      sessionHarness !== null &&
      HARNESS_OPTIONS.some((option) => option.id === sessionHarness) &&
      sessionId !== null &&
      sessionId.length >= 1 &&
      sessionId.length <= 300
    ) {
      route.session = { harness: sessionHarness as HarnessId, id: sessionId };
    }
  }
  return route;
}

/** 会话详情只属于会话页，切到其他页面时一并清掉。 */
export function normalizeDashboardRoute(route: DashboardRoute): DashboardRoute {
  return route.session !== null && route.view !== "sessions" ? { ...route, session: null } : route;
}

export function serializeDashboardRoute(route: DashboardRoute): string {
  const params = new URLSearchParams({ view: route.view });
  const defaults = DEFAULT_ROUTE.filters;
  const filters = route.filters;
  if (filters.range !== defaults.range) params.set("range", filters.range);
  if (filters.range === "custom" && filters.start !== undefined && filters.end !== undefined) {
    params.set("start", String(filters.start));
    params.set("end", String(filters.end));
  }
  if (filters.harness !== defaults.harness) params.set("harness", filters.harness);
  if (filters.project !== defaults.project) params.set("project", filters.project);
  if (filters.provider !== defaults.provider) params.set("provider", filters.provider);
  if (filters.model !== defaults.model) params.set("model", filters.model);
  if (filters.billing !== defaults.billing) params.set("billing", filters.billing);
  if (route.view === "performance" && route.performanceDimension !== "model") {
    params.set("dimension", route.performanceDimension);
  }
  if (route.performanceGranularity !== "auto") {
    params.set("granularity", route.performanceGranularity);
  }
  if (route.view === "tokens" && route.tokensTab !== "provider") params.set("tab", route.tokensTab);
  if (route.view === "logs") {
    if (route.logs.sort !== "timestamp") params.set("sort", route.logs.sort);
    if (route.logs.order !== "desc") params.set("order", route.logs.order);
    if (route.logs.page > 0) params.set("page", String(route.logs.page));
    if (route.logs.pageSize !== 20) params.set("pageSize", String(route.logs.pageSize));
    if (route.logs.status !== undefined) params.set("status", route.logs.status);
  }
  if (route.view === "sessions") {
    if (route.sessions.sort !== "lastActive") params.set("sort", route.sessions.sort);
    if (route.sessions.order !== "desc") params.set("order", route.sessions.order);
    if (route.sessions.page > 0) params.set("page", String(route.sessions.page));
    if (route.sessions.pageSize !== 20) params.set("pageSize", String(route.sessions.pageSize));
    if (route.session !== null) {
      params.set("sessionHarness", route.session.harness);
      params.set("session", route.session.id);
    }
  }
  return `/?${params.toString()}`;
}
