import { Download, FileClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { firstTokenCell } from "./usage-tables";
import { formatUsdCost } from "@/lib/model-pricing";
import { formatTokensPerSecond, getAggregateTokensPerSecond } from "@/lib/speed";
import { formatCompact, formatPercent, type GroupStat } from "@/lib/usage";
import { cn } from "@/lib/utils";

export const metricNames = {
  requests: "请求数",
  tokens: "Tokens",
  costUsd: "估算成本",
  speed: "输出速度",
  firstToken: "首字时间",
  cacheRate: "缓存命中率",
  successRate: "成功率",
};

export type AnalysisMetric = keyof typeof metricNames;

export function metricValue(stat: GroupStat, metric: AnalysisMetric): number | null {
  switch (metric) {
    case "tokens": return stat.hasTokens ? stat.tokens : null;
    case "costUsd": return stat.hasCost ? stat.costUsd : null;
    case "speed": return getAggregateTokensPerSecond(stat.speedOutputTokens, stat.speedDurationMs);
    case "firstToken": return stat.firstTokenMedianMs ?? stat.estFirstTokenMedianMs ?? null;
    case "cacheRate": return stat.cacheableInputTokens > 0 ? stat.cacheRate : null;
    default: return stat[metric];
  }
}

export function metricText(stat: GroupStat, metric: AnalysisMetric): string {
  const value = metricValue(stat, metric);
  if (value === null) return "—";
  switch (metric) {
    case "requests": return value.toLocaleString("zh-CN");
    case "tokens": return formatCompact(value);
    case "costUsd": return formatUsdCost(value) + (stat.unpricedRequests > 0 ? "*" : "");
    case "speed": return `≈ ${formatTokensPerSecond(value)} tok/s`;
    case "firstToken": {
      const first = firstTokenCell(stat);
      return first ? `${first.estimated ? "≈ " : ""}${first.text}` : "—";
    }
    default: return formatPercent(value);
  }
}

export function rankGroups(groups: GroupStat[], metric: AnalysisMetric, ascending = false) {
  return [...groups].sort((a, b) => {
    const left = metricValue(a, metric);
    const right = metricValue(b, metric);
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    return ascending ? left - right : right - left;
  });
}

export function MetricSwitch<T extends AnalysisMetric>({
  options, value, onChange, label,
}: { options: readonly T[]; value: T; onChange: (key: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 gap-0.5 rounded-lg bg-muted/80 p-1 text-xs">
      {options.map((key) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === value}
          onClick={() => onChange(key)}
          className={cn(
            "rounded-md px-2.5 py-1 transition-colors",
            key === value ? "bg-card font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {metricNames[key]}
        </button>
      ))}
    </div>
  );
}

export function ExportLogs({ onExport }: { onExport: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="text-xs text-muted-foreground" onClick={onExport}>
      <Download /> 导出请求 CSV
    </Button>
  );
}

export function EmptyAnalysis() {
  return (
    <div className="panel flex min-h-64 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
      <FileClock className="mb-1 size-8 opacity-50" strokeWidth={1.5} />
      <div className="text-sm">当前筛选范围暂无用量</div>
      <div className="text-xs">切换时间范围或清除筛选后再看看</div>
    </div>
  );
}
