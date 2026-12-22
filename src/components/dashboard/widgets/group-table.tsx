"use client";

import type { ReactNode } from "react";
import { ArrowDown, ArrowRight, ArrowUp } from "lucide-react";
import { SortableTableHead } from "@/components/dashboard/sortable-table-head";
import { DimensionLabel } from "@/components/dashboard/widgets/dimension-label";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { firstTokenView, formatGroupMetric, GROUP_METRICS, MIN_RANKING_SAMPLES, rankGroups, type GroupMetric } from "@/lib/usage-metrics";
import { cn } from "@/lib/utils";
import type { GroupDimension, GroupStat, SortOrder } from "@/lib/usage";

export interface GroupTableExtraColumn {
  id: string;
  header: string;
  align?: "left" | "right";
  className?: string;
  showOnMobile?: boolean;
  cell: (row: GroupStat) => ReactNode;
}

export function GroupTable({
  ariaLabel,
  dimension,
  rows,
  columns,
  sort,
  onSort,
  tokenTotal,
  limit,
  extraColumns = [],
  onLogs,
  mobileColumns,
  emptyText = "当前范围没有记录",
}: {
  ariaLabel: string;
  dimension: GroupDimension;
  rows: GroupStat[];
  columns: GroupMetric[];
  sort: { metric: GroupMetric; order: SortOrder };
  onSort: (metric: GroupMetric, order: SortOrder) => void;
  tokenTotal?: number;
  limit?: number;
  extraColumns?: GroupTableExtraColumn[];
  onLogs?: (key: string) => void;
  mobileColumns?: GroupMetric[];
  emptyText?: string;
}) {
  const sorted = rankGroups(rows, sort.metric, sort.order).slice(0, limit);
  const mobileMetrics = mobileColumns ?? columns.slice(0, 3);
  const creditHarnesses = new Set(rows.flatMap((row) => row.creditsByHarness.map((credit) => credit.harness)));
  const creditsSortDisabled = creditHarnesses.size > 1;

  const metricCell = (row: GroupStat, metric: GroupMetric) => {
    const ftv = firstTokenView(row);
    const lowSpeed = metric === "speed" && row.speedSamples > 0 && row.speedSamples < MIN_RANKING_SAMPLES;
    const lowFirst = (metric === "firstToken" || metric === "firstTokenP90") && ftv.samples > 0 && ftv.samples < MIN_RANKING_SAMPLES;
    const samples = lowSpeed ? row.speedSamples : ftv.samples;
    return (
      <TableCell
        key={metric}
        className={cn("text-right text-xs", sort.metric === metric && "font-medium text-foreground", (lowSpeed || lowFirst) && "text-muted-foreground")}
        title={(lowSpeed || lowFirst) ? `样本较少（${samples}）` : metric === "tokens" && row.hasTokens ? row.tokens.toLocaleString("zh-CN") : undefined}
      >{formatGroupMetric(row, metric, { tokenTotal })}</TableCell>
    );
  };

  return (
    <section className="panel overflow-hidden" aria-label={ariaLabel}>
      <div className="hidden overflow-x-auto md:block">
        <Table className="min-w-[980px] text-xs tabular-nums">
          <TableHeader>
            <TableRow className="bg-muted/20 hover:bg-muted/20">
              <SortableTableHead label={GROUP_METRICS.key.label} sortKey="key" sort={sort.metric} order={sort.order} onSort={(metric, order) => onSort(metric as GroupMetric, order)} defaultOrder="asc" className="pl-5" />
              {extraColumns.map((column) => <TableHead key={column.id} className={cn("text-xs font-normal text-muted-foreground", column.align === "right" && "text-right", column.className)}>{column.header}</TableHead>)}
              {columns.map((metric) => (
                <SortableTableHead
                  key={metric}
                  label={GROUP_METRICS[metric].label}
                  sortKey={metric}
                  sort={sort.metric}
                  order={sort.order}
                  onSort={(next, order) => onSort(next as GroupMetric, order)}
                  align="right"
                  defaultOrder={GROUP_METRICS[metric].defaultOrder}
                  disabled={metric === "credits" && creditsSortDisabled}
                  title={metric === "credits" && creditsSortDisabled ? "混合 Credits 单位不同，不能合计排序" : GROUP_METRICS[metric].help}
                />
              ))}
              {onLogs && <TableHead className="w-20 pr-5 text-right text-xs font-normal text-muted-foreground">操作</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.length === 0 ? <TableRow><TableCell colSpan={1 + extraColumns.length + columns.length + (onLogs ? 1 : 0)} className="h-40 text-center text-xs text-muted-foreground">{emptyText}</TableCell></TableRow> : sorted.map((row) => (
              <TableRow key={row.key} className="border-border/70">
                <TableCell className="max-w-64 pl-5"><DimensionLabel dimension={dimension} value={row.key} /></TableCell>
                {extraColumns.map((column) => <TableCell key={column.id} className={cn(column.align === "right" && "text-right", column.className)}>{column.cell(row)}</TableCell>)}
                {columns.map((metric) => metricCell(row, metric))}
                {onLogs && <TableCell className="pr-5 text-right"><Button type="button" variant="ghost" size="sm" className="text-xs text-primary" onClick={() => onLogs(row.key)}>日志</Button></TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="md:hidden">
        <div className="flex items-center justify-end gap-2 border-b border-border/70 px-3 py-2">
          <Select value={sort.metric} onValueChange={(key) => key && onSort(key as GroupMetric, key === "key" || key === "firstToken" || key === "firstTokenP90" ? "asc" : "desc")}>
            <SelectTrigger size="sm" aria-label={`${ariaLabel}排序字段`} className="text-xs"><SelectValue>{GROUP_METRICS[sort.metric].label}</SelectValue></SelectTrigger>
            <SelectContent align="end"><SelectItem value="key">名称</SelectItem>{columns.map((metric) => <SelectItem key={metric} value={metric} disabled={metric === "credits" && creditsSortDisabled}>{GROUP_METRICS[metric].label}</SelectItem>)}</SelectContent>
          </Select>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={sort.order === "asc" ? "切换为降序" : "切换为升序"} onClick={() => onSort(sort.metric, sort.order === "asc" ? "desc" : "asc")}>{sort.order === "asc" ? <ArrowUp /> : <ArrowDown />}</Button>
        </div>
        <div className="divide-y divide-border/70">
          {sorted.length === 0 ? <div className="p-8 text-center text-xs text-muted-foreground">{emptyText}</div> : sorted.map((row) => (
            <article key={row.key} className="p-4">
              <div className="flex items-center justify-between gap-3">
                <h3 className="min-w-0"><DimensionLabel dimension={dimension} value={row.key} /></h3>
                {onLogs && <button type="button" onClick={() => onLogs(row.key)} className="inline-flex min-h-8 shrink-0 items-center text-xs text-primary">查看日志 <ArrowRight className="ml-1 size-3" /></button>}
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-3 text-xs">
                {mobileMetrics.map((metric) => <div key={metric}><dt className="text-muted-foreground">{GROUP_METRICS[metric].label}</dt><dd className="mt-1 font-medium tabular-nums">{formatGroupMetric(row, metric, { tokenTotal })}</dd></div>)}
              </dl>
              {extraColumns.some((column) => column.showOnMobile) && (
                <dl className="mt-3 space-y-2 border-t border-border/70 pt-3 text-xs">
                  {extraColumns.filter((column) => column.showOnMobile).map((column) => (
                    <div key={column.id} className="flex items-center justify-between gap-3"><dt className="text-muted-foreground">{column.header}</dt><dd className="text-right">{column.cell(row)}</dd></div>
                  ))}
                </dl>
              )}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
