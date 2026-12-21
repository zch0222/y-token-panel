"use client";

import { useState } from "react";
import { DimensionLabel } from "@/components/dashboard/widgets/dimension-label";
import { GroupTable } from "@/components/dashboard/widgets/group-table";
import { KpiCard } from "@/components/dashboard/widgets/kpi-card";
import { PerformanceTrend } from "@/components/dashboard/widgets/performance-trend";
import { RankingBars } from "@/components/dashboard/widgets/ranking-bars";
import type { PerformanceDimension, PerformanceGranularity } from "@/lib/dashboard-url";
import { FIRST_TOKEN_HELP, firstTokenView, formatFirstToken, formatSpeed, MIN_RANKING_SAMPLES, SPEED_HELP, speedOf, type GroupMetric } from "@/lib/usage-metrics";
import { formatPercent, getTrendGranularity, type SortOrder, type UsageQueryFilters, type UsageView } from "@/lib/usage";
import { cn } from "@/lib/utils";

const dimensions: Array<{ id: PerformanceDimension; label: string }> = [
  { id: "model", label: "模型" },
  { id: "provider", label: "供应商" },
  { id: "harness", label: "Harness" },
];

export function PerformancePage({
  view,
  filters,
  dimension,
  onDimensionChange,
  performanceGranularity,
  onPerformanceGranularityChange,
  onLogs,
}: {
  view: UsageView;
  filters: UsageQueryFilters;
  dimension: PerformanceDimension;
  onDimensionChange: (dimension: PerformanceDimension) => void;
  performanceGranularity: PerformanceGranularity;
  onPerformanceGranularityChange: (granularity: PerformanceGranularity) => void;
  onLogs: (dimension: PerformanceDimension, key: string) => void;
}) {
  const { summary } = view;
  const ftv = firstTokenView(summary);
  const groups = view.groups[dimension];
  const [sort, setSort] = useState<{ metric: GroupMetric; order: SortOrder }>({ metric: "speed", order: "desc" });
  const speedRows = groups.filter((row) => row.speedSamples >= MIN_RANKING_SAMPLES && speedOf(row) !== null).sort((a, b) => (speedOf(b) ?? 0) - (speedOf(a) ?? 0)).slice(0, 10);
  const firstRows = groups.filter((row) => firstTokenView(row).samples >= MIN_RANKING_SAMPLES && firstTokenView(row).p50 !== null).sort((a, b) => (firstTokenView(a).p50 ?? Infinity) - (firstTokenView(b).p50 ?? Infinity)).slice(0, 10);

  return (
    <div className="space-y-5">
      <div role="tablist" aria-label="性能维度" className="flex gap-1 border-b border-border/70">
        {dimensions.map((item, index) => (
          <button key={item.id} id={`performance-tab-${item.id}`} type="button" role="tab" aria-selected={dimension === item.id} aria-controls="performance-panel" tabIndex={dimension === item.id ? 0 : -1} onClick={() => onDimensionChange(item.id)}
            onKeyDown={(event) => {
              let next = index;
              if (event.key === "ArrowRight") next = (index + 1) % dimensions.length;
              else if (event.key === "ArrowLeft") next = (index - 1 + dimensions.length) % dimensions.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = dimensions.length - 1;
              else return;
              event.preventDefault();
              onDimensionChange(dimensions[next].id);
              document.getElementById(`performance-tab-${dimensions[next].id}`)?.focus();
            }}
            className={cn("relative min-h-11 px-4 text-sm", dimension === item.id ? "font-medium text-primary after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-primary" : "text-muted-foreground hover:text-foreground")}
          >{item.label}</button>
        ))}
      </div>
      <div id="performance-panel" role="tabpanel" aria-labelledby={`performance-tab-${dimension}`} className="space-y-5">
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <KpiCard label="输出速度" hint={SPEED_HELP} value={formatSpeed(speedOf(summary))} detail={summary.speedSamples > 0 ? `基于 ${summary.speedSamples.toLocaleString("zh-CN")} 条请求` : "当前范围没有可计算速度的请求"} />
          <KpiCard label="首 Token P50" hint={FIRST_TOKEN_HELP} value={formatFirstToken(ftv.p50, ftv.estimated)} detail={ftv.samples > 0 ? `${ftv.samples.toLocaleString("zh-CN")} 个样本${ftv.estimated ? " · 估算口径" : ""}` : "当前来源未上报首 Token"} />
          <KpiCard label="首 Token P90" hint={FIRST_TOKEN_HELP} value={formatFirstToken(ftv.p90, ftv.estimated)} detail={ftv.samples > 0 ? `${ftv.samples.toLocaleString("zh-CN")} 个样本${ftv.estimated ? " · 估算口径" : ""}` : "当前来源未上报首 Token"} />
          <KpiCard label="速度样本覆盖" value={summary.requests > 0 ? formatPercent(summary.speedSamples / summary.requests) : "—"} detail={`${summary.speedSamples.toLocaleString("zh-CN")}/${summary.requests.toLocaleString("zh-CN")} 条可计算速度 · 首 Token 样本 ${ftv.samples.toLocaleString("zh-CN")}`} />
        </div>
        <PerformanceTrend data={view.trend} caliber={ftv.estimated ? "estimated" : "precise"} autoGranularity={getTrendGranularity(filters.range, filters.start, filters.end)} granularitySetting={performanceGranularity} onGranularityChange={onPerformanceGranularityChange} filters={filters} dataRevision={view.revision} />
        <div className="grid items-stretch gap-5 xl:grid-cols-2">
          <RankingBars title="输出速度排行" ariaLabel="输出速度排行" items={speedRows.map((row) => ({ key: row.key, label: <DimensionLabel dimension={dimension} value={row.key} />, value: speedOf(row) ?? 0, valueText: formatSpeed(speedOf(row)), hint: `${row.speedSamples} 个样本` }))} />
          <RankingBars title="首 Token 排行（P50，越短越好）" ariaLabel="首 Token 排行" items={firstRows.map((row) => { const value = firstTokenView(row).p50 ?? 0; return { key: row.key, label: <DimensionLabel dimension={dimension} value={row.key} />, value, valueText: formatFirstToken(value, firstTokenView(row).estimated), hint: `${firstTokenView(row).samples} 个样本` }; })} />
        </div>
        <div className="text-[11px] text-muted-foreground">样本少于 {MIN_RANKING_SAMPLES} 的条目不参与排行，可在下表查看</div>
        <GroupTable ariaLabel="性能分组表" dimension={dimension} rows={groups} columns={["speed", "speedSamples", "firstToken", "firstTokenP90", "firstTokenSamples", "cacheRate", "requests", "outputTokens", "successRate"]} sort={sort} onSort={(metric, order) => setSort({ metric, order })} tokenTotal={summary.tokens} onLogs={(key) => onLogs(dimension, key)} />
      </div>
    </div>
  );
}
