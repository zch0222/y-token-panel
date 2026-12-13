"use client";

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
  onMetricChange?: (metric: MetricKey) => void;
  granularity: TrendGranularity;
  chartType: ChartType;
  onChartTypeChange: (type: ChartType) => void;
}

const granularityLabels: Record<TrendGranularity, string> = {
  minute: "按分钟",
  hour: "按小时",
  day: "按日期",
};

// 图例顺序与口径：成本/Credits 用品牌名，缓存命中率只在图例里出现（不占 KPI 卡位）。
const metricLegend: Array<{ key: MetricKey; label: string }> = [
  { key: "requests", label: "请求数" },
  { key: "tokens", label: "Tokens" },
  { key: "cost", label: "成本" },
  { key: "credits", label: "Credits" },
  { key: "cacheRate", label: "缓存命中率" },
];

const metricLabels: Record<MetricKey, string> = {
  cost: "估算成本",
  credits: "Credits",
  requests: "请求数",
  tokens: "Tokens",
  cacheRate: "缓存命中率",
};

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
    <div className="min-w-[168px] rounded-lg border border-border bg-popover px-3.5 py-3 shadow-[0_8px_24px_rgb(0_0_0/0.12)]">
      <div className="mb-2 text-xs text-muted-foreground">{point.fullLabel}</div>
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className="size-2 rounded-[2px] bg-[var(--chart-1)]" />
        <span>{metric === "credits" ? "计费 Credits" : metric === "cost" ? "估算成本（USD）" : metricLabels[metric]}</span>
        <span className="ml-auto pl-4 tabular-nums">{formatMetric(point[metric], metric)}</span>
      </div>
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
}: UsageChartProps) {
  // 不计费请求的报告值叠加在计费柱上方，让免费用量在趋势里可见。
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
      <XAxis
        dataKey="label"
        axisLine={false}
        tickLine={false}
        fontSize={11}
        minTickGap={28}
        tickMargin={12}
      />
      <YAxis
        axisLine={false}
        tickLine={false}
        fontSize={11}
        width={48}
        tickFormatter={axisFormatter}
        domain={metric === "cacheRate" ? [0, 1] : [0, "auto"]}
        tickMargin={8}
      />
      <Tooltip
        content={<ChartTooltip metric={metric} />}
        cursor={{ fill: "var(--muted)", opacity: 0.35 }}
      />
    </>
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 className="text-[15px] font-semibold">用量趋势 · {granularityLabels[granularity]}</h2>
        <div className="flex items-center gap-1">
          {metricLegend.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={metric === item.key}
              onClick={() => onMetricChange?.(item.key)}
              className={cn(
                "h-7 rounded-full px-2.5 text-xs transition-colors",
                metric === item.key
                  ? "bg-accent font-medium text-accent-foreground"
                  : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
          <span className="mx-1.5 h-4 w-px bg-border" aria-hidden="true" />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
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
            size="icon-xs"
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
        {showUnbilled && (
          <div className="mb-1 flex items-center gap-3 px-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-[2px] bg-[var(--chart-1)]" />
              计费
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-[2px] bg-[var(--chart-1)] opacity-35" />
              未计费
            </span>
          </div>
        )}
        <div className="h-[248px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            {chartType === "bar" ? (
              <BarChart data={data} margin={{ top: 18, right: 4, left: 0, bottom: 0 }}>
                {sharedAxes}
                <Bar
                  dataKey={metric}
                  stackId="value"
                  fill="var(--chart-1)"
                  radius={showUnbilled ? [0, 0, 2, 2] : [5, 5, 2, 2]}
                  maxBarSize={40}
                  animationDuration={450}
                />
                {showUnbilled && (
                  <Bar
                    dataKey="unbilledCredits"
                    stackId="value"
                    fill="var(--chart-1)"
                    fillOpacity={0.3}
                    radius={[5, 5, 0, 0]}
                    maxBarSize={40}
                    animationDuration={450}
                  />
                )}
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
                <Area
                  type="monotone"
                  dataKey={metric}
                  stackId="value"
                  stroke="var(--chart-1)"
                  strokeWidth={2.2}
                  fill="url(#usage-area)"
                  activeDot={{ r: 4, strokeWidth: 2, fill: "var(--card)" }}
                  animationDuration={450}
                />
                {showUnbilled && (
                  <Area
                    type="monotone"
                    dataKey="unbilledCredits"
                    stackId="value"
                    stroke="var(--chart-1)"
                    strokeOpacity={0.45}
                    strokeDasharray="4 3"
                    strokeWidth={1.6}
                    fill="var(--chart-1)"
                    fillOpacity={0.1}
                    activeDot={false}
                    animationDuration={450}
                  />
                )}
              </AreaChart>
            )}
          </ResponsiveContainer>
        </div>
      </div>
    </>
  );
}
