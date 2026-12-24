"use client";

import { useState } from "react";
import { StatsView, type StatsCalendarState } from "@/components/dashboard/stats-view";
import { CrossBreakdown } from "@/components/dashboard/widgets/cross-breakdown";
import { GroupTable } from "@/components/dashboard/widgets/group-table";
import { ShareDonut } from "@/components/dashboard/widgets/share-donut";
import { TokenComposition } from "@/components/dashboard/widgets/token-composition";
import { Skeleton } from "@/components/ui/skeleton";
import type { TokensTab } from "@/lib/dashboard-url";
import type { GroupMetric } from "@/lib/usage-metrics";
import type { SortOrder, UsageStatsView, UsageView } from "@/lib/usage";
import { cn } from "@/lib/utils";

const tabs: Array<{ id: TokensTab; label: string }> = [
  { id: "provider", label: "供应商" },
  { id: "harness", label: "Harness" },
  { id: "project", label: "项目" },
  { id: "calendar", label: "日历" },
];

export function TokensPage({
  view,
  tab,
  stats,
  statsLoading,
  calendarState,
  onCalendarStateChange,
  onTabChange,
  onLogs,
  onViewDayLogs,
}: {
  view: UsageView;
  tab: TokensTab;
  stats: UsageStatsView | null;
  statsLoading: boolean;
  calendarState: StatsCalendarState;
  onCalendarStateChange: (state: StatsCalendarState) => void;
  onTabChange: (tab: TokensTab) => void;
  onLogs: (dimension: "provider" | "harness" | "project", key: string) => void;
  onViewDayLogs: (day: string) => void;
}) {
  const [sorts, setSorts] = useState<Partial<Record<TokensTab, { metric: GroupMetric; order: SortOrder }>>>({});
  const dimension = tab === "calendar" ? "provider" : tab;
  const groups = tab === "calendar" ? [] : view.groups[dimension];
  const columns: GroupMetric[] = [
    "requests", "inputTokens", "outputTokens", "cacheReadTokens", "tokens", "share", "cacheRate", "costUsd",
    ...(tab === "harness" ? ["credits" as GroupMetric] : []),
    "lastUsed",
  ];
  const sort = sorts[tab] ?? { metric: "tokens" as GroupMetric, order: "desc" as SortOrder };
  const setSort = (metric: GroupMetric, order: SortOrder) => setSorts((previous) => ({ ...previous, [tab]: { metric, order } }));

  return (
    <div className="space-y-5">
      <div role="tablist" aria-label="Token 用量维度" className="flex gap-1 overflow-x-auto border-b border-border/70">
        {tabs.map((item, index) => (
          <button key={item.id} id={`tokens-tab-${item.id}`} type="button" role="tab" aria-selected={tab === item.id} aria-controls="tokens-panel" tabIndex={tab === item.id ? 0 : -1} onClick={() => onTabChange(item.id)}
            onKeyDown={(event) => {
              let next = index;
              if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
              else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = tabs.length - 1;
              else return;
              event.preventDefault();
              onTabChange(tabs[next].id);
              document.getElementById(`tokens-tab-${tabs[next].id}`)?.focus();
            }}
            className={cn("relative min-h-11 shrink-0 px-4 text-sm", tab === item.id ? "font-medium text-primary after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-primary" : "text-muted-foreground hover:text-foreground")}
          >{item.label}</button>
        ))}
      </div>
      <div id="tokens-panel" role="tabpanel" aria-labelledby={`tokens-tab-${tab}`} className="space-y-5">
        {tab === "calendar" ? (
          statsLoading && stats === null ? <div className="panel p-5"><Skeleton className="h-8 w-72" /><Skeleton className="mt-6 h-10 w-full" />{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="mt-3 h-12 w-full" />)}</div> : <StatsView stats={stats} calendarState={calendarState} onCalendarStateChange={onCalendarStateChange} onViewDayLogs={onViewDayLogs} />
        ) : (
          <>
            <div className="grid items-stretch gap-5 xl:grid-cols-[minmax(300px,1fr)_minmax(0,2fr)]">
              <ShareDonut groups={groups} dimension={dimension} />
              <TokenComposition groups={groups} dimension={dimension} />
            </div>
            {tab === "provider" && <CrossBreakdown rows={view.breakdown} primary="provider" title="供应商 × Harness" />}
            {tab === "harness" && <CrossBreakdown rows={view.breakdown} primary="harness" title="Harness × 供应商" />}
            <GroupTable ariaLabel={`${tabs.find((item) => item.id === tab)?.label} Token 表`} dimension={dimension} rows={groups} columns={columns} sort={sort} onSort={setSort} tokenTotal={view.summary.tokens} onLogs={(key) => onLogs(dimension, key)} />
          </>
        )}
      </div>
    </div>
  );
}
