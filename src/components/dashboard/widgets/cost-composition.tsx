"use client";

import { formatUsdCost } from "@/lib/model-pricing";
import type { GroupStat } from "@/lib/usage";
import { formatCost, rankGroups } from "@/lib/usage-metrics";

const parts = [
  ["inputCostUsd", "输入", "var(--chart-1)"],
  ["outputCostUsd", "输出", "var(--chart-2)"],
  ["cacheReadCostUsd", "缓存读取", "var(--chart-3)"],
  ["cacheCreationCostUsd", "缓存写入", "var(--chart-4)"],
] as const;

export function CostComposition({ groups }: { groups: GroupStat[] }) {
  const rows = rankGroups(groups.filter((row) => row.hasCost && row.costUsd > 0), "costUsd").slice(0, 8);
  return (
    <section className="panel min-w-0 p-4 sm:p-5" aria-label="费用构成">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">费用构成</h2>
        <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">{parts.map(([, label, color]) => <span key={label} className="inline-flex items-center gap-1.5"><i className="size-2 rounded-[2px]" style={{ backgroundColor: color }} />{label}</span>)}</div>
      </div>
      <div className="mt-5 space-y-4">
        {rows.length === 0 ? <div className="grid min-h-28 place-items-center text-xs text-muted-foreground">暂无已定价模型</div> : rows.map((row) => {
          const total = row.inputCostUsd + row.outputCostUsd + row.cacheReadCostUsd + row.cacheCreationCostUsd;
          return (
            <div key={row.key}>
              <div className="mb-1.5 flex items-center justify-between gap-3"><span className="truncate font-mono text-xs font-medium" title={row.key}>{row.key}</span><span className="shrink-0 text-xs font-medium tabular-nums">{formatCost(total)}{row.unpricedRequests > 0 && "*"}</span></div>
              <div className="flex h-3 overflow-hidden rounded-full bg-muted">{parts.map(([key, label, color]) => { const value = row[key]; return value > 0 && <div key={key} style={{ width: `${total > 0 ? value / total * 100 : 0}%`, backgroundColor: color }} title={`${label}: ${formatUsdCost(value)}`} />; })}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
