"use client";

import { useState } from "react";
import { ArrowRight, Database } from "lucide-react";
import { BreakdownCard } from "@/components/dashboard/widgets/breakdown-card";
import { GroupTable } from "@/components/dashboard/widgets/group-table";
import { KpiCard } from "@/components/dashboard/widgets/kpi-card";
import { PerformanceTrend } from "@/components/dashboard/widgets/performance-trend";
import { UsageTrend } from "@/components/dashboard/widgets/usage-trend";
import { Button } from "@/components/ui/button";
import type { PerformanceGranularity } from "@/lib/dashboard-url";
import { CACHE_RATE_HELP, FIRST_TOKEN_HELP, firstTokenView, formatCost, formatFirstToken, formatSpeed, SPEED_HELP, speedOf, type GroupMetric } from "@/lib/usage-metrics";
import { formatCompact, formatPercent, getTrendGranularity, type SortOrder, type UsageQueryFilters, type UsageView } from "@/lib/usage";

export function OverviewPage({
  view,
  filters,
  onFiltersChange,
  performanceGranularity,
  onPerformanceGranularityChange,
  onLogs,
  onViewTokens,
  onViewModels,
}: {
  view: UsageView;
  filters: UsageQueryFilters;
  onFiltersChange: (filters: UsageQueryFilters) => void;
  performanceGranularity: PerformanceGranularity;
  onPerformanceGranularityChange: (granularity: PerformanceGranularity) => void;
  onLogs: (dimension: "model" | "provider" | "harness" | "project", key: string) => void;
  onViewTokens: (tab: "provider" | "harness") => void;
  onViewModels: () => void;
}) {
  const { summary } = view;
  const ftv = firstTokenView(summary);
  const [sort, setSort] = useState<{ metric: GroupMetric; order: SortOrder }>({ metric: "tokens", order: "desc" });

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard label="输出速度" hint={SPEED_HELP} value={formatSpeed(speedOf(summary))} detail={summary.speedSamples > 0 ? `基于 ${summary.speedSamples.toLocaleString("zh-CN")} 条请求` : "当前范围没有可计算速度的请求"} />
        <KpiCard label="首 Token P50" hint={FIRST_TOKEN_HELP} value={formatFirstToken(ftv.p50, ftv.estimated)} detail={ftv.samples > 0 ? `P90 ${formatFirstToken(ftv.p90, ftv.estimated)} · ${ftv.samples.toLocaleString("zh-CN")} 个样本${ftv.estimated ? " · 估算口径" : ""}` : "当前来源未上报首 Token"} />
        <KpiCard label="缓存命中率" hint={CACHE_RATE_HELP} value={summary.cacheableInputTokens > 0 ? formatPercent(summary.cacheRate) : "— 未上报"} detail={`缓存读取 ${formatCompact(summary.cacheReadTokens)} / 可缓存输入 ${formatCompact(summary.cacheableInputTokens)}`} />
        <KpiCard label="总 Tokens" value={summary.hasTokens ? formatCompact(summary.tokens) : "— 未上报"} detail={`输入 ${formatCompact(summary.inputTokens)} · 输出 ${formatCompact(summary.outputTokens)}`} />
        <KpiCard className="col-span-2 md:col-span-1" label="估算费用" value={summary.hasCost ? `≈ ${formatCost(summary.costUsd)}` : "— 未定价"} detail={summary.unpricedRequests > 0 ? `${summary.unpricedRequests.toLocaleString("zh-CN")} 条未定价 · 已定价部分下限` : `${summary.requests.toLocaleString("zh-CN")} 条请求 · 全部已定价`} />
      </div>

      {summary.requests === 0 ? (
        <section className="panel flex min-h-64 flex-col items-center justify-center px-6 text-center" aria-label="空状态"><Database className="mb-3 size-7 text-muted-foreground/50" /><h3 className="text-sm font-medium">当前范围没有请求</h3><Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => onFiltersChange({ ...filters, range: "all", start: undefined, end: undefined })}>查看全部时间</Button></section>
      ) : (
        <>
          <div className="grid items-stretch gap-5 xl:grid-cols-2">
            <PerformanceTrend data={view.trend} caliber={ftv.estimated ? "estimated" : "precise"} autoGranularity={getTrendGranularity(filters.range, filters.start, filters.end)} granularitySetting={performanceGranularity} onGranularityChange={onPerformanceGranularityChange} filters={filters} dataRevision={view.revision} />
            <UsageTrend data={view.trend} summary={summary} granularity={getTrendGranularity(filters.range, filters.start, filters.end)} />
          </div>
          <div className="grid items-stretch gap-5 xl:grid-cols-2">
            <BreakdownCard title="按供应商" dimension="provider" groups={view.groups.provider} tokenTotal={summary.tokens} onViewAll={() => onViewTokens("provider")} />
            <BreakdownCard title="按 Harness" dimension="harness" groups={view.groups.harness} tokenTotal={summary.tokens} onViewAll={() => onViewTokens("harness")} />
          </div>
          <div>
            <GroupTable ariaLabel="模型 Top 8" dimension="model" rows={view.groups.model} columns={["requests", "tokens", "cacheRate", "speed", "firstToken", "costUsd"]} sort={sort} onSort={(metric, order) => setSort({ metric, order })} tokenTotal={summary.tokens} limit={8} onLogs={(key) => onLogs("model", key)} />
            <button type="button" onClick={onViewModels} className="flex min-h-11 w-full items-center justify-between rounded-b-[inherit] border border-t-0 border-border/70 bg-card px-4 text-xs text-primary sm:px-5">共 {view.groups.model.length} 个模型 · 查看模型与价格 <ArrowRight className="size-3.5" /></button>
          </div>
        </>
      )}
    </div>
  );
}
