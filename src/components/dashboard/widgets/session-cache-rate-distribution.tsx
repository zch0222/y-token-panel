"use client";

import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatCompact, type SessionCacheRateBucket } from "@/lib/usage";

function BucketTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: SessionCacheRateBucket }> }) {
  if (!active || !payload?.[0]) return null;
  const bucket = payload[0].payload;
  return (
    <div className="min-w-44 rounded-lg border border-border bg-popover px-3.5 py-3 text-xs shadow-xl">
      <div className="mb-2 text-muted-foreground">命中率 {bucket.label}</div>
      <div className="flex justify-between gap-4"><span>会话数</span><span className="font-medium tabular-nums">{bucket.sessions.toLocaleString("zh-CN")}</span></div>
      <div className="mt-1 flex justify-between gap-4 text-muted-foreground"><span>Tokens 合计</span><span className="tabular-nums">{bucket.tokens.toLocaleString("zh-CN")}</span></div>
    </div>
  );
}

export function SessionCacheRateDistribution({
  buckets,
  reported,
  total,
}: {
  buckets: SessionCacheRateBucket[];
  reported: number;
  total: number;
}) {
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return (
    <section className="panel min-w-0 overflow-hidden" aria-label="会话缓存命中率分布">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 className="text-[15px] font-semibold">会话缓存命中率分布</h2>
        <span className="text-[11px] text-muted-foreground">{reported.toLocaleString("zh-CN")}/{total.toLocaleString("zh-CN")} 个会话上报缓存</span>
      </header>
      <div className="px-4 pb-3 pt-4 sm:px-5">
        {reported === 0 ? <div className="grid h-[240px] place-items-center text-xs text-muted-foreground">当前范围没有上报缓存的会话</div> : (
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={buckets} margin={{ top: 18, right: 4, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 5" />
                <XAxis dataKey="label" axisLine={false} tickLine={false} fontSize={10} minTickGap={8} tickMargin={10} interval="preserveStartEnd" />
                <YAxis axisLine={false} tickLine={false} fontSize={11} width={36} tickMargin={8} allowDecimals={false} tickFormatter={(v: number) => formatCompact(v)} />
                <Tooltip content={<BucketTooltip />} cursor={{ fill: "var(--muted)", opacity: 0.35 }} />
                <Bar dataKey="sessions" fill="var(--chart-1)" radius={[5, 5, 2, 2]} maxBarSize={40} isAnimationActive={!reducedMotion} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}
