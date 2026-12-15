"use client";

import { HarnessIcon } from "@/components/dashboard/harness-brand-icon";
import { formatCompact, formatPercent, getHarnessLabel, type BreakdownRow, type HarnessId } from "@/lib/usage";
import { crossBreakdown } from "@/lib/usage-metrics";

const colors = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];

export function CrossBreakdown({ rows, primary, title }: { rows: BreakdownRow[]; primary: "harness" | "provider"; title: string }) {
  const secondary = primary === "harness" ? "provider" : "harness";
  const groups = crossBreakdown(rows, primary, secondary).slice(0, 8);
  const secondaryTotals = new Map<string, number>();
  for (const row of rows) secondaryTotals.set(String(row[secondary]), (secondaryTotals.get(String(row[secondary])) ?? 0) + row.tokens);
  const keys = Array.from(secondaryTotals.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([key]) => key);
  const otherColor = "color-mix(in srgb, var(--muted-foreground) 40%, transparent)";
  const hasOther = rows.some((row) => !keys.includes(String(row[secondary])) && row.tokens > 0);
  const colorOf = (key: string) => keys.includes(key) ? colors[keys.indexOf(key)] : otherColor;
  const labelOf = (key: string) => secondary === "harness" ? getHarnessLabel(key as HarnessId) : key;
  const primaryLabel = (key: string) => primary === "harness" ? getHarnessLabel(key as HarnessId) : key;
  return (
    <section className="panel min-w-0 p-4 sm:p-5" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">{keys.map((key) => <span key={key} className="inline-flex items-center gap-1.5"><i className="size-2 rounded-[2px]" style={{ backgroundColor: colorOf(key) }} />{labelOf(key)}</span>)}{hasOther && <span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-[2px]" style={{ backgroundColor: otherColor }} />其他</span>}</div>
      </div>
      <div className="mt-5 space-y-4">
        {groups.length === 0 ? <div className="grid min-h-28 place-items-center text-xs text-muted-foreground">当前范围没有记录</div> : groups.map((group) => {
          const merged = new Map(group.segments.map((segment) => [segment.key, segment]));
          const other = group.segments.filter((segment) => !keys.includes(segment.key)).reduce((sum, segment) => sum + segment.tokens, 0);
          const total = group.tokens;
          return (
            <div key={group.key}>
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2">{primary === "harness" && <HarnessIcon id={group.key as HarnessId} size={24} />}<span className="truncate text-xs font-medium" title={primaryLabel(group.key)}>{primaryLabel(group.key)}</span></span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatCompact(total)}</span>
              </div>
              <div className="flex h-3 overflow-hidden rounded-full bg-muted">
                {keys.map((key) => { const segment = merged.get(key); const value = segment?.tokens ?? 0; return value > 0 && <div key={key} style={{ width: `${total > 0 ? value / total * 100 : 0}%`, backgroundColor: colorOf(key) }} title={`${labelOf(key)}: ${formatCompact(value)} (${total > 0 ? formatPercent(value / total) : "0%"})`} />; })}
                {other > 0 && <div style={{ width: `${total > 0 ? other / total * 100 : 0}%`, backgroundColor: colorOf("other") }} title={`其他: ${formatCompact(other)} (${total > 0 ? formatPercent(other / total) : "0%"})`} />}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
