"use client";

import { useState } from "react";
import { ChartPie } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatCompact, formatPercent, getHarnessLabel, type GroupDimension, type GroupStat, type HarnessId } from "@/lib/usage";
import { formatCost, GROUP_METRICS, groupMetricValue, rankGroups, type GroupMetric } from "@/lib/usage-metrics";

const metrics: GroupMetric[] = ["tokens", "costUsd", "requests"];
const colors = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];
const otherColor = "var(--muted-foreground)";

export function ShareDonut({ groups, dimension }: { groups: GroupStat[]; dimension: GroupDimension }) {
  const [metric, setMetric] = useState<GroupMetric>("tokens");
  const ranked = rankGroups(groups, metric);
  const total = ranked.reduce((sum, row) => sum + (groupMetricValue(row, metric) ?? 0), 0);
  const positive = ranked.filter((row) => (groupMetricValue(row, metric) ?? 0) > 0);
  const top = positive.slice(0, 5);
  const rest = positive.slice(5);
  const slices = top.map((row, index) => ({ key: row.key, color: colors[index], fraction: total > 0 ? (groupMetricValue(row, metric) ?? 0) / total : 0 }));
  const remainder = rest.reduce((sum, row) => sum + (groupMetricValue(row, metric) ?? 0), 0);
  if (remainder > 0) slices.push({ key: `其他 ${rest.length} 项`, color: otherColor, fraction: remainder / total });
  const label = (key: string) => dimension === "harness" && !key.startsWith("其他") ? getHarnessLabel(key as HarnessId) : key;
  return (
    <section className="panel min-w-0 p-4 sm:p-5" aria-label={`${dimension === "harness" ? "Harness" : dimension === "provider" ? "供应商" : dimension === "project" ? "项目" : "模型"}占比`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><ChartPie className="size-4 text-primary" />{dimension === "harness" ? "Harness" : dimension === "provider" ? "供应商" : dimension === "project" ? "项目" : "模型"}占比</h2>
        <Select value={metric} onValueChange={(next) => next && setMetric(next as GroupMetric)}>
          <SelectTrigger size="sm" aria-label="占比指标" className="h-8 text-xs"><SelectValue>{GROUP_METRICS[metric].label}</SelectValue></SelectTrigger>
          <SelectContent align="end">{metrics.map((item) => <SelectItem key={item} value={item}>{GROUP_METRICS[item].label}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {total > 0 ? (
        <div className="mt-5 grid items-center gap-5 sm:grid-cols-[150px_1fr]">
          <div className="relative mx-auto aspect-square w-36">
            <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden="true">
              {slices.map((slice, index) => { const start = slices.slice(0, index).reduce((sum, item) => sum + item.fraction, 0); return <circle key={`${slice.key}-${index}`} cx="60" cy="60" r="49" fill="none" pathLength="100" stroke={slice.color} strokeWidth="12" strokeDasharray={`${Math.max(0, slice.fraction * 100 - 0.35)} 100`} strokeDashoffset={-(start * 100 + 0.175)}><title>{slice.key} · {formatPercent(slice.fraction)}</title></circle>; })}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"><span className="max-w-24 truncate text-sm font-semibold" title={metric === "costUsd" ? formatCost(total) : total.toLocaleString("zh-CN")}>{metric === "costUsd" ? formatCost(total) : formatCompact(total)}</span><span className="mt-1 text-[10px] text-muted-foreground">{GROUP_METRICS[metric].label}</span></div>
          </div>
          <div className="min-w-0 space-y-1">{slices.map((slice, index) => <div key={`${slice.key}-${index}`} className="flex min-h-8 items-center gap-2 rounded-md px-2 text-xs"><span className="size-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: slice.color }} /><span className="truncate" title={label(slice.key)}>{label(slice.key)}</span><span className="ml-auto tabular-nums">{formatPercent(slice.fraction)}</span></div>)}</div>
        </div>
      ) : <div className="grid min-h-44 place-items-center text-center text-xs text-muted-foreground">暂无可计算占比的{GROUP_METRICS[metric].label}</div>}
    </section>
  );
}
