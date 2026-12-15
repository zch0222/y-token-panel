"use client";

import { useEffect, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatFirstToken, trendMetricValue } from "@/lib/usage-metrics";
import type { TrendGranularity, TrendPoint } from "@/lib/usage";

const granularityLabels: Record<TrendGranularity, string> = { minute: "自动 · 按分钟", hour: "自动 · 按小时", day: "自动 · 按日期" };

function PerfTooltip({ active, payload, caliber }: { active?: boolean; payload?: Array<{ payload: TrendPoint & { speedValue: number | null; ttftValue: number | null } }>; caliber: "precise" | "estimated" }) {
  if (!active || !payload?.[0]) return null;
  const point = payload[0].payload;
  return (
    <div className="min-w-52 rounded-lg border border-border bg-popover px-3.5 py-3 text-xs shadow-xl">
      <div className="mb-2 text-muted-foreground">{point.fullLabel}</div>
      <div className="flex justify-between gap-4"><span>输出速度</span><span className="font-medium tabular-nums">{point.speedValue === null ? "—" : `${point.speedValue.toFixed(1)} tok/s`}</span></div>
      <div className="mt-1 flex justify-between gap-4"><span>首 Token P50</span><span className="font-medium tabular-nums">{formatFirstToken(point.ttftValue, caliber === "estimated")}</span></div>
      <div className="mt-1 flex justify-between gap-4 text-muted-foreground"><span>请求数</span><span className="tabular-nums">{point.requests.toLocaleString("zh-CN")}</span></div>
    </div>
  );
}

export function PerformanceTrend({ data, caliber, granularity }: { data: TrendPoint[]; caliber: "precise" | "estimated"; granularity: TrendGranularity }) {
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const rows = data.map((point) => ({ ...point, speedValue: trendMetricValue(point, "speed", caliber), ttftValue: trendMetricValue(point, "firstToken", caliber) }));
  const empty = rows.every((point) => point.speedValue === null && point.ttftValue === null);
  return (
    <section className="panel min-w-0 overflow-hidden" aria-label="性能趋势">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-baseline gap-2"><h2 className="text-[15px] font-semibold">性能趋势</h2><span className="text-[11px] text-muted-foreground">{granularityLabels[granularity]}</span></div>
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground"><span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-[2px] bg-[var(--chart-1)]" />输出速度 tok/s</span><span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-[2px] bg-[var(--chart-2)]" />首 Token P50 s{caliber === "estimated" && " ≈"}</span></div>
      </header>
      <div className="px-4 pb-3 pt-4 sm:px-5">
        {empty ? <div className="grid h-[240px] place-items-center px-4 text-center text-xs text-muted-foreground">当前范围没有可计算速度或首 Token 的请求</div> : (
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 18, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
                <XAxis dataKey="label" axisLine={false} tickLine={false} fontSize={11} minTickGap={28} tickMargin={12} />
                <YAxis yAxisId="speed" axisLine={false} tickLine={false} fontSize={11} width={48} tickMargin={8} />
                <YAxis yAxisId="ttft" orientation="right" axisLine={false} tickLine={false} fontSize={11} width={42} tickMargin={8} tickFormatter={(v: number) => `${(v / 1000).toFixed(1)}s`} />
                <Tooltip content={<PerfTooltip caliber={caliber} />} />
                <Line yAxisId="speed" type="monotone" dataKey="speedValue" stroke="var(--chart-1)" strokeWidth={2.2} connectNulls={false} dot={rows.length <= 48 ? { r: 2.5 } : false} activeDot={{ r: 4 }} isAnimationActive={!reducedMotion} />
                <Line yAxisId="ttft" type="monotone" dataKey="ttftValue" stroke="var(--chart-2)" strokeWidth={2} connectNulls={false} dot={rows.length <= 48 ? { r: 2 } : false} activeDot={{ r: 4 }} isAnimationActive={!reducedMotion} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}
