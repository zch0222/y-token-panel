"use client";

import { Activity, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Database, Moon, RefreshCw, Settings2, Sun } from "lucide-react";
import { BalanceView } from "@/components/dashboard/balance-view";
import { CloudAccountButton } from "@/components/dashboard/cloud-account";
import { DataNotices, SourceOnboarding } from "@/components/dashboard/data-notices";
import { DshConfigView } from "@/components/dashboard/dsh-config-view";
import { GlobalFilterBar } from "@/components/dashboard/global-filter-bar";
import { useDashboardRoute } from "@/components/dashboard/hooks/use-dashboard-route";
import { useDisplayPreferences } from "@/components/dashboard/hooks/use-display-preferences";
import { useUsageData } from "@/components/dashboard/hooks/use-usage-data";
import { KcodeConfigView } from "@/components/dashboard/kcode-config-view";
import { ModelPresetsView } from "@/components/dashboard/model-presets-view";
import { ModelsPage } from "@/components/dashboard/pages/models-page";
import { OverviewPage } from "@/components/dashboard/pages/overview-page";
import { PerformancePage } from "@/components/dashboard/pages/performance-page";
import { SessionDetailPage } from "@/components/dashboard/pages/session-detail-page";
import { SessionsPage } from "@/components/dashboard/pages/sessions-page";
import { TokensPage } from "@/components/dashboard/pages/tokens-page";
import { PricingView } from "@/components/dashboard/pricing-view";
import { RequestLogView } from "@/components/dashboard/request-log-view";
import { SettingsDialog } from "@/components/dashboard/settings-dialog";
import type { StatsCalendarState } from "@/components/dashboard/stats-view";
import { MobileNavigation, MobileTabBar, Sidebar, TabletNavigation } from "@/components/dashboard/sidebar";
import { InstallAppButton } from "@/components/pwa/install-app-button";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { DashboardRoute, DashboardView, PerformanceDimension, PerformanceGranularity, TokensTab } from "@/lib/dashboard-url";
import { formatTime, type HarnessId, type LogFilters, type RecordSortKey, type SessionSortKey, type SortOrder, type UsageQueryFilters } from "@/lib/usage";
import { cn } from "@/lib/utils";

const viewTitles: Record<DashboardView, { title: string; subtitle: string }> = {
  overview: { title: "总览", subtitle: "速度、首 Token、Token 与费用一屏看清" },
  performance: { title: "性能", subtitle: "按模型、供应商、Harness 对比输出速度与首 Token 时间" },
  tokens: { title: "Token 用量", subtitle: "按供应商、Harness、项目拆分 Token，并按日历浏览历史" },
  models: { title: "模型与价格", subtitle: "各模型的用量、费用构成与单价" },
  sessions: { title: "会话", subtitle: "按会话查看缓存命中率与 Token 用量，点击进入详情" },
  logs: { title: "请求日志", subtitle: "定位某一次请求，支持全量排序、分页、详情和导出" },
  pricing: { title: "价格目录", subtitle: "管理本地模型价格目录" },
  balance: { title: "余额查询", subtitle: "查询供应商账户与套餐余额" },
  presets: { title: "模型预设", subtitle: "管理可复用的模型配置" },
  kcode: { title: "Kimi Code 配置", subtitle: "管理 Kimi Code 供应商与模型" },
  dsh: { title: "DeepSeek Harness 配置", subtitle: "管理 DeepSeek Harness 的 pi-ai 供应商、模型与凭据引用" },
};

const dataViews = new Set<DashboardView>(["overview", "performance", "tokens", "models", "sessions", "logs"]);

function subscribeToSmUp(onStoreChange: () => void) {
  const media = window.matchMedia("(min-width: 640px)");
  media.addEventListener("change", onStoreChange);
  return () => media.removeEventListener("change", onStoreChange);
}

function useSmUp() {
  return useSyncExternalStore(subscribeToSmUp, () => window.matchMedia("(min-width: 640px)").matches, () => true);
}

export function UsageDashboard() {
  const { route, ready, navigate, update } = useDashboardRoute();
  const { theme, setTheme, collapsed, setCollapsed, autoRefresh, setAutoRefresh } = useDisplayPreferences();
  const isSmUp = useSmUp();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [configDirty, setConfigDirty] = useState({ presets: false, kcode: false, dsh: false });
  const [calendarState, setCalendarState] = useState<StatsCalendarState>({ mode: "day", pickedDay: null, viewedMonth: null, pickedMonth: null, viewedYear: null });
  const dayRangeBackup = useRef<Pick<UsageQueryFilters, "range" | "start" | "end"> | null>(null);
  useEffect(() => {
    if (route.view !== "logs") dayRangeBackup.current = null;
  }, [route.view]);
  const handlePresetsDirty = useCallback((dirty: boolean) => setConfigDirty((prev) => prev.presets === dirty ? prev : { ...prev, presets: dirty }), []);
  const handleKcodeDirty = useCallback((dirty: boolean) => setConfigDirty((prev) => prev.kcode === dirty ? prev : { ...prev, kcode: dirty }), []);
  const handleDshDirty = useCallback((dirty: boolean) => setConfigDirty((prev) => prev.dsh === dirty ? prev : { ...prev, dsh: dirty }), []);

  const hasConfigDraft = configDirty.presets || configDirty.kcode || configDirty.dsh;
  useEffect(() => {
    if (!hasConfigDraft) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasConfigDraft]);
  const setRoutePage = useCallback((page: number) => update({ ...route, logs: { ...route.logs, page } }), [route, update]);
  const usage = useUsageData(route, autoRefresh, setRoutePage, ready);
  const { state, search, setSearch, searchPending, sessionSearch, setSessionSearch, sessionSearchPending, exporting } = usage;
  const view = state.view.data;
  const showToast = (message: string) => { setToast(message); window.setTimeout(() => setToast(null), 2500); };

  const go = useCallback((next: DashboardRoute, options?: { state?: Record<string, unknown> }) => {
    let resolved = next;
    if (route.view === "logs" && next.view !== "logs" && dayRangeBackup.current) {
      const backup = dayRangeBackup.current;
      dayRangeBackup.current = null;
      resolved = { ...next, filters: { ...next.filters, range: backup.range, start: backup.start, end: backup.end } };
    }
    navigate(resolved, options);
  }, [navigate, route.view]);
  const setRoute = useCallback((patch: Partial<DashboardRoute>, replace = true) => {
    const next = { ...route, ...patch, filters: patch.filters ?? route.filters, logs: patch.logs ?? route.logs };
    if (replace) update(next); else go(next);
  }, [route, update, go]);
  const setFilters = (filters: UsageQueryFilters) => setRoute({ filters, logs: { ...route.logs, page: 0 } });
  const changeView = (nextView: DashboardView) => go({ ...route, view: nextView, session: null });
  const drilldown = (dimension: "model" | "provider" | "harness" | "project", key: string) => {
    setSearch("");
    go({
      ...route,
      view: "logs",
      filters: { ...route.filters, [dimension]: key },
      logs: { ...route.logs, status: undefined, page: 0 },
    });
  };
  const exportCsv = async (includeLogFilters: boolean) => showToast(await usage.exportCsv(includeLogFilters) ? "CSV 导出完成" : "CSV 导出失败，请重试");

  const activeSources = useMemo(() => view?.sources.filter((source) => route.filters.harness === "all" || source.harness === route.filters.harness) ?? [], [view, route.filters.harness]);
  const availableSources = activeSources.filter((source) => source.sourceAvailable).length;
  const dataReady = view !== null && view.snapshotAvailable;
  const updating = usage.updating;
  const loadingPanel = <div className="panel p-5"><Skeleton className="h-8 w-72" /><Skeleton className="mt-6 h-10 w-full" />{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="mt-3 h-12 w-full" />)}</div>;
  const emptySnapshot = <div className="panel flex min-h-64 flex-col items-center justify-center px-6 text-center"><Database className="mb-3 size-7 text-muted-foreground/50" /><div className="text-sm font-medium">尚无可显示的用量快照</div><p className="mt-2 max-w-md text-xs leading-5 text-muted-foreground">首次导入尚未完成或导入失败；空数据库不会按 0 条真实记录展示。</p><Button type="button" variant="outline" size="sm" className="mt-4" onClick={usage.refresh}>重新同步</Button></div>;
  const logFilters: LogFilters = { status: route.logs.status, search: search || undefined };
  const changeLogFilters = (next: LogFilters) => {
    const nextSearch = next.search ?? "";
    const searchChanged = nextSearch !== search;
    if (next.status !== route.logs.status || (searchChanged && route.logs.page !== 0)) {
      setRoute({ logs: { ...route.logs, status: next.status, page: 0 } });
    }
    if (searchChanged) setSearch(nextSearch);
  };
  const changeSort = (sort: RecordSortKey, order: SortOrder) => navigate({ ...route, logs: { ...route.logs, sort, order, page: 0 } });
  const changeSessionSearch = (value: string) => {
    setSessionSearch(value);
    if (route.sessions.page !== 0) setRoute({ sessions: { ...route.sessions, page: 0 } });
  };
  const openSession = (harness: HarnessId, sessionId: string, fromSessionList = false) => go({
    ...route,
    view: "sessions",
    session: { harness, id: sessionId },
  }, fromSessionList ? { state: { fromSessionList: true } } : undefined);
  const closeSession = () => {
    if ((window.history.state as { fromSessionList?: boolean } | null)?.fromSessionList) {
      window.history.back();
    } else {
      go({ ...route, session: null });
    }
  };
  const calendarTab = route.view === "tokens" && route.tokensTab === "calendar";
  const calendarRequests = useMemo(() => state.stats.data?.daily.reduce((sum, bucket) => sum + bucket.requests, 0) ?? 0, [state.stats.data]);
  const noSources = view !== null && !view.sources.some((source) => source.sourceAvailable);
  const pageTitle = route.view === "sessions" && route.session
    ? { title: "会话详情", subtitle: "该会话全部请求的缓存、用量、费用与性能" }
    : viewTitles[route.view];

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar route={route} view={route.view} onViewChange={changeView} collapsed={collapsed} onCollapsedChange={setCollapsed} availableSources={availableSources} sourceCount={activeSources.length} connected={availableSources > 0 && !state.syncError} lastSyncedAt={state.lastSyncedAt} />
      <main className="min-w-0 flex-1 pb-20 md:pb-0">
        <header className="flex min-h-14 items-center justify-between gap-3 border-b border-border/70 px-4 py-2.5 sm:h-16 sm:px-6">
          <div className="min-w-0">{!ready ? <Skeleton className="h-7 w-32 sm:h-8 sm:w-48" /> : <><h1 className="truncate text-lg font-semibold leading-8 tracking-tight sm:text-2xl">{pageTitle.title}</h1><p className="hidden truncate text-[11px] text-muted-foreground md:block">{pageTitle.subtitle}</p></>}</div>
          <div className="flex shrink-0 items-center gap-1.5">
            {dataViews.has(route.view) && <Button type="button" size="sm" aria-label="同步数据" disabled={state.syncing} onClick={usage.refresh} className="h-9 px-3 text-xs"><RefreshCw className={cn((state.refreshing || state.syncing) && "animate-spin")} /><span className="hidden sm:inline">{state.syncing ? "正在同步" : state.refreshing ? "后台刷新中" : "立即同步"}</span></Button>}
            <Button type="button" variant="ghost" size="icon-sm" aria-label={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")} className="text-muted-foreground">{theme === "dark" ? <Sun /> : <Moon />}</Button>
            {isSmUp && <CloudAccountButton />}
            {isSmUp && <InstallAppButton />}
            <Button type="button" variant="ghost" size="icon-sm" aria-label="用量设置" onClick={() => setSettingsOpen(true)} className="text-muted-foreground"><Settings2 /></Button>
          </div>
        </header>
        <TabletNavigation route={route} view={route.view} onViewChange={changeView} onOpenNavigation={() => setMobileNavigationOpen(true)} />
        <div className="mx-auto w-full max-w-[1600px] px-4 py-5 sm:px-6 sm:py-6">
          {!ready ? <div className="space-y-4">{loadingPanel}<Skeleton className="h-72 rounded-xl" /></div> : <>
          <Activity mode={route.view === "presets" ? "visible" : "hidden"}>
            <ModelPresetsView onDirtyChange={handlePresetsDirty} />
          </Activity>
          <Activity mode={route.view === "kcode" ? "visible" : "hidden"}>
            <KcodeConfigView onOpenPresets={() => changeView("presets")} onDirtyChange={handleKcodeDirty} />
          </Activity>
          <Activity mode={route.view === "dsh" ? "visible" : "hidden"}>
            <DshConfigView onDirtyChange={handleDshDirty} />
          </Activity>
          {route.view === "balance" ? <BalanceView /> : route.view === "pricing" ? <PricingView onPricingChanged={usage.controller.reload} /> : route.view === "presets" || route.view === "kcode" || route.view === "dsh" ? null : (
            <>
              {dataViews.has(route.view) && !route.session && !noSources && <GlobalFilterBar filters={route.filters} facets={view?.facets ?? { harnesses: [], projects: [], providers: [], models: [] }} sources={view?.sources ?? []} filteredCount={calendarTab ? calendarRequests : view?.summary.requests ?? 0} loading={!view} updating={updating} calendar={calendarTab} showCount={route.view !== "logs"} showHarnessSelect onChange={setFilters} onReset={() => setFilters({ ...route.filters, range: "today", start: undefined, end: undefined, harness: "all", project: "all", provider: "all", model: "all", billing: "all" })} />}
              <div className="mb-4 flex items-center justify-between gap-3 text-[11px] text-muted-foreground"><span>{state.lastSyncedAt ? `上次同步 ${formatTime(state.lastSyncedAt)}` : "正在连接本地数据"}</span>{updating && <span className="inline-flex items-center gap-1.5"><RefreshCw className="size-3 animate-spin" />更新中</span>}</div>
              <DataNotices view={view} routeView={route.view} tokensTab={route.tokensTab} sessionOpen={route.session !== null} activeSources={activeSources} dataReady={dataReady} syncError={state.syncError} viewError={state.view.error} recordsError={state.records.error} statsError={state.stats.error} sessionsError={state.sessions.error} onRetry={usage.refresh} onOpenSettings={() => setSettingsOpen(true)} onOpenPricing={() => changeView("models")} />
              {state.view.loading && !view ? loadingPanel : noSources ? <SourceOnboarding onOpenSettings={() => setSettingsOpen(true)} /> : !dataReady ? emptySnapshot : route.view === "overview" ? (
                <OverviewPage view={view} filters={route.filters} onFiltersChange={setFilters} performanceGranularity={route.performanceGranularity} onPerformanceGranularityChange={(performanceGranularity: PerformanceGranularity) => setRoute({ performanceGranularity }, false)} onLogs={drilldown} onViewTokens={(tab) => navigate({ ...route, view: "tokens", tokensTab: tab })} onViewModels={() => changeView("models")} />
              ) : route.view === "performance" ? (
                <PerformancePage view={view} filters={route.filters} dimension={route.performanceDimension} onDimensionChange={(performanceDimension: PerformanceDimension) => setRoute({ performanceDimension }, false)} performanceGranularity={route.performanceGranularity} onPerformanceGranularityChange={(performanceGranularity: PerformanceGranularity) => setRoute({ performanceGranularity }, false)} onLogs={drilldown} />
              ) : route.view === "tokens" ? (
                <TokensPage view={view} tab={route.tokensTab} stats={state.stats.data} statsLoading={state.stats.loading} calendarState={calendarState} onCalendarStateChange={setCalendarState} onTabChange={(tokensTab: TokensTab) => setRoute({ tokensTab }, false)} onLogs={drilldown} onViewDayLogs={(day) => { const { range, start: prevStart, end: prevEnd } = route.filters; dayRangeBackup.current = { range, start: prevStart, end: prevEnd }; setSearch(""); const start = new Date(`${day}T00:00:00`).getTime(); go({ ...route, view: "logs", filters: { ...route.filters, range: "custom", start, end: start + 24 * 60 * 60 * 1000 - 1 }, logs: { ...route.logs, status: undefined, page: 0 } }); }} />
              ) : route.view === "models" ? <ModelsPage view={view} filters={route.filters} onLogs={drilldown} onPricingChanged={usage.controller.reload} /> : route.view === "sessions" ? (
                route.session ? (
                  <SessionDetailPage detail={state.session.data} loading={state.session.loading} updating={state.session.updating} error={state.session.error} onBack={closeSession} onRetry={usage.refresh} onOpenModelLogs={(model) => drilldown("model", model)} />
                ) : (
                  <SessionsPage data={state.sessions.data} summary={view.summary} loading={state.sessions.loading} updating={state.sessions.updating || sessionSearchPending} search={sessionSearch} onSearchChange={changeSessionSearch} sort={route.sessions.sort} order={route.sessions.order} onSort={(sort: SessionSortKey, order: SortOrder) => navigate({ ...route, sessions: { ...route.sessions, sort, order, page: 0 } })} onPageChange={(page) => navigate({ ...route, sessions: { ...route.sessions, page } })} onPageSizeChange={(pageSize) => navigate({ ...route, sessions: { ...route.sessions, pageSize, page: 0 } })} onOpen={(harness, sessionId) => openSession(harness, sessionId, true)} />
                )
              ) : (
                <RequestLogView summary={view.summary} trend={view.trend} filters={logFilters} onChange={changeLogFilters} records={state.records.data} recordsLoading={searchPending || state.records.loading || state.records.updating} page={state.records.data?.page ?? route.logs.page} pageSize={route.logs.pageSize} onPageChange={(page) => navigate({ ...route, logs: { ...route.logs, page } })} onPageSizeChange={(pageSize) => navigate({ ...route, logs: { ...route.logs, pageSize, page: 0 } })} onExport={() => void exportCsv(true)} sort={route.logs.sort} order={route.logs.order} onSort={changeSort} exporting={exporting} onSameModel={(model) => setFilters({ ...route.filters, model })} onSameSession={openSession} />
              )}
              <footer className="mt-5 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground"><span className="inline-flex items-center gap-1.5"><Database className="size-3" />数据仅在本机读取，不会上传会话内容</span><span>{view ? `已扫描 ${activeSources.reduce((sum, source) => sum + source.scannedFiles, 0)} 个会话文件${activeSources.some((source) => source.skippedFiles > 0) ? ` · ${activeSources.reduce((sum, source) => sum + source.skippedFiles, 0)} 个读取失败` : ""}` : "正在连接本地数据"}{state.lastSyncedAt && ` · 上次同步 ${formatTime(state.lastSyncedAt)}`}</span></footer>
            </>
          )}
          </>}
        </div>
      </main>
      <MobileTabBar route={route} view={route.view} onViewChange={changeView} onOpenNavigation={() => setMobileNavigationOpen(true)} />
      <MobileNavigation route={route} view={route.view} onViewChange={changeView} open={mobileNavigationOpen} onOpenChange={setMobileNavigationOpen} accountEntries={!isSmUp ? <><CloudAccountButton menu /><InstallAppButton menu /></> : undefined} />
      {toast && <div role="status" className="fixed bottom-20 left-1/2 z-[70] -translate-x-1/2 rounded-lg bg-foreground px-4 py-2.5 text-xs text-background shadow-xl md:bottom-6">{toast}</div>}
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} autoRefresh={autoRefresh} onAutoRefreshChange={setAutoRefresh} sources={view?.sources ?? []} />
    </div>
  );
}
