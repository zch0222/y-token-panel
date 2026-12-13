"use client";

import { useEffect, useMemo, useState } from "react";
import { CircleAlert, Database, Moon, RefreshCw, Settings2, Sun } from "lucide-react";
import { AnalysisView } from "@/components/dashboard/analysis-view";
import { BalanceView } from "@/components/dashboard/balance-view";
import { CloudAccountButton } from "@/components/dashboard/cloud-account";
import { GlobalFilterBar } from "@/components/dashboard/global-filter-bar";
import { HarnessSwitcher } from "@/components/dashboard/harness-switcher";
import { KcodeConfigView } from "@/components/dashboard/kcode-config-view";
import { ModelPresetsView } from "@/components/dashboard/model-presets-view";
import { OverviewPage } from "@/components/dashboard/overview-page";
import { PricingView } from "@/components/dashboard/pricing-view";
import { RequestLogView } from "@/components/dashboard/request-log-view";
import { MobileNavigation, MobileTabBar, Sidebar, TabletNavigation, type DashboardView } from "@/components/dashboard/sidebar";
import { StatsView } from "@/components/dashboard/stats-view";
import type { ChartType } from "@/components/dashboard/usage-chart";
import type { LogPageProps } from "@/components/dashboard/usage-tables";
import { InstallAppButton } from "@/components/pwa/install-app-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { UsageDashboardController } from "@/lib/usage-dashboard-controller";
import { cn } from "@/lib/utils";
import {
  BILLING_OPTIONS,
  DEFAULT_USAGE_FILTERS,
  formatTime,
  HARNESS_OPTIONS,
  RANGE_OPTIONS,
  type BillingFilter,
  type GroupDimension,
  type HarnessFilter,
  type HarnessId,
  type LogFilters,
  type MetricKey,
  type RangeKey,
  type RecordSortKey,
  type SortOrder,
  type UsageQueryFilters,
  type UsageRecordFilters,
  type UsageRecordsPage,
  type UsageStatsView,
  type UsageSyncResult,
  type UsageView,
} from "@/lib/usage";

const viewTitles: Record<DashboardView, { title: string; subtitle: string }> = {
  overview: { title: "用量概览", subtitle: "这段时间用了多少、如何变化、主要由什么构成" },
  logs: { title: "请求日志", subtitle: "定位某一次请求，支持全量排序、分页、详情和导出" },
  analysis: { title: "用量分析", subtitle: "模型、项目、供应商和 Harness 共用一套排行与下钻" },
  calendar: { title: "用量日历", subtitle: "独立浏览全部历史；Harness／项目／供应商／模型／计费筛选仍然生效" },
  pricing: { title: "模型价格", subtitle: "管理本地模型价格目录" },
  balance: { title: "余额查询", subtitle: "查询供应商账户与套餐余额" },
  presets: { title: "模型预设", subtitle: "管理可复用的模型配置" },
  kcode: { title: "Kimi Code 配置", subtitle: "管理 Kimi Code 供应商与模型" },
};

const recordSortKeys = new Set<RecordSortKey>(["timestamp", "harness", "project", "model", "inputTokens", "outputTokens", "cacheReadTokens", "totalTokens", "costUsd", "speed", "firstToken", "credits", "status"]);
const dimensions = new Set<GroupDimension>(["model", "project", "provider", "harness"]);
const viewIds = new Set<DashboardView>(["overview", "logs", "analysis", "calendar", "pricing", "balance", "presets", "kcode"]);

function usageQuerySearch(filters: UsageRecordFilters, extra: Record<string, string> = {}): string {
  return new URLSearchParams({
    range: filters.range,
    ...(filters.range === "custom" && filters.start !== undefined && filters.end !== undefined ? { start: String(filters.start), end: String(filters.end) } : {}),
    harness: filters.harness,
    project: filters.project,
    provider: filters.provider,
    model: filters.model,
    billing: filters.billing,
    ...(filters.status && { status: filters.status }),
    ...(filters.search && { search: filters.search }),
    ...extra,
  }).toString();
}

async function fetchUsageView(filters: UsageQueryFilters): Promise<UsageView> {
  const response = await fetch(`/api/usage/query?${usageQuerySearch(filters)}`, { cache: "no-store" });
  if (!response.ok) throw new Error("读取用量统计失败");
  return (await response.json()) as UsageView;
}

async function fetchUsageRecordsPage(
  filters: UsageRecordFilters,
  page: number,
  pageSize: number,
  sort: RecordSortKey,
  order: SortOrder,
): Promise<UsageRecordsPage> {
  const response = await fetch(`/api/usage/records?${usageQuerySearch(filters, { page: String(page), pageSize: String(pageSize), sort, order })}`, { cache: "no-store" });
  if (!response.ok) throw new Error("读取请求日志失败");
  return (await response.json()) as UsageRecordsPage;
}

async function fetchUsageStats(filters: UsageQueryFilters): Promise<UsageStatsView> {
  const response = await fetch(`/api/usage/stats?${usageQuerySearch({ ...filters, range: "all", start: undefined, end: undefined })}`, { cache: "no-store" });
  if (!response.ok) throw new Error("读取用量日历失败");
  return (await response.json()) as UsageStatsView;
}

async function syncUsageResult(harness?: HarnessId): Promise<UsageSyncResult> {
  const response = await fetch("/api/usage/sync", {
    method: "POST",
    cache: "no-store",
    ...(harness === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify({ harness }) }),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string; error?: string } | null;
    throw new Error(payload?.detail ?? payload?.error ?? "同步用量数据失败");
  }
  return (await response.json()) as UsageSyncResult;
}

function dashboardUrl({
  view,
  filters,
  dimension,
  sort,
  order,
  page,
  pageSize,
  logFilters,
}: {
  view: DashboardView;
  filters: UsageQueryFilters;
  dimension: GroupDimension;
  sort: RecordSortKey;
  order: SortOrder;
  page: number;
  pageSize: number;
  logFilters: LogFilters;
}): string {
  const params = new URLSearchParams({
    view,
    range: filters.range,
    harness: filters.harness,
    project: filters.project,
    provider: filters.provider,
    model: filters.model,
    billing: filters.billing,
  });
  if (filters.range === "custom" && filters.start !== undefined && filters.end !== undefined) {
    params.set("start", String(filters.start));
    params.set("end", String(filters.end));
  }
  if (view === "analysis") params.set("dimension", dimension);
  if (view === "logs") {
    params.set("sort", sort);
    params.set("order", order);
    if (page > 0) params.set("page", String(page));
    if (pageSize !== 20) params.set("pageSize", String(pageSize));
    if (logFilters.status) params.set("status", logFilters.status);
  }
  return `/?${params.toString()}`;
}

const HARNESS_SOURCE_HINTS: Record<string, { source: string; envHint: string }> = {
  codebuddy: { source: "~/.codebuddy/projects", envHint: "CODEBUDDY_DATA_DIR 或 CODEBUDDY_CONFIG_DIR" },
  workbuddy: { source: "~/.workbuddy/projects", envHint: "WORKBUDDY_DATA_DIR 或 WORKBUDDY_CONFIG_DIR" },
  qoder: { source: "~/.qoder-cn/projects", envHint: "QODER_DATA_DIR 或 QODERCN_CONFIG_DIR" },
  zcode: { source: "~/.zcode/cli/db/db.sqlite", envHint: "ZCODE_DATA_DIR 或 ZCODE_SESSION_DB_PATH" },
  kcode: { source: "~/.kimi-code/sessions", envHint: "KIMI_CODE_HOME" },
  claude: { source: "~/.claude/projects", envHint: "CLAUDE_CONFIG_DIR" },
  codex: { source: "~/.codex/sessions", envHint: "CODEX_HOME" },
  antigravity: { source: "~/.gemini/antigravity/brain", envHint: "ANTIGRAVITY_DATA_DIR" },
  dsh: { source: "~/.dsh/sessions", envHint: "DSH_HOME" },
  pidesktop: { source: "~/.pi-desktop/sessions", envHint: "PI_DESKTOP_DATA_DIR" },
  devin: { source: "Windows: %APPDATA%/devin/cli/sessions.db；macOS/Linux: ~/.local/share/devin/cli/sessions.db", envHint: "DEVIN_DATA_DIR 或 DEVIN_SESSIONS_DIR" },
};

export function UsageDashboard() {
  const [controller] = useState(() => new UsageDashboardController({ fetchView: fetchUsageView, fetchRecords: fetchUsageRecordsPage, fetchStats: fetchUsageStats, syncUsage: syncUsageResult }));
  const [dashboardState, setDashboardState] = useState(controller.getState);
  const { view: viewSection, records: recordsSection, stats: statsSection, syncing, refreshing, lastSyncedAt, syncError } = dashboardState;
  const view = viewSection.data;
  const [filters, setFilters] = useState<UsageQueryFilters>(DEFAULT_USAGE_FILTERS);
  const [logFilters, setLogFilters] = useState<LogFilters>({});
  const [metric, setMetric] = useState<MetricKey>("tokens");
  const [chartType, setChartType] = useState<ChartType>("bar");
  const [dimension, setDimension] = useState<GroupDimension>("model");
  const [viewName, setViewName] = useState<DashboardView>("overview");
  const [recordSort, setRecordSort] = useState<{ sort: RecordSortKey; order: SortOrder }>({ sort: "timestamp", order: "desc" });
  const [collapsed, setCollapsed] = useState(false);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(60_000);
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [urlReady, setUrlReady] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = controller.subscribe(setDashboardState);
    controller.start();
    return () => { controller.stop(); unsubscribe(); };
  }, [controller]);

  useEffect(() => {
    const applyUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const legacyViews: Record<string, DashboardView> = { stats: "calendar", models: "analysis", projects: "analysis", harnesses: "analysis" };
      const requestedView = params.get("view") ?? "overview";
      const nextView = legacyViews[requestedView] ?? requestedView as DashboardView;
      if (viewIds.has(nextView)) setViewName(nextView);
      const requestedDimension = params.get("dimension") as GroupDimension;
      const legacyDimensions: Record<string, GroupDimension> = { models: "model", projects: "project", providers: "provider", harnesses: "harness" };
      const nextDimension = legacyDimensions[requestedDimension] ?? requestedDimension;
      if (dimensions.has(nextDimension)) setDimension(nextDimension);
      const range = params.get("range") as RangeKey;
      const nextFilters: UsageQueryFilters = { ...DEFAULT_USAGE_FILTERS };
      if (RANGE_OPTIONS.some((option) => option.value === range)) nextFilters.range = range;
      const harness = params.get("harness") as HarnessFilter;
      if (harness === "all" || HARNESS_OPTIONS.some((option) => option.id === harness)) nextFilters.harness = harness;
      for (const key of ["project", "provider", "model"] as const) {
        const value = params.get(key);
        if (value && value.length <= 300) nextFilters[key] = value;
      }
      const billing = params.get("billing") as BillingFilter;
      if (BILLING_OPTIONS.some((option) => option.value === billing)) nextFilters.billing = billing;
      if (nextFilters.range === "custom") {
        const start = Number(params.get("start"));
        const end = Number(params.get("end"));
        if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start < end) {
          nextFilters.start = start;
          nextFilters.end = end;
        } else nextFilters.range = "today";
      }
      setFilters(nextFilters);
      const status = params.get("status");
      setLogFilters(status === "success" || status === "error" ? { status } : {});
      const sort = params.get("sort") as RecordSortKey;
      const order = params.get("order") as SortOrder;
      const nextSort = recordSortKeys.has(sort) ? sort : "timestamp";
      const nextOrder = order === "asc" || order === "desc" ? order : "desc";
      setRecordSort({ sort: nextSort, order: nextOrder });
      controller.setSort(nextSort, nextOrder);
      const pageSize = Number(params.get("pageSize") ?? "20");
      if ([10, 20, 50, 100].includes(pageSize)) controller.setPageSize(pageSize);
      const page = Number(params.get("page") ?? "0");
      if (Number.isSafeInteger(page) && page >= 0) controller.setPage(page);
    };
    applyUrl();
    window.addEventListener("popstate", applyUrl);
    const preferencesTimer = window.setTimeout(() => {
      try {
        const savedTheme = localStorage.getItem("y-token-theme");
        if (savedTheme === "dark" || savedTheme === "light") setTheme(savedTheme);
        setCollapsed(localStorage.getItem("y-token-sidebar-collapsed") === "true");
      } catch { /* 使用默认显示偏好。 */ }
      setUrlReady(true);
    }, 0);
    return () => {
      window.removeEventListener("popstate", applyUrl);
      window.clearTimeout(preferencesTimer);
    };
  }, [controller]);

  useEffect(() => { controller.setAutoRefresh(autoRefresh); }, [autoRefresh, controller]);
  useEffect(() => {
    void fetch("/api/pricing/models-dev", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ force: false }) }).catch(() => undefined);
  }, []);

  const search = logFilters.search?.trim() || undefined;
  const searchPending = search !== controller.getLogFilters().search;
  useEffect(() => {
    const apply = () => controller.setFilters(filters, { status: logFilters.status, search });
    if (!search || !searchPending) return apply();
    const timer = window.setTimeout(apply, 250);
    return () => window.clearTimeout(timer);
  }, [controller, filters, logFilters.status, search, searchPending]);
  useEffect(() => { controller.setStatsEnabled(viewName === "calendar"); }, [controller, viewName]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
    try { localStorage.setItem("y-token-theme", theme); } catch { /* 忽略不可用的本地存储。 */ }
  }, [theme]);
  useEffect(() => {
    try { localStorage.setItem("y-token-sidebar-collapsed", String(collapsed)); } catch { /* 忽略不可用的本地存储。 */ }
  }, [collapsed]);

  useEffect(() => {
    if (!urlReady) return;
    const url = dashboardUrl({
      view: viewName,
      filters,
      dimension,
      sort: recordSort.sort,
      order: recordSort.order,
      page: recordsSection.data?.page ?? controller.getPage(),
      pageSize: controller.getPageSize(),
      logFilters,
    });
    window.history.replaceState(null, "", url);
  }, [urlReady, viewName, filters, dimension, recordSort, recordsSection.data, controller, logFilters]);

  const activeSources = useMemo(() => view?.sources.filter((source) => filters.harness === "all" || source.harness === filters.harness) ?? [], [view, filters.harness]);
  const updating = viewSection.updating || recordsSection.updating || statsSection.updating;
  const availableSources = activeSources.filter((source) => source.sourceAvailable).length;
  const dataReady = view !== null && view.snapshotAvailable;

  const navigate = (next: DashboardView, nextFilters = filters, nextDimension = dimension, resetPage = false) => {
    const page = resetPage ? 0 : recordsSection.data?.page ?? controller.getPage();
    window.history.pushState(null, "", dashboardUrl({ view: next, filters: nextFilters, dimension: nextDimension, sort: recordSort.sort, order: recordSort.order, page, pageSize: controller.getPageSize(), logFilters }));
    if (resetPage) controller.setPage(0);
    setFilters(nextFilters);
    setDimension(nextDimension);
    setViewName(next);
    window.scrollTo(0, 0);
  };
  const changeRecordSort = (sort: RecordSortKey, order: SortOrder) => {
    setRecordSort({ sort, order });
    controller.setSort(sort, order);
  };
  const resetFilters = () => setFilters(DEFAULT_USAGE_FILTERS);
  const refreshUsage = () => void controller.refresh();

  const exportCsv = async (includeLogFilters: boolean) => {
    if (exporting) return;
    setExporting(true);
    try {
      const localFilters = includeLogFilters ? logFilters : {};
      const response = await fetch(`/api/usage/export?${usageQuerySearch({ ...filters, ...localFilters }, { sort: recordSort.sort, order: recordSort.order })}`);
      if (!response.ok) throw new Error("导出失败");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = response.headers.get("Content-Disposition")?.match(/filename="?([^";]+)"?/)?.[1] ?? `ai-harness-usage-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setToast("CSV 导出完成");
    } catch {
      setToast("CSV 导出失败，请重试");
    } finally {
      setExporting(false);
      window.setTimeout(() => setToast(null), 2500);
    }
  };

  const logPageProps: LogPageProps = {
    records: recordsSection.data,
    recordsLoading: searchPending || recordsSection.loading || recordsSection.updating,
    page: recordsSection.data?.page ?? controller.getPage(),
    pageSize: controller.getPageSize(),
    onPageChange: (page) => controller.setPage(page),
    onPageSizeChange: (pageSize) => controller.setPageSize(pageSize),
    onExport: () => void exportCsv(true),
    sort: recordSort.sort,
    order: recordSort.order,
    onSort: changeRecordSort,
  };

  const loadingPanel = <div className="panel p-5"><Skeleton className="h-8 w-72" /><Skeleton className="mt-6 h-10 w-full" />{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="mt-3 h-12 w-full" />)}</div>;
  const emptySnapshot = <div className="panel flex min-h-64 flex-col items-center justify-center px-6 text-center"><Database className="mb-3 size-7 text-muted-foreground/50" /><div className="text-sm font-medium">尚无可显示的用量快照</div><p className="mt-2 max-w-md text-xs leading-5 text-muted-foreground">首次导入尚未完成或导入失败；空数据库不会按 0 条真实记录展示。</p><Button type="button" variant="outline" size="sm" className="mt-4" onClick={refreshUsage}>重新同步</Button></div>;


  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar view={viewName} onViewChange={navigate} collapsed={collapsed} onCollapsedChange={setCollapsed} availableSources={availableSources} sourceCount={activeSources.length} connected={availableSources > 0 && !syncError} lastSyncedAt={lastSyncedAt} />
      <main className="min-w-0 flex-1 pb-20 md:pb-0">
        <header className="flex min-h-14 items-center justify-between gap-3 border-b border-border/70 px-4 py-2.5 sm:h-16 sm:px-6">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold leading-8 tracking-tight sm:text-2xl">{viewTitles[viewName].title}</h1>
            <p className="hidden truncate text-[11px] text-muted-foreground md:block">{viewTitles[viewName].subtitle}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button type="button" size="sm" aria-label="同步数据" disabled={syncing} onClick={refreshUsage} className="h-9 px-3 text-xs">
              <RefreshCw className={cn((refreshing || syncing) && "animate-spin")} /><span className="hidden sm:inline">{syncing ? "正在同步" : refreshing ? "后台刷新中" : "立即同步"}</span>
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")} className="text-muted-foreground">{theme === "dark" ? <Sun /> : <Moon />}</Button>
            <div className="hidden sm:contents"><CloudAccountButton /><InstallAppButton /></div>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="用量设置" onClick={() => setSettingsOpen(true)} className="text-muted-foreground"><Settings2 /></Button>
          </div>
        </header>
        <TabletNavigation view={viewName} onViewChange={navigate} onOpenNavigation={() => setMobileNavigationOpen(true)} />

        <div className="mx-auto w-full max-w-[1600px] px-4 py-5 sm:px-6 sm:py-6">
          {viewName === "balance" ? <BalanceView /> : viewName === "pricing" ? <PricingView /> : viewName === "presets" ? <ModelPresetsView /> : viewName === "kcode" ? <KcodeConfigView onOpenPresets={() => navigate("presets")} /> : (
            <>
              {viewName === "overview" && <HarnessSwitcher value={filters.harness} sources={view?.sources ?? []} facets={view?.facets.harnesses ?? []} loading={!view} onChange={(harness) => setFilters({ ...filters, harness })} />}
              <GlobalFilterBar filters={filters} facets={view?.facets ?? { harnesses: [], projects: [], providers: [], models: [] }} sources={view?.sources ?? []} filteredCount={view?.summary.requests ?? 0} loading={!view} updating={updating} calendar={viewName === "calendar"} showCount={viewName !== "logs"} showHarnessSelect={viewName !== "overview"} onChange={setFilters} onReset={resetFilters} />
              <div className="mb-4 flex items-center justify-between gap-3 text-[11px] text-muted-foreground">
                <span>{lastSyncedAt ? `上次同步 ${formatTime(lastSyncedAt)}` : "正在连接本地数据"}</span>
                {updating && <span className="inline-flex items-center gap-1.5"><RefreshCw className="size-3 animate-spin" />更新中</span>}
              </div>
              {syncError && <div role="alert" className="mb-4 flex items-center gap-3 rounded-lg border border-danger/25 bg-danger-surface px-4 py-3 text-xs text-danger"><CircleAlert className="size-4 shrink-0" /><span className="flex-1">{syncError}，请检查本地数据目录。</span><Button type="button" variant="ghost" size="sm" onClick={refreshUsage}>重试</Button></div>}
              {viewSection.error && <div role="alert" className="mb-4 flex items-center gap-3 rounded-lg border border-danger/25 bg-danger-surface px-4 py-3 text-xs text-danger"><CircleAlert className="size-4 shrink-0" /><span className="flex-1">{viewSection.error}，已保留上一份可用数据。</span><Button type="button" variant="ghost" size="sm" onClick={refreshUsage}>重试</Button></div>}
              {recordsSection.error && <div role="alert" className="mb-4 flex items-center gap-3 rounded-lg border border-danger/25 bg-danger-surface px-4 py-3 text-xs text-danger"><CircleAlert className="size-4 shrink-0" /><span className="flex-1">{recordsSection.error}，请求日志可能不是最新数据。</span><Button type="button" variant="ghost" size="sm" onClick={refreshUsage}>重试</Button></div>}
              {statsSection.error && viewName === "calendar" && <div role="alert" className="mb-4 flex items-center gap-3 rounded-lg border border-danger/25 bg-danger-surface px-4 py-3 text-xs text-danger"><CircleAlert className="size-4 shrink-0" /><span className="flex-1">{statsSection.error}，日历可能不是最新数据。</span><Button type="button" variant="ghost" size="sm" onClick={refreshUsage}>重试</Button></div>}
              {dataReady && activeSources.some((source) => !source.sourceAvailable) && <div className="mb-4 rounded-lg border border-warning/25 bg-warning-surface px-4 py-3 text-xs text-warning">未找到 {activeSources.filter((source) => !source.sourceAvailable).map((source) => source.harness).join("、")} 的数据目录；其他来源不受影响。<button type="button" className="ml-2 underline" onClick={() => setSettingsOpen(true)}>检查数据源</button></div>}
              {dataReady && view.summary.unpricedRequests > 0 && viewName === "overview" && <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-warning/25 bg-warning-surface px-4 py-3 text-xs text-warning"><span>{view.summary.unpricedRequests} 条请求未定价，成本为已定价部分下限。</span><button type="button" className="shrink-0 underline" onClick={() => navigate("pricing")}>打开模型价格</button></div>}

              {viewSection.loading && !view ? loadingPanel : !dataReady ? emptySnapshot : viewName === "overview" ? (
                <OverviewPage
                  view={view}
                  filters={filters}
                  metric={metric}
                  chartType={chartType}
                  updating={viewSection.updating}
                  onMetricChange={setMetric}
                  onChartTypeChange={setChartType}
                  onFiltersChange={setFilters}
                  onSourceAnalysis={(id) => navigate("analysis", { ...filters, harness: id }, "harness", true)}
                  onAllSources={() => navigate("analysis", filters, "harness")}
                  onModelLogs={(model) => navigate("logs", { ...filters, model }, dimension, true)}
                  onModelAnalysis={(model) => navigate("analysis", model === "all" ? filters : { ...filters, model }, "model")}
                />
              ) : viewName === "logs" ? (
                <RequestLogView {...logPageProps} summary={view.summary} trend={view.trend} filters={logFilters} onChange={setLogFilters} exporting={exporting} onSameModel={(model) => setFilters({ ...filters, model })} onSameSession={(sessionId) => setLogFilters({ ...logFilters, search: sessionId })} />
              ) : viewName === "analysis" ? (
                <AnalysisView groups={view.groups} dimension={dimension} onDimensionChange={setDimension} onExport={() => void exportCsv(false)} onLogs={(nextDimension, key) => navigate("logs", { ...filters, [nextDimension]: key }, dimension, true)} />
              ) : statsSection.loading && statsSection.data === null ? loadingPanel : (
                <StatsView stats={statsSection.data} onViewDayLogs={(day) => {
                  const start = new Date(`${day}T00:00:00`).getTime();
                  navigate("logs", { ...filters, range: "custom", start, end: start + 24 * 60 * 60 * 1000 - 1 }, dimension, true);
                }} />
              )}
              <footer className="mt-5 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground"><span className="inline-flex items-center gap-1.5"><Database className="size-3" />数据仅在本机读取，不会上传会话内容</span><span>{view ? `已扫描 ${activeSources.reduce((sum, source) => sum + source.scannedFiles, 0)} 个会话文件${activeSources.some((source) => source.skippedFiles > 0) ? ` · ${activeSources.reduce((sum, source) => sum + source.skippedFiles, 0)} 个读取失败` : ""}` : "正在连接本地数据"}{lastSyncedAt && ` · 上次同步 ${formatTime(lastSyncedAt)}`}</span></footer>
            </>
          )}
        </div>
      </main>

      <MobileTabBar view={viewName} onViewChange={navigate} onOpenNavigation={() => setMobileNavigationOpen(true)} />
      <MobileNavigation view={viewName} onViewChange={navigate} open={mobileNavigationOpen} onOpenChange={setMobileNavigationOpen} />
      {toast && <div role="status" className="fixed bottom-20 left-1/2 z-[70] -translate-x-1/2 rounded-lg bg-foreground px-4 py-2.5 text-xs text-background shadow-xl md:bottom-6">{toast}</div>}

      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-[520px]">
          <DialogHeader><DialogTitle>用量设置</DialogTitle><DialogDescription>配置本地日志扫描方式与查看统计口径。</DialogDescription></DialogHeader>
          <div className="space-y-5 py-1">
            <div className="flex items-center justify-between gap-4"><div><div className="text-sm font-medium">日志扫描间隔</div><div className="mt-1 text-xs text-muted-foreground">后台增量导入会话，数据变化后刷新视图</div></div><Select value={String(autoRefresh)} onValueChange={(value) => setAutoRefresh(Number(value))}><SelectTrigger className="w-[130px]" aria-label="日志扫描间隔"><SelectValue>{autoRefresh === 0 ? "关闭" : autoRefresh === 30000 ? "每 30 秒" : autoRefresh === 60000 ? "每 1 分钟" : "每 5 分钟"}</SelectValue></SelectTrigger><SelectContent><SelectItem value="0">关闭</SelectItem><SelectItem value="30000">每 30 秒</SelectItem><SelectItem value="60000">每 1 分钟</SelectItem><SelectItem value="300000">每 5 分钟</SelectItem></SelectContent></Select></div>
            <div className="space-y-2.5"><div className="text-xs font-medium text-muted-foreground">本地数据源</div>{HARNESS_OPTIONS.map((option) => { const source = view?.sources.find((candidate) => candidate.harness === option.id); return <div key={option.id} className="rounded-lg border border-border/70 bg-muted/20 p-3.5"><div className="flex items-center justify-between gap-3 text-xs"><span className="font-medium">{option.label}</span><span className={source?.sourceAvailable ? "text-success" : "text-muted-foreground"}>{source ? source.sourceAvailable ? `${source.recordCount} 条请求` : "目录不可用" : "等待扫描"}</span></div><code className="mt-2 block break-all text-xs leading-5">{source?.source ?? HARNESS_SOURCE_HINTS[option.id]?.source}</code><p className="mt-2 text-[11px] leading-5 text-muted-foreground">可通过 {HARNESS_SOURCE_HINTS[option.id]?.envHint} 指定数据目录。</p></div>; })}</div>
            <div className="rounded-lg border border-border/70 p-3.5 text-xs leading-5 text-muted-foreground"><div className="mb-1 font-medium text-foreground">统计说明</div>≈ 表示估算值，— 表示未上报或不可用，* 表示已定价部分下限。Credits 采用各 Harness 原始字段，不跨单位合计。请求按上游 ID 去重；输入、缓存、耗时和首字时间的具体口径以请求详情中的说明为准。</div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
