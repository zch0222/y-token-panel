"use client";

import { useEffect, useRef, useState } from "react";
import { Check, CheckCircle2, ChevronLeft, ChevronRight, CircleAlert, Copy, FileClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableCell, TableRow } from "@/components/ui/table";
import { formatUsdCost } from "@/lib/model-pricing";
import { cn } from "@/lib/utils";
import { formatFirstTokenSeconds, PRECISE_FIRST_TOKEN_HARNESSES } from "@/lib/first-token";
import { formatEstimatedTokensPerSecond } from "@/lib/speed";
import {
  formatCredits,
  formatPercent,
  formatTime,
  getHarnessLabel,
  type GroupStat,
  type RecordSortKey,
  type SortOrder,
  type UsageRecord,
  type UsageRecordsPage,
} from "@/lib/usage";

export interface LogPageProps {
  records: UsageRecordsPage | null;
  recordsLoading: boolean;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onExport: () => void;
  sort: RecordSortKey;
  order: SortOrder;
  onSort: (sort: RecordSortKey, order: SortOrder) => void;
}

export function StatusBadge({ tone, children }: { tone: "success" | "danger" | "warning" | "neutral" | "info"; children: React.ReactNode }) {
  return (
    <span className={cn(
      "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium",
      tone === "success" && "bg-success-surface text-success",
      tone === "danger" && "bg-danger-surface text-danger",
      tone === "warning" && "bg-warning-surface text-warning",
      tone === "info" && "bg-accent text-accent-foreground",
      tone === "neutral" && "bg-muted text-muted-foreground",
    )}>{children}</span>
  );
}

export function EmptyRow({
  colSpan,
  title = "当前筛选范围暂无用量",
  description = "切换时间范围或清除筛选后再看看",
}: {
  colSpan: number;
  title?: string;
  description?: string;
}) {
  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="h-56 text-center">
        <div className="flex flex-col items-center justify-center gap-3 text-muted-foreground">
          <FileClock className="size-8 opacity-45" strokeWidth={1.5} />
          <div><div className="text-sm">{title}</div><div className="mt-1 text-xs opacity-70">{description}</div></div>
        </div>
      </TableCell>
    </TableRow>
  );
}

export const SPEED_HELP = "汇总速度 = Σ输出 Tokens ÷ Σ耗时（只统计输出 ≥ 200 且耗时 ≥ 1s 的请求）。会话日志的估算耗时包含首字等待，结果仅作参考。";
export const FIRST_TOKEN_HELP = "首字时间（TTFT）= 请求发出到上游开始输出的等待。分组行取中位数；带 ≈ 的值按会话时间戳推算，未上报不以 0 替代。";

export function firstTokenCell(stat: Pick<GroupStat, "firstTokenMedianMs" | "estFirstTokenMedianMs">): { text: string; estimated: boolean } | null {
  const precise = formatFirstTokenSeconds(stat.firstTokenMedianMs);
  if (precise !== null) return { text: precise, estimated: false };
  const estimated = formatFirstTokenSeconds(stat.estFirstTokenMedianMs);
  return estimated === null ? null : { text: estimated, estimated: true };
}

export function requestFirstTokenCell(record: UsageRecord): string | null {
  const value = formatFirstTokenSeconds(record.firstTokenMs);
  if (value === null) return null;
  return PRECISE_FIRST_TOKEN_HARNESSES.has(record.harness) ? value : `≈ ${value}`;
}

const RECORDS_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

export function RequestPagination({ total, page, pageSize, onPageChange, onPageSizeChange }: Pick<LogPageProps, "page" | "pageSize" | "onPageChange" | "onPageSizeChange"> & { total: number }) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-t border-border/70 px-3 py-2 text-xs text-muted-foreground sm:px-5">
      <span>共 {total.toLocaleString("zh-CN")} 条 · 每页 {pageSize} 条</span>
      <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-4">
        <Select value={String(pageSize)} onValueChange={(value) => { if (value !== null) onPageSizeChange(Number(value)); }}>
          <SelectTrigger size="sm" className="border-border/70 text-xs" aria-label="每页条数"><SelectValue>{`${pageSize} 条/页`}</SelectValue></SelectTrigger>
          <SelectContent side="top" align="end">{RECORDS_PAGE_SIZE_OPTIONS.map((option) => <SelectItem key={option} value={String(option)} className="text-xs">{option} 条/页</SelectItem>)}</SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="上一页" disabled={page === 0} onClick={() => onPageChange(Math.max(0, page - 1))}><ChevronLeft /></Button>
          <span className="min-w-20 text-center tabular-nums">第 <span className="mx-0.5">{page + 1} / {pageCount}</span> 页</span>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="下一页" disabled={page >= pageCount - 1} onClick={() => onPageChange(Math.min(pageCount - 1, page + 1))}><ChevronRight /></Button>
        </div>
      </div>
    </div>
  );
}

function DetailItem({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("mt-1.5 break-all text-sm font-medium", mono && "font-mono text-xs")}>{value}</div>
    </div>
  );
}

function IdentifierItem({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        {label}
        <button type="button" aria-label={`复制${label}`} onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }).catch(() => undefined);
        }} className="inline-flex min-h-6 items-center gap-1 text-primary">
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}{copied ? "已复制" : "复制"}
        </button>
      </div>
      <div className="mt-1.5 truncate font-mono text-xs font-medium" title={value}>{value}</div>
    </div>
  );
}

export function useRequestDetail(
  records: UsageRecord[] = [],
  actions: { onSameModel?: (model: string) => void; onSameSession?: (sessionId: string) => void } = {},
) {
  const [detail, setDetail] = useState<UsageRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailRequest = useRef<AbortController | null>(null);

  useEffect(() => () => detailRequest.current?.abort(), []);

  const closeDetail = () => {
    detailRequest.current?.abort();
    detailRequest.current = null;
    setDetail(null);
    setDetailLoading(false);
  };

  const selectRecord = (record: UsageRecord) => {
    detailRequest.current?.abort();
    const request = new AbortController();
    detailRequest.current = request;
    setDetail(record);
    setDetailLoading(true);
    const search = new URLSearchParams({ harness: record.harness, recordId: record.id });
    fetch(`/api/usage/records/detail?${search}`, { cache: "no-store", signal: request.signal })
      .then(async (response) => response.ok ? (await response.json()) as UsageRecord : null)
      .then((fresh) => { if (fresh && !request.signal.aborted) setDetail(fresh); })
      .catch(() => undefined)
      .finally(() => {
        if (detailRequest.current === request) {
          detailRequest.current = null;
          setDetailLoading(false);
        }
      });
  };

  const selectedIndex = detail ? records.findIndex((record) => record.id === detail.id && record.harness === detail.harness) : -1;
  const selectedKey = detail ? `${detail.harness}:${detail.id}` : undefined;
  const selectOffset = (delta: number) => {
    const next = records[selectedIndex + delta];
    if (next) selectRecord(next);
  };

  const detailDialog = (
    <Dialog open={detail !== null} onOpenChange={(open) => !open && closeDetail()} modal={false}>
      <DialogContent
        showCloseButton={false}
        showOverlay={false}
        className="inset-y-0 right-0 left-auto flex h-dvh max-h-none w-[min(400px,100%)] translate-x-0 translate-y-0 flex-col gap-0 overflow-y-auto rounded-none border-l border-border p-0 shadow-2xl data-open:slide-in-from-right data-closed:slide-out-to-right sm:max-w-[400px]"
      >
        {detail && (
          <>
            <DialogHeader className="shrink-0 border-b border-border/70 px-5 pb-4 pt-5">
              <div className="mb-2"><StatusBadge tone={detail.status === "success" ? "success" : "danger"}>{detail.status === "success" ? <CheckCircle2 className="size-3.5" /> : <CircleAlert className="size-3.5" />}{detail.status === "success" ? "成功" : "失败"}</StatusBadge></div>
              <DialogTitle className="break-all font-mono text-[15px] font-semibold">{detail.model}</DialogTitle>
              <DialogDescription className="break-all text-xs">{formatTime(detail.timestamp)} · {getHarnessLabel(detail.harness)} · {detail.project}{detailLoading ? " · 正在更新详情…" : ""}</DialogDescription>
              <div className="flex items-center gap-4 pt-1 text-xs">
                <button type="button" className="text-primary disabled:pointer-events-none disabled:opacity-40" disabled={selectedIndex <= 0} onClick={() => selectOffset(-1)}>上一条</button>
                <button type="button" className="text-primary disabled:pointer-events-none disabled:opacity-40" disabled={selectedIndex === -1 || selectedIndex >= records.length - 1} onClick={() => selectOffset(1)}>下一条</button>
                <DialogClose className="ml-auto text-muted-foreground hover:text-foreground">关闭</DialogClose>
              </div>
            </DialogHeader>
            <div className="flex-1 space-y-2.5 px-5 py-4">
              <DetailItem label="输入 Tokens（不含缓存）" value={detail.hasTokenUsage ? detail.inputTokens.toLocaleString("zh-CN") : "—（该来源未上报）"} />
              <DetailItem label="输出 Tokens" value={detail.hasTokenUsage ? detail.outputTokens.toLocaleString("zh-CN") : "—（该来源未上报）"} />
              <DetailItem label="缓存读取" value={detail.hasTokenUsage ? detail.cacheReadTokens.toLocaleString("zh-CN") : "—（该来源未上报）"} />
              <DetailItem label="缓存写入" value={detail.hasTokenUsage ? detail.cacheCreationTokens.toLocaleString("zh-CN") : "—（该来源未上报）"} />
              <DetailItem label="估算成本（本地价格表）" value={detail.totalCostUsd === undefined ? detail.hasTokenUsage ? "未定价" : "—" : `${formatUsdCost(detail.totalCostUsd, true)}${detail.pricingModel ? ` · 按 ${detail.pricingModel}` : ""}`} />
              <DetailItem label="计费 Credits" value={formatCredits(detail.credits, detail.hasCredit)} />
              <DetailItem label="首字 / 耗时" value={[
                detail.firstTokenMs !== undefined ? PRECISE_FIRST_TOKEN_HARNESSES.has(detail.harness) ? formatFirstTokenSeconds(detail.firstTokenMs) ?? "—" : `≈ ${formatFirstTokenSeconds(detail.firstTokenMs) ?? "—"}（估算）` : "—",
                detail.estimatedDurationMs !== undefined ? `${(detail.estimatedDurationMs / 1000).toFixed(1)} s${detail.harness === "antigravity" ? "" : "（估算）"}` : "—",
              ].join(" / ")} />
              <DetailItem label="速度" value={formatEstimatedTokensPerSecond(detail) == null ? "—（未达速度门槛）" : `${detail.harness === "antigravity" ? "" : "≈ "}${formatEstimatedTokensPerSecond(detail)} tok/s`} />
              {detail.billable !== undefined && <DetailItem label="计费状态" value={detail.billable ? "计费" : "不计费"} />}
              {detail.billable === false && detail.reportedCredits !== undefined && <DetailItem label="服务端报告 Credits" value={`${formatCredits(detail.reportedCredits)}（未扣费）`} />}
              {detail.contextUsageRatio !== undefined && <DetailItem label="请求时上下文占用" value={formatPercent(detail.contextUsageRatio)} />}
              <IdentifierItem label="会话 ID" value={detail.sessionId} />
              <IdentifierItem label="请求 ID" value={detail.requestId} />
              <div className="grid grid-cols-2 gap-2 pt-1">
                <Button type="button" variant="outline" size="sm" onClick={() => { actions.onSameModel?.(detail.model); closeDetail(); }}>查看同模型</Button>
                <Button type="button" variant="outline" size="sm" onClick={() => { actions.onSameSession?.(detail.sessionId); closeDetail(); }}>查看同会话</Button>
              </div>
            </div>
            <details className="shrink-0 border-t border-border/70 px-5 py-3.5 text-xs leading-5 text-muted-foreground">
              <summary className="cursor-pointer select-none">口径说明</summary>
              <p className="mt-2">
                {detail.hasTokenUsage ? detail.inputTokenSemantics === "fresh" ? "输入 Tokens 不包含缓存读写；总 Tokens 已合并输入、输出与缓存读写。" : "输入 Tokens 已包含缓存读取；总 Tokens 采用原始 total_tokens，不重复累计。" : "该 Harness 的本地记录未提供有效 Token 数值，仅展示 Credits 与请求信息。"}
                {detail.estimatedDurationMs !== undefined && " 速度与耗时包含首字等待，仅统计输出 ≥ 200 Tokens 且耗时 ≥ 1s 的请求。"}
                {detail.firstTokenMs !== undefined && (PRECISE_FIRST_TOKEN_HARNESSES.has(detail.harness) ? " 首字时间为该 Harness 的原生计时。" : " 首字时间按会话时间戳推算，起点含客户端组装请求的时间。")}
                {" ≈ 估算值 · — 未上报 · * 已定价下限。"}
              </p>
            </details>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
  return { selectRecord, detailDialog, selectedKey };
}
