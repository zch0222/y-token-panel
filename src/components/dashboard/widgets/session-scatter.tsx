"use client";

import { useEffect, useState } from "react";
import { CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { shortSessionId } from "@/lib/usage-metrics";
import { formatCompact, formatPercent, getHarnessLabel, type HarnessId, type SessionScatterPoint } from "@/lib/usage";

function ScatterTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: SessionScatterPoint }> }) {
  if (!active || !payload?.[0]) return null;
  const point = payload[0].payload;
  return (
    <div className="min-w-52 rounded-lg border border-border bg-popover px-3.5 py-3 text-xs shadow-xl">
      <div className="mb-1 truncate font-medium" title={point.project}>{point.project}</div>
      <div className="mb-2 font-mono text-[10px] text-muted-foreground" title={point.sessionId}>{getHarnessLabel(point.harness)} · {shortSessionId(point.sessionId)}</div>
      <div className="flex justify-between gap-4"><span>Tokens</span><span className="font-medium tabular-nums">{point.tokens.toLocaleString("zh-CN")}</span></div>
      <div className="mt-1 flex justify-between gap-4 text-muted-foreground"><span>缓存命中率</span><span className="tabular-nums">{formatPercent(point.cacheRate)}</span></div>
      <div className="mt-1 flex justify-between gap-4 text-muted-foreground"><span>请求数</span><span className="tabular-nums">{point.requests.toLocaleString("zh-CN")}</span></div>
    </div>
  );
}

export function SessionScatter({
  points,
  truncated,
  onOpen,
}: {
  points: SessionScatterPoint[];
  truncated: boolean;
  onOpen: (harness: HarnessId, sessionId: string) => void;
}) {
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  // x 轴对数刻度用 1/2/5×10^k 网格：下界取 ≤ 最小 tokens 的最大网格值，上界取 ≥ 最大 tokens 的最小网格值。
  let domainStart = 1;
  let domainEnd = 10;
  let ticks = [1, 10];
  if (points.length > 0) {
    const minTokens = Math.min(...points.map((point) => point.tokens));
    const maxTokens = Math.max(...points.map((point) => point.tokens));
    const grid: number[] = [];
    for (let e = Math.floor(Math.log10(Math.max(1, minTokens))); e <= Math.ceil(Math.log10(maxTokens)); e += 1) {
      for (const m of [1, 2, 5]) grid.push(m * 10 ** e);
    }
    domainStart = Math.max(1, ...grid.filter((v) => v <= minTokens));
    domainEnd = Math.min(...grid.filter((v) => v >= maxTokens));
    ticks = grid.filter((v) => v >= domainStart && v <= domainEnd);
  }
  return (
    <section className="panel min-w-0 overflow-hidden" aria-label="会话用量与缓存命中率">
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/70 px-4 py-3 sm:px-5">
        <h2 className="text-[15px] font-semibold">会话用量 × 缓存命中率</h2>
        <span className="text-[11px] text-muted-foreground">点大小 = 请求数{truncated ? " · 仅显示 Tokens 前 500 个会话" : ""}</span>
      </header>
      <div className="px-4 pb-1 pt-4 sm:px-5">
        {points.length === 0 ? <div className="grid h-[240px] place-items-center text-xs text-muted-foreground">当前范围没有同时上报缓存与 Tokens 的会话</div> : (
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 18, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 5" />
                <XAxis type="number" dataKey="tokens" name="Tokens" scale="log" domain={[domainStart, domainEnd]} ticks={ticks} axisLine={false} tickLine={false} fontSize={11} minTickGap={8} tickMargin={10} tickFormatter={(v: number) => formatCompact(v)} />
                <YAxis type="number" dataKey="cacheRate" name="缓存命中率" domain={[0, 1]} axisLine={false} tickLine={false} fontSize={11} width={40} tickMargin={8} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} />
                <ZAxis type="number" dataKey="requests" range={[30, 300]} />
                <Tooltip content={<ScatterTooltip />} cursor={{ strokeDasharray: "3 3" }} />
                <Scatter data={points} fill="var(--chart-1)" fillOpacity={0.7} isAnimationActive={!reducedMotion} onClick={(point) => { const payload = (point as unknown as { payload?: SessionScatterPoint }).payload ?? (point as unknown as SessionScatterPoint); if (payload?.sessionId !== undefined) onOpen(payload.harness, payload.sessionId); }} className="cursor-pointer" />
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
      <div className="px-4 pb-3 text-[11px] text-muted-foreground sm:px-5">右下角：用量大但命中率低，优先关注 · 点击点打开会话详情</div>
    </section>
  );
}
