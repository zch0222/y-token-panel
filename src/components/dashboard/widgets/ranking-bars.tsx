"use client";

import type { ReactNode } from "react";

export function RankingBars({ title, ariaLabel, items }: { title: string; ariaLabel: string; items: Array<{ key: string; label: ReactNode; value: number; valueText: string; hint?: string }> }) {
  const max = Math.max(0, ...items.map((item) => item.value));
  return (
    <section className="panel min-w-0 p-4 sm:p-5" aria-label={ariaLabel}>
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="mt-4 space-y-3">
        {items.length === 0 ? <div className="grid min-h-28 place-items-center text-xs text-muted-foreground">样本不足，暂无排行</div> : items.map((item) => (
          <div key={item.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 text-xs" title={item.hint}>
            <div className="min-w-0 truncate">{item.label}</div>
            <div className="font-medium tabular-nums">{item.valueText}</div>
            <div className="col-span-2 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-chart-1" style={{ width: `${max > 0 ? item.value / max * 100 : 0}%` }} /></div>
          </div>
        ))}
      </div>
    </section>
  );
}
