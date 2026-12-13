import { ArrowDown, ChevronRight, Download, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { HarnessIcon } from "./harness-brand-icon";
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
  formatTime,
  getHarnessLabel,
  type LogFilters,
  type TrendPoint,
  type UsageRecord,
  type UsageSummary,
} from "@/lib/usage";
import { cn } from "@/lib/utils";

function LogSearch({ filters, onChange }: { filters: LogFilters; onChange: (filters: LogFilters) => void }) {
  return (
    <div className="order-last flex h-8 w-full min-w-0 items-center gap-2 rounded-full border bg-card px-3 text-muted-foreground focus-within:border-ring sm:order-none sm:ml-auto sm:w-[260px]">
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

function LogRow({
  record,
  selected,
  onSelect,
}: {
  record: UsageRecord;
  selected: boolean;
  onSelect: (item: UsageRecord) => void;
}) {
  const success = record.status === "success";
  const speed = formatEstimatedTokensPerSecond(record);
  const cost = formatUsdCost(record.totalCostUsd);
  return (
    <TableRow
      tabIndex={0}
      aria-label={`查看 ${record.model} 请求详情`}
      aria-selected={selected}
      onClick={() => onSelect(record)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(record);
        }
      }}
      className={cn(
        "group cursor-pointer border-border/75 text-[13px] hover:bg-muted/40 focus-visible:bg-accent/60 focus-visible:outline-none [&>td]:py-2.5",
        selected && "bg-accent/60 shadow-[inset_2px_0_0_var(--primary)] hover:bg-accent/60",
      )}
    >
      <TableCell className="pl-3 font-mono text-xs sm:pl-5">
        {clock.format(record.timestamp)}
        <div className="mt-1 text-[11px] text-muted-foreground">{formatTime(record.timestamp).slice(0, 5)}</div>
      </TableCell>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2.5">
          <HarnessIcon id={record.harness} size={32} className="hidden @lg:inline-flex" />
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
        <span className={cn("text-xs font-medium", success ? "text-success" : "text-danger")}>
          {success ? "成功" : "失败"}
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

const STATUS_FILTERS = [
  { value: undefined, label: "全部" },
  { value: "success", label: "成功" },
  { value: "error", label: "失败" },
] as const;

export function RequestLogView({
  summary, filters, onChange, records, recordsLoading, onExport,
  page, pageSize, onPageChange, onPageSizeChange,
}: RequestLogViewProps) {
  const { selectRecord, detailDialog, selectedKey } = useRequestDetail(records?.records ?? []);
  const failed = summary.requests - Math.round(summary.requests * summary.successRate);
  return (
    <section className="panel @container overflow-hidden" aria-label="调用记录" aria-busy={recordsLoading}>
      <div className="flex flex-wrap items-center gap-2 border-b p-3 sm:px-5">
        <span className="shrink-0 text-xs text-muted-foreground">状态：</span>
        <div className="flex items-center gap-1" role="group" aria-label="请求状态">
          {STATUS_FILTERS.map(({ value, label }) => (
            <button
              key={label}
              type="button"
              aria-pressed={filters.status === value}
              onClick={() => onChange({ ...filters, status: value })}
              className={cn(
                "h-7 rounded-full px-3 text-xs transition-colors",
                filters.status === value
                  ? "bg-accent font-medium text-accent-foreground"
                  : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <LogSearch filters={filters} onChange={onChange} />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 rounded-full"
          onClick={onExport}
          disabled={recordsLoading || !records?.total}
        >
          <Download /> 导出 CSV{records?.total ? `（${records.total.toLocaleString("zh-CN")}）` : ""}
        </Button>
      </div>
      <Table className="table-fixed tabular-nums">
        <TableHeader>
          <TableRow className="bg-muted/25 hover:bg-muted/25 [&>th]:text-[11px] [&>th]:font-normal [&>th]:text-muted-foreground">
            <TableHead className="w-[79px] pl-3 sm:w-[98px] sm:pl-5" aria-sort="descending">
              <span className="font-medium text-foreground/80">
                时间 <ArrowDown className="inline size-3 text-primary" />
              </span>
            </TableHead>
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
            <LogRow
              key={`${record.harness}:${record.id}`}
              record={record}
              selected={selectedKey === `${record.harness}:${record.id}`}
              onSelect={selectRecord}
            />
          ))}
        </TableBody>
      </Table>
      {records && (
        <RequestPagination total={records.total} page={page} pageSize={pageSize} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />
      )}
      {detailDialog}
      <div className="border-t border-border/70 px-3 py-2 text-[11px] text-muted-foreground/80 sm:px-5">
        口径符号：≈ 估算值 · — 未上报 · * 已定价下限{summary.requests > 0 && failed === 0 ? " · 当前时段无失败请求" : ""}；命中 {records?.total.toLocaleString("zh-CN") ?? "…"} 条
      </div>
    </section>
  );
}
