"use client";

import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatCost, trendMetricValue, type TrendMetric } from "@/lib/usage-metrics";
import { formatCompact, formatPercent, type TrendGranularity, type TrendPoint, type UsageSummary } from "@/lib/usage";

const granularityLabels: Record<TrendGranularity, string> = { minute: "自动 · 按分钟", hour: "自动 · 按小时", day: "自动 · 按日期" };
const options: Array<{ key: TrendMetric; label: string }> = [
  { key: "tokens", label: "Tokens" },
  { key: "costUsd", label: "估算费用" },
  { key: "requests", label: "请求数" },
  { key: "cacheRate", label: "缓存命中率" },
];

function formatValue(value: number, metric: TrendMetric): string {
  if (metric === "costUsd") return formatCost(value);
  if (metric === "cacheRate") return formatPercent(value);
  if (metric === "requests") return `${Math.round(value).toLocaleString("zh-CN")} 次请求`;
  return `${Math.round(value).toLocaleString("zh-CN")} Tokens`;
}

function UsageTooltip({ active, payload, metric }: { active?: boolean; payload?: Array<{ payload: TrendPoint & { value: number | null } }>; metric: TrendMetric }) {
  if (!active || !payload?.[0]) return null;
  const point = payload[0].payload;
  return (
    <div className="min-w-52 rounded-lg border border-border bg-popover px-3.5 py-3 text-xs shadow-xl">
      <div className="mb-2 text-muted-foreground">{point.fullLabel}</div>
      <div className="flex justify-between gap-4"><span>{options.find((item) => item.key === metric)?.label}</span><span className="font-medium tabular-nums">{point.value === null ? "—" : formatValue(point.value, metric)}</span></div>
      {metric === "tokens" && <div className="mt-2 space-y-1 border-t border-border/60 pt-2 text-muted-foreground"><div className="flex justify-between"><span>输入</span><span>{point.inputTokens.toLocaleString("zh-CN")}</span></div><div className="flex justify-between"><span>输出</span><span>{(point.outputTokens ?? 0).toLocaleString("zh-CN")}</span></div><div className="flex justify-between"><span>缓存读取</span><span>{point.cacheReadTokens.toLocaleString("zh-CN")}</span></div></div>}
    </div>
  );
}

export function UsageTrend({ data, summary, granularity, defaultMetric = "tokens" }: { data: TrendPoint[]; summary: UsageSummary; granularity: TrendGranularity; defaultMetric?: TrendMetric }) {
  const [metric, setMetric] = useState<TrendMetric>(defaultMetric);
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const unavailable = (metric === "tokens" && !summary.hasTokens) || (metric === "costUsd" && !summary.hasCost) || (metric === "cacheRate" && summary.cacheableInputTokens === 0);
  const rows = data.map((point) => ({ ...point, value: trendMetricValue(point, metric, "precise") }));
  return (
    <section className="panel min-w-0 overflow-hidden" aria-label="用量趋势">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-baseline gap-2"><h2 className="text-[15px] font-semibold">用量趋势</h2><span className="text-[11px] text-muted-foreground">{granularityLabels[granularity]}</span></div>
        <Select value={metric} onValueChange={(next) => next && setMetric(next as TrendMetric)}>
          <SelectTrigger size="sm" aria-label="趋势指标" className="h-8 border-border bg-card px-2.5 text-xs"><SelectValue>{options.find((item) => item.key === metric)?.label}</SelectValue></SelectTrigger>
          <SelectContent align="end">{options.map((item) => <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
      </header>
      <div className="px-4 pb-3 pt-4 sm:px-5">
        {summary.requests === 0 ? <div className="grid h-[240px] place-items-center text-xs text-muted-foreground">当前范围没有请求</div> : unavailable ? (
          <div className="flex h-[240px] flex-col items-center justify-center text-center"><div className="text-sm font-medium">该来源未上报此指标</div><Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => setMetric("requests")}>查看请求数趋势</Button></div>
        ) : (
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 18, right: 4, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
                <XAxis dataKey="label" axisLine={false} tickLine={false} fontSize={11} minTickGap={28} tickMargin={12} />
                <YAxis axisLine={false} tickLine={false} fontSize={11} width={48} tickMargin={8} domain={metric === "cacheRate" ? [0, 1] : [0, "auto"]} tickFormatter={(v: number) => metric === "cacheRate" ? `${Math.round(v * 100)}%` : formatCompact(v)} />
                <Tooltip content={<UsageTooltip metric={metric} />} cursor={{ fill: "var(--muted)", opacity: 0.35 }} />
                <Bar dataKey="value" fill="var(--chart-1)" radius={[5, 5, 2, 2]} maxBarSize={40} isAnimationActive={!reducedMotion} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}
