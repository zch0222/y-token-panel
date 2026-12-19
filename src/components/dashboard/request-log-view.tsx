"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, ChevronRight, CircleAlert, CircleHelp, Download, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HarnessIcon } from "./harness-brand-icon";
import { SortableTableHead } from "./sortable-table-head";
import { EmptyRow, RequestPagination, useRequestDetail, type LogPageProps } from "./usage-tables";
import { formatUsdCost } from "@/lib/model-pricing";
import { requestFirstTokenText, requestSpeedText } from "@/lib/usage-metrics";
import { formatCompact, formatCredits, formatTime, getHarnessLabel, type HarnessId, type LogFilters, type RecordSortKey, type SortOrder, type TrendPoint, type UsageRecord, type UsageSummary } from "@/lib/usage";
import { cn } from "@/lib/utils";

const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const sortOptions: Array<{ value: RecordSortKey; label: string }> = [
  { value: "timestamp", label: "时间" },
  { value: "harness", label: "Harness" },
  { value: "model", label: "模型" },
  { value: "project", label: "项目" },
  { value: "totalTokens", label: "总 Tokens" },
  { value: "inputTokens", label: "输入 Tokens" },
  { value: "outputTokens", label: "输出 Tokens" },
  { value: "cacheReadTokens", label: "缓存 Tokens" },
  { value: "costUsd", label: "估算成本" },
  { value: "speed", label: "速度" },
  { value: "firstToken", label: "首字时间" },
  { value: "credits", label: "Credits" },
  { value: "status", label: "状态" },
];
const optionalColumns = [
  { id: "input", label: "输入" },
  { id: "output", label: "输出" },
  { id: "cache", label: "缓存" },
  { id: "provider", label: "供应商" },
  { id: "requestId", label: "请求 ID" },
] as const;
const responsiveColumns = [
  { id: "project", label: "项目" },
  { id: "speed", label: "速度" },
  { id: "firstToken", label: "首字" },
] as const;
type OptionalColumn = (typeof optionalColumns)[number]["id"];
type ResponsiveColumn = (typeof responsiveColumns)[number]["id"];
type VisibleColumn = OptionalColumn | ResponsiveColumn;

function LogSearch({ filters, onChange }: { filters: LogFilters; onChange: (filters: LogFilters) => void }) {
  return (
    <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 text-muted-foreground focus-within:border-ring sm:ml-auto sm:max-w-[280px]">
      <Search className="size-3.5 shrink-0" />
      <input aria-label="检索请求日志" className="min-w-0 flex-1 text-xs text-foreground outline-none placeholder:text-muted-foreground" placeholder="搜索模型、项目、请求或会话 ID" maxLength={300} value={filters.search ?? ""} onChange={(event) => onChange({ ...filters, search: event.target.value })} />
      {filters.search && <button type="button" aria-label="清空搜索" onClick={() => onChange({ ...filters, search: undefined })} className="hover:text-foreground"><X className="size-3.5" /></button>}
    </div>
  );
}

function Status({ record }: { record: UsageRecord }) {
  return record.status === "success" ? <span className="inline-flex items-center gap-1 text-xs font-medium text-success"><CheckCircle2 className="size-3.5" />成功</span> : <span className="inline-flex items-center gap-1 text-xs font-medium text-danger"><CircleAlert className="size-3.5" />失败</span>;
}

interface RequestLogViewProps extends LogPageProps {
  summary: UsageSummary;
  trend: TrendPoint[];
  filters: LogFilters;
  onChange: (filters: LogFilters) => void;
  onSameModel: (model: string) => void;
  onSameSession?: (harness: HarnessId, sessionId: string) => void;
  exporting?: boolean;
}

export function RequestLogView({
  summary,
  filters,
  onChange,
  records,
  recordsLoading,
  onExport,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  sort,
  order,
  onSort,
  onSameModel,
  onSameSession,
  exporting = false,
}: RequestLogViewProps) {
  const { selectRecord, detailDialog, selectedKey } = useRequestDetail(records?.records ?? [], { onSameModel, onSameSession });
  const [density, setDensity] = useState<"standard" | "compact">("standard");
  const [visible, setVisible] = useState<VisibleColumn[]>([]);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const savedDensity = localStorage.getItem("y-token-log-density");
        const savedColumns = localStorage.getItem("y-token-log-columns");
        if (savedDensity === "compact" || savedDensity === "standard") setDensity(savedDensity);
        if (savedColumns) {
          const parsed = JSON.parse(savedColumns) as string[];
          setVisible([...optionalColumns, ...responsiveColumns].map((item) => item.id).filter((id) => parsed.includes(id)));
        }
      } catch { /* 本地偏好不可用时使用默认值。 */ }
      setPreferencesLoaded(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!preferencesLoaded) return;
    localStorage.setItem("y-token-log-density", density);
    localStorage.setItem("y-token-log-columns", JSON.stringify(visible));
  }, [density, visible, preferencesLoaded]);

  const total = records?.total ?? 0;
  const sortable = (label: string, key: RecordSortKey, className?: string, defaultOrder: SortOrder = "desc") => (
    <SortableTableHead label={label} sortKey={key} sort={sort} order={order} onSort={onSort} defaultOrder={defaultOrder} align={key === "timestamp" || key === "model" || key === "project" ? "left" : "right"} className={className} />
  );
  const columnCount = 8 + visible.filter((id) => optionalColumns.some((column) => column.id === id)).length;
  const mobileSort = (key: RecordSortKey) => onSort(key, key === "firstToken" ? "asc" : key === "harness" || key === "project" || key === "model" ? "asc" : "desc");

  return (
    <section className="panel overflow-hidden" aria-label="请求日志列表" aria-busy={recordsLoading}>
      <header className="flex flex-wrap items-center gap-2 border-b border-border/70 px-3 py-3 sm:px-5">
        <div className="flex items-center gap-1.5">
          <h2 className="text-sm font-semibold">日志结果 {total.toLocaleString("zh-CN")} 条</h2>
          <Tooltip><TooltipTrigger render={<button type="button" aria-label="日志结果口径" className="text-muted-foreground" />}><CircleHelp className="size-3.5" /></TooltipTrigger><TooltipContent>状态与关键词仅影响日志列表、分页和导出。</TooltipContent></Tooltip>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" className="h-8" onClick={onExport} disabled={exporting || recordsLoading || !total}><Download />{exporting ? "导出中…" : `导出 CSV${total > 0 ? `（${total.toLocaleString("zh-CN")}）` : ""}`}</Button>
        </div>
      </header>
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 p-3 sm:px-5">
        <div className="flex items-center gap-1" role="group" aria-label="请求状态">
          {[{ value: undefined, label: "全部" }, { value: "success", label: "成功" }, { value: "error", label: "失败" }].map(({ value, label }) => (
            <button key={label} type="button" aria-pressed={filters.status === value} onClick={() => onChange({ ...filters, status: value as LogFilters["status"] })} className={cn("h-8 rounded-lg px-3 text-xs transition-colors", filters.status === value ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted/60")}>{label}</button>
          ))}
        </div>
        <LogSearch filters={filters} onChange={onChange} />
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" className="h-9" />}><SlidersHorizontal /><span className="hidden sm:inline">列与密度</span><span className="sm:hidden">列</span></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuGroup>
              <DropdownMenuLabel>添加列</DropdownMenuLabel>
              {responsiveColumns.map((column) => <DropdownMenuCheckboxItem key={column.id} className="xl:hidden" checked={visible.includes(column.id)} onCheckedChange={(checked) => setVisible((previous) => checked ? [...previous, column.id] : previous.filter((id) => id !== column.id))}>{column.label}</DropdownMenuCheckboxItem>)}
              {optionalColumns.map((column) => <DropdownMenuCheckboxItem key={column.id} checked={visible.includes(column.id)} onCheckedChange={(checked) => setVisible((previous) => checked ? [...previous, column.id] : previous.filter((id) => id !== column.id))}>{column.label}</DropdownMenuCheckboxItem>)}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked={density === "compact"} onCheckedChange={(checked) => setDensity(checked ? "compact" : "standard")}>紧凑行高</DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="flex items-center justify-end gap-2 border-b border-border/70 px-3 py-2 md:hidden">
        <Select value={sort} onValueChange={(key) => key && mobileSort(key as RecordSortKey)}>
          <SelectTrigger size="sm" aria-label="日志排序字段" className="text-xs"><SelectValue>{sortOptions.find((item) => item.value === sort)?.label}</SelectValue></SelectTrigger>
          <SelectContent align="end">{sortOptions.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button type="button" variant="ghost" size="sm" onClick={() => onSort(sort, order === "asc" ? "desc" : "asc")}>{order === "asc" ? "升序" : "降序"}</Button>
      </div>

      <div className="hidden md:block">
        <Table className="table-fixed tabular-nums">
          <TableHeader>
            <TableRow className="bg-muted/20 hover:bg-muted/20">
              {sortable("时间", "timestamp", "w-[112px] pl-5")}
              {sortable("模型 / 来源", "model")}
              {sortable("项目", "project", visible.includes("project") ? "w-[15%]" : "hidden w-[15%] xl:table-cell")}
              {sortable("Tokens", "totalTokens", "w-[100px]")}
              {sortable("速度", "speed", visible.includes("speed") ? "w-[100px]" : "hidden w-[100px] xl:table-cell")}
              {sortable("首字", "firstToken", visible.includes("firstToken") ? "w-[90px]" : "hidden w-[90px] xl:table-cell", "asc")}
              {sortable("成本 / Credits", "costUsd", "w-[130px]")}
              {visible.includes("provider") && <TableHead className="w-28 text-xs font-normal text-muted-foreground">供应商</TableHead>}
              {visible.includes("input") && sortable("输入", "inputTokens", "w-24")}
              {visible.includes("output") && sortable("输出", "outputTokens", "w-24")}
              {visible.includes("cache") && sortable("缓存", "cacheReadTokens", "w-24")}
              {visible.includes("requestId") && <TableHead className="w-44 text-xs font-normal text-muted-foreground">请求 ID</TableHead>}
              <TableHead className="w-[82px] pr-5 text-right text-xs font-normal text-muted-foreground">状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className={recordsLoading && records ? "opacity-60" : undefined}>
            {!records ? <EmptyRow colSpan={columnCount} title={recordsLoading ? "正在加载请求日志…" : "请求日志加载失败"} description={recordsLoading ? "请稍候" : "请点击上方“重试”"} /> : records.records.length === 0 ? <EmptyRow colSpan={columnCount} title="没有符合这些条件的请求" description="可清除搜索或状态条件，或重置全局筛选" /> : records.records.map((record) => {
              return (
                <TableRow key={`${record.harness}:${record.id}`} tabIndex={0} aria-label={`查看 ${record.model} 请求详情`} aria-selected={selectedKey === `${record.harness}:${record.id}`} onClick={() => selectRecord(record)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectRecord(record); } }} className={cn("cursor-pointer border-border/70 hover:bg-muted/40 focus-visible:bg-accent/60 focus-visible:outline-none", density === "standard" ? "h-14" : "h-11", selectedKey === `${record.harness}:${record.id}` && "bg-accent/60 shadow-[inset_2px_0_0_var(--primary)]")}>
                  <TableCell className="pl-5 font-mono text-xs"><div>{clock.format(record.timestamp)}</div><div className="mt-0.5 text-[10px] text-muted-foreground">{formatTime(record.timestamp).slice(0, 5)}</div></TableCell>
                  <TableCell><div className="flex min-w-0 items-center gap-2"><HarnessIcon id={record.harness} size={32} /><div className="min-w-0"><div className="truncate text-xs font-medium" title={record.model}>{record.model}</div><div className="mt-0.5 truncate text-[10px] text-muted-foreground">{getHarnessLabel(record.harness)}<span className={visible.includes("project") ? "hidden" : "xl:hidden"}> · {record.project}</span></div></div></div></TableCell>
                  <TableCell className={visible.includes("project") ? "truncate text-xs" : "hidden truncate text-xs xl:table-cell"} title={record.project}>{record.project}</TableCell>
                  <TableCell className="text-right text-xs font-medium" title={record.hasTokenUsage ? `输入 ${record.inputTokens.toLocaleString("zh-CN")} · 输出 ${record.outputTokens.toLocaleString("zh-CN")}` : "未上报"}>{record.hasTokenUsage ? formatCompact(record.totalTokens) : "—"}</TableCell>
                  <TableCell className={visible.includes("speed") ? "text-right text-xs" : "hidden text-right text-xs xl:table-cell"}>{requestSpeedText(record)}</TableCell>
                  <TableCell className={visible.includes("firstToken") ? "text-right text-xs" : "hidden text-right text-xs xl:table-cell"}>{requestFirstTokenText(record)}</TableCell>
                  <TableCell className="text-right text-xs"><div>{formatUsdCost(record.totalCostUsd)}</div><div className="mt-0.5 text-[10px] text-muted-foreground">{record.billable === false ? "未计费" : formatCredits(record.credits, record.hasCredit)}</div></TableCell>
                  {visible.includes("provider") && <TableCell className="truncate text-xs" title={record.provider}>{record.provider}</TableCell>}
                  {visible.includes("input") && <TableCell className="text-right text-xs">{record.hasTokenUsage ? formatCompact(record.inputTokens) : "—"}</TableCell>}
                  {visible.includes("output") && <TableCell className="text-right text-xs">{record.hasTokenUsage ? formatCompact(record.outputTokens) : "—"}</TableCell>}
                  {visible.includes("cache") && <TableCell className="text-right text-xs">{record.hasTokenUsage ? formatCompact(record.cacheReadTokens) : "—"}</TableCell>}
                  {visible.includes("requestId") && <TableCell className="truncate font-mono text-[10px]" title={record.requestId}>{record.requestId}</TableCell>}
                  <TableCell className="pr-5 text-right"><Status record={record} /></TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <div className="divide-y divide-border/70 md:hidden">
        {!records ? <div className="p-8 text-center text-xs text-muted-foreground">{recordsLoading ? "正在加载请求日志…" : "请求日志加载失败，请点击上方重试"}</div> : records.records.length === 0 ? <div className="p-8 text-center text-xs text-muted-foreground">没有符合这些条件的请求，可清除搜索或重置筛选</div> : records.records.map((record) => (
          <button key={`${record.harness}:${record.id}`} type="button" onClick={() => selectRecord(record)} className="block min-h-28 w-full p-4 text-left outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <div className="flex items-center justify-between gap-3"><span className="font-mono text-[11px] text-muted-foreground">{clock.format(record.timestamp)} · {formatTime(record.timestamp).slice(0, 5)}</span><Status record={record} /></div>
            <div className="mt-2 break-all font-mono text-xs font-semibold">{record.model}</div>
            <div className="mt-1 truncate text-[11px] text-muted-foreground">{getHarnessLabel(record.harness)} · {record.project}</div>
            <div className="mt-2 flex items-center gap-4 text-xs"><span>{record.hasTokenUsage ? formatCompact(record.totalTokens) : "—"} Tokens</span><span>{formatUsdCost(record.totalCostUsd)}</span><ChevronRight className="ml-auto size-4 text-muted-foreground" /></div>
          </button>
        ))}
      </div>
      {records && <RequestPagination total={records.total} page={page} pageSize={pageSize} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />}
      {detailDialog}
      <div className="border-t border-border/70 px-3 py-2 text-[11px] text-muted-foreground sm:px-5">≈ 估算值 · — 未上报 · * 已定价下限<span className="hidden sm:inline"> · 状态与关键词仅影响日志列表与导出</span>{summary.requests === 0 && " · 当前全局范围无请求"}</div>
      <div className="sr-only" aria-live="polite">{recordsLoading ? "正在更新日志" : `已更新，日志结果 ${total} 条`}</div>
    </section>
  );
}
