"use client";

import { useEffect, useState, type ReactNode } from "react";
import { BarChart3, LineChart } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatUsdCost } from "@/lib/model-pricing";
import {
  formatCompact,
  formatCredits,
  formatPercent,
  type MetricKey,
  type TrendGranularity,
  type TrendPoint,
} from "@/lib/usage";

export type ChartType = "bar" | "area";

interface UsageChartProps {
  data: TrendPoint[];
  metric: MetricKey;
  onMetricChange: (metric: MetricKey) => void;
  granularity: TrendGranularity;
  chartType: ChartType;
  onChartTypeChange: (type: ChartType) => void;
  emptyState?: ReactNode;
}

const granularityLabels: Record<TrendGranularity, string> = {
  minute: "自动 · 按分钟",
  hour: "自动 · 按小时",
  day: "自动 · 按日期",
};

const metricOptions: Array<{ key: MetricKey; label: string }> = [
  { key: "requests", label: "请求数" },
  { key: "tokens", label: "Tokens" },
  { key: "cost", label: "估算成本" },
  { key: "credits", label: "计费 Credits" },
  { key: "cacheRate", label: "缓存命中率" },
];

function formatMetric(value: number, metric: MetricKey): string {
  if (metric === "tokens") return `${Math.round(value).toLocaleString("zh-CN")} Tokens`;
  if (metric === "cost") return formatUsdCost(value);
  if (metric === "credits") return `${formatCredits(value)} Credits`;
  if (metric === "cacheRate") return formatPercent(value);
  return `${Math.round(value).toLocaleString("zh-CN")} 次请求`;
}

function ChartTooltip({
  active,
  payload,
  metric,
}: {
  active?: boolean;
  payload?: Array<{ payload: TrendPoint }>;
  metric: MetricKey;
}) {
  if (!active || !payload?.[0]) return null;
  const point = payload[0].payload;
  const showUnbilled = metric === "credits" && point.unbilledCredits > 0;
  return (
    <div className="min-w-[200px] rounded-lg border border-border bg-popover px-3.5 py-3 shadow-[0_8px_24px_rgb(0_0_0/0.12)]">
      <div className="mb-2 text-xs text-muted-foreground">{point.fullLabel}</div>
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className="size-2 rounded-[2px] bg-[var(--chart-1)]" />
        <span>{metric === "credits" ? "计费 Credits" : metricOptions.find((item) => item.key === metric)?.label}</span>
        <span className="ml-auto pl-4 tabular-nums">{formatMetric(point[metric], metric)}</span>
      </div>
      {metric === "tokens" && (
        <div className="mt-2 space-y-1 border-t border-border/60 pt-2 text-xs text-muted-foreground">
          <div className="flex justify-between gap-4"><span>输入</span><span className="tabular-nums">{point.inputTokens.toLocaleString("zh-CN")}</span></div>
          {point.outputTokens !== undefined && <div className="flex justify-between gap-4"><span>输出</span><span className="tabular-nums">{point.outputTokens.toLocaleString("zh-CN")}</span></div>}
        </div>
      )}
      {showUnbilled && (
        <div className="mt-1.5 flex items-center gap-2 text-sm text-muted-foreground">
          <span className="size-2 rounded-[2px] bg-[var(--chart-1)] opacity-35" />
          <span>未计费</span>
          <span className="ml-auto pl-4 tabular-nums">{formatMetric(point.unbilledCredits, metric)}</span>
        </div>
      )}
    </div>
  );
}

export function UsageChart({
  data,
  metric,
  onMetricChange,
  granularity,
  chartType,
  onChartTypeChange,
  emptyState,
}: UsageChartProps) {
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const showUnbilled = metric === "credits" && data.some((point) => point.unbilledCredits > 0);
  const axisFormatter = (value: number) => {
    if (metric === "cacheRate") return `${Math.round(value * 100)}%`;
    if (metric === "cost") return value >= 1 ? formatCompact(value) : value.toFixed(3);
    if (metric === "requests") return Math.round(value).toString();
    return formatCompact(value);
  };
  const sharedAxes = (
    <>
      <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
      <XAxis dataKey="label" axisLine={false} tickLine={false} fontSize={11} minTickGap={28} tickMargin={12} />
      <YAxis
        axisLine={false}
        tickLine={false}
        fontSize={11}
        width={48}
        tickFormatter={axisFormatter}
        domain={metric === "cacheRate" ? [0, 1] : [0, "auto"]}
        tickMargin={8}
      />
      <Tooltip content={<ChartTooltip metric={metric} />} cursor={{ fill: "var(--muted)", opacity: 0.35 }} />
    </>
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="text-[15px] font-semibold">用量趋势</h2>
          <span className="text-[11px] text-muted-foreground">{granularityLabels[granularity]}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Select value={metric} onValueChange={(next) => next && onMetricChange(next as MetricKey)}>
            <SelectTrigger size="sm" aria-label="趋势指标" className="h-8 border-border bg-card px-2.5 text-xs">
              <SelectValue>{metricOptions.find((item) => item.key === metric)?.label}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              {metricOptions.map((item) => <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <span className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="柱状图"
            aria-pressed={chartType === "bar"}
            onClick={() => onChartTypeChange("bar")}
            className={cn("text-muted-foreground", chartType === "bar" && "bg-muted text-foreground")}
          >
            <BarChart3 />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="面积图"
            aria-pressed={chartType === "area"}
            onClick={() => onChartTypeChange("area")}
            className={cn("text-muted-foreground", chartType === "area" && "bg-muted text-foreground")}
          >
            <LineChart />
          </Button>
        </div>
      </div>

      <div className="px-4 pb-3 pt-4 sm:px-5">
        {emptyState ? (
          <div className="flex h-[240px] flex-col items-center justify-center px-4 text-center">{emptyState}</div>
        ) : (
          <>
            {showUnbilled && (
              <div className="mb-1 flex items-center gap-3 px-1 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-[var(--chart-1)]" />计费</span>
                <span className="flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-[var(--chart-1)] opacity-35" />未计费</span>
              </div>
            )}
            <div className="h-[240px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                {chartType === "bar" ? (
                  <BarChart data={data} margin={{ top: 18, right: 4, left: 0, bottom: 0 }}>
                    {sharedAxes}
                    <Bar dataKey={metric} stackId="value" fill="var(--chart-1)" radius={showUnbilled ? [0, 0, 2, 2] : [5, 5, 2, 2]} maxBarSize={40} isAnimationActive={!reducedMotion} animationDuration={450} />
                    {showUnbilled && <Bar dataKey="unbilledCredits" stackId="value" fill="var(--chart-1)" fillOpacity={0.3} radius={[5, 5, 0, 0]} maxBarSize={40} isAnimationActive={!reducedMotion} animationDuration={450} />}
                  </BarChart>
                ) : (
                  <AreaChart data={data} margin={{ top: 18, right: 4, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="usage-area" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.42} />
                        <stop offset="95%" stopColor="var(--chart-1)" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    {sharedAxes}
                    <Area type="monotone" dataKey={metric} stackId="value" stroke="var(--chart-1)" strokeWidth={2.2} fill="url(#usage-area)" activeDot={{ r: 4, strokeWidth: 2, fill: "var(--card)" }} isAnimationActive={!reducedMotion} animationDuration={450} />
                    {showUnbilled && <Area type="monotone" dataKey="unbilledCredits" stackId="value" stroke="var(--chart-1)" strokeOpacity={0.45} strokeDasharray="4 3" strokeWidth={1.6} fill="var(--chart-1)" fillOpacity={0.1} activeDot={false} isAnimationActive={!reducedMotion} animationDuration={450} />}
                  </AreaChart>
                )}
              </ResponsiveContainer>
            </div>
          </>
        )}
      </div>
    </>
  );
}
