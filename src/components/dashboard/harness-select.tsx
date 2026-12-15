"use client";

import { HarnessIcon } from "@/components/dashboard/harness-brand-icon";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getHarnessLabel, HARNESS_OPTIONS, type FacetItem, type HarnessFilter, type UsageSource } from "@/lib/usage";
import { cn } from "@/lib/utils";

export function HarnessSelect({
  value,
  sources,
  facets,
  loading,
  onChange,
  className,
}: {
  value: HarnessFilter;
  sources: UsageSource[];
  facets: FacetItem[];
  loading: boolean;
  onChange: (harness: HarnessFilter) => void;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next ?? "all")}>
      <SelectTrigger aria-label="Harness 筛选" className={cn("min-w-[144px] max-w-[218px] border-border bg-card text-xs", className)}>
        <HarnessIcon id={value} size={16} />
        <SelectValue>{value === "all" ? "全部 Harness" : getHarnessLabel(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} className="w-72">
        <SelectItem value="all" className="text-xs">
          <HarnessIcon id="all" size={24} /> 全部 Harness
          <span className="ml-auto text-muted-foreground">{loading ? "…" : `${sources.filter((source) => source.sourceAvailable).length}/${HARNESS_OPTIONS.length} 可用`}</span>
        </SelectItem>
        {HARNESS_OPTIONS.map(({ id, label }) => {
          const source = sources.find((item) => item.harness === id);
          const facet = facets.find((item) => item.value === id);
          return (
            <SelectItem key={id} value={id} className="text-xs">
              <HarnessIcon id={id} size={24} />
              {label}
              <span className="ml-auto text-muted-foreground tabular-nums">{loading ? "…" : facet ? facet.count.toLocaleString("zh-CN") : source?.sourceAvailable ? "0" : "未连接"}</span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
