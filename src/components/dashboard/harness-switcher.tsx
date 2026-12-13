"use client";

import { HarnessIcon } from "@/components/dashboard/harness-brand-icon";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  getHarnessLabel,
  HARNESS_OPTIONS,
  type HarnessFilter,
  type HarnessId,
  type UsageSource,
} from "@/lib/usage";

interface HarnessSwitcherProps {
  value: HarnessFilter;
  sources: UsageSource[];
  loading: boolean;
  onChange: (harness: HarnessFilter) => void;
}

/** 筛选栏里的 Harness chip：图标 + 「Harness：名称」，下拉项带标识、计数与状态角标。 */
export function HarnessSelect({ value, sources, onChange, loading }: HarnessSwitcherProps) {
  const selectedSource = value === "all" ? undefined : sources.find((item) => item.harness === value);
  return (
    <Select value={value} onValueChange={(next) => onChange(next ?? "all")}>
      <SelectTrigger
        aria-label="Harness 筛选"
        className="h-8 max-w-[230px] rounded-full border-border bg-card px-3 text-xs"
      >
        <HarnessIcon
          id={value}
          size={16}
          status={value === "all" ? undefined : selectedSource?.sourceAvailable === false ? "missing" : undefined}
        />
        <SelectValue>
          {value === "all" ? `Harness：全部 ${HARNESS_OPTIONS.length}` : `Harness：${getHarnessLabel(value)}`}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} className="w-72">
        <SelectItem value="all" className="text-xs">
          <HarnessIcon id="all" size={24} /> 全部 Harness
          <span className="ml-auto text-muted-foreground">
            {loading ? "…" : `${sources.filter((source) => source.sourceAvailable).length}/${HARNESS_OPTIONS.length} 可用`}
          </span>
        </SelectItem>
        {HARNESS_OPTIONS.map(({ id, label }) => {
          const source = sources.find((item) => item.harness === id);
          return (
            <SelectItem key={id} value={id} className="text-xs">
              <HarnessIcon
                id={id}
                size={24}
                status={!loading && source ? (source.sourceAvailable ? "connected" : "missing") : undefined}
              />
              {label}
              <span className="ml-auto text-muted-foreground tabular-nums">
                {loading ? "…" : source?.sourceAvailable ? source.recordCount.toLocaleString("zh-CN") : "未连接"}
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

/** 概览页的来源分布条：标识 + 名称 + 记录数，点击任一来源即应用 Harness 筛选。 */
export function SourceStrip({
  sources,
  loading,
  onSelect,
}: {
  sources: UsageSource[];
  loading: boolean;
  onSelect: (id: HarnessId) => void;
}) {
  if (!loading && sources.length === 0) return null;
  return (
    <section className="panel mb-5 flex items-center gap-3 px-3 py-2.5 sm:px-4" aria-label="来源分布">
      <span className="shrink-0 px-1 text-xs text-muted-foreground">来源分布</span>
      <div className="scrollbar-subtle flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {sources.map((source) => (
          <button
            key={source.harness}
            type="button"
            onClick={() => onSelect(source.harness)}
            title={`${getHarnessLabel(source.harness)} · ${source.sourceAvailable ? `${source.recordCount.toLocaleString("zh-CN")} 条记录` : "未发现数据目录"}，点击筛选`}
            className="flex shrink-0 items-center gap-2 rounded-full px-2 py-1 text-xs transition-colors hover:bg-muted/60"
          >
            <HarnessIcon
              id={source.harness}
              size={24}
              status={source.sourceAvailable ? undefined : "missing"}
            />
            <span className="font-medium">{getHarnessLabel(source.harness)}</span>
            <span className="tabular-nums text-muted-foreground">
              · {source.sourceAvailable ? source.recordCount.toLocaleString("zh-CN") : "—"}
            </span>
          </button>
        ))}
      </div>
      <span className={cn("hidden shrink-0 text-[11px] text-muted-foreground md:block")}>
        点击任一来源即筛选
      </span>
    </section>
  );
}
