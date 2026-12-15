"use client";

import { DimensionLabel } from "@/components/dashboard/widgets/dimension-label";
import { formatCompact, formatPercent, type GroupDimension, type GroupStat } from "@/lib/usage";
import { rankGroups, tokenComposition } from "@/lib/usage-metrics";

const parts = [
  ["freshInput", "未缓存输入", "var(--chart-1)"],
  ["cacheRead", "缓存读取", "var(--chart-3)"],
  ["cacheWrite", "缓存写入", "var(--chart-4)"],
  ["output", "输出", "var(--chart-2)"],
] as const;

export function TokenComposition({ groups, dimension }: { groups: GroupStat[]; dimension: GroupDimension }) {
  const rows = rankGroups(groups, "tokens").slice(0, 8);
  return (
    <section className="panel min-w-0 p-4 sm:p-5" aria-label="Token 构成">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Token 构成</h2>
        <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">{parts.map(([, label, color]) => <span key={label} className="inline-flex items-center gap-1.5"><i className="size-2 rounded-[2px]" style={{ backgroundColor: color }} />{label}</span>)}</div>
      </div>
      <div className="mt-5 space-y-4">
        {rows.length === 0 ? <div className="grid min-h-32 place-items-center text-xs text-muted-foreground">当前范围没有记录</div> : rows.map((row) => {
          const composition = tokenComposition(row);
          const total = composition.freshInput + composition.cacheRead + composition.cacheWrite + composition.output;
          return (
            <div key={row.key}>
              <div className="mb-1.5 flex items-center justify-between gap-3"><DimensionLabel dimension={dimension} value={row.key} /><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatCompact(total)}</span></div>
              <div className="flex h-3 overflow-hidden rounded-full bg-muted">
                {parts.map(([key, label, color]) => {
                  const value = composition[key];
                  const width = total > 0 ? value / total * 100 : 0;
                  return <div key={key} style={{ width: `${width}%`, backgroundColor: color }} title={`${label}: ${value.toLocaleString("zh-CN")} (${total > 0 ? formatPercent(value / total) : "0%"})`} />;
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
