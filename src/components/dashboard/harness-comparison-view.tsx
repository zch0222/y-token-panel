import { useState } from "react";
import { ArrowRight, ArrowRightLeft, ChartNoAxesColumn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { HarnessIcon } from "./harness-switcher";
import { FIRST_TOKEN_HELP, SPEED_HELP } from "./usage-tables";
import {
  EmptyAnalysis,
  ExportLogs,
  MetricSwitch,
  metricNames,
  metricText,
  metricValue,
  rankGroups,
} from "./analysis-metrics";
import { formatCredits, formatTime, getHarnessLabel, type GroupStat, type HarnessId } from "@/lib/usage";
import { cn } from "@/lib/utils";

const comparisons = ["requests", "tokens", "speed", "firstToken", "cacheRate", "successRate"] as const;
const rankMetrics = ["requests", "tokens", "speed", "firstToken"] as const;
type RankMetric = (typeof rankMetrics)[number];

function ComparePicker({
  groups, selected, right, onChange,
}: {
  groups: GroupStat[];
  selected: GroupStat;
  right?: boolean;
  onChange: (key: string) => void;
}) {
  const id = selected.key as HarnessId;
  return (
    <Select value={id as string} onValueChange={(value) => value && onChange(value)}>
      <SelectTrigger
        aria-label={right ? "右侧 Harness" : "左侧 Harness"}
        className={cn(
          "max-w-full min-w-0 gap-2 border-transparent bg-transparent px-0 text-sm font-semibold hover:bg-muted/60 data-[size=default]:h-10 dark:bg-transparent @lg:px-2 @lg:text-[15px]",
          right && "justify-self-end",
        )}
      >
        <HarnessIcon id={id} className="hidden @lg:inline-flex" />
        <SelectValue>{getHarnessLabel(id)}</SelectValue>
      </SelectTrigger>
      <SelectContent align={right ? "end" : "start"} alignItemWithTrigger={false} className="w-60">
        {groups.map((item) => (
          <SelectItem key={item.key} value={item.key} className="text-xs">
            <HarnessIcon id={item.key as HarnessId} className="size-6" />
            {getHarnessLabel(item.key as HarnessId)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function HeadToHead({ groups }: { groups: GroupStat[] }) {
  const [pair, setPair] = useState<string[]>([]);
  const left = groups.find((item) => item.key === pair[0]) ?? groups[0];
  const right = groups.find((item) => item.key === pair[1] && item !== left)
    ?? groups.find((item) => item !== left);
  if (!right) {
    return (
      <section className="panel p-5">
        <div className="flex items-center gap-3">
          <HarnessIcon id={left.key as HarnessId} />
          <h2 className="font-semibold">{getHarnessLabel(left.key as HarnessId)}</h2>
        </div>
        <dl className="my-5 grid grid-cols-2 gap-4 @lg:grid-cols-3 @4xl:grid-cols-6">
          {comparisons.map((metric) => (
            <div key={metric}>
              <dt className="text-xs text-muted-foreground">{metricNames[metric]}</dt>
              <dd className="mt-1.5 text-sm font-semibold">{metricText(left, metric)}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">当前只有一个 Harness 有请求，扩大时间范围或清除筛选即可对比更多来源。</p>
      </section>
    );
  }

  const swap = () => setPair([right.key, left.key]);
  return (
    <section className="panel overflow-hidden" aria-label="Harness 指标对比">
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 border-b bg-linear-to-r from-chart-1/10 via-transparent to-chart-2/10 px-4 py-3 @lg:px-6 @lg:py-4">
        <ComparePicker
          groups={groups} selected={left}
          onChange={(key) => key === right.key ? swap() : setPair([key, right.key])}
        />
        <Button variant="outline" size="icon-sm" className="rounded-full bg-card text-muted-foreground" aria-label="交换对比位置" onClick={swap}>
          <ArrowRightLeft />
        </Button>
        <ComparePicker
          groups={groups} selected={right} right
          onChange={(key) => key === left.key ? swap() : setPair([left.key, key])}
        />
      </div>
      <dl className="space-y-4 px-4 py-5 text-xs @lg:px-8 @lg:py-6">
        {comparisons.map((metric) => {
          const a = metricValue(left, metric);
          const b = metricValue(right, metric);
          const limit = metric === "cacheRate" || metric === "successRate" ? 1 : Math.max(a ?? 0, b ?? 0);
          return (
            <div
              key={metric}
              className="grid grid-cols-[1fr_86px_1fr] items-center @lg:grid-cols-[1fr_114px_1fr]"
              title={metric === "speed" ? SPEED_HELP : metric === "firstToken" ? FIRST_TOKEN_HELP : undefined}
            >
              <dt className="col-start-2 row-start-1 text-center text-muted-foreground">
                {metricNames[metric]}{metric === "firstToken" && " ↓"}
              </dt>
              {[left, right].map((item, index) => {
                const value = index === 0 ? a : b;
                return (
                  <dd key={item.key} className={cn(
                    "row-start-1 flex min-w-0 flex-col gap-1.5 font-semibold @lg:items-center @lg:gap-3 @lg:text-sm",
                    index === 0 ? "col-start-1 @lg:flex-row" : "col-start-3 text-right @lg:flex-row-reverse",
                  )}>
                    <span className={cn("@lg:w-24", value === null && "text-muted-foreground")}>{metricText(item, metric)}</span>
                    <span className="h-2 overflow-hidden rounded-sm bg-muted @lg:flex-1">
                      <span
                        className={cn("block h-full rounded-sm transition-[width]", index === 0 ? "ml-auto bg-chart-1" : "bg-chart-2")}
                        style={{ width: `${limit > 0 && value !== null ? Math.min(100, value / limit * 100) : 0}%` }}
                      />
                    </span>
                  </dd>
                );
              })}
            </div>
          );
        })}
      </dl>
      <p className="border-t border-border/70 px-4 py-3 text-center text-[11px] text-muted-foreground">
        首字时间取中位数，越短越好。≈ 为估算，— 为数据不足。
      </p>
    </section>
  );
}

export function HarnessComparisonView({
  groups, onLogs, onExport,
}: { groups: GroupStat[]; onLogs: (id: HarnessId) => void; onExport: () => void }) {
  const [metric, setMetric] = useState<RankMetric>("requests");
  if (groups.length === 0) return <EmptyAnalysis />;
  const ranked = rankGroups(groups, metric, metric === "firstToken");
  const max = Math.max(...ranked.map((item) => metricValue(item, metric) ?? 0));
  const unpriced = groups.reduce((sum, item) => sum + item.unpricedRequests, 0);
  return (
    <div className="@container space-y-4 tabular-nums">
      <HeadToHead groups={groups} />
      <section className="panel overflow-hidden" aria-label="Harness 排名">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b px-4 py-3 sm:px-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <ChartNoAxesColumn className="size-4 text-muted-foreground" /> Harness 排名
            <span className="text-xs font-normal text-muted-foreground">{groups.length}</span>
          </h2>
          <div className="order-last @2xl:order-none">
            <MetricSwitch label="排名指标" options={rankMetrics} value={metric} onChange={setMetric} />
          </div>
          <div className="ml-auto"><ExportLogs onExport={onExport} /></div>
        </div>
        <ol className="divide-y divide-border/70">
          {ranked.map((stat, index) => {
            const id = stat.key as HarnessId;
            const label = getHarnessLabel(id);
            const value = metricValue(stat, metric);
            return (
              <li
                key={id}
                className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-3 px-4 py-3 text-xs @2xl:grid-cols-[196px_minmax(0,1fr)_100px_90px_auto] @4xl:gap-x-7 @4xl:px-5"
              >
                <div className="flex items-center gap-2.5">
                  <span className="w-4 text-muted-foreground">{index + 1}</span>
                  <HarnessIcon id={id} />
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium" title={label}>{label}</div>
                    <div className="mt-1 text-[11px] text-muted-foreground" title="最近使用">{formatTime(stat.lastUsed)}</div>
                  </div>
                </div>
                <div className="col-span-full flex items-center gap-3 @2xl:col-span-1">
                  <span className="h-2 flex-1 overflow-hidden rounded-sm bg-muted">
                    <span
                      className="block h-full rounded-sm bg-chart-1 transition-[width]"
                      style={{ width: `${value !== null && max > 0 ? value / max * 100 : 0}%` }}
                    />
                  </span>
                  <span className="min-w-16 text-right text-[13px] font-semibold">{metricText(stat, metric)}</span>
                </div>
                <div className="flex items-baseline gap-2 @2xl:block @2xl:text-right">
                  <div className="mb-0.5 text-[11px] text-muted-foreground">估算成本</div>
                  {metricText(stat, "costUsd")}
                </div>
                <div className="flex items-baseline gap-2 @2xl:block @2xl:text-right">
                  <div className="mb-0.5 text-[11px] text-muted-foreground">计费 Credits</div>
                  {formatCredits(stat.credits, stat.hasCredit)}
                  {stat.unbilledCredits > 0 && <div className="text-[11px] text-muted-foreground">另有 {formatCredits(stat.unbilledCredits)} 未计费</div>}
                </div>
                <Button
                  variant="ghost" size="sm" aria-label={`查看 ${label} 日志`}
                  onClick={() => onLogs(id)}
                  className="col-start-2 row-start-1 justify-self-end text-xs text-muted-foreground @2xl:col-auto @2xl:row-auto"
                >
                  日志 <ArrowRight />
                </Button>
              </li>
            );
          })}
        </ol>
        {unpriced > 0 && <p className="border-t px-5 py-3 text-xs text-muted-foreground">* 估算成本仅含已定价部分，另有 {unpriced.toLocaleString("zh-CN")} 条请求未定价。</p>}
      </section>
    </div>
  );
}
