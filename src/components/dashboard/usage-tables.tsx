"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  FileClock,
  Gauge,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { CreditBreakdown } from "@/components/dashboard/credit-breakdown";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatUsdCost } from "@/lib/model-pricing";
import { cn } from "@/lib/utils";
import {
  formatFirstTokenSeconds,
  PRECISE_FIRST_TOKEN_HARNESSES,
} from "@/lib/first-token";
import {
  formatAggregateTokensPerSecond,
  formatEstimatedTokensPerSecond,
  type SpeedTotals,
} from "@/lib/speed";
import {
  formatCompact,
  formatCredits,
  formatPercent,
  formatTime,
  getHarnessLabel,
  type GroupStat,
  type HarnessId,
  type UsageGroups,
  type UsageRecord,
  type UsageRecordsPage,
} from "@/lib/usage";

export type DetailTab = "logs" | "providers" | "models" | "projects" | "harnesses";

interface UsageTablesProps {
  /** 服务端聚合的各维度分组（M6 起不再由前端全量计算）。 */
  groups: UsageGroups | null;
  records: UsageRecordsPage | null;
  recordsLoading: boolean;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  tab: DetailTab;
  onTabChange: (tab: DetailTab) => void;
  filteredCount: number;
  onExport: () => void;
  updating: boolean;
}

export const headClass = "h-11 border-border/70 px-4 text-[11px] font-normal text-muted-foreground";
export const cellClass = "border-border/70 px-4 py-3 text-[13px] tabular-nums";

/** 状态徽章词汇表（全站统一）：语义色小徽章，不整行上色。 */
export function StatusBadge({
  tone,
  children,
}: {
  tone: "success" | "danger" | "warning" | "neutral" | "info";
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium",
        tone === "success" && "bg-success-surface text-success",
        tone === "danger" && "bg-danger-surface text-danger",
        tone === "warning" && "bg-warning-surface text-warning",
        tone === "info" && "bg-accent text-accent-foreground",
        tone === "neutral" && "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

/** 成功率分级：≥99% 正常、95–99% 注意、<95% 异常。 */
export function successRateClass(rate: number): string {
  if (rate >= 0.99) return "text-success";
  if (rate >= 0.95) return "text-warning";
  return "text-danger";
}
const RECORDS_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const providerColors: Record<string, string> = {
  DeepSeek: "bg-blue-500/15 text-blue-400",
  "Moonshot AI": "bg-violet-500/15 text-violet-400",
  Anthropic: "bg-orange-500/15 text-orange-400",
  OpenAI: "bg-emerald-500/15 text-emerald-400",
  Google: "bg-sky-500/15 text-sky-400",
  "Alibaba Cloud": "bg-cyan-500/15 text-cyan-400",
  Volcengine: "bg-red-500/15 text-red-400",
  MiniMax: "bg-rose-500/15 text-rose-400",
  CodeBuddy: "bg-amber-500/15 text-amber-400",
  Qoder: "bg-violet-500/15 text-violet-400",
  // ZCode 的 provider 字段是它自身的 providerId（如 account:bigmodel-individual-coding-plan）。
  "account:bigmodel-individual-coding-plan": "bg-emerald-500/15 text-emerald-400",
  "account:bigmodel-start-plan": "bg-teal-500/15 text-teal-400",
  "bigmodel-api": "bg-emerald-500/15 text-emerald-400",
};

export function ProviderMark({ name, small = false }: { name: string; small?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md font-semibold",
        small ? "size-6 text-[10px]" : "size-7 text-xs",
        providerColors[name] ?? "bg-slate-500/15 text-slate-400",
      )}
      aria-hidden="true"
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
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
          <div>
            <div className="text-sm">{title}</div>
            <div className="mt-1 text-xs opacity-70">{description}</div>
          </div>
        </div>
      </TableCell>
    </TableRow>
  );
}

export const SPEED_HELP =
  "汇总速度 = Σ输出 Tokens ÷ Σ耗时（只统计输出 ≥ 200 且耗时 ≥ 1s 的请求）。CodeBuddy 等会话日志没有精确计时，耗时按时间戳估算且含首字等待，结果偏低，仅作参考；ZCode 与 Antigravity 记录的是精确请求耗时（同样含首字等待，Antigravity 为原生库的首字等待 + 流式时长）。";

const REQUEST_SPEED_HELP =
  "速度 = 输出 Tokens ÷ 耗时（含首字等待）。仅输出 ≥ 200 且耗时 ≥ 1s 的请求展示；Antigravity 使用原生库的精确耗时。";

export const FIRST_TOKEN_HELP =
  "首字时间（TTFT）= 请求发出到上游开始输出的等待。ZCode / KCode / Antigravity / DSH 是各自本地记录的原生计时；Claude Code 只有回复以思考块开头时才能按 thinkingDurationMs 推出，Codex 只有新版日志里带 started_at_ms 的输出项才能推出——带 ≈ 的按时间戳推算，起点是上一条日志写盘的时刻（含客户端组装请求的时间），系统性偏高。CodeBuddy / WorkBuddy / Qoder / Pi Desktop 的本地会话没有首字计时。分组行取中位数（不会被个别排队、冷启动的慢请求拉高）。";

/** 分组行的首字：精确中位数优先，没有才回落估算中位数并带 ≈。 */
export function firstTokenCell(
  stat: Pick<GroupStat, "firstTokenMedianMs" | "estFirstTokenMedianMs">,
): { text: string; estimated: boolean } | null {
  const precise = formatFirstTokenSeconds(stat.firstTokenMedianMs);
  if (precise !== null) return { text: precise, estimated: false };
  const estimated = formatFirstTokenSeconds(stat.estFirstTokenMedianMs);
  return estimated === null ? null : { text: estimated, estimated: true };
}

/** 单条请求的首字；Claude / Codex 按时间戳推算，展示带 ≈。 */
export function requestFirstTokenCell(record: UsageRecord): string | null {
  const value = formatFirstTokenSeconds(record.firstTokenMs);
  if (value === null) return null;
  return PRECISE_FIRST_TOKEN_HARNESSES.has(record.harness) ? value : `≈ ${value}`;
}

function RequestSpeedValue({ record }: { record: UsageRecord }) {
  const speed = formatEstimatedTokensPerSecond(record);
  if (speed == null) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-flex items-baseline gap-0.5" title={REQUEST_SPEED_HELP}>
      <span>≈ {speed}</span>
      <span className="text-[11px] font-normal text-muted-foreground">tok/s</span>
    </span>
  );
}

function SpeedCell({ stat }: { stat: SpeedTotals }) {
  const speed = formatAggregateTokensPerSecond(stat);
  return (
    <TableCell className={cn(cellClass, "text-right")} title={SPEED_HELP}>
      {speed == null ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        <span className="inline-flex items-baseline gap-0.5">
          <span>≈ {speed}</span>
          <span className="text-[11px] font-normal text-muted-foreground">tok/s</span>
        </span>
      )}
    </TableCell>
  );
}

function GroupTable({ stats, dimension }: { stats: GroupStat[]; dimension: DetailTab }) {
  const firstLabel =
    dimension === "models"
      ? "模型"
      : dimension === "providers"
        ? "供应商"
        : dimension === "harnesses"
          ? "Harness"
          : "项目";
  return (
    <Table className="min-w-[920px]">
      <TableHeader>
        <TableRow className="border-border/70 hover:bg-transparent">
          <TableHead className={cn(headClass, "pl-6")}>{firstLabel}</TableHead>
          <TableHead className={cn(headClass, "text-right font-medium text-foreground/80")} aria-sort="descending">
            <span className="inline-flex items-center gap-1.5">
              请求数 <ArrowDown className="size-3 text-primary" />
            </span>
          </TableHead>
          <TableHead className={cn(headClass, "text-right")}>Tokens</TableHead>
          <TableHead className={cn(headClass, "text-right")} title="按本地模型价格目录估算的美元成本；未定价请求不计入">估算成本</TableHead>
          <TableHead className={cn(headClass, "text-right")}>计费 Credits</TableHead>
          <TableHead className={cn(headClass, "text-right")} title={SPEED_HELP}>
            <span className="inline-flex items-center gap-0.5">
              速度 <Gauge className="size-3 text-muted-foreground" />
            </span>
          </TableHead>
          <TableHead className={cn(headClass, "text-right")} title={FIRST_TOKEN_HELP}>
            首字
          </TableHead>
          <TableHead className={cn(headClass, "text-right")}>缓存命中率</TableHead>
          <TableHead className={cn(headClass, "text-right")}>成功率</TableHead>
          <TableHead className={cn(headClass, "pr-6 text-right")}>最近使用</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {stats.length === 0 ? (
          <EmptyRow colSpan={10} />
        ) : (
          stats.map((stat) => {
            const label =
              dimension === "harnesses" ? getHarnessLabel(stat.key as HarnessId) : stat.key;
            return (
              <TableRow key={stat.key} className="border-border/70 hover:bg-muted/35">
                <TableCell className={cn(cellClass, "pl-6")}>
                  <div className="flex max-w-[300px] items-center gap-3">
                    <ProviderMark
                      name={dimension === "projects" ? "Y Token" : label}
                      small={dimension !== "providers" && dimension !== "harnesses"}
                    />
                    <span
                      className={cn(
                        "truncate",
                        dimension !== "projects" && dimension !== "harnesses" && "font-mono text-xs",
                      )}
                      title={label}
                    >
                      {label}
                    </span>
                  </div>
                </TableCell>
                <TableCell className={cn(cellClass, "text-right font-medium")}>
                  {stat.requests.toLocaleString("zh-CN")}
                </TableCell>
                <TableCell className={cn(cellClass, "text-right")}>
                  <span title={stat.hasTokens ? stat.tokens.toLocaleString("zh-CN") : "Token 数据未上报"}>
                    {stat.hasTokens ? formatCompact(stat.tokens) : "—"}
                  </span>
                </TableCell>
                <TableCell
                  className={cn(cellClass, "text-right font-medium")}
                  title={stat.unpricedRequests > 0 ? `${stat.unpricedRequests} 条请求未定价，当前为已定价部分下限` : "按本地模型价格目录估算的美元成本"}
                >
                  {formatUsdCost(stat.costUsd, stat.hasCost)}
                  {stat.unpricedRequests > 0 ? "*" : ""}
                </TableCell>
                <TableCell className={cn(cellClass, "text-right")}>
                  {stat.mixedCreditUnits ? (
                    <CreditBreakdown items={stat.creditsByHarness} className="ml-auto max-w-[180px] text-xs" />
                  ) : (
                    <>
                      {formatCredits(stat.credits, stat.hasCredit)}
                      {stat.unbilledCredits > 0 && (
                        <div className="mt-0.5 text-[11px] font-normal text-muted-foreground">
                          另有 {formatCredits(stat.unbilledCredits)} 未计费
                        </div>
                      )}
                    </>
                  )}
                </TableCell>
                <SpeedCell stat={stat} />
                <TableCell className={cn(cellClass, "text-right")} title={FIRST_TOKEN_HELP}>
                  {(() => {
                    const firstToken = firstTokenCell(stat);
                    if (firstToken === null) {
                      return <span className="text-muted-foreground">—</span>;
                    }
                    return firstToken.estimated ? `≈ ${firstToken.text}` : firstToken.text;
                  })()}
                </TableCell>
                <TableCell className={cn(cellClass, "text-right")}>
                  {stat.cacheableInputTokens > 0 ? formatPercent(stat.cacheRate) : "—"}
                </TableCell>
                <TableCell className={cn(cellClass, "text-right")}>
                  <span className={successRateClass(stat.successRate)}>
                    {formatPercent(stat.successRate)}
                  </span>
                </TableCell>
                <TableCell className={cn(cellClass, "pr-6 text-right text-muted-foreground")}>
                  {formatTime(stat.lastUsed)}
                </TableCell>
              </TableRow>
            );
          })
        )}
      </TableBody>
    </Table>
  );
}

function RequestTable({
  records,
  total,
  page,
  pageSize,
  loading,
  unavailable,
  onPageChange,
  onPageSizeChange,
  onSelect,
  selectedKey,
}: {
  records: UsageRecord[];
  total: number;
  page: number;
  pageSize: number;
  loading: boolean;
  unavailable: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onSelect: (record: UsageRecord) => void;
  selectedKey?: string;
}) {
  const rows = records;

  return (
    <div>
      <Table className="min-w-[1420px]">
        <TableHeader>
          <TableRow className="border-border/70 hover:bg-transparent">
            <TableHead className={cn(headClass, "pl-6")}>时间</TableHead>
            <TableHead className={headClass}>Harness</TableHead>
            <TableHead className={headClass}>项目</TableHead>
            <TableHead className={headClass}>模型</TableHead>
            <TableHead className={cn(headClass, "text-right")}>输入</TableHead>
            <TableHead className={cn(headClass, "text-right")}>输出</TableHead>
            <TableHead className={cn(headClass, "text-right")}>缓存</TableHead>
            <TableHead className={cn(headClass, "text-right")}>总 Tokens</TableHead>
            <TableHead className={cn(headClass, "text-right")} title="按本地模型价格目录估算的美元成本；未定价请求显示 —">价格</TableHead>
            <TableHead className={cn(headClass, "text-right")} title={SPEED_HELP}>
              <span className="inline-flex items-center gap-0.5">
                速度 <Gauge className="size-3 text-muted-foreground" />
              </span>
            </TableHead>
            <TableHead className={cn(headClass, "text-right")} title={FIRST_TOKEN_HELP}>
              首字
            </TableHead>
            <TableHead className={cn(headClass, "text-right")}>Credits</TableHead>
            <TableHead className={cn(headClass, "pr-6 text-right")}>状态</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <EmptyRow colSpan={13} title="正在加载请求日志…" description="请稍候，日志返回后会自动展示" />
          ) : unavailable ? (
            <EmptyRow colSpan={13} title="请求日志加载失败" description="请点击上方“重试”，请勿将此状态理解为零条请求" />
          ) : rows.length === 0 ? (
            <EmptyRow colSpan={13} />
          ) : (
            rows.map((record) => (
              <TableRow
                key={record.id}
                tabIndex={0}
                aria-label={`查看 ${record.model} 请求详情`}
                aria-selected={selectedKey === `${record.harness}:${record.id}`}
                onClick={() => onSelect(record)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelect(record);
                  }
                }}
                className={cn(
                  "cursor-pointer border-border/70 hover:bg-muted/35 focus-visible:bg-accent/60 focus-visible:outline-none",
                  selectedKey === `${record.harness}:${record.id}` &&
                    "bg-accent/60 shadow-[inset_2px_0_0_var(--primary)]",
                )}
              >
                <TableCell className={cn(cellClass, "pl-6 text-muted-foreground")}>
                  {formatTime(record.timestamp)}
                </TableCell>
                <TableCell className={cellClass}>
                  <span className="inline-flex items-center gap-2">
                    <ProviderMark name={getHarnessLabel(record.harness)} small />
                    {getHarnessLabel(record.harness)}
                  </span>
                </TableCell>
                <TableCell className={cellClass}>{record.project}</TableCell>
                <TableCell className={cellClass}>
                  <div className="flex max-w-[230px] items-center gap-2.5">
                    <ProviderMark name={record.provider} small />
                    <span className="truncate font-mono text-xs" title={record.model}>
                      {record.model}
                    </span>
                  </div>
                </TableCell>
                <TableCell className={cn(cellClass, "text-right")}>
                  {record.hasTokenUsage ? formatCompact(record.inputTokens) : "—"}
                </TableCell>
                <TableCell className={cn(cellClass, "text-right")}>
                  {record.hasTokenUsage ? formatCompact(record.outputTokens) : "—"}
                </TableCell>
                <TableCell className={cn(cellClass, "text-right text-muted-foreground")}>
                  {record.hasTokenUsage ? formatCompact(record.cacheReadTokens) : "—"}
                </TableCell>
                <TableCell className={cn(cellClass, "text-right font-medium")}>
                  {record.hasTokenUsage ? formatCompact(record.totalTokens) : "—"}
                </TableCell>
                <TableCell
                  className={cn(cellClass, "text-right font-medium")}
                  title={record.pricingModel ? `按价格模型 ${record.pricingModel} 估算` : "未在本地价格目录命中模型"}
                >
                  {formatUsdCost(record.totalCostUsd, record.totalCostUsd !== undefined)}
                </TableCell>
                <TableCell className={cn(cellClass, "text-right")}>
                  <RequestSpeedValue record={record} />
                </TableCell>
                <TableCell className={cn(cellClass, "text-right")} title={FIRST_TOKEN_HELP}>
                  {requestFirstTokenCell(record) ?? (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className={cn(cellClass, "text-right")}>
                  {record.billable === false ? (
                    <span
                      className="text-muted-foreground"
                      title={`服务端报告 ${formatCredits(record.reportedCredits ?? 0)} Credits，标记为不计费`}
                    >
                      未计费
                    </span>
                  ) : (
                    formatCredits(record.credits, record.hasCredit)
                  )}
                </TableCell>
                <TableCell className={cn(cellClass, "pr-6 text-right")}>
                  {record.status === "success" ? (
                    <StatusBadge tone="success">
                      <CheckCircle2 className="size-3.5" /> 成功
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="danger">
                      <CircleAlert className="size-3.5" /> 失败
                    </StatusBadge>
                  )}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      <RequestPagination
        total={total}
        page={page}
        pageSize={pageSize}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    </div>
  );
}

export type LogPageProps = Pick<
  UsageTablesProps,
  "records" | "recordsLoading" | "page" | "pageSize" | "onPageChange" | "onPageSizeChange" | "onExport"
>;

export function RequestPagination({
  total, page, pageSize, onPageChange, onPageSizeChange,
}: Pick<LogPageProps, "page" | "pageSize" | "onPageChange" | "onPageSizeChange"> & { total: number }) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-t border-border/70 px-3 py-2 text-xs text-muted-foreground sm:px-5">
      <span>共 {total.toLocaleString("zh-CN")} 条 · 每页 {pageSize} 条</span>
      <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-4">
        <Select
          value={String(pageSize)}
          onValueChange={(value) => {
            if (value !== null) onPageSizeChange(Number(value));
          }}
        >
          <SelectTrigger size="sm" className="border-border/70 text-xs" aria-label="每页条数">
            <SelectValue>{`${pageSize} 条/页`}</SelectValue>
          </SelectTrigger>
          <SelectContent side="top" align="end">
            {RECORDS_PAGE_SIZE_OPTIONS.map((option) => (
              <SelectItem key={option} value={String(option)} className="text-xs">
                {option} 条/页
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="上一页"
            disabled={page === 0}
            onClick={() => onPageChange(Math.max(0, page - 1))}
          >
            <ChevronLeft />
          </Button>
          <span className="min-w-20 text-center tabular-nums">
            第 <span className="mx-0.5">{page + 1} / {pageCount}</span> 页
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="下一页"
            disabled={page >= pageCount - 1}
            onClick={() => onPageChange(Math.min(pageCount - 1, page + 1))}
          >
            <ChevronRight />
          </Button>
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

export function UsageTables({
  groups,
  records,
  recordsLoading,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  tab,
  onTabChange,
  filteredCount,
  onExport,
  updating,
}: UsageTablesProps) {
  const { selectRecord, detailDialog, selectedKey } = useRequestDetail(records?.records ?? []);

  const emptyGroups: UsageGroups = {
    harness: [],
    provider: [],
    model: [],
    project: [],
  };
  const resolved = groups ?? emptyGroups;
  const tabItems: Array<{ id: DetailTab; label: string; count: number }> = [
    { id: "logs", label: "请求日志", count: filteredCount },
    { id: "harnesses", label: "Harness", count: resolved.harness.length },
    { id: "providers", label: "供应商", count: resolved.provider.length },
    { id: "models", label: "模型", count: resolved.model.length },
    { id: "projects", label: "项目", count: resolved.project.length },
  ];

  return (
    <section id="usage-details" className="panel overflow-hidden">
      <div className="flex h-14 items-center border-b border-border/70 pr-2 sm:pr-3">
        <div
          role="tablist"
          aria-label="用量明细"
          className="scrollbar-subtle flex h-14 min-w-0 flex-1 items-stretch overflow-x-auto px-1 sm:px-2"
        >
          {tabItems.map((item, index) => (
            <button
              key={item.id}
              id={`usage-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              aria-controls={`usage-panel-${item.id}`}
              tabIndex={tab === item.id ? 0 : -1}
              onClick={() => onTabChange(item.id)}
              onKeyDown={(event) => {
                let nextIndex: number | null = null;
                if (event.key === "ArrowRight") nextIndex = (index + 1) % tabItems.length;
                if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabItems.length) % tabItems.length;
                if (event.key === "Home") nextIndex = 0;
                if (event.key === "End") nextIndex = tabItems.length - 1;
                if (nextIndex === null) return;
                event.preventDefault();
                const nextTab = tabItems[nextIndex].id;
                onTabChange(nextTab);
                document.getElementById(`usage-tab-${nextTab}`)?.focus();
              }}
              className={cn(
                "relative flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 text-[13px] font-medium transition-colors sm:px-4",
                tab === item.id ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
              <span
                className={cn(
                  "rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground",
                  updating && item.id === tab && "animate-pulse",
                )}
              >
                {item.count}
              </span>
              <span
                className={cn(
                  "absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-foreground transition-opacity",
                  tab === item.id ? "opacity-100" : "opacity-0",
                )}
              />
            </button>
          ))}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={filteredCount === 0}
          onClick={onExport}
          className="shrink-0 text-muted-foreground"
        >
          <Download /> 导出 CSV
        </Button>
      </div>

      <div
        id={`usage-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`usage-tab-${tab}`}
      >
        {tab === "logs" && (
          <RequestTable
            records={records?.records ?? []}
            total={records?.total ?? 0}
            page={page}
            pageSize={pageSize}
            loading={recordsLoading && records === null}
            unavailable={records === null && !recordsLoading}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            onSelect={selectRecord}
            selectedKey={selectedKey}
          />
        )}
        {tab === "harnesses" && <GroupTable stats={resolved.harness} dimension="harnesses" />}
        {tab === "providers" && <GroupTable stats={resolved.provider} dimension="providers" />}
        {tab === "models" && <GroupTable stats={resolved.model} dimension="models" />}
        {tab === "projects" && <GroupTable stats={resolved.project} dimension="projects" />}
      </div>

      {detailDialog}
    </section>
  );
}

export function useRequestDetail(records: UsageRecord[] = []) {
  // 详情按 (harness, record_id) 查询；先用行内数据乐观展示，返回后替换。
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
    // 快速切换行时只接受最后一次请求，避免慢响应覆盖用户正在查看的详情。
    detailRequest.current?.abort();
    const request = new AbortController();
    detailRequest.current = request;
    setDetail(record);
    setDetailLoading(true);
    const search = new URLSearchParams({
      harness: record.harness,
      recordId: record.id,
    });
    fetch(`/api/usage/records/detail?${search}`, { cache: "no-store", signal: request.signal })
      .then(async (response) => (response.ok ? ((await response.json()) as UsageRecord) : null))
      .then((fresh) => {
        if (fresh && !request.signal.aborted) setDetail(fresh);
      })
      .catch(() => undefined)
      .finally(() => {
        if (detailRequest.current === request) {
          detailRequest.current = null;
          setDetailLoading(false);
        }
      });
  };

  const selectedIndex = detail
    ? records.findIndex((record) => record.id === detail.id && record.harness === detail.harness)
    : -1;
  const selectedKey = detail ? `${detail.harness}:${detail.id}` : undefined;
  const selectOffset = (delta: number) => {
    const next = records[selectedIndex + delta];
    if (next) selectRecord(next);
  };

  const detailDialog = (
    <Dialog open={detail !== null} onOpenChange={(open) => !open && closeDetail()}>
      <DialogContent
        showCloseButton={false}
        className="inset-y-0 right-0 left-auto flex h-dvh max-h-none w-[min(380px,100%)] translate-x-0 translate-y-0 flex-col gap-0 overflow-y-auto rounded-none border-l border-border p-0 data-open:slide-in-from-right data-closed:slide-out-to-right sm:max-w-[380px]"
      >
        {detail && (
          <>
            <DialogHeader className="shrink-0 border-b border-border/70 px-5 pb-4 pt-5">
              <DialogTitle className="break-all font-mono text-[15px] font-semibold">
                {detail.model}
              </DialogTitle>
              <DialogDescription className="break-all text-xs">
                {formatTime(detail.timestamp)} · {getHarnessLabel(detail.harness)} · {detail.project}
                {detailLoading ? " · 正在按 ID 查询详情…" : ""}
              </DialogDescription>
              <div className="flex items-center gap-4 pt-1 text-xs">
                <button
                  type="button"
                  className="text-primary disabled:pointer-events-none disabled:opacity-40"
                  disabled={selectedIndex <= 0}
                  onClick={() => selectOffset(-1)}
                >
                  上一条
                </button>
                <button
                  type="button"
                  className="text-primary disabled:pointer-events-none disabled:opacity-40"
                  disabled={selectedIndex === -1 || selectedIndex >= records.length - 1}
                  onClick={() => selectOffset(1)}
                >
                  下一条
                </button>
                <DialogClose className="ml-auto text-muted-foreground hover:text-foreground">
                  关闭
                </DialogClose>
              </div>
            </DialogHeader>
            <div className="flex-1 space-y-2.5 px-5 py-4">
              <DetailItem
                label="输入 Tokens（不含缓存）"
                value={detail.hasTokenUsage ? detail.inputTokens.toLocaleString("zh-CN") : "—（该来源未上报）"}
              />
              <DetailItem
                label="输出 Tokens"
                value={detail.hasTokenUsage ? detail.outputTokens.toLocaleString("zh-CN") : "—（该来源未上报）"}
              />
              <DetailItem
                label="缓存读取"
                value={detail.hasTokenUsage ? detail.cacheReadTokens.toLocaleString("zh-CN") : "0（该来源未上报）"}
              />
              <DetailItem
                label="缓存写入"
                value={detail.hasTokenUsage ? detail.cacheCreationTokens.toLocaleString("zh-CN") : "0"}
              />
              <DetailItem
                label="估算成本（本地价格表）"
                value={
                  detail.totalCostUsd === undefined
                    ? detail.hasTokenUsage
                      ? "未定价"
                      : "—"
                    : `${formatUsdCost(detail.totalCostUsd, true)}${detail.pricingModel ? ` · 按 ${detail.pricingModel}` : ""}`
                }
              />
              <DetailItem label="计费 Credits" value={formatCredits(detail.credits, detail.hasCredit)} />
              <DetailItem
                label="首字 / 耗时"
                value={[
                  detail.firstTokenMs !== undefined
                    ? PRECISE_FIRST_TOKEN_HARNESSES.has(detail.harness)
                      ? formatFirstTokenSeconds(detail.firstTokenMs) ?? "—"
                      : `≈ ${formatFirstTokenSeconds(detail.firstTokenMs) ?? "—"}（估算）`
                    : "—",
                  detail.estimatedDurationMs !== undefined
                    ? `${(detail.estimatedDurationMs / 1000).toFixed(1)} s${detail.harness === "antigravity" ? "" : "（估算）"}`
                    : "—",
                ].join(" / ")}
              />
              <DetailItem
                label="速度"
                value={
                  formatEstimatedTokensPerSecond(detail) == null
                    ? "—（未达速度门槛）"
                    : `${detail.harness === "antigravity" ? "" : "≈ "}${formatEstimatedTokensPerSecond(detail)} tok/s`
                }
              />
              {detail.billable !== undefined && (
                <DetailItem label="计费状态" value={detail.billable ? "计费" : "不计费"} />
              )}
              {detail.billable === false && detail.reportedCredits !== undefined && (
                <DetailItem
                  label="服务端报告 Credits"
                  value={`${formatCredits(detail.reportedCredits)}（未扣费）`}
                />
              )}
              {detail.contextUsageRatio !== undefined && (
                <DetailItem
                  label="请求时上下文占用"
                  value={formatPercent(detail.contextUsageRatio)}
                />
              )}
              <DetailItem label="会话 ID" value={detail.sessionId} mono />
              <DetailItem label="请求 ID" value={detail.requestId} mono />
            </div>
            <details className="shrink-0 border-t border-border/70 px-5 py-3.5 text-xs leading-5 text-muted-foreground">
              <summary className="cursor-pointer select-none">口径说明</summary>
              <p className="mt-2">
                {detail.hasTokenUsage
                  ? detail.inputTokenSemantics === "fresh"
                    ? "输入是否含缓存：输入 Tokens 不包含缓存读写；总 Tokens 已合并输入、输出与缓存读写。"
                    : "输入是否含缓存：输入 Tokens 已包含缓存读取；总 Tokens 采用原始 total_tokens，不重复累计。"
                  : "该 Harness 的本地记录未提供有效 Token 数值，仅展示 Credits 与请求信息。"}
                {detail.estimatedDurationMs !== undefined &&
                  (detail.harness === "antigravity"
                    ? " 耗时取自 Antigravity 原生会话库（首字等待 + 流式时长，含首字），速度 = 输出 Tokens ÷ 耗时；仅统计输出 ≥ 200 Tokens 且耗时 ≥ 1s 的请求。"
                    : " 速度与耗时为估算值：按会话时间戳推算（消息完成时刻 − 请求起点），含首字等待，仅统计输出 ≥ 200 Tokens 且耗时 ≥ 1s 的请求。")}
                {detail.firstTokenMs !== undefined &&
                  (PRECISE_FIRST_TOKEN_HARNESSES.has(detail.harness)
                    ? " 首字时间为该 Harness 的原生计时。"
                    : " 首字时间按会话时间戳推算，起点含客户端组装请求的时间，系统性偏高。")}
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
