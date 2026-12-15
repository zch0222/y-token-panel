"use client";

import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DashboardView, TokensTab } from "@/lib/dashboard-url";
import type { UsageSource, UsageView } from "@/lib/usage";

function ErrorNotice({ message, suffix, onRetry }: { message: string; suffix: string; onRetry: () => void }) {
  return <div role="alert" className="mb-4 flex items-center gap-3 rounded-lg border border-danger/25 bg-danger-surface px-4 py-3 text-xs text-danger"><CircleAlert className="size-4 shrink-0" /><span className="flex-1">{message}，{suffix}</span><Button type="button" variant="ghost" size="sm" onClick={onRetry}>重试</Button></div>;
}

export function DataNotices({
  view,
  routeView,
  tokensTab,
  sessionOpen,
  activeSources,
  dataReady,
  syncError,
  viewError,
  recordsError,
  statsError,
  sessionsError,
  onRetry,
  onOpenSettings,
  onOpenPricing,
}: {
  view: UsageView | null;
  routeView: DashboardView;
  tokensTab: TokensTab;
  sessionOpen: boolean;
  activeSources: UsageSource[];
  dataReady: boolean;
  syncError: string | null;
  viewError: string | null;
  recordsError: string | null;
  statsError: string | null;
  sessionsError: string | null;
  onRetry: () => void;
  onOpenSettings: () => void;
  onOpenPricing: () => void;
}) {
  return (
    <>
      {syncError && <ErrorNotice message={syncError} suffix="请检查本地数据目录" onRetry={onRetry} />}
      {viewError && <ErrorNotice message={viewError} suffix="已保留上一份可用数据" onRetry={onRetry} />}
      {recordsError && routeView === "logs" && <ErrorNotice message={recordsError} suffix="请求日志可能不是最新数据" onRetry={onRetry} />}
      {statsError && routeView === "tokens" && tokensTab === "calendar" && <ErrorNotice message={statsError} suffix="日历可能不是最新数据" onRetry={onRetry} />}
      {sessionsError && routeView === "sessions" && !sessionOpen && <ErrorNotice message={sessionsError} suffix="会话数据可能不是最新数据" onRetry={onRetry} />}
      {dataReady && activeSources.some((source) => !source.sourceAvailable) && <div className="mb-4 rounded-lg border border-warning/25 bg-warning-surface px-4 py-3 text-xs text-warning">未找到 {activeSources.filter((source) => !source.sourceAvailable).map((source) => source.harness).join("、")} 的数据目录；其他来源不受影响。<button type="button" className="ml-2 underline" onClick={onOpenSettings}>检查数据源</button></div>}
      {dataReady && view && view.summary.unpricedRequests > 0 && (routeView === "overview" || routeView === "models") && <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-warning/25 bg-warning-surface px-4 py-3 text-xs text-warning"><span>{view.summary.unpricedRequests} 条请求未定价，费用为已定价部分下限。</span><button type="button" className="shrink-0 underline" onClick={onOpenPricing}>打开价格目录</button></div>}
    </>
  );
}
