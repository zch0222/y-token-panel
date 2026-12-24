"use client";

import { useEffect, useRef, useState } from "react";
import { CircleAlert, Database, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HARNESS_SOURCE_HINTS } from "@/components/dashboard/settings-dialog";
import type { DashboardView, TokensTab } from "@/lib/dashboard-url";
import { getHarnessLabel, HARNESS_OPTIONS, type HarnessId, type UsageSource, type UsageView } from "@/lib/usage";

const SEEN_SOURCES_KEY = "y-token-seen-sources";
const DEFAULT_SOURCE_PATHS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(HARNESS_SOURCE_HINTS).map(([key, value]) => [key, value.source])),
  opencode: "~/.local/share/opencode/opencode.db",
  stepcode: "~/.stepcode/agent/sessions",
};

function ErrorNotice({ message, suffix, onRetry }: { message: string; suffix: string; onRetry: () => void }) {
  return <div role="alert" className="mb-4 flex items-center gap-3 rounded-lg border border-danger/25 bg-danger-surface px-4 py-3 text-xs text-danger"><CircleAlert className="size-4 shrink-0" /><span className="flex-1">{message}，{suffix}</span><Button type="button" variant="ghost" size="sm" onClick={onRetry}>重试</Button></div>;
}

export function SourceOnboarding({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <section className="panel p-6 sm:p-8" aria-label="数据源引导">
      <div className="flex max-w-3xl flex-col items-start">
        <div className="flex size-11 items-center justify-center rounded-xl bg-accent text-accent-foreground"><Database className="size-5" /></div>
        <h2 className="mt-4 text-base font-semibold">还没有读到本机的数据源</h2>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Y Token 会从本机已安装工具的默认目录读取会话日志。先用过其中任意一款工具，或在这里确认自定义的数据目录位置。
        </p>
        <div className="mt-5">
          <div className="text-xs font-medium">支持的工具</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {HARNESS_OPTIONS.map((option) => <span key={option.id} className="rounded-md border border-border/70 bg-muted/30 px-2 py-1 text-xs">{option.label}</span>)}
          </div>
        </div>
        <div className="mt-5 w-full">
          <div className="text-xs font-medium">默认读取的目录</div>
          <dl className="mt-2 grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
            {HARNESS_OPTIONS.map((option) => (
              <div key={option.id} className="min-w-0">
                <dt className="text-muted-foreground">{option.label}</dt>
                <dd className="mt-0.5 break-all font-mono text-[11px]">{DEFAULT_SOURCE_PATHS[option.id]}</dd>
              </div>
            ))}
          </dl>
        </div>
        <Button type="button" className="mt-6" onClick={onOpenSettings}>检查数据源</Button>
      </div>
    </section>
  );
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
  const [seenSources, setSeenSources] = useState<HarnessId[]>([]);
  const seenSourcesRef = useRef<HarnessId[]>([]);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const sources = view?.sources;

  useEffect(() => {
    if (!sources) return;
    const timer = window.setTimeout(() => {
      const validIds = new Set(HARNESS_OPTIONS.map((option) => option.id));
      const stored: HarnessId[] = [...seenSourcesRef.current];
      try {
        const parsed: unknown = JSON.parse(localStorage.getItem(SEEN_SOURCES_KEY) ?? "[]");
        if (Array.isArray(parsed)) stored.push(...parsed.filter((id): id is HarnessId => typeof id === "string" && validIds.has(id as HarnessId)));
      } catch { /* 本地存储不可用时只保留本次会话记录。 */ }
      for (const source of sources) {
        if (source.sourceAvailable) stored.push(source.harness);
      }
      const next = HARNESS_OPTIONS.map((option) => option.id).filter((id) => stored.includes(id));
      seenSourcesRef.current = next;
      try { localStorage.setItem(SEEN_SOURCES_KEY, JSON.stringify(next)); } catch { /* 忽略写入失败。 */ }
      setSeenSources((previous) => previous.length === next.length && previous.every((id, index) => id === next[index]) ? previous : next);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [sources]);

  const missingSources = activeSources.filter((source) => !source.sourceAvailable && seenSources.includes(source.harness));
  const missingKey = missingSources.map((source) => source.harness).join(",");
  const hasAnyAvailableSource = (sources ?? []).some((source) => source.sourceAvailable);
  const showMissingBanner = dataReady && hasAnyAvailableSource && missingSources.length > 0 && dismissedKey !== missingKey;

  return (
    <>
      {syncError && <ErrorNotice message={syncError} suffix={syncError.startsWith("连不上本地服务") ? "当前显示的是上一次的数据" : "请检查本地数据目录"} onRetry={onRetry} />}
      {viewError && <ErrorNotice message={viewError} suffix="已保留上一份可用数据" onRetry={onRetry} />}
      {recordsError && routeView === "logs" && <ErrorNotice message={recordsError} suffix="请求日志可能不是最新数据" onRetry={onRetry} />}
      {statsError && routeView === "tokens" && tokensTab === "calendar" && <ErrorNotice message={statsError} suffix="日历可能不是最新数据" onRetry={onRetry} />}
      {sessionsError && routeView === "sessions" && !sessionOpen && <ErrorNotice message={sessionsError} suffix="会话数据可能不是最新数据" onRetry={onRetry} />}
      {showMissingBanner && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-warning/25 bg-warning-surface px-4 py-3 text-xs text-warning">
          <CircleAlert className="size-3.5 shrink-0" />
          <span className="flex-1">未找到 {missingSources.map((source) => getHarnessLabel(source.harness)).join("、")} 的数据目录；其他来源不受影响。</span>
          <button type="button" className="underline" onClick={onOpenSettings}>检查数据源</button>
          <button type="button" aria-label="关闭数据源提示" className="rounded p-0.5 hover:bg-warning/10" onClick={() => setDismissedKey(missingKey)}><X className="size-3.5" /></button>
        </div>
      )}
      {dataReady && view && view.summary.unpricedRequests > 0 && (routeView === "overview" || routeView === "models") && <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-warning/25 bg-warning-surface px-4 py-3 text-xs text-warning"><span>{view.summary.unpricedRequests} 条请求未定价，费用为已定价部分下限。</span><button type="button" className="shrink-0 underline" onClick={onOpenPricing}>去绑定价格</button></div>}
    </>
  );
}
