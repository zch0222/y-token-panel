"use client";

import { ArrowDown, ArrowRight, ArrowUp, Search, X } from "lucide-react";
import { HarnessIcon } from "@/components/dashboard/harness-brand-icon";
import { SortableTableHead } from "@/components/dashboard/sortable-table-head";
import { EmptyRow, RequestPagination } from "@/components/dashboard/usage-tables";
import { KpiCard } from "@/components/dashboard/widgets/kpi-card";
import { SessionCacheRateDistribution } from "@/components/dashboard/widgets/session-cache-rate-distribution";
import { SessionScatter } from "@/components/dashboard/widgets/session-scatter";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  CACHE_RATE_HELP,
  formatCost,
  formatDuration,
  formatFirstToken,
  formatSpeed,
  firstTokenView,
  SESSION_CACHE_RATE_HELP,
  shortSessionId,
  speedOf,
} from "@/lib/usage-metrics";
import {
  formatCompact,
  formatPercent,
  formatTime,
  getHarnessLabel,
  type HarnessId,
  type SessionSortKey,
  type SortOrder,
  type UsageSessionsView,
  type UsageSessionStat,
  type UsageSummary,
} from "@/lib/usage";

const sortLabels: Record<SessionSortKey, string> = {
  lastActive: "最近活跃",
  startedAt: "开始时间",
  duration: "时长",
  requests: "请求数",
  tokens: "Tokens",
  cacheRate: "缓存命中率",
  costUsd: "估算费用",
  speed: "输出速度",
};

function CacheRateCell({ session }: { session: UsageSessionStat }) {
  if (session.cacheableInputTokens <= 0) return <TableCell className="text-xs text-muted-foreground">—</TableCell>;
  return (
    <TableCell className="text-xs" title={`缓存读取 ${session.cacheReadTokens.toLocaleString("zh-CN")} / 可缓存输入 ${session.cacheableInputTokens.toLocaleString("zh-CN")}`}>
      <div className="flex items-center justify-end gap-2">
        <span className="h-1.5 w-10 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <span className="block h-full rounded-full bg-chart-1" style={{ width: `${Math.min(100, session.cacheRate * 100)}%` }} />
        </span>
        <span className="font-medium tabular-nums">{formatPercent(session.cacheRate)}</span>
      </div>
    </TableCell>
  );
}

export function SessionsPage({
  data,
  summary,
  loading,
  updating,
  search,
  onSearchChange,
  sort,
  order,
  onSort,
  onPageChange,
  onPageSizeChange,
  onOpen,
}: {
  data: UsageSessionsView | null;
  /** 全局筛选下所有命中记录的汇总（Token 加权命中率来自这里）。 */
  summary: UsageSummary | null;
  loading: boolean;
  updating: boolean;
  search: string;
  onSearchChange: (value: string) => void;
  sort: SessionSortKey;
  order: SortOrder;
  onSort: (sort: SessionSortKey, order: SortOrder) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onOpen: (harness: HarnessId, sessionId: string) => void;
}) {
  const overview = data?.overview;
  const open = (session: UsageSessionStat) => onOpen(session.harness, session.sessionId);
  const head = (label: string, key: SessionSortKey, className?: string) => (
    <SortableTableHead label={label} sortKey={key} sort={sort} order={order} onSort={onSort} align="right" className={className} />
  );
  const columnCount = 12;

  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard label="会话数" value={overview ? overview.sessionCount.toLocaleString("zh-CN") : "—"} detail={overview?.requestsMean != null ? `平均每会话 ${overview.requestsMean >= 10 ? Math.round(overview.requestsMean) : overview.requestsMean.toFixed(1)} 次请求` : undefined} />
        <KpiCard
          label="缓存命中率"
          hint={CACHE_RATE_HELP}
          value={summary && summary.cacheableInputTokens > 0 ? formatPercent(summary.cacheRate) : "—"}
          detail={summary && summary.cacheableInputTokens > 0 ? `缓存读取 ${formatCompact(summary.cacheReadTokens)} / 可缓存输入 ${formatCompact(summary.cacheableInputTokens)}` : "当前范围未上报缓存字段"}
        />
        <KpiCard
          label="会话命中率中位数"
          hint={SESSION_CACHE_RATE_HELP}
          value={overview?.cacheRateMedian != null ? formatPercent(overview.cacheRateMedian) : "—"}
          detail={overview ? `${overview.cacheReportedSessions.toLocaleString("zh-CN")}/${overview.sessionCount.toLocaleString("zh-CN")} 个会话上报缓存` : undefined}
        />
        <KpiCard label="每会话 Tokens 中位数" value={overview?.tokensMedian != null ? formatCompact(overview.tokensMedian) : "—"} detail={overview?.tokensMean != null ? `平均 ${formatCompact(Math.round(overview.tokensMean))}` : undefined} />
        <KpiCard label="会话时长中位数" value={overview?.durationMedianMs != null ? formatDuration(overview.durationMedianMs) : "—"} detail="仅统计多请求会话" />
      </div>

      <div className="mt-5 grid items-stretch gap-5 xl:grid-cols-2">
        <SessionCacheRateDistribution buckets={overview?.cacheRateBuckets ?? []} reported={overview?.cacheReportedSessions ?? 0} total={overview?.sessionCount ?? 0} />
        <SessionScatter points={overview?.scatter ?? []} truncated={overview?.scatterTruncated ?? false} onOpen={onOpen} />
      </div>

      <section className="panel mt-5 overflow-hidden" aria-label="会话列表">
        <div className="flex flex-wrap items-center gap-2 border-b border-border/70 px-3 py-2.5 sm:px-5">
          <h2 className="text-[15px] font-semibold">会话列表</h2>
          <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 text-muted-foreground focus-within:border-ring sm:ml-auto sm:max-w-[280px]">
            <Search className="size-3.5 shrink-0" />
            <input aria-label="检索会话" className="min-w-0 flex-1 text-xs text-foreground outline-none placeholder:text-muted-foreground" placeholder="搜索会话 ID、项目或模型" maxLength={300} value={search} onChange={(event) => onSearchChange(event.target.value)} />
            {search && <button type="button" aria-label="清空搜索" onClick={() => onSearchChange("")} className="hover:text-foreground"><X className="size-3.5" /></button>}
          </div>
        </div>

        <div className="hidden overflow-x-auto md:block">
          <Table className="min-w-[1180px] text-xs tabular-nums">
            <TableHeader>
              <TableRow className="group/header bg-muted/20 hover:bg-muted/20">
                <TableHead className="pl-5 text-xs font-normal text-muted-foreground">会话</TableHead>
                {head("开始时间", "startedAt")}
                {head("时长", "duration")}
                {head("请求数", "requests")}
                {head("Tokens", "tokens")}
                {head("缓存命中率", "cacheRate", "w-36")}
                <TableHead className="text-right text-xs font-normal text-muted-foreground">缓存读取</TableHead>
                {head("估算费用", "costUsd")}
                {head("输出速度", "speed")}
                <TableHead className="text-right text-xs font-normal text-muted-foreground">首 Token P50</TableHead>
                {head("最近活跃", "lastActive")}
                <TableHead className="w-16 pr-5 text-right text-xs font-normal text-muted-foreground">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className={updating && data ? "opacity-60" : undefined}>
              {!data ? <EmptyRow colSpan={columnCount} title={loading ? "正在加载会话统计…" : "会话统计加载失败"} description={loading ? "请稍候" : "请点击上方“重试”"} /> : data.sessions.length === 0 ? <EmptyRow colSpan={columnCount} title="当前筛选范围没有会话" description="可清除搜索或重置全局筛选" /> : data.sessions.map((session) => {
                const ftv = firstTokenView(session);
                return (
                  <TableRow key={session.key} tabIndex={0} aria-label={`打开会话 ${session.sessionId} 详情`} onClick={() => open(session)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(session); } }} className="h-14 cursor-pointer border-border/70 hover:bg-muted/40 focus-visible:bg-accent/60 focus-visible:outline-none">
                    <TableCell className="max-w-64 pl-5">
                      <div className="flex min-w-0 items-center gap-2">
                        <HarnessIcon id={session.harness} size={24} />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium" title={session.project}>{session.project}</div>
                          <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground" title={session.sessionId}>
                            {shortSessionId(session.sessionId)}{session.models[0] ? ` · ${session.models[0].model}${session.models.length > 1 ? ` +${session.models.length - 1}` : ""}` : ""}
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right text-xs text-muted-foreground">{formatTime(session.startedAt)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right text-xs">{session.requests >= 2 ? formatDuration(session.endedAt - session.startedAt) : "—"}</TableCell>
                    <TableCell className="text-right text-xs font-medium">{session.requests.toLocaleString("zh-CN")}</TableCell>
                    <TableCell className="text-right text-xs font-medium" title={session.hasTokens ? session.tokens.toLocaleString("zh-CN") : "未上报"}>{session.hasTokens ? formatCompact(session.tokens) : "—"}</TableCell>
                    <CacheRateCell session={session} />
                    <TableCell className="text-right text-xs">{session.cacheableInputTokens > 0 ? formatCompact(session.cacheReadTokens) : "—"}</TableCell>
                    <TableCell className="text-right text-xs" title={session.unpricedRequests > 0 ? `${session.unpricedRequests} 条请求未定价，费用为下限` : undefined}>{session.hasCost ? formatCost(session.costUsd) + (session.unpricedRequests > 0 ? "*" : "") : "—"}</TableCell>
                    <TableCell className="text-right text-xs">{formatSpeed(speedOf(session))}</TableCell>
                    <TableCell className="text-right text-xs">{formatFirstToken(ftv.p50, ftv.estimated)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right text-xs text-muted-foreground">{formatTime(session.endedAt)}</TableCell>
                    <TableCell className="pr-5 text-right"><Button type="button" variant="ghost" size="sm" className="text-xs text-primary" onClick={(event) => { event.stopPropagation(); open(session); }}>详情</Button></TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        <div className="md:hidden">
          <div className="flex items-center justify-end gap-2 border-b border-border/70 px-3 py-2">
            <Select value={sort} onValueChange={(key) => key && onSort(key as SessionSortKey, "desc")}>
              <SelectTrigger size="sm" aria-label="会话排序字段" className="text-xs"><SelectValue>{sortLabels[sort]}</SelectValue></SelectTrigger>
              <SelectContent align="end">{(Object.keys(sortLabels) as SessionSortKey[]).map((key) => <SelectItem key={key} value={key}>{sortLabels[key]}</SelectItem>)}</SelectContent>
            </Select>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={order === "asc" ? "切换为降序" : "切换为升序"} onClick={() => onSort(sort, order === "asc" ? "desc" : "asc")}>{order === "asc" ? <ArrowUp /> : <ArrowDown />}</Button>
          </div>
          <div className="divide-y divide-border/70">
            {!data ? <div className="p-8 text-center text-xs text-muted-foreground">{loading ? "正在加载会话统计…" : "会话统计加载失败，请点击上方重试"}</div> : data.sessions.length === 0 ? <div className="p-8 text-center text-xs text-muted-foreground">当前筛选范围没有会话，可清除搜索或重置筛选</div> : data.sessions.map((session) => (
              <button key={session.key} type="button" onClick={() => open(session)} className="block w-full p-4 text-left outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2"><HarnessIcon id={session.harness} size={24} /><span className="truncate text-xs font-medium" title={session.project}>{session.project}</span></div>
                  <span className="shrink-0 text-[10px] text-muted-foreground">{formatTime(session.endedAt)}</span>
                </div>
                <div className="mt-1 truncate font-mono text-[10px] text-muted-foreground" title={session.sessionId}>{getHarnessLabel(session.harness)} · {shortSessionId(session.sessionId)}</div>
                <dl className="mt-3 grid grid-cols-3 gap-3 text-xs">
                  <div><dt className="text-muted-foreground">Tokens</dt><dd className="mt-1 font-medium tabular-nums">{session.hasTokens ? formatCompact(session.tokens) : "—"}</dd></div>
                  <div><dt className="text-muted-foreground">缓存命中率</dt><dd className="mt-1 font-medium tabular-nums">{session.cacheableInputTokens > 0 ? formatPercent(session.cacheRate) : "—"}</dd></div>
                  <div><dt className="text-muted-foreground">请求数</dt><dd className="mt-1 font-medium tabular-nums">{session.requests.toLocaleString("zh-CN")}</dd></div>
                </dl>
                <div className="mt-2 inline-flex min-h-6 items-center text-xs text-primary">查看详情 <ArrowRight className="ml-1 size-3" /></div>
              </button>
            ))}
          </div>
        </div>

        {data && <RequestPagination total={data.total} page={data.page} pageSize={data.pageSize} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />}
        <div className="border-t border-border/70 px-3 py-2 text-[11px] text-muted-foreground sm:px-5">仅计入当前筛选范围内的请求 · 搜索只影响列表</div>
        <div className="sr-only" aria-live="polite">{updating || loading ? "正在更新会话统计" : `已更新，共 ${data?.total ?? 0} 个会话`}</div>
      </section>
    </>
  );
}
