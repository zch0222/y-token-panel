"use client";

import { ArrowRight } from "lucide-react";
import { DimensionLabel } from "@/components/dashboard/widgets/dimension-label";
import { formatCompact, formatPercent, type GroupStat } from "@/lib/usage";
import { formatGroupMetric, rankGroups } from "@/lib/usage-metrics";

export function BreakdownCard({
  title,
  dimension,
  groups,
  tokenTotal,
  limit = 6,
  onViewAll,
}: {
  title: string;
  dimension: "provider" | "harness";
  groups: GroupStat[];
  tokenTotal: number;
  limit?: number;
  onViewAll: () => void;
}) {
  const ranked = rankGroups(groups, "tokens");
  const top = ranked.slice(0, limit);
  const rest = ranked.slice(limit);
  const restTokens = rest.reduce((sum, row) => sum + row.tokens, 0);
  return (
    <section className="panel flex min-w-0 flex-col overflow-hidden" aria-label={title}>
      <header className="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        <span className="hidden text-[11px] text-muted-foreground sm:inline">Tokens(+share) · 缓存命中 · 速度 · 首 Token · 费用</span>
      </header>
      <div className="flex-1 divide-y divide-border/60 px-3 py-1">
        {top.length === 0 && <div className="grid min-h-40 place-items-center text-xs text-muted-foreground">当前范围没有记录</div>}
        {top.map((row) => {
          const share = tokenTotal > 0 ? row.tokens / tokenTotal : 0;
          return (
            <div key={row.key} className="py-2.5">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                <DimensionLabel dimension={dimension} value={row.key} />
                <span className="text-xs font-medium tabular-nums">{formatCompact(row.tokens)} <span className="text-muted-foreground">{tokenTotal > 0 ? formatPercent(share) : ""}</span></span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-chart-1" style={{ width: `${Math.min(100, share * 100)}%` }} /></div>
              <div className="ml-auto mt-1.5 grid w-fit grid-cols-[3.5rem_4.5rem_3.5rem_4.5rem] gap-x-3 text-right text-[11px] text-muted-foreground tabular-nums"><span title="缓存命中率">{formatGroupMetric(row, "cacheRate")}</span><span>{formatGroupMetric(row, "speed")}</span><span>{formatGroupMetric(row, "firstToken")}</span><span>{formatGroupMetric(row, "costUsd")}</span></div>
            </div>
          );
        })}
        {rest.length > 0 && <div className="flex items-center justify-between py-2.5 text-xs text-muted-foreground"><span>其他 {rest.length} 项</span><span>{formatCompact(restTokens)} Tokens</span></div>}
      </div>
      <button type="button" onClick={onViewAll} className="flex min-h-10 items-center justify-between border-t border-border/70 px-4 text-xs text-primary sm:px-5">查看全部 <ArrowRight className="size-3.5" /></button>
    </section>
  );
}
