"use client";

import { HarnessIcon } from "@/components/dashboard/harness-brand-icon";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  getHarnessLabel,
  HARNESS_OPTIONS,
  type FacetItem,
  type HarnessFilter,
  type UsageSource,
} from "@/lib/usage";

interface HarnessSelectProps {
  value: HarnessFilter;
  sources: UsageSource[];
  facets: FacetItem[];
  loading: boolean;
  onChange: (harness: HarnessFilter) => void;
  className?: string;
}

export function HarnessSelect({ value, sources, facets, onChange, loading, className }: HarnessSelectProps) {
  const selectedSource = value === "all" ? undefined : sources.find((item) => item.harness === value);
  const total = facets.reduce((sum, item) => sum + item.count, 0);
  return (
    <Select value={value} onValueChange={(next) => onChange(next ?? "all")}>
      <SelectTrigger
        aria-label="Harness 筛选"
        className={className ?? "h-9 max-w-[220px] rounded-lg border-border bg-card px-3 text-xs"}
      >
        <HarnessIcon
          id={value}
          size={16}
          status={value === "all" ? undefined : selectedSource?.sourceAvailable === false ? "missing" : undefined}
        />
        <SelectValue>{value === "all" ? "全部 Harness" : getHarnessLabel(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false} className="w-72">
        <SelectItem value="all" className="text-xs">
          <HarnessIcon id="all" size={24} /> 全部 Harness
          <span className="ml-auto text-muted-foreground">{loading ? "…" : total.toLocaleString("zh-CN")}</span>
        </SelectItem>
        {HARNESS_OPTIONS.map(({ id, label }) => {
          const source = sources.find((item) => item.harness === id);
          const facet = facets.find((item) => item.value === id);
          const unavailable = !loading && (facet?.count ?? 0) === 0 && value !== id;
          return (
            <SelectItem key={id} value={id} disabled={unavailable} className="text-xs">
              <HarnessIcon
                id={id}
                size={24}
                status={!loading && source ? (source.sourceAvailable ? "connected" : "missing") : undefined}
              />
              {label}
              <span className="ml-auto text-muted-foreground tabular-nums">
                {loading ? "…" : facet ? facet.count.toLocaleString("zh-CN") : source?.sourceAvailable ? "0" : "未连接"}
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
