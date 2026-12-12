import { useRef, useState } from "react";
import { ArrowDown, ArrowRight, ArrowUp, ChartPie, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CreditBreakdown } from "./credit-breakdown";
import { FIRST_TOKEN_HELP, SPEED_HELP } from "./usage-tables";
import {
  EmptyAnalysis,
  ExportLogs,
  MetricSwitch,
  metricNames,
  metricText,
  metricValue,
  rankGroups,
  type AnalysisMetric,
} from "./analysis-metrics";
import { formatUsdCost } from "@/lib/model-pricing";
import { formatCompact, formatCredits, formatPercent, formatTime, type GroupStat } from "@/lib/usage";
import { cn } from "@/lib/utils";

const shareMetrics = ["tokens", "requests", "costUsd"] as const;
type ShareMetric = (typeof shareMetrics)[number];
const colors = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];
const otherColor = "var(--muted-foreground)";

function ModelDistribution({
  ranked, metric, onMetric, active, onSelect,
}: {
  ranked: GroupStat[];
  metric: ShareMetric;
  onMetric: (metric: ShareMetric) => void;
  active: string;
  onSelect: (model: string) => void;
}) {
  const positive = ranked.filter((stat) => (metricValue(stat, metric) ?? 0) > 0);
  const total = positive.reduce((sum, stat) => sum + (metricValue(stat, metric) ?? 0), 0);
  const totalLabel = metric === "costUsd"
    ? total >= 1_000 ? `$${formatCompact(total)}` : formatUsdCost(total)
    : formatCompact(total);
  const top = positive.slice(0, colors.length);
  const rest = positive.slice(colors.length);
  const slices = top.map((stat, index) => ({
    name: stat.key,
    color: colors[index],
    fraction: (metricValue(stat, metric) ?? 0) / total,
  }));
  if (rest.length) {
    const remainder = rest.reduce((sum, stat) => sum + (metricValue(stat, metric) ?? 0), 0);
    slices.push({ name: `其他 ${rest.length} 个模型`, color: otherColor, fraction: remainder / total });
  }
  return (
    <section className="panel @container/share flex min-w-0 flex-col p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ChartPie className="size-4 text-primary" /> 模型占比
        </h2>
        <MetricSwitch label="占比指标" options={shareMetrics} value={metric} onChange={onMetric} />
      </div>
      {total > 0 ? (
        <div className="mt-4 grid flex-1 items-center gap-4 @min-[400px]/share:grid-cols-[36%_1fr]">
          <div className="relative mx-auto aspect-square w-full max-w-40 @lg/share:max-w-[188px]">
            <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden="true">
              {slices.map(({ name, color, fraction }, index) => {
                const start = slices.slice(0, index).reduce((sum, item) => sum + item.fraction, 0);
                const gap = slices.length > 1 ? Math.min(0.005, fraction / 4) : 0;
                return (
                  <circle
                    key={index}
                    cx="60" cy="60" r="49" fill="none" pathLength="100"
                    stroke={color} strokeWidth={name === active ? 16 : 12}
                    strokeDasharray={`${(fraction - gap) * 100} 100`}
                    strokeDashoffset={-(start + gap / 2) * 100}
                    className={cn("transition-[stroke-width]", index < top.length && "cursor-pointer hover:stroke-[16]")}
                    onClick={index < top.length ? () => onSelect(name) : undefined}
                  >
                    <title>{name} · {formatPercent(fraction)}</title>
                  </circle>
                );
              })}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <div className={cn("font-semibold tracking-tight", totalLabel.length > 7 ? "text-sm" : "text-lg @lg/share:text-xl")} title={metric === "costUsd" ? formatUsdCost(total) : total.toLocaleString("zh-CN")}>
                {totalLabel}
              </div>
              <span className="text-[11px] text-muted-foreground">{metric === "costUsd" ? "已定价部分" : metricNames[metric]}</span>
            </div>
          </div>
          <div className="min-w-0 space-y-0.5">
            {slices.map(({ name, color, fraction }, index) => (
              <button
                type="button"
                key={index}
                disabled={index >= top.length}
                aria-pressed={active === name}
                onClick={() => onSelect(name)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors enabled:hover:bg-muted disabled:cursor-default",
                  active === name && "bg-muted/80",
                )}
              >
                <span className="size-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: color }} />
                <span className="truncate" title={name}>{name}</span>
                <span className="ml-auto font-medium">{fraction < 0.0005 ? "<0.1%" : formatPercent(fraction)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="grid min-h-44 flex-1 place-items-center text-center text-xs text-muted-foreground">
          暂无可计算占比的{metricNames[metric]}，可切换到请求数
        </div>
      )}
    </section>
  );
}

function ModelProfile({ stat, color, onLogs }: { stat: GroupStat; color: string; onLogs: () => void }) {
  return (
    <section className="panel flex min-w-0 flex-col justify-between gap-5 p-4 sm:p-5" aria-label="模型详情">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-start gap-2 text-[15px] font-semibold">
            <span className="mt-1.5 size-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: color }} />
            <span className="break-all">{stat.key}</span>
          </h2>
          <div className="mt-1.5 text-[11px] text-muted-foreground">最近使用 {formatTime(stat.lastUsed)}</div>
        </div>
        <Button variant="ghost" size="sm" className="-mr-2 text-xs text-accent-foreground" onClick={onLogs}>
          查看日志 <ArrowRight />
        </Button>
      </div>
      <dl className="grid grid-cols-3 gap-x-3 gap-y-4 text-xs">
        {(["requests", "tokens", "costUsd", "speed", "firstToken", "successRate"] as const).map((metric) => (
          <div key={metric} title={metric === "speed" ? SPEED_HELP : metric === "firstToken" ? FIRST_TOKEN_HELP : undefined}>
            <dt className="text-muted-foreground">{metricNames[metric]}</dt>
            <dd className="mt-1 font-semibold @lg:text-sm">{metricText(stat, metric)}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-2 border-t border-border/70 pt-3 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">缓存命中率</span>
          <span className="font-medium">{metricText(stat, "cacheRate")}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-chart-3" style={{ width: formatPercent(stat.cacheRate) }} />
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>缓存读取 {stat.hasTokens ? formatCompact(stat.cacheReadTokens) : "—"}</span>
          <span>可缓存输入 {stat.hasTokens ? formatCompact(stat.cacheableInputTokens) : "—"}</span>
        </div>
      </div>
      {stat.hasCredit && (
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
          <span className="text-muted-foreground">计费 Credits</span>
          {stat.mixedCreditUnits ? (
            <CreditBreakdown items={stat.creditsByHarness} />
          ) : (
            <span>{formatCredits(stat.credits)}{stat.unbilledCredits > 0 && ` · 另有 ${formatCredits(stat.unbilledCredits)} 未计费`}</span>
          )}
        </div>
      )}
    </section>
  );
}

const columns = ["requests", "tokens", "costUsd", "speed", "firstToken", "cacheRate", "successRate"] as const;

export function ModelAnalysisView({
  groups, onLogs, onExport,
}: { groups: GroupStat[]; onLogs: (model: string) => void; onExport: () => void }) {
  const [shareChoice, setShare] = useState<ShareMetric>();
  const [sortChoice, setSort] = useState<{ metric: AnalysisMetric; ascending: boolean }>();
  const [selected, setSelected] = useState<string>();
  const profile = useRef<HTMLDivElement>(null);
  if (!groups.length) return <EmptyAnalysis />;

  const share = shareChoice ?? (groups.some((item) => item.hasTokens && item.tokens > 0) ? "tokens" : "requests");
  const sort = sortChoice ?? { metric: share, ascending: false };
  const ranked = rankGroups(groups, share);
  const active = ranked.find((item) => item.key === selected) ?? ranked[0];
  const sorted = share === sort.metric && !sort.ascending ? ranked : rankGroups(groups, sort.metric, sort.ascending);
  const top = ranked.slice(0, colors.length);
  const colorOf = (item: GroupStat) => colors[top.indexOf(item)] ?? otherColor;
  const selectModel = (key: string) => {
    setSelected(key);
    profile.current?.scrollIntoView({ block: "nearest" });
  };
  const unpriced = groups.reduce((sum, stat) => sum + stat.unpricedRequests, 0);
  return (
    <div className="@container space-y-4 tabular-nums">
      <div className="grid gap-4 @4xl:grid-cols-[1.22fr_1fr]">
        <ModelDistribution
          ranked={ranked} metric={share} active={active.key} onSelect={selectModel}
          onMetric={(metric) => {
            setShare(metric);
            setSort({ metric, ascending: false });
          }}
        />
        <div ref={profile} className="grid min-w-0 scroll-m-4">
          <ModelProfile stat={active} color={colorOf(active)} onLogs={() => onLogs(active.key)} />
        </div>
      </div>
      <section className="panel overflow-hidden" aria-label="模型排名">
        <div className="flex items-center justify-between border-b px-4 py-3 sm:px-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <SlidersHorizontal className="size-4 text-muted-foreground" /> 模型排名
            <span className="text-xs font-normal text-muted-foreground">{groups.length}</span>
          </h2>
          <ExportLogs onExport={onExport} />
        </div>
        <Table className="table-fixed text-xs @min-[720px]:table-auto">
          <TableHeader>
            <TableRow className="bg-muted/20 hover:bg-muted/20">
              <TableHead className="pl-4 font-normal text-muted-foreground sm:pl-5">模型</TableHead>
              <TableHead className="w-[144px] pr-4 @min-[720px]:hidden" aria-sort={sort.ascending ? "ascending" : "descending"}>
                <div className="flex items-center justify-end gap-1">
                  <Select
                    value={sort.metric}
                    onValueChange={(metric) => metric && setSort({ metric, ascending: metric === "firstToken" })}
                  >
                    <SelectTrigger size="sm" aria-label="模型排名指标" className="border-transparent bg-transparent px-1 text-xs dark:bg-transparent">
                      <SelectValue>{metricNames[sort.metric]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent align="end">
                      {columns.map((metric) => <SelectItem key={metric} value={metric}>{metricNames[metric]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button
                    size="icon-xs" variant="ghost" aria-label={sort.ascending ? "切换为降序" : "切换为升序"}
                    onClick={() => setSort({ ...sort, ascending: !sort.ascending })}
                  >
                    {sort.ascending ? <ArrowUp /> : <ArrowDown />}
                  </Button>
                </div>
              </TableHead>
              {columns.map((metric) => (
                <TableHead
                  key={metric}
                  aria-sort={metric !== sort.metric ? "none" : sort.ascending ? "ascending" : "descending"}
                  className="hidden text-right font-normal text-muted-foreground last:pr-5 @min-[720px]:table-cell @5xl:px-4"
                  title={metric === "speed" ? SPEED_HELP : metric === "firstToken" ? FIRST_TOKEN_HELP : undefined}
                >
                  <button
                    type="button"
                    onClick={() => setSort({ metric, ascending: metric === sort.metric ? !sort.ascending : metric === "firstToken" })}
                    className={cn("inline-flex items-center gap-1 hover:text-foreground", metric === sort.metric && "text-foreground")}
                  >
                    {metricNames[metric]}
                    {metric === sort.metric && (sort.ascending ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
                  </button>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((item, index) => (
              <TableRow
                key={item.key}
                onClick={() => selectModel(item.key)}
                className={cn("cursor-pointer border-border/70 hover:bg-muted/50", active === item && "bg-primary/[0.065]")}
              >
                <TableCell className="pl-4 sm:pl-5">
                  <button
                    type="button"
                    aria-pressed={active === item}
                    title={item.key}
                    className="flex max-w-full items-center gap-2.5 py-1.5 text-left @min-[720px]:max-w-[174px] @4xl:max-w-[215px] @6xl:max-w-[320px]"
                  >
                    <span className="w-4 shrink-0 text-muted-foreground">{index + 1}</span>
                    <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: colorOf(item) }} />
                    <span className="truncate font-medium">{item.key}</span>
                  </button>
                </TableCell>
                {columns.map((metric) => (
                  <TableCell
                    key={metric}
                    title={metric === "tokens" && item.hasTokens ? item.tokens.toLocaleString("zh-CN") : undefined}
                    className={cn(
                      "text-right last:pr-5 @5xl:px-4",
                      metric === sort.metric ? "@max-[720px]:pr-5" : "hidden @min-[720px]:table-cell",
                      metric === sort.metric && "font-semibold",
                      metric === "successRate" && (item.successRate >= 0.99 ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"),
                    )}
                  >
                    {metric === "cacheRate" && item.cacheableInputTokens > 0 && (
                      <span className="mr-2 hidden h-1.5 w-12 overflow-hidden rounded-full bg-muted align-middle @5xl:inline-block">
                        <span className="block h-full rounded-full bg-chart-3" style={{ width: formatPercent(item.cacheRate) }} />
                      </span>
                    )}
                    {metricText(item, metric)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {unpriced > 0 && <p className="border-t px-5 py-3 text-xs text-muted-foreground">* 估算成本仅含已定价部分，另有 {unpriced.toLocaleString("zh-CN")} 条请求未定价。</p>}
      </section>
    </div>
  );
}
