"use client";

import { useEffect, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { PerformanceGranularity } from "@/lib/dashboard-url";
import { fetchUsageTrend } from "@/lib/usage-api";
import { formatFirstToken, trendMetricValue } from "@/lib/usage-metrics";
import type { TrendGranularity, TrendPoint, UsageQueryFilters } from "@/lib/usage";

const autoGranularityLabels: Record<TrendGranularity, string> = { minute: "按分钟", hour: "按小时", day: "按日期" };
const granularityOptions: Array<{ value: PerformanceGranularity; label: string }> = [
  { value: "auto", label: "自动" },
  { value: "minute", label: "按分钟" },
  { value: "hour", label: "按小时" },
  { value: "day", label: "按日期" },
];
const scaleLabels: Record<TrendGranularity, string> = { minute: "按分钟", hour: "按小时", day: "按日期" };

type TrendRequestState =
  | { key: string; status: "ready"; trend: TrendPoint[] }
  | { key: string; status: "error"; message: string };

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

export function PerformanceTrend({
  data,
  caliber,
  autoGranularity,
  granularitySetting,
  onGranularityChange,
  filters,
  dataRevision,
}: {
  data: TrendPoint[];
  caliber: "precise" | "estimated";
  autoGranularity: TrendGranularity;
  granularitySetting: PerformanceGranularity;
  onGranularityChange: (granularity: PerformanceGranularity) => void;
  filters: UsageQueryFilters;
  dataRevision: number;
}) {
  const [reducedMotion, setReducedMotion] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [requestState, setRequestState] = useState<TrendRequestState | null>(null);
  const override = granularitySetting !== "auto";
  const requestKey = override
    ? JSON.stringify([
        filters.range, filters.start ?? null, filters.end ?? null, filters.harness, filters.project,
        filters.provider, filters.model, filters.billing, granularitySetting, dataRevision, reloadToken,
      ])
    : null;

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (requestKey === null || granularitySetting === "auto") return;
    const controller = new AbortController();
    void fetchUsageTrend(filters, granularitySetting, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setRequestState({ key: requestKey, status: "ready", trend: result.trend });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setRequestState({
          key: requestKey,
          status: "error",
          message: error instanceof Error ? error.message : "读取趋势数据失败",
        });
      },
    );
    return () => controller.abort();
  }, [requestKey, granularitySetting, filters]);

  const current = requestKey !== null && requestState?.key === requestKey ? requestState : null;
  const loading = override && current === null;
  const error = override && current?.status === "error" ? current.message : null;
  const source = !override ? data : current?.status === "ready" ? current.trend : [];
  const rows = source.map((point) => ({ ...point, speedValue: trendMetricValue(point, "speed", caliber), ttftValue: trendMetricValue(point, "firstToken", caliber) }));
  const empty = rows.every((point) => point.speedValue === null && point.ttftValue === null);
  const speedVisible = rows.filter((point) => point.speedValue !== null).length;
  const ttftVisible = rows.filter((point) => point.ttftValue !== null).length;
  // 分钟刻度下连续有数据的桶可能很少：只要有效点不多，就显示圆点标记，避免稀疏数据在关闭圆点后不可见。
  const speedDot = rows.length <= 48 ? { r: 2.5 } : speedVisible > 0 && speedVisible <= 120 ? { r: 1.8 } : false;
  const ttftDot = rows.length <= 48 ? { r: 2 } : ttftVisible > 0 && ttftVisible <= 120 ? { r: 1.8 } : false;

  return (
    <section className="panel min-w-0 overflow-hidden" aria-label="性能趋势">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-[15px] font-semibold">性能趋势</h2>
          <Select value={granularitySetting} onValueChange={(next) => next && onGranularityChange(next as PerformanceGranularity)}>
            <SelectTrigger size="sm" aria-label="性能趋势刻度" className="h-7 border-border/70 bg-card px-2 text-[11px] text-muted-foreground"><SelectValue>{granularitySetting === "auto" ? `自动 · ${autoGranularityLabels[autoGranularity]}` : scaleLabels[granularitySetting]}</SelectValue></SelectTrigger>
            <SelectContent align="start">{granularityOptions.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground"><span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-[2px] bg-[var(--chart-1)]" />输出速度 tok/s</span><span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-[2px] bg-[var(--chart-2)]" />首 Token P50 s{caliber === "estimated" && " ≈"}</span></div>
      </header>
      <div className="px-4 pb-3 pt-4 sm:px-5">
        {loading ? (
          <div className="grid h-[240px] place-items-center px-4 text-center text-xs text-muted-foreground" role="status">正在加载{scaleLabels[granularitySetting]}趋势…</div>
        ) : error ? (
          <div className="flex h-[240px] flex-col items-center justify-center gap-3 px-4 text-center text-xs text-muted-foreground" role="alert">
            <span>{error}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setReloadToken((value) => value + 1)}>重试</Button>
          </div>
        ) : empty ? <div className="grid h-[240px] place-items-center px-4 text-center text-xs text-muted-foreground">当前范围没有可计算速度或首 Token 的请求</div> : (
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 18, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
                <XAxis dataKey="label" axisLine={false} tickLine={false} fontSize={11} minTickGap={28} tickMargin={12} />
                <YAxis yAxisId="speed" axisLine={false} tickLine={false} fontSize={11} width={48} tickMargin={8} />
                <YAxis yAxisId="ttft" orientation="right" axisLine={false} tickLine={false} fontSize={11} width={42} tickMargin={8} tickFormatter={(v: number) => `${(v / 1000).toFixed(1)}s`} />
                <Tooltip content={<PerfTooltip caliber={caliber} />} />
                <Line yAxisId="speed" type="monotone" dataKey="speedValue" stroke="var(--chart-1)" strokeWidth={2.2} connectNulls={false} dot={speedDot} activeDot={{ r: 4 }} isAnimationActive={!reducedMotion} />
                <Line yAxisId="ttft" type="monotone" dataKey="ttftValue" stroke="var(--chart-2)" strokeWidth={2} connectNulls={false} dot={ttftDot} activeDot={{ r: 4 }} isAnimationActive={!reducedMotion} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}
