"use client";

import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowRight, ArrowUp, CircleHelp, Database, ListFilter } from "lucide-react";
import { CreditBreakdown } from "@/components/dashboard/credit-breakdown";
import { HarnessIcon } from "@/components/dashboard/harness-brand-icon";
import { SortableTableHead } from "@/components/dashboard/sortable-table-head";
import { UsageChart, type ChartType } from "@/components/dashboard/usage-chart";
import { metricText, rankGroups, type AnalysisMetric } from "@/components/dashboard/analysis-metrics";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatUsdCost } from "@/lib/model-pricing";
import {
  formatCompact,
  formatCredits,
  formatPercent,
  getHarnessLabel,
  getTrendGranularity,
  type CreditBreakdownItem,
  type GroupStat,
  type HarnessId,
  type MetricKey,
  type SortOrder,
  type UsageQueryFilters,
  type UsageView,
} from "@/lib/usage";
import { cn } from "@/lib/utils";

interface OverviewPageProps {
  view: UsageView;
  filters: UsageQueryFilters;
  metric: MetricKey;
  chartType: ChartType;
  updating: boolean;
  onMetricChange: (metric: MetricKey) => void;
  onChartTypeChange: (type: ChartType) => void;
  onFiltersChange: (filters: UsageQueryFilters) => void;
  onSourceAnalysis: (id: HarnessId) => void;
  onAllSources: () => void;
  onModelLogs: (model: string) => void;
  onModelAnalysis: (model: string) => void;
}

function MetricCard({
  label,
  value,
  hint,
  detail,
  breakdown,
}: {
  label: string;
  value?: string;
  hint: string;
  detail: ReactNode;
  breakdown?: CreditBreakdownItem[];
}) {
  return (
    <section className="panel min-h-[112px] min-w-0 p-4 sm:p-5" aria-label={label}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {label}
        <Tooltip>
          <TooltipTrigger render={<button type="button" aria-label={`${label}口径说明`} className="inline-flex size-5 items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />}>
            <CircleHelp className="size-3.5 opacity-70" />
          </TooltipTrigger>
          <TooltipContent className="max-w-72 leading-5">{hint}</TooltipContent>
        </Tooltip>
      </div>
      {breakdown ? (
        <CreditBreakdown items={breakdown.slice(0, 2)} className="mt-2 font-mono text-sm font-semibold" />
      ) : (
        <div className="mt-2 break-words font-mono text-2xl font-semibold leading-[1.25] tracking-[-0.025em] tabular-nums sm:text-[30px] sm:leading-9">
          {value}
        </div>
      )}
      <div className="mt-1.5 text-[11px] leading-4 text-muted-foreground">{detail}</div>
    </section>
  );
}

function SourceRanking({
  groups,
  requests,
  onSelect,
  onAll,
}: {
  groups: GroupStat[];
  requests: number;
  onSelect: (id: HarnessId) => void;
  onAll: () => void;
}) {
  const ranked = rankGroups(groups, "requests");
  const top = ranked.slice(0, 5);
  const rest = ranked.slice(5);
  const restRequests = rest.reduce((sum, item) => sum + item.requests, 0);
  return (
    <section className="panel flex min-w-0 flex-col overflow-hidden" aria-labelledby="source-ranking-title">
      <header className="flex items-start justify-between gap-3 border-b border-border/70 px-4 py-3 sm:px-5">
        <div>
          <h2 id="source-ranking-title" className="text-[15px] font-semibold">来源排行</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">当前范围 · {requests.toLocaleString("zh-CN")} 条请求</p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onAll} className="-mr-2 h-7 text-xs text-muted-foreground">
          查看全部 <ArrowRight />
        </Button>
      </header>
      <div className="flex-1 divide-y divide-border/60 px-2 py-1">
        {top.length === 0 && <div className="grid h-full min-h-48 place-items-center text-xs text-muted-foreground">当前范围没有来源记录</div>}
        {top.map((stat) => {
          const id = stat.key as HarnessId;
          const ratio = requests > 0 ? stat.requests / requests : 0;
          return (
            <button
              key={stat.key}
              type="button"
              onClick={() => onSelect(id)}
              className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-lg px-2 py-2.5 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <HarnessIcon id={id} size={24} />
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium">{getHarnessLabel(id)}</span>
                  <span className="mt-0.5 block text-[10px] text-muted-foreground">{requests > 0 ? formatPercent(ratio) : "—"}</span>
                </span>
              </span>
              <span className="flex items-center gap-2 text-xs font-medium tabular-nums">
                {stat.requests.toLocaleString("zh-CN")}<ArrowRight className="size-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
              </span>
              <span className="col-span-full h-1.5 overflow-hidden rounded-full bg-muted">
                <span className="block h-full rounded-full bg-chart-1" style={{ width: `${Math.min(100, ratio * 100)}%` }} />
              </span>
            </button>
          );
        })}
        {rest.length > 0 && (
          <div className="flex items-center justify-between px-3 py-2.5 text-xs text-muted-foreground">
            <span>其他 {rest.length} 个来源</span><span className="tabular-nums">{restRequests.toLocaleString("zh-CN")} 条</span>
          </div>
        )}
      </div>
      <button type="button" onClick={onAll} className="flex min-h-10 items-center justify-between border-t border-border/70 px-4 text-xs text-primary sm:px-5">
        查看全部来源 <ArrowRight className="size-3.5" />
      </button>
    </section>
  );
}

type ModelSort = "requests" | "tokens" | "costUsd" | "successRate";
const modelSortOptions: Array<{ key: ModelSort; label: string }> = [
  { key: "requests", label: "请求数" },
  { key: "tokens", label: "Tokens" },
  { key: "costUsd", label: "估算成本" },
  { key: "successRate", label: "成功率" },
];

function TopModels({
  groups,
  onLogs,
  onAnalysis,
  onAll,
}: {
  groups: GroupStat[];
  onLogs: (model: string) => void;
  onAnalysis: (model: string) => void;
  onAll: () => void;
}) {
  const [sort, setSort] = useState<ModelSort>("requests");
  const [order, setOrder] = useState<SortOrder>("desc");
  const sorted = rankGroups(groups, sort, order === "asc").slice(0, 5);
  const changeSort = (key: ModelSort, nextOrder: SortOrder) => {
    setSort(key);
    setOrder(nextOrder);
  };
  return (
    <section className="panel overflow-hidden" aria-labelledby="top-models-title">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 id="top-models-title" className="text-[15px] font-semibold">
          重点模型 <span className="ml-1 text-xs font-normal text-muted-foreground">共 {groups.length} 个模型</span>
        </h2>
        <Button type="button" variant="ghost" size="sm" onClick={onAll} className="-mr-2 h-7 text-xs text-primary">
          查看完整分析 <ArrowRight />
        </Button>
      </header>
      <div className="flex items-center justify-end gap-2 border-b border-border/70 px-3 py-2 md:hidden">
        <ListFilter className="size-3.5 text-muted-foreground" />
        <Select value={sort} onValueChange={(key) => key && setSort(key as ModelSort)}>
          <SelectTrigger size="sm" aria-label="重点模型排序" className="border-transparent text-xs dark:bg-transparent">
            <SelectValue>{modelSortOptions.find((item) => item.key === sort)?.label}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end">{modelSortOptions.map((item) => <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={order === "asc" ? "切换为降序" : "切换为升序"} onClick={() => setOrder(order === "asc" ? "desc" : "asc")}>
          {order === "asc" ? <ArrowUp /> : <ArrowDown />}
        </Button>
      </div>
      <div className="hidden md:block">
        <Table className="table-fixed tabular-nums">
          <TableHeader>
            <TableRow className="bg-muted/20 hover:bg-muted/20">
              <TableHead className="w-[30%] pl-5 text-xs font-normal text-muted-foreground">模型</TableHead>
              {modelSortOptions.map((item) => (
                <SortableTableHead key={item.key} label={item.label} sortKey={item.key} sort={sort} order={order} onSort={changeSort} align="right" />
              ))}
              <TableHead className="w-24 pr-5 text-right text-xs font-normal text-muted-foreground">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.length === 0 ? (
              <TableRow><TableCell colSpan={6} className="h-40 text-center text-xs text-muted-foreground">当前范围没有模型记录</TableCell></TableRow>
            ) : sorted.map((stat) => (
              <TableRow key={stat.key} className="border-border/70">
                <TableCell className="truncate pl-5 font-mono text-xs font-medium" title={stat.key}>{stat.key}</TableCell>
                {modelSortOptions.map((item) => (
                  <TableCell key={item.key} className={cn("text-right text-xs", item.key === sort && "font-medium text-foreground")} title={item.key === "tokens" && stat.hasTokens ? stat.tokens.toLocaleString("zh-CN") : undefined}>
                    {metricText(stat, item.key as AnalysisMetric)}
                  </TableCell>
                ))}
                <TableCell className="pr-5 text-right text-xs whitespace-nowrap">
                  <button type="button" onClick={() => onLogs(stat.key)} className="text-primary hover:underline">日志</button>
                  <span className="mx-1.5 text-border">·</span>
                  <button type="button" onClick={() => onAnalysis(stat.key)} className="text-primary hover:underline">分析</button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="divide-y divide-border/70 md:hidden">
        {sorted.map((stat) => (
          <article key={stat.key} className="p-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="min-w-0 break-all font-mono text-xs font-semibold">{stat.key}</h3>
              <button type="button" onClick={() => onLogs(stat.key)} className="inline-flex min-h-8 shrink-0 items-center text-xs text-primary">查看日志 <ArrowRight className="ml-1 size-3" /></button>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-xs">
              {modelSortOptions.map((item) => <div key={item.key}><dt className="text-muted-foreground">{item.label}</dt><dd className="mt-1 font-medium tabular-nums">{metricText(stat, item.key)}</dd></div>)}
            </dl>
          </article>
        ))}
      </div>
      <button type="button" onClick={onAll} className="flex min-h-11 w-full items-center justify-between border-t border-border/70 px-4 text-xs text-primary sm:px-5">
        共 {groups.length} 个模型 · 查看完整分析 <ArrowRight className="size-3.5" />
      </button>
    </section>
  );
}

export function OverviewPage({
  view,
  filters,
  metric,
  chartType,
  updating,
  onMetricChange,
  onChartTypeChange,
  onFiltersChange,
  onSourceAnalysis,
  onAllSources,
  onModelLogs,
  onModelAnalysis,
}: OverviewPageProps) {
  const { summary } = view;
  const failures = summary.requests - Math.round(summary.requests * summary.successRate);
  let emptyState: ReactNode;
  if (summary.requests === 0) {
    emptyState = (
      <>
        <Database className="mb-3 size-7 text-muted-foreground/50" />
        <h3 className="text-sm font-medium">当前范围没有请求</h3>
        <p className="mt-1.5 text-xs text-muted-foreground">可以查看全部历史，或移除一个筛选条件。</p>
        <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => onFiltersChange({ ...filters, range: "all", start: undefined, end: undefined })}>查看全部时间</Button>
      </>
    );
  } else if (metric === "credits" && summary.mixedCreditUnits) {
    const first = summary.creditsByHarness[0];
    emptyState = (
      <>
        <CircleHelp className="mb-3 size-7 text-muted-foreground/50" />
        <h3 className="text-sm font-medium">不同 Harness 的 Credits 单位不同</h3>
        <p className="mt-1.5 max-w-sm text-xs leading-5 text-muted-foreground">混合来源不能绘制合计趋势，请选择单个 Harness。</p>
        {first && <Button type="button" size="sm" className="mt-4" onClick={() => onFiltersChange({ ...filters, harness: first.harness })}>仅查看 {first.label}</Button>}
      </>
    );
  } else if (
    (metric === "tokens" && !summary.hasTokens) ||
    (metric === "cost" && !summary.hasCost) ||
    (metric === "credits" && !summary.hasCredit) ||
    (metric === "cacheRate" && summary.cacheableInputTokens === 0)
  ) {
    emptyState = (
      <>
        <CircleHelp className="mb-3 size-7 text-muted-foreground/50" />
        <h3 className="text-sm font-medium">该来源未上报此指标</h3>
        <p className="mt-1.5 text-xs text-muted-foreground">未上报不等于 0，可切换到其他已提供指标。</p>
        <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => onMetricChange("requests")}>查看请求数趋势</Button>
      </>
    );
  }

  return (
    <div className={cn("space-y-5", updating && "opacity-[0.92]")}>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <MetricCard
          label="请求数"
          value={summary.requests.toLocaleString("zh-CN")}
          detail={summary.requests > 0 ? `成功率 ${formatPercent(summary.successRate)} · 失败 ${failures}` : "当前范围无请求"}
          hint="按上游请求 ID 去重后的本地模型调用次数。"
        />
        <MetricCard
          label="总 Tokens"
          value={summary.hasTokens ? formatCompact(summary.tokens) : "— 未上报"}
          detail={summary.hasTokens ? `↑ ${formatCompact(summary.inputTokens)} 输入 · ↓ ${formatCompact(summary.outputTokens)} 输出` : "当前来源未提供 Token 用量"}
          hint="按各 Harness 的输入与缓存语义归一统计，不重复计数；未上报不以 0 替代。"
        />
        <MetricCard
          label="估算成本"
          value={summary.hasCost ? `≈ ${formatUsdCost(summary.costUsd, true)}` : "— 未定价"}
          detail={summary.unpricedRequests > 0 ? `* ${summary.unpricedRequests} 条未定价 · 已定价部分下限` : "全部命中本地价格表"}
          hint="按本地模型价格目录与 Token 用量估算的美元成本，不是供应商账单。"
        />
        <MetricCard
          label="计费 Credits"
          value={summary.mixedCreditUnits ? undefined : summary.hasCredit ? formatCredits(summary.credits, true) : "— 未上报"}
          breakdown={summary.mixedCreditUnits ? summary.creditsByHarness : undefined}
          detail={summary.mixedCreditUnits ? (
            <button type="button" onClick={onAllSources} className="text-primary">单位不同 · 查看来源明细</button>
          ) : summary.unbilledCredits > 0 ? `另有 ${formatCredits(summary.unbilledCredits)} 未计费` : "未计费报告值不计入"}
          hint="只计入服务端标记为计费的请求；不同 Harness 的 Credits 单位不同，混合来源分列显示。"
        />
      </div>

      <div className="grid items-stretch gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(300px,1fr)]">
        <section className="panel min-w-0 overflow-hidden" aria-label="用量趋势" aria-busy={updating}>
          <UsageChart
            data={view.trend}
            metric={metric}
            onMetricChange={onMetricChange}
            granularity={getTrendGranularity(filters.range, filters.start, filters.end)}
            chartType={chartType}
            onChartTypeChange={onChartTypeChange}
            emptyState={emptyState}
          />
        </section>
        <SourceRanking groups={view.groups.harness} requests={summary.requests} onSelect={onSourceAnalysis} onAll={onAllSources} />
      </div>

      <TopModels
        groups={view.groups.model}
        onLogs={onModelLogs}
        onAnalysis={onModelAnalysis}
        onAll={() => onModelAnalysis("all")}
      />
    </div>
  );
}
