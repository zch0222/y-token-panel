"use client";

import { useEffect, useState } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowLeft, CheckCircle2, CircleAlert, RefreshCw, RotateCcw } from "lucide-react";
import { HarnessIcon } from "@/components/dashboard/harness-brand-icon";
import { SortableTableHead } from "@/components/dashboard/sortable-table-head";
import { EmptyRow, IdentifierItem, RequestPagination, useRequestDetail } from "@/components/dashboard/usage-tables";
import { CostComposition } from "@/components/dashboard/widgets/cost-composition";
import { GroupTable } from "@/components/dashboard/widgets/group-table";
import { KpiCard } from "@/components/dashboard/widgets/kpi-card";
import { RankingBars } from "@/components/dashboard/widgets/ranking-bars";
import { ShareDonut } from "@/components/dashboard/widgets/share-donut";
import { TokenComposition } from "@/components/dashboard/widgets/token-composition";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DEFAULT_USAGE_FILTERS } from "@/lib/usage";
import { fetchUsageRecordsPage } from "@/lib/usage-api";
import {
  FIRST_TOKEN_HELP,
  formatCost,
  formatDateTime,
  formatDuration,
  formatFirstToken,
  formatSpeed,
  firstTokenView,
  requestFirstTokenText,
  requestSpeedText,
  SESSION_CACHE_RATE_HELP,
  SPEED_HELP,
  speedOf,
  type GroupMetric,
} from "@/lib/usage-metrics";
import {
  formatCompact,
  formatCredits,
  formatPercent,
  formatTime,
  getCacheableInputTokens,
  getHarnessLabel,
  type RecordSortKey,
  type SessionTimelinePoint,
  type SortOrder,
  type UsageRecord,
  type UsageRecordsPage,
  type UsageSessionDetail,
} from "@/lib/usage";
import { cn } from "@/lib/utils";

function RequestStatus({ status }: { status: "success" | "error" }) {
  return status === "success"
    ? <span className="inline-flex items-center gap-1 text-xs font-medium text-success"><CheckCircle2 className="size-3.5" />成功</span>
    : <span className="inline-flex items-center gap-1 text-xs font-medium text-danger"><CircleAlert className="size-3.5" />失败</span>;
}

/* ---------- 逐请求 Token 构成与缓存命中率 ---------- */

interface TimelineRow {
  index: number;
  freshInput: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
  rate: number | null;
  cumulativeRate: number | null;
  context: number | null;
  point: SessionTimelinePoint;
}

const tokenParts = [
  ["freshInput", "未缓存输入", "var(--chart-1)"],
  ["cacheRead", "缓存读取", "var(--chart-3)"],
  ["cacheCreation", "缓存写入", "var(--chart-4)"],
  ["output", "输出", "var(--chart-2)"],
] as const;

function TimelineTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: TimelineRow }> }) {
  if (!active || !payload?.[0]) return null;
  const row = payload[0].payload;
  const { point } = row;
  const values: Record<(typeof tokenParts)[number][0], number> = { freshInput: row.freshInput, cacheRead: row.cacheRead, cacheCreation: row.cacheCreation, output: row.output };
  return (
    <div className="min-w-56 rounded-lg border border-border bg-popover px-3.5 py-3 text-xs shadow-xl">
      <div className="mb-1 flex items-center justify-between gap-3">
        <span className="text-muted-foreground">{formatTime(point.timestamp)}</span>
        <RequestStatus status={point.status} />
      </div>
      <div className="mb-2 truncate font-mono text-[10px] text-muted-foreground" title={point.model}>{point.model}</div>
      <div className="space-y-1">
        {tokenParts.map(([key, label]) => (
          <div key={key} className="flex justify-between gap-4"><span className="text-muted-foreground">{label}</span><span className="tabular-nums">{values[key].toLocaleString("zh-CN")}</span></div>
        ))}
        <div className="flex justify-between gap-4 border-t border-border/60 pt-1"><span>Tokens</span><span className="font-medium tabular-nums">{point.totalTokens.toLocaleString("zh-CN")}</span></div>
        <div className="flex justify-between gap-4"><span className="text-muted-foreground">缓存命中率</span><span className="tabular-nums">{point.cacheRate === null ? "—" : formatPercent(point.cacheRate)}</span></div>
        {point.costUsd !== null && <div className="flex justify-between gap-4"><span className="text-muted-foreground">估算成本</span><span className="tabular-nums">{formatCost(point.costUsd)}</span></div>}
      </div>
    </div>
  );
}

function SessionTimelineChart({ detail }: { detail: UsageSessionDetail }) {
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const offset = Math.max(0, detail.session.requests - detail.timeline.length);
  let readSum = 0;
  let cacheableSum = 0;
  const rows: TimelineRow[] = [];
  for (const [index, point] of detail.timeline.entries()) {
    readSum += point.cacheReadTokens;
    cacheableSum += point.cacheableInputTokens;
    rows.push({
      index: index + 1 + offset,
      freshInput: point.freshInputTokens,
      cacheRead: point.cacheReadTokens,
      cacheCreation: point.cacheCreationTokens,
      output: point.outputTokens,
      rate: point.cacheRate,
      cumulativeRate: cacheableSum > 0 ? readSum / cacheableSum : null,
      context: point.contextUsageRatio,
      point,
    });
  }
  const hasContext = rows.some((row) => row.context !== null);
  return (
    <section className="panel min-w-0 overflow-hidden" aria-label="逐请求 Token 构成与缓存命中率">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 className="text-[15px] font-semibold">逐请求 Token 构成与缓存命中率</h2>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {tokenParts.map(([, label, color]) => <span key={label} className="inline-flex items-center gap-1.5"><i className="size-2 rounded-[2px]" style={{ backgroundColor: color }} />{label}</span>)}
          <span className="inline-flex items-center gap-1.5"><i className="h-0.5 w-3 rounded-full" style={{ backgroundColor: "var(--chart-5)" }} />单次命中率</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-0.5 w-3 rounded-full" style={{ backgroundColor: "var(--primary)" }} />累计命中率</span>
          {hasContext && <span className="inline-flex items-center gap-1.5"><i className="h-0.5 w-3 rounded-full" style={{ backgroundColor: "var(--muted-foreground)" }} />上下文占用</span>}
        </div>
      </header>
      <div className="px-4 pb-1 pt-4 sm:px-5">
        {rows.length === 0 ? <div className="grid h-[320px] place-items-center text-xs text-muted-foreground">该会话没有请求记录</div> : (
          <div className="h-[320px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows} margin={{ top: 14, right: 4, left: 0, bottom: 0 }} barCategoryGap="22%">
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
                <XAxis dataKey="index" tickFormatter={(v: number) => `#${v}`} axisLine={false} tickLine={false} fontSize={10} minTickGap={16} tickMargin={10} interval="preserveStartEnd" />
                <YAxis yAxisId="tokens" axisLine={false} tickLine={false} fontSize={11} width={44} tickMargin={8} tickFormatter={(v: number) => formatCompact(v)} />
                <YAxis yAxisId="rate" orientation="right" domain={[0, 1]} axisLine={false} tickLine={false} fontSize={10} width={38} tickMargin={8} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} />
                <Tooltip content={<TimelineTooltip />} cursor={{ fill: "var(--muted)", opacity: 0.35 }} />
                {tokenParts.map(([key, , color]) => <Bar key={key} yAxisId="tokens" dataKey={key} stackId="tokens" fill={color} maxBarSize={14} isAnimationActive={!reducedMotion} />)}
                <Line yAxisId="rate" type="monotone" dataKey="rate" stroke="var(--chart-5)" strokeWidth={1.6} dot={false} connectNulls={false} isAnimationActive={!reducedMotion} />
                <Line yAxisId="rate" type="monotone" dataKey="cumulativeRate" stroke="var(--primary)" strokeWidth={1.6} strokeDasharray="5 4" dot={false} connectNulls isAnimationActive={!reducedMotion} />
                {hasContext && <Line yAxisId="rate" type="monotone" dataKey="context" stroke="var(--muted-foreground)" strokeWidth={1.2} strokeDasharray="2 4" dot={false} connectNulls isAnimationActive={!reducedMotion} />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
      <div className="px-4 pb-3 text-[11px] text-muted-foreground sm:px-5">{detail.timelineTruncated ? `仅显示最近 ${detail.timeline.length.toLocaleString("zh-CN")} 条请求，编号沿用原始序号 · ` : ""}右轴：命中率与上下文占用均为 0–100%</div>
    </section>
  );
}

/* ---------- 累计用量 ---------- */

interface CumulativeRow {
  timestamp: number;
  tokens: number;
  costUsd: number;
}

function SessionCumulativeChart({ detail, reducedMotion }: { detail: UsageSessionDetail; reducedMotion: boolean }) {
  let tokens = 0;
  let costUsd = 0;
  const rows: CumulativeRow[] = [];
  for (const point of detail.timeline) {
    tokens += point.totalTokens;
    costUsd += point.costUsd ?? 0;
    rows.push({ timestamp: point.timestamp, tokens, costUsd });
  }
  const hasCost = detail.session.hasCost;
  // 24 小时内只显示 HH:mm；跨天加日期，避免所有刻度都读成同一天。
  const sameDay = rows.length >= 2 && rows[rows.length - 1].timestamp - rows[0].timestamp < 24 * 60 * 60 * 1000;
  const tickTime = (v: number) => sameDay ? formatTime(v).slice(6) : formatTime(v);
  return (
    <section className="panel min-w-0 overflow-hidden" aria-label="累计用量">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 className="text-[15px] font-semibold">累计用量</h2>
        <span className="text-[11px] text-muted-foreground">会话内 Tokens{hasCost ? " 与估算费用" : ""}随时间累积</span>
      </header>
      <div className="px-4 pb-3 pt-4 sm:px-5">
        {rows.length === 0 ? <div className="grid h-[240px] place-items-center text-xs text-muted-foreground">该会话没有请求记录</div> : (
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows} margin={{ top: 16, right: 4, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
                <XAxis dataKey="timestamp" type="number" domain={["dataMin", "dataMax"]} axisLine={false} tickLine={false} fontSize={10} minTickGap={sameDay ? 40 : 64} tickMargin={10} tickFormatter={tickTime} />
                <YAxis yAxisId="tokens" axisLine={false} tickLine={false} fontSize={11} width={44} tickMargin={8} tickFormatter={(v: number) => formatCompact(v)} />
                {hasCost && <YAxis yAxisId="cost" orientation="right" axisLine={false} tickLine={false} fontSize={10} width={44} tickMargin={8} tickFormatter={(v: number) => `$${formatCompact(v)}`} />}
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload?.[0]) return null;
                    const row = payload[0].payload as CumulativeRow;
                    return (
                      <div className="min-w-44 rounded-lg border border-border bg-popover px-3.5 py-3 text-xs shadow-xl">
                        <div className="mb-2 text-muted-foreground">{formatTime(row.timestamp)}</div>
                        <div className="flex justify-between gap-4"><span>累计 Tokens</span><span className="font-medium tabular-nums">{row.tokens.toLocaleString("zh-CN")}</span></div>
                        {hasCost && <div className="mt-1 flex justify-between gap-4 text-muted-foreground"><span>累计费用</span><span className="tabular-nums">{formatCost(row.costUsd)}</span></div>}
                      </div>
                    );
                  }}
                  cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }}
                />
                <Area yAxisId="tokens" type="monotone" dataKey="tokens" stroke="var(--chart-1)" fill="var(--chart-1)" fillOpacity={0.18} strokeWidth={1.8} isAnimationActive={!reducedMotion} />
                {hasCost && <Line yAxisId="cost" type="monotone" dataKey="costUsd" stroke="var(--chart-4)" strokeWidth={1.6} dot={false} isAnimationActive={!reducedMotion} />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------- 逐请求性能 ---------- */

interface PerfRow {
  index: number;
  speed: number | null;
  firstTokenS: number | null;
  point: SessionTimelinePoint;
}

function SessionPerfChart({ detail, reducedMotion }: { detail: UsageSessionDetail; reducedMotion: boolean }) {
  const offset = Math.max(0, detail.session.requests - detail.timeline.length);
  const rows: PerfRow[] = detail.timeline.map((point, index) => ({
    index: index + 1 + offset,
    speed: point.speed,
    firstTokenS: point.firstTokenMs === null ? null : point.firstTokenMs / 1000,
    point,
  }));
  const hasData = rows.some((row) => row.speed !== null || row.firstTokenS !== null);
  return (
    <section className="panel min-w-0 overflow-hidden" aria-label="逐请求性能">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 className="text-[15px] font-semibold">逐请求性能</h2>
        <div className="flex gap-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><i className="h-0.5 w-3 rounded-full" style={{ backgroundColor: "var(--chart-2)" }} />输出速度 tok/s</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-0.5 w-3 rounded-full" style={{ backgroundColor: "var(--chart-5)" }} />首 Token s</span>
        </div>
      </header>
      <div className="px-4 pb-3 pt-4 sm:px-5">
        {!hasData ? <div className="grid h-[240px] place-items-center text-xs text-muted-foreground">没有可估算的速度或首 Token 数据</div> : (
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows} margin={{ top: 16, right: 4, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
                <XAxis dataKey="index" tickFormatter={(v: number) => `#${v}`} axisLine={false} tickLine={false} fontSize={10} minTickGap={16} tickMargin={10} interval="preserveStartEnd" />
                <YAxis yAxisId="speed" axisLine={false} tickLine={false} fontSize={11} width={44} tickMargin={8} tickFormatter={(v: number) => formatCompact(v)} />
                <YAxis yAxisId="first" orientation="right" axisLine={false} tickLine={false} fontSize={10} width={38} tickMargin={8} tickFormatter={(v: number) => `${v}s`} />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload?.[0]) return null;
                    const row = payload[0].payload as PerfRow;
                    return (
                      <div className="min-w-44 rounded-lg border border-border bg-popover px-3.5 py-3 text-xs shadow-xl">
                        <div className="mb-2 text-muted-foreground">#{row.index} · {formatTime(row.point.timestamp)}</div>
                        <div className="flex justify-between gap-4"><span>输出速度</span><span className="font-medium tabular-nums">{formatSpeed(row.speed)}</span></div>
                        <div className="mt-1 flex justify-between gap-4 text-muted-foreground"><span>首 Token</span><span className="tabular-nums">{row.firstTokenS === null ? "—" : `${row.firstTokenS.toFixed(2)}s`}</span></div>
                      </div>
                    );
                  }}
                  cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }}
                />
                <Line yAxisId="speed" type="monotone" dataKey="speed" stroke="var(--chart-2)" strokeWidth={1.6} dot={{ r: 2, fill: "var(--chart-2)", strokeWidth: 0 }} connectNulls={false} isAnimationActive={!reducedMotion} />
                <Line yAxisId="first" type="monotone" dataKey="firstTokenS" stroke="var(--chart-5)" strokeWidth={1.4} dot={{ r: 2, fill: "var(--chart-5)", strokeWidth: 0 }} connectNulls={false} isAnimationActive={!reducedMotion} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------- 会话请求表 ---------- */

function SessionRecords({ detail, onOpenModel }: { detail: UsageSessionDetail; onOpenModel: (model: string) => void }) {
  const [pageState, setPageState] = useState<{ page: number; pageSize: number }>({ page: 0, pageSize: 20 });
  const [sortState, setSortState] = useState<{ sort: RecordSortKey; order: SortOrder }>({ sort: "timestamp", order: "desc" });
  const [result, setResult] = useState<UsageRecordsPage | null>(null);
  /** 最近一次请求的结局（成功/失败），key 标记它对应的请求参数；用于派生 loading 而无需在 effect 内同步 setState。 */
  const [outcome, setOutcome] = useState<{ key: string; error: string | null } | null>(null);
  const { selectRecord, detailDialog, selectedKey } = useRequestDetail(result?.records ?? [], { onSameModel: onOpenModel });
  const { harness, sessionId } = detail.session;
  const requestKey = `${harness}:${sessionId}:${pageState.page}:${pageState.pageSize}:${sortState.sort}:${sortState.order}:${detail.revision}`;

  useEffect(() => {
    let cancelled = false;
    fetchUsageRecordsPage(
      { ...DEFAULT_USAGE_FILTERS, range: "all", harness, session: sessionId },
      pageState.page,
      pageState.pageSize,
      sortState.sort,
      sortState.order,
    )
      .then((data) => { if (!cancelled) { setResult(data); setOutcome({ key: requestKey, error: null }); } })
      .catch(() => { if (!cancelled) setOutcome({ key: requestKey, error: "读取会话请求失败" }); });
    return () => { cancelled = true; };
  }, [harness, sessionId, pageState, sortState, detail.revision, requestKey]);

  const loading = outcome?.key !== requestKey;
  const error = outcome?.key === requestKey && outcome.error ? outcome.error : null;

  const onSort = (sort: RecordSortKey, order: SortOrder) => { setSortState({ sort, order }); setPageState((state) => ({ ...state, page: 0 })); };
  const head = (label: string, key: RecordSortKey, className?: string, defaultOrder: SortOrder = "desc") => (
    <SortableTableHead label={label} sortKey={key} sort={sortState.sort} order={sortState.order} onSort={onSort} defaultOrder={defaultOrder} align="right" className={className} />
  );
  const columnCount = 11;
  const rateOf = (record: UsageRecord) => {
    const cacheable = getCacheableInputTokens(record);
    return cacheable > 0 ? record.cacheReadTokens / cacheable : null;
  };

  return (
    <section className="panel overflow-hidden" aria-label="会话请求">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 className="text-[15px] font-semibold">会话请求</h2>
        <span className="text-[11px] text-muted-foreground">该会话全部请求，不受全局筛选影响</span>
      </header>
      <div className="overflow-x-auto">
        <Table className="min-w-[1100px] text-xs tabular-nums">
          <TableHeader>
            <TableRow className="group/header bg-muted/20 hover:bg-muted/20">
              {head("时间", "timestamp", "w-[120px] pl-5")}
              {head("模型", "model")}
              {head("输入", "inputTokens")}
              {head("输出", "outputTokens")}
              {head("缓存读取", "cacheReadTokens")}
              <TableHead className="text-right text-xs font-normal text-muted-foreground">命中率</TableHead>
              {head("Tokens", "totalTokens")}
              {head("估算成本", "costUsd")}
              {head("速度", "speed")}
              {head("首字", "firstToken", undefined, "asc")}
              <TableHead className="w-[82px] pr-5 text-right text-xs font-normal text-muted-foreground">状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className={loading && result ? "opacity-60" : undefined}>
            {error && !result ? <EmptyRow colSpan={columnCount} title="会话请求加载失败" description="请稍后重试" /> : !result ? <EmptyRow colSpan={columnCount} title="正在加载会话请求…" description="请稍候" /> : result.records.length === 0 ? <EmptyRow colSpan={columnCount} title="该会话没有请求记录" /> : result.records.map((record) => {
              const rate = rateOf(record);
              return (
                <TableRow key={`${record.harness}:${record.id}`} tabIndex={0} aria-label={`查看 ${record.model} 请求详情`} aria-selected={selectedKey === `${record.harness}:${record.id}`} onClick={() => selectRecord(record)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectRecord(record); } }} className={cn("h-11 cursor-pointer border-border/70 hover:bg-muted/40 focus-visible:bg-accent/60 focus-visible:outline-none", selectedKey === `${record.harness}:${record.id}` && "bg-accent/60 shadow-[inset_2px_0_0_var(--primary)]")}>
                  <TableCell className="pl-5 font-mono text-xs"><div>{formatDateTime(record.timestamp)}</div></TableCell>
                  <TableCell className="max-w-56"><div className="truncate text-xs font-medium" title={record.model}>{record.model}</div></TableCell>
                  <TableCell className="text-right text-xs">{record.hasTokenUsage ? formatCompact(record.inputTokens) : "—"}</TableCell>
                  <TableCell className="text-right text-xs">{record.hasTokenUsage ? formatCompact(record.outputTokens) : "—"}</TableCell>
                  <TableCell className="text-right text-xs">{record.hasTokenUsage ? formatCompact(record.cacheReadTokens) : "—"}</TableCell>
                  <TableCell className="text-right text-xs">{rate === null ? "—" : formatPercent(rate)}</TableCell>
                  <TableCell className="text-right text-xs font-medium" title={record.hasTokenUsage ? record.totalTokens.toLocaleString("zh-CN") : "未上报"}>{record.hasTokenUsage ? formatCompact(record.totalTokens) : "—"}</TableCell>
                  <TableCell className="text-right text-xs">{formatCost(record.totalCostUsd)}</TableCell>
                  <TableCell className="text-right text-xs">{requestSpeedText(record)}</TableCell>
                  <TableCell className="text-right text-xs">{requestFirstTokenText(record)}</TableCell>
                  <TableCell className="pr-5 text-right"><RequestStatus status={record.status} /></TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {result && <RequestPagination total={result.total} page={result.page} pageSize={result.pageSize} onPageChange={(page) => setPageState((state) => ({ ...state, page }))} onPageSizeChange={(pageSize) => setPageState({ page: 0, pageSize })} />}
      <div className="border-t border-border/70 px-3 py-2 text-[11px] text-muted-foreground sm:px-5">命中率为单请求口径：缓存读取 ÷ 可缓存输入 · 点击行查看请求详情</div>
      <div className="sr-only" aria-live="polite">{loading ? "正在更新会话请求" : `已更新，共 ${result?.total ?? 0} 条请求`}</div>
      {detailDialog}
    </section>
  );
}

/* ---------- 页面 ---------- */

export function SessionDetailPage({
  detail,
  loading,
  updating,
  error,
  onBack,
  onRetry,
  onOpenModelLogs,
}: {
  detail: UsageSessionDetail | null;
  loading: boolean;
  updating: boolean;
  error: string | null;
  onBack: () => void;
  onRetry: () => void;
  onOpenModelLogs: (model: string) => void;
}) {
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const [groupSort, setGroupSort] = useState<{ metric: GroupMetric; order: SortOrder }>({ metric: "tokens", order: "desc" });

  if (!detail) {
    return (
      <>
        <div className="mb-4"><Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={onBack}><ArrowLeft />返回会话列表</Button></div>
        {loading ? (
          <div className="space-y-4" aria-busy="true" aria-label="正在加载会话详情">
            <div className="panel h-32 animate-pulse" />
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{[0, 1, 2, 3, 4, 5, 6, 7].map((index) => <div key={index} className="panel h-24 animate-pulse" />)}</div>
            <div className="panel h-96 animate-pulse" />
          </div>
        ) : (
          <section className="panel grid place-items-center gap-3 p-10 text-center" aria-label="会话详情加载失败">
            <p className="text-sm text-muted-foreground">{error ?? "未找到该会话，可能尚未同步或已被清理"}</p>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={onBack}><ArrowLeft />返回会话列表</Button>
              <Button type="button" variant="outline" size="sm" onClick={onRetry}><RotateCcw />重试</Button>
            </div>
          </section>
        )}
      </>
    );
  }

  const { session } = detail;
  const ftv = firstTokenView(session);
  const cacheRanking = detail.models
    .filter((row) => row.cacheableInputTokens > 0)
    .map((row) => ({ key: row.key, label: row.key, value: row.cacheRate, valueText: formatPercent(row.cacheRate) }))
    .sort((a, b) => b.value - a.value);
  const totalModelTokens = session.tokens > 0 ? session.tokens : detail.models.reduce((sum, row) => sum + row.tokens, 0);

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3">
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={onBack}><ArrowLeft />返回会话列表</Button>
        {updating && <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"><RefreshCw className="size-3 animate-spin" />更新中</span>}
      </div>

      <section className="panel p-4 sm:p-5" aria-label="会话概览">
        <div className="flex flex-wrap items-start gap-4">
          <HarnessIcon id={session.harness} size={40} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h2 className="truncate text-base font-semibold" title={session.project}>{session.project}</h2>
              {session.projects.length > 1 && <span className="text-xs text-muted-foreground" title={session.projects.join("、")}>+{session.projects.length - 1} 个项目</span>}
              <span className="text-xs text-muted-foreground">{getHarnessLabel(session.harness)}</span>
            </div>
            <div className="mt-2"><IdentifierItem label="会话 ID" value={session.sessionId} /></div>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>开始 {formatDateTime(session.startedAt)}</span>
              <span>最近 {formatDateTime(session.endedAt)}</span>
              <span>持续 {session.requests >= 2 ? formatDuration(session.endedAt - session.startedAt) : "—"}</span>
              {session.hasCredit && !session.mixedCreditUnits && <span>计费 {formatCredits(session.credits, true)}</span>}
            </div>
            {session.models.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {session.models.map((share) => (
                  <span key={share.model} className="inline-flex items-center rounded-md border border-border/70 bg-muted/30 px-2 py-0.5 text-[11px]" title={`${share.requests.toLocaleString("zh-CN")} 次请求`}>
                    {share.model}{totalModelTokens > 0 && <span className="ml-1 text-muted-foreground">{formatPercent(share.tokens / totalModelTokens)}</span>}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="mt-4 border-t border-border/60 pt-3 text-[11px] text-muted-foreground">详情统计该会话全部请求，不受全局筛选影响</div>
      </section>

      <div className="mt-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <KpiCard label="缓存命中率" hint={SESSION_CACHE_RATE_HELP} value={session.cacheableInputTokens > 0 ? formatPercent(session.cacheRate) : "—"} detail={session.cacheableInputTokens > 0 ? `缓存读取 ${formatCompact(session.cacheReadTokens)} / 可缓存输入 ${formatCompact(session.cacheableInputTokens)}` : "该会话未上报缓存字段"} />
        <KpiCard label="总 Tokens" value={session.hasTokens ? formatCompact(session.tokens) : "—"} detail={session.hasTokens ? `输入 ${formatCompact(session.inputTokens)} · 输出 ${formatCompact(session.outputTokens)}` : undefined} />
        <KpiCard label="缓存读取" value={session.hasTokens ? formatCompact(session.cacheReadTokens) : "—"} detail={`缓存写入 ${formatCompact(session.cacheCreationTokens)}`} />
        <KpiCard label="估算费用" value={session.hasCost ? formatCost(session.costUsd) : "—"} detail={session.unpricedRequests > 0 ? `${session.unpricedRequests.toLocaleString("zh-CN")} 条请求未定价，为下限` : undefined} />
        <KpiCard label="请求数" value={session.requests.toLocaleString("zh-CN")} detail={`成功率 ${formatPercent(session.successRate)} · 失败 ${Math.round(session.requests * (1 - session.successRate)).toLocaleString("zh-CN")}`} />
        <KpiCard label="会话时长" value={session.requests >= 2 ? formatDuration(session.endedAt - session.startedAt) : "—"} />
        <KpiCard label="输出速度" hint={SPEED_HELP} value={formatSpeed(speedOf(session))} detail={session.speedSamples > 0 ? `样本 ${session.speedSamples.toLocaleString("zh-CN")} 条` : undefined} />
        <KpiCard label="首 Token P50" hint={FIRST_TOKEN_HELP} value={formatFirstToken(ftv.p50, ftv.estimated)} detail={ftv.samples > 0 ? `P90 ${formatFirstToken(ftv.p90, ftv.estimated)} · 样本 ${ftv.samples.toLocaleString("zh-CN")}` : undefined} />
      </div>

      <div className="mt-5"><SessionTimelineChart detail={detail} /></div>

      <div className="mt-5 grid items-stretch gap-5 xl:grid-cols-2">
        <SessionCumulativeChart detail={detail} reducedMotion={reducedMotion} />
        <SessionPerfChart detail={detail} reducedMotion={reducedMotion} />
      </div>

      {detail.models.length > 1 ? (
        <>
          <div className="mt-5 grid items-stretch gap-5 xl:grid-cols-2">
            <ShareDonut groups={detail.models} dimension="model" />
            <TokenComposition groups={detail.models} dimension="model" />
          </div>
          <div className="mt-5 grid items-stretch gap-5 xl:grid-cols-2">
            <CostComposition groups={detail.models} />
            <RankingBars title="模型缓存命中率" ariaLabel="模型缓存命中率排行" items={cacheRanking} />
          </div>
        </>
      ) : (
        <div className="mt-5 grid items-stretch gap-5 xl:grid-cols-2">
          <TokenComposition groups={detail.models} dimension="model" />
          <CostComposition groups={detail.models} />
        </div>
      )}

      <section className="panel mt-5 overflow-hidden" aria-label="会话模型明细">
        <GroupTable ariaLabel="会话内模型 Token 表" dimension="model" rows={detail.models} columns={["requests", "tokens", "share", "cacheRate", "cacheReadTokens", "costUsd", "speed", "firstToken", "successRate"]} sort={groupSort} onSort={(metric, order) => setGroupSort({ metric, order })} tokenTotal={session.tokens} />
      </section>

      <div className="mt-5"><SessionRecords detail={detail} onOpenModel={onOpenModelLogs} /></div>
    </>
  );
}
