"use client";

import { useState } from "react";
import { ArrowDown, ArrowRight, ArrowRightLeft, ArrowUp, ChartPie, MousePointer2 } from "lucide-react";
import { HarnessIcon } from "@/components/dashboard/harness-brand-icon";
import { SortableTableHead } from "@/components/dashboard/sortable-table-head";
import {
  EmptyAnalysis,
  ExportLogs,
  MetricSwitch,
  metricNames,
  metricText,
  metricValue,
  rankGroups,
  type AnalysisMetric,
} from "@/components/dashboard/analysis-metrics";
import { FIRST_TOKEN_HELP, SPEED_HELP } from "@/components/dashboard/usage-tables";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatUsdCost } from "@/lib/model-pricing";
import {
  formatCompact,
  formatPercent,
  formatTime,
  getHarnessLabel,
  type GroupDimension,
  type GroupStat,
  type HarnessId,
  type SortOrder,
  type UsageGroups,
} from "@/lib/usage";
import { cn } from "@/lib/utils";

const dimensions: Array<{ id: GroupDimension; label: string }> = [
  { id: "model", label: "模型" },
  { id: "project", label: "项目" },
  { id: "provider", label: "供应商" },
  { id: "harness", label: "Harness" },
];
const shareMetrics = ["tokens", "requests", "costUsd"] as const;
type ShareMetric = (typeof shareMetrics)[number];
const tableMetrics = ["requests", "tokens", "costUsd", "credits", "speed", "firstToken", "cacheRate", "successRate", "lastUsed"] as const;
const colors = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];
const otherColor = "var(--muted-foreground)";

function DimensionDistribution({
  groups,
  dimension,
  metric,
  active,
  onMetric,
  onSelect,
}: {
  groups: GroupStat[];
  dimension: GroupDimension;
  metric: ShareMetric;
  active?: string;
  onMetric: (metric: ShareMetric) => void;
  onSelect: (key: string) => void;
}) {
  const ranked = rankGroups(groups, metric);
  const total = ranked.reduce((sum, stat) => sum + (metricValue(stat, metric) ?? 0), 0);
  const top = ranked.filter((stat) => (metricValue(stat, metric) ?? 0) > 0).slice(0, 5);
  const rest = ranked.filter((stat) => !top.includes(stat));
  const slices = top.map((stat, index) => ({ name: stat.key, color: colors[index], fraction: total > 0 ? (metricValue(stat, metric) ?? 0) / total : 0 }));
  const remainder = rest.reduce((sum, stat) => sum + (metricValue(stat, metric) ?? 0), 0);
  if (remainder > 0) slices.push({ name: `其他 ${rest.length} 项`, color: otherColor, fraction: remainder / total });
  return (
    <section className="panel min-w-0 p-4 sm:p-5" aria-label={`${dimensions.find((item) => item.id === dimension)?.label}占比`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><ChartPie className="size-4 text-primary" />{dimensions.find((item) => item.id === dimension)?.label}占比</h2>
        <MetricSwitch label="占比指标" options={shareMetrics} value={metric} onChange={onMetric} />
      </div>
      {total > 0 ? (
        <div className="mt-5 grid items-center gap-5 sm:grid-cols-[150px_1fr] xl:grid-cols-1 2xl:grid-cols-[150px_1fr]">
          <div className="relative mx-auto aspect-square w-36">
            <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden="true">
              {slices.map((slice, index) => {
                const start = slices.slice(0, index).reduce((sum, item) => sum + item.fraction, 0);
                return <circle key={`${slice.name}-${index}`} cx="60" cy="60" r="49" fill="none" pathLength="100" stroke={slice.color} strokeWidth={slice.name === active ? 16 : 12} strokeDasharray={`${Math.max(0, slice.fraction * 100 - 0.35)} 100`} strokeDashoffset={-(start * 100 + 0.175)}><title>{slice.name} · {formatPercent(slice.fraction)}</title></circle>;
              })}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="max-w-24 truncate text-sm font-semibold" title={metric === "costUsd" ? formatUsdCost(total) : total.toLocaleString("zh-CN")}>{metric === "costUsd" ? formatUsdCost(total) : formatCompact(total)}</span>
              <span className="mt-1 text-[10px] text-muted-foreground">{metricNames[metric]}</span>
            </div>
          </div>
          <div className="min-w-0 space-y-1">
            {slices.map((slice, index) => (
              <button key={`${slice.name}-${index}`} type="button" disabled={index >= top.length} aria-pressed={active === slice.name} onClick={() => onSelect(slice.name)} className={cn("flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs enabled:hover:bg-muted disabled:cursor-default", active === slice.name && "bg-muted")}>
                <span className="size-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: slice.color }} />
                <span className="truncate" title={slice.name}>{slice.name}</span>
                <span className="ml-auto tabular-nums">{formatPercent(slice.fraction)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : <div className="grid min-h-44 place-items-center text-center text-xs text-muted-foreground">暂无可计算占比的{metricNames[metric]}</div>}
    </section>
  );
}

function DimensionProfile({ stat, dimension, onLogs }: { stat?: GroupStat; dimension: GroupDimension; onLogs: () => void }) {
  if (!stat) {
    return (
      <section className="panel flex min-h-64 flex-col items-center justify-center p-6 text-center" aria-label="选中项摘要">
        <MousePointer2 className="mb-3 size-7 text-muted-foreground/50" />
        <h2 className="text-sm font-medium">选择一行查看完整摘要</h2>
        <p className="mt-2 text-xs leading-5 text-muted-foreground">点击占比或排行行只更新这里；“查看日志”才会进入请求明细。</p>
      </section>
    );
  }
  const label = dimension === "harness" ? getHarnessLabel(stat.key as HarnessId) : stat.key;
  return (
    <section className="panel min-w-0 p-4 sm:p-5" aria-label="选中项摘要">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><h2 className="break-all text-[15px] font-semibold">{label}</h2><p className="mt-1 text-[11px] text-muted-foreground">最近使用 {formatTime(stat.lastUsed)}</p></div>
        <Button type="button" variant="outline" size="sm" onClick={onLogs}>查看日志 <ArrowRight /></Button>
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
        {(["requests", "tokens", "costUsd", "successRate", "cacheRate", "speed", "firstToken", "credits"] as const).map((metric) => (
          <div key={metric} title={metric === "speed" ? SPEED_HELP : metric === "firstToken" ? FIRST_TOKEN_HELP : undefined}>
            <dt className="text-xs text-muted-foreground">{metricNames[metric]}{metric === "firstToken" && "（越短越好）"}</dt>
            <dd className="mt-1.5 break-words text-sm font-semibold tabular-nums">{metricText(stat, metric)}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-5 border-t border-border/70 pt-3 text-xs text-muted-foreground">≈ 估算值 · — 未上报 · * 已定价部分下限</div>
    </section>
  );
}

function HarnessCompare({ groups }: { groups: GroupStat[] }) {
  const [leftKey, setLeftKey] = useState<string>();
  const [rightKey, setRightKey] = useState<string>();
  const left = groups.find((item) => item.key === leftKey);
  const right = groups.find((item) => item.key === rightKey);
  const picker = (side: "left" | "right") => {
    const value = side === "left" ? leftKey : rightKey;
    const setValue = side === "left" ? setLeftKey : setRightKey;
    return (
      <Select value={value ?? ""} onValueChange={(next) => next && setValue(next)}>
        <SelectTrigger aria-label={side === "left" ? "选择来源 A" : "选择来源 B"} className="h-10 w-full bg-card">
          <SelectValue placeholder={side === "left" ? "选择来源 A" : "选择来源 B"}>{value ? getHarnessLabel(value as HarnessId) : undefined}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {groups.map((item) => <SelectItem key={item.key} value={item.key} disabled={item.key === (side === "left" ? rightKey : leftKey)}><HarnessIcon id={item.key as HarnessId} size={24} />{getHarnessLabel(item.key as HarnessId)}</SelectItem>)}
        </SelectContent>
      </Select>
    );
  };
  return (
    <section className="panel p-4 sm:p-5" aria-label="Harness 指标对比">
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        {picker("left")}
        <Button type="button" variant="outline" size="icon-sm" aria-label="交换对比位置" disabled={!left && !right} onClick={() => { setLeftKey(rightKey); setRightKey(leftKey); }}><ArrowRightLeft /></Button>
        {picker("right")}
      </div>
      {left && right ? (
        <dl className="mt-6 space-y-4">
          {(["requests", "tokens", "speed", "firstToken", "cacheRate", "successRate"] as const).map((metric) => {
            const a = metricValue(left, metric);
            const b = metricValue(right, metric);
            const max = metric === "cacheRate" || metric === "successRate" ? 1 : Math.max(a ?? 0, b ?? 0);
            return (
              <div key={metric} className="grid grid-cols-[1fr_100px_1fr] items-center gap-3 text-xs">
                <div className="text-left"><div className="font-semibold">{metricText(left, metric)}</div><div className="mt-1 h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-chart-1" style={{ width: `${max > 0 && a !== null ? a / max * 100 : 0}%` }} /></div></div>
                <dt className="text-center text-muted-foreground">{metricNames[metric]}{metric === "firstToken" && " ↓"}</dt>
                <div className="text-right"><div className="font-semibold">{metricText(right, metric)}</div><div className="mt-1 h-1.5 rounded-full bg-muted"><div className="ml-auto h-full rounded-full bg-chart-2" style={{ width: `${max > 0 && b !== null ? b / max * 100 : 0}%` }} /></div></div>
              </div>
            );
          })}
        </dl>
      ) : <div className="grid min-h-32 place-items-center text-center text-xs text-muted-foreground">手动选择两个来源后开始对比</div>}
      <p className="mt-4 text-center text-[11px] text-muted-foreground">首字时间越短越好；其余指标按业务场景解读。</p>
    </section>
  );
}

export function AnalysisView({
  groups,
  dimension,
  onDimensionChange,
  onLogs,
  onExport,
}: {
  groups: UsageGroups;
  dimension: GroupDimension;
  onDimensionChange: (dimension: GroupDimension) => void;
  onLogs: (dimension: GroupDimension, key: string) => void;
  onExport: () => void;
}) {
  const [shareByDimension, setShareByDimension] = useState<Partial<Record<GroupDimension, ShareMetric>>>({});
  const [sortByDimension, setSortByDimension] = useState<Partial<Record<GroupDimension, { key: AnalysisMetric; order: SortOrder }>>>({});
  const [selectedByDimension, setSelectedByDimension] = useState<Partial<Record<GroupDimension, string>>>({});
  const [compareMode, setCompareMode] = useState(false);
  const current = groups[dimension];
  const share = shareByDimension[dimension] ?? (current.some((item) => item.hasTokens && item.tokens > 0) ? "tokens" : "requests");
  const sort = sortByDimension[dimension] ?? { key: "requests" as AnalysisMetric, order: "desc" as SortOrder };
  const selected = selectedByDimension[dimension];
  const profile = current.find((item) => item.key === selected);
  const sorted = rankGroups(current, sort.key, sort.order === "asc");
  const creditUnits = new Set(current.flatMap((item) => item.creditsByHarness.map((credit) => credit.harness))).size;
  const creditsSortDisabled = creditUnits > 1;
  const dimensionLabel = dimensions.find((item) => item.id === dimension)?.label ?? "维度";
  const setSort = (key: AnalysisMetric, order: SortOrder) => setSortByDimension((previous) => ({ ...previous, [dimension]: { key, order } }));
  const select = (key: string) => setSelectedByDimension((previous) => ({ ...previous, [dimension]: key }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70">
        <div role="tablist" aria-label="分析维度" className="flex gap-1">
          {dimensions.map((item, index) => (
            <button
              key={item.id}
              id={`analysis-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={dimension === item.id}
              aria-controls="analysis-panel"
              tabIndex={dimension === item.id ? 0 : -1}
              onClick={() => onDimensionChange(item.id)}
              onKeyDown={(event) => {
                let next = index;
                if (event.key === "ArrowRight") next = (index + 1) % dimensions.length;
                else if (event.key === "ArrowLeft") next = (index - 1 + dimensions.length) % dimensions.length;
                else if (event.key === "Home") next = 0;
                else if (event.key === "End") next = dimensions.length - 1;
                else return;
                event.preventDefault();
                onDimensionChange(dimensions[next].id);
                document.getElementById(`analysis-tab-${dimensions[next].id}`)?.focus();
              }}
              className={cn("relative min-h-11 px-4 text-sm", dimension === item.id ? "font-medium text-primary after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-primary" : "text-muted-foreground hover:text-foreground")}
            >{item.label}</button>
          ))}
        </div>
        {dimension === "harness" && <Button type="button" variant={compareMode ? "secondary" : "outline"} size="sm" onClick={() => setCompareMode(!compareMode)}>{compareMode ? "退出对比" : "对比模式"}</Button>}
      </div>

      {current.length === 0 ? <EmptyAnalysis /> : (
        <div id="analysis-panel" role="tabpanel" aria-labelledby={`analysis-tab-${dimension}`} className="space-y-5">
          {dimension === "harness" && compareMode && <HarnessCompare groups={current} />}
          <div className="grid items-stretch gap-5 xl:grid-cols-[minmax(280px,1fr)_minmax(0,2fr)]">
            <DimensionDistribution groups={current} dimension={dimension} metric={share} active={selected} onMetric={(metric) => setShareByDimension((previous) => ({ ...previous, [dimension]: metric }))} onSelect={select} />
            <DimensionProfile stat={profile} dimension={dimension} onLogs={() => selected && onLogs(dimension, selected)} />
          </div>

          <section className="panel overflow-hidden" aria-label={`${dimensionLabel}排名`}>
            <header className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3 sm:px-5">
              <h2 className="text-sm font-semibold">{dimensionLabel}排名 <span className="ml-1 text-xs font-normal text-muted-foreground">{current.length}</span></h2>
              <ExportLogs onExport={onExport} />
            </header>
            <div className="hidden md:block">
              <Table className="min-w-[1080px] text-xs tabular-nums">
                <TableHeader>
                  <TableRow className="bg-muted/20 hover:bg-muted/20">
                    <SortableTableHead label={dimensionLabel} sortKey="key" sort={sort.key} order={sort.order} onSort={setSort} defaultOrder="asc" className="pl-5" />
                    {tableMetrics.map((metric) => <SortableTableHead key={metric} label={metricNames[metric]} sortKey={metric} sort={sort.key} order={sort.order} onSort={setSort} align="right" defaultOrder={metric === "firstToken" ? "asc" : "desc"} disabled={metric === "credits" && creditsSortDisabled} title={metric === "credits" && creditsSortDisabled ? "混合 Credits 单位不同，不能合计排序" : metric === "speed" ? SPEED_HELP : metric === "firstToken" ? FIRST_TOKEN_HELP : undefined} />)}
                    <TableHead className="pr-5 text-right text-xs font-normal text-muted-foreground">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sorted.map((stat) => (
                    <TableRow
                      key={stat.key}
                      tabIndex={0}
                      aria-selected={selected === stat.key}
                      onClick={() => select(stat.key)}
                      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(stat.key); } }}
                      className={cn("cursor-pointer border-border/70 hover:bg-muted/40 focus-visible:bg-accent/50 focus-visible:outline-none", selected === stat.key && "bg-accent/50")}
                    >
                      <TableCell className="max-w-56 pl-5"><div className="flex items-center gap-2">{dimension === "harness" && <HarnessIcon id={stat.key as HarnessId} size={24} />}<span className="truncate font-medium" title={stat.key}>{dimension === "harness" ? getHarnessLabel(stat.key as HarnessId) : stat.key}</span></div></TableCell>
                      {tableMetrics.map((metric) => <TableCell key={metric} className={cn("text-right", sort.key === metric && "font-semibold text-primary")} title={metric === "tokens" && stat.hasTokens ? stat.tokens.toLocaleString("zh-CN") : undefined}>{metricText(stat, metric)}</TableCell>)}
                      <TableCell className="pr-5 text-right"><Button type="button" variant="ghost" size="sm" className="text-xs text-primary" onClick={(event) => { event.stopPropagation(); onLogs(dimension, stat.key); }}>查看日志</Button></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="md:hidden">
              <div className="flex items-center justify-end gap-2 border-b border-border/70 px-3 py-2">
                <Select value={sort.key} onValueChange={(key) => key && setSort(key as AnalysisMetric, key === "key" || key === "firstToken" ? "asc" : "desc")}>
                  <SelectTrigger size="sm" aria-label="分析排序字段" className="text-xs"><SelectValue>{metricNames[sort.key]}</SelectValue></SelectTrigger>
                  <SelectContent align="end"><SelectItem value="key">名称</SelectItem>{tableMetrics.map((metric) => <SelectItem key={metric} value={metric} disabled={metric === "credits" && creditsSortDisabled}>{metricNames[metric]}</SelectItem>)}</SelectContent>
                </Select>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={sort.order === "asc" ? "切换为降序" : "切换为升序"} onClick={() => setSort(sort.key, sort.order === "asc" ? "desc" : "asc")}>{sort.order === "asc" ? <ArrowUp /> : <ArrowDown />}</Button>
              </div>
              <div className="divide-y divide-border/70">
                {sorted.map((stat) => <article key={stat.key} className="p-4" onClick={() => select(stat.key)}><div className="flex items-center justify-between gap-3"><h3 className="min-w-0 break-all text-xs font-semibold">{dimension === "harness" ? getHarnessLabel(stat.key as HarnessId) : stat.key}</h3><Button type="button" variant="ghost" size="sm" className="shrink-0 text-xs text-primary" onClick={(event) => { event.stopPropagation(); onLogs(dimension, stat.key); }}>查看日志</Button></div><dl className="mt-3 grid grid-cols-3 gap-3 text-xs">{(["requests", "tokens", "costUsd"] as const).map((metric) => <div key={metric}><dt className="text-muted-foreground">{metricNames[metric]}</dt><dd className="mt-1 font-medium">{metricText(stat, metric)}</dd></div>)}</dl></article>)}
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
