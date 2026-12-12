import { Activity, ArrowDown, ChevronRight, Download, Search, X } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { HarnessIcon } from "./harness-switcher";
import {
  EmptyRow,
  RequestPagination,
  requestFirstTokenCell,
  useRequestDetail,
  type LogPageProps,
} from "./usage-tables";
import { formatUsdCost } from "@/lib/model-pricing";
import { formatEstimatedTokensPerSecond } from "@/lib/speed";
import {
  formatCompact,
  formatCredits,
  formatPercent,
  formatTime,
  getHarnessLabel,
  type LogFilters,
  type TrendPoint,
  type UsageRecord,
  type UsageSummary,
} from "@/lib/usage";
import { cn } from "@/lib/utils";

function RequestActivity({ summary, trend }: { summary: UsageSummary; trend: TrendPoint[] }) {
  const successful = Math.round(summary.requests * summary.successRate);
  const failed = summary.requests - successful;
  return (
    <section className="panel mb-4 grid items-center gap-4 px-4 py-4 tabular-nums sm:px-5 md:grid-cols-[auto_1fr] md:gap-7">
      <div className="flex flex-wrap items-center justify-between gap-5 md:gap-8 md:border-r md:pr-7">
        <div>
          <h2 className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Activity className="size-4 text-primary" /> 请求总数
          </h2>
          <div className="mt-1 text-[26px] font-semibold tracking-tight">{summary.requests.toLocaleString("zh-CN")}</div>
          <div className="text-xs text-muted-foreground">
            成功率 <span className="ml-1 text-foreground">{summary.requests ? formatPercent(summary.successRate) : "—"}</span>
          </div>
        </div>
        <div className="grid grid-cols-[auto_auto] items-center gap-x-5 gap-y-2.5 text-xs">
          {([["成功", successful], ["失败", failed]] as const).map(([label, count]) => (
            <div key={label} className="contents">
              <span className="flex items-center gap-2 text-muted-foreground">
                <span className={cn("size-2 rounded-full", label === "成功" ? "bg-emerald-500" : "bg-rose-400")} />{label}
              </span>
              <span className="text-right font-medium">{count.toLocaleString("zh-CN")}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="h-[88px] min-w-0" aria-label="请求数趋势">
        {summary.requests === 0 ? (
          <div className="grid h-full place-items-center text-xs text-muted-foreground">当前时段没有请求</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={trend} margin={{ left: 2, right: 4, top: 7, bottom: 0 }}>
              <defs>
                <linearGradient id="request-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.34} />
                  <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.015} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} minTickGap={24} height={22} />
              <Tooltip
                content={({ active, payload }) => {
                  const point: TrendPoint | undefined = payload?.[0]?.payload;
                  return active && point ? (
                    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-lg">
                      <div className="mb-1 text-muted-foreground">{point.fullLabel}</div>
                      {point.requests.toLocaleString("zh-CN")} 次请求
                    </div>
                  ) : null;
                }}
              />
              <Area
                type="monotone" dataKey="requests" stroke="var(--chart-1)" strokeWidth={2}
                fill="url(#request-fill)" dot={trend.length < 3} isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </section>
  );
}

function LogSearch({ filters, onChange }: { filters: LogFilters; onChange: (filters: LogFilters) => void }) {
  return (
    <div className="order-last flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border bg-background/50 px-2.5 text-muted-foreground focus-within:border-ring sm:order-none sm:ml-auto sm:w-[260px]">
      <Search className="size-3.5 shrink-0" />
      <input
        aria-label="检索请求日志"
        className="min-w-0 flex-1 text-xs text-foreground outline-none placeholder:text-muted-foreground"
        placeholder="搜索模型、项目、请求或会话 ID"
        maxLength={300}
        value={filters.search ?? ""}
        onChange={(event) => onChange({ ...filters, search: event.target.value })}
      />
      {filters.search && (
        <button type="button" aria-label="清空搜索" onClick={() => onChange({ ...filters, search: undefined })} className="hover:text-foreground">
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

const clock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function LogRow({ record, onSelect }: { record: UsageRecord; onSelect: (item: UsageRecord) => void }) {
  const success = record.status === "success";
  const speed = formatEstimatedTokensPerSecond(record);
  const cost = formatUsdCost(record.totalCostUsd);
  return (
    <TableRow
      tabIndex={0}
      aria-label={`查看 ${record.model} 请求详情`}
      onClick={() => onSelect(record)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(record);
        }
      }}
      className="group cursor-pointer border-border/75 text-[13px] hover:bg-primary/5 focus-visible:bg-primary/10 focus-visible:outline-none [&>td]:py-2.5"
    >
      <TableCell className="pl-3 font-mono text-xs sm:pl-5">
        {clock.format(record.timestamp)}
        <div className="mt-1 text-[11px] text-muted-foreground">{formatTime(record.timestamp).slice(0, 5)}</div>
      </TableCell>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2.5">
          <HarnessIcon id={record.harness} className="hidden @lg:flex" />
          <div className="min-w-0">
            <div className="truncate font-medium" title={record.model}>{record.model}</div>
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {getHarnessLabel(record.harness)}
              <span className="@2xl:hidden"> · {record.project}</span>
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden truncate text-xs @2xl:table-cell" title={record.project}>{record.project}</TableCell>
      <TableCell className="text-right font-medium" title={record.hasTokenUsage ? `缓存读取 ${record.cacheReadTokens.toLocaleString("zh-CN")}` : "未上报"}>
        {record.hasTokenUsage ? formatCompact(record.totalTokens) : "—"}
        {record.hasTokenUsage && (
          <div className="mt-0.5 hidden text-[11px] font-normal text-muted-foreground @lg:block">
            ↑ {formatCompact(record.inputTokens)} · ↓ {formatCompact(record.outputTokens)}
          </div>
        )}
      </TableCell>
      <TableCell className="hidden text-right @4xl:table-cell">
        {speed ? `≈ ${speed}` : "—"}
        <span className="text-[11px] text-muted-foreground">{speed && " tok/s"}</span>
        <div className="mt-0.5 text-[11px] text-muted-foreground">{requestFirstTokenCell(record) ?? "—"}</div>
      </TableCell>
      <TableCell className="hidden text-right @xl:table-cell">
        {cost}
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          {record.billable === false ? "未计费" : formatCredits(record.credits, record.hasCredit)}
        </div>
      </TableCell>
      <TableCell className="pr-3 text-right sm:pr-5">
        <span className={cn(
          "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium",
          success ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-rose-500/10 text-rose-700 dark:text-rose-400",
        )}>
          <span className="size-1.5 rounded-full bg-current" />{success ? "成功" : "失败"}
        </span>
        <ChevronRight className="ml-2 hidden size-3.5 text-muted-foreground/60 group-hover:text-primary @lg:inline" />
      </TableCell>
    </TableRow>
  );
}

interface RequestLogViewProps extends LogPageProps {
  summary: UsageSummary;
  trend: TrendPoint[];
  filters: LogFilters;
  onChange: (filters: LogFilters) => void;
}

export function RequestLogView({
  summary, trend, filters, onChange, records, recordsLoading, onExport,
  page, pageSize, onPageChange, onPageSizeChange,
}: RequestLogViewProps) {
  const { selectRecord, detailDialog } = useRequestDetail();
  return (
    <>
      <RequestActivity summary={summary} trend={trend} />
      <section className="panel @container overflow-hidden" aria-label="调用记录" aria-busy={recordsLoading}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b p-3 sm:px-5">
          <div className="flex gap-0.5 rounded-lg bg-muted/70 p-1" role="group" aria-label="请求状态">
            {([[undefined, "全部"], ["success", "成功"], ["error", "失败"]] as const).map(([status, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={filters.status === status}
                onClick={() => onChange({ ...filters, status })}
                className={cn(
                  "rounded-md px-3 py-1 text-xs transition-colors",
                  filters.status === status ? "bg-card font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <LogSearch filters={filters} onChange={onChange} />
          <Button type="button" variant="outline" size="sm" className="h-8" onClick={onExport} disabled={recordsLoading || !records?.total}>
            <Download /> 导出 CSV
          </Button>
        </div>
        <Table className="table-fixed tabular-nums">
          <TableHeader>
            <TableRow className="bg-muted/25 hover:bg-muted/25 [&>th]:text-[11px] [&>th]:font-normal [&>th]:text-muted-foreground">
              <TableHead className="w-[79px] pl-3 sm:w-[98px] sm:pl-5" aria-sort="descending">时间 <ArrowDown className="inline size-3" /></TableHead>
              <TableHead>模型 / 来源</TableHead>
              <TableHead className="hidden w-[16%] @2xl:table-cell">项目</TableHead>
              <TableHead className="w-[60px] text-right @lg:w-[115px]" title="总 Tokens，第二行为输入与输出">Tokens</TableHead>
              <TableHead className="hidden w-[112px] text-right @4xl:table-cell">速度 / 首字</TableHead>
              <TableHead className="hidden w-[109px] text-right @xl:table-cell">估算成本 / Credits</TableHead>
              <TableHead className="w-[76px] pr-3 text-right @lg:w-[110px] sm:pr-5">状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className={recordsLoading && records ? "opacity-60" : undefined}>
            {!records ? (
              <EmptyRow colSpan={7} title={recordsLoading ? "正在加载请求日志…" : "请求日志加载失败"} description={recordsLoading ? "请稍候" : "请点击上方“重试”"} />
            ) : records.records.length === 0 ? (
              <EmptyRow colSpan={7} title="没有匹配的请求" description="请调整搜索内容或筛选条件" />
            ) : records.records.map((record) => (
              <LogRow key={`${record.harness}:${record.id}`} record={record} onSelect={selectRecord} />
            ))}
          </TableBody>
        </Table>
        {records && (
          <RequestPagination total={records.total} page={page} pageSize={pageSize} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />
        )}
        {detailDialog}
      </section>
    </>
  );
}
