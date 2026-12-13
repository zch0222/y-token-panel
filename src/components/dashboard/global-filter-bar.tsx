"use client";

import { useState } from "react";
import { CalendarDays, ChevronDown, FilterX, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { CustomRangePicker } from "@/components/dashboard/custom-range-picker";
import { HarnessSelect } from "@/components/dashboard/harness-switcher";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  BILLING_OPTIONS,
  defaultCustomRange,
  formatCustomRangeLabel,
  RANGE_OPTIONS,
  type BillingFilter,
  type FacetItem,
  type HarnessFilter,
  type RangeKey,
  type UsageFacets,
  type UsageQueryFilters,
  type UsageSource,
} from "@/lib/usage";
import { cn } from "@/lib/utils";

interface GlobalFilterBarProps {
  filters: UsageQueryFilters;
  facets: UsageFacets;
  sources: UsageSource[];
  filteredCount: number;
  loading: boolean;
  updating: boolean;
  calendar?: boolean;
  showCount?: boolean;
  showHarnessSelect?: boolean;
  onChange: (filters: UsageQueryFilters) => void;
  onReset: () => void;
}

const emptyFacets: UsageFacets = { harnesses: [], projects: [], providers: [], models: [] };
const extraKeys = ["project", "provider", "model", "billing"] as const;

function FacetField({
  label,
  value,
  allLabel,
  items,
  onChange,
  mono = false,
}: {
  label: string;
  value: string;
  allLabel: string;
  items: FacetItem[];
  onChange: (value: string) => void;
  mono?: boolean;
}) {
  const options = value !== "all" && !items.some((item) => item.value === value)
    ? [...items, { value, count: 0 }]
    : items;
  return (
    <label className="block space-y-2">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <Select value={value} onValueChange={(next) => onChange(next ?? "all")}>
        <SelectTrigger aria-label={`${label}筛选`} className="h-9 w-full border-border bg-card px-3 text-xs">
          <SelectValue>{value === "all" ? allLabel : value}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} className="w-[var(--anchor-width)] min-w-64">
          <SelectItem value="all">{allLabel}</SelectItem>
          {options.map((item) => (
            <SelectItem key={item.value} value={item.value} disabled={item.count === 0 && item.value !== value}>
              <span className={cn("min-w-0 truncate", mono && "font-mono text-xs")} title={item.value}>{item.value}</span>
              <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">
                {item.count.toLocaleString("zh-CN")}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}

function FilterFields({
  draft,
  facets,
  setDraft,
}: {
  draft: UsageQueryFilters;
  facets: UsageFacets;
  setDraft: (filters: UsageQueryFilters) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <FacetField label="项目" value={draft.project} allLabel="全部项目" items={facets.projects} onChange={(project) => setDraft({ ...draft, project })} />
      <FacetField label="供应商" value={draft.provider} allLabel="全部供应商" items={facets.providers} onChange={(provider) => setDraft({ ...draft, provider })} />
      <FacetField label="模型" value={draft.model} allLabel="全部模型" items={facets.models} mono onChange={(model) => setDraft({ ...draft, model })} />
      <label className="block space-y-2">
        <span className="text-xs font-medium text-muted-foreground">计费</span>
        <Select value={draft.billing} onValueChange={(billing) => setDraft({ ...draft, billing: (billing as BillingFilter | null) ?? "all" })}>
          <SelectTrigger aria-label="计费状态筛选" className="h-9 w-full border-border bg-card px-3 text-xs">
            <SelectValue>{BILLING_OPTIONS.find((item) => item.value === draft.billing)?.label}</SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {BILLING_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </label>
    </div>
  );
}

export function GlobalFilterBar({
  filters,
  facets = emptyFacets,
  sources,
  filteredCount,
  loading,
  updating,
  calendar = false,
  showCount = true,
  showHarnessSelect = true,
  onChange,
  onReset,
}: GlobalFilterBarProps) {
  const [customOpen, setCustomOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState<{ start: number; end: number } | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileCustom, setMobileCustom] = useState(false);
  const [mobileCustomDraft, setMobileCustomDraft] = useState<{ start: number; end: number } | null>(null);
  const [draft, setDraft] = useState<UsageQueryFilters>(filters);
  const extraCount = extraKeys.filter((key) => filters[key] !== "all").length;
  const hasFilters = filters.range !== "today" || filters.harness !== "all" || extraCount > 0;
  const appliedCustom = filters.range === "custom" && filters.start !== undefined && filters.end !== undefined
    ? { start: filters.start, end: filters.end }
    : null;
  const rangeLabel = appliedCustom
    ? formatCustomRangeLabel(appliedCustom.start, appliedCustom.end)
    : RANGE_OPTIONS.find((option) => option.value === filters.range)?.label ?? "今天";

  const openCustom = () => {
    setCustomDraft(appliedCustom ?? defaultCustomRange());
    setCustomOpen(true);
  };
  const openDraft = (mobile: boolean) => {
    setDraft(filters);
    setMobileCustom(false);
    if (mobile) setMobileOpen(true);
    else setMoreOpen(true);
  };
  const reset = () => {
    onReset();
    setMoreOpen(false);
    setMobileOpen(false);
  };
  const removeFilter = (key: (typeof extraKeys)[number]) => {
    onChange({ ...filters, [key]: "all" });
  };
  const chips = [
    filters.project !== "all" ? { key: "project" as const, label: `项目：${filters.project}` } : null,
    filters.provider !== "all" ? { key: "provider" as const, label: `供应商：${filters.provider}` } : null,
    filters.model !== "all" ? { key: "model" as const, label: `模型：${filters.model}` } : null,
    filters.billing !== "all" ? { key: "billing" as const, label: `计费：${BILLING_OPTIONS.find((item) => item.value === filters.billing)?.label}` } : null,
  ].filter((item): item is { key: (typeof extraKeys)[number]; label: string } => item !== null);

  return (
    <div className="mb-5">
      <div className="flex min-h-9 flex-wrap items-center gap-2">
        {calendar ? (
          <>
            <span className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-xs font-medium">
              <CalendarDays className="size-4 text-primary" /> 全部历史 · 日历浏览
            </span>
            {showHarnessSelect && <div className="hidden sm:block">
              <HarnessSelect value={filters.harness} sources={sources} facets={facets.harnesses} loading={loading} onChange={(harness: HarnessFilter) => onChange({ ...filters, harness })} />
            </div>}
          </>
        ) : (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button type="button" variant="outline" className="h-9 rounded-lg border-border bg-card px-3 text-xs" />}
                aria-label="时间范围"
              >
                {rangeLabel}<ChevronDown />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44">
                {RANGE_OPTIONS.filter((option) => option.value !== "custom").map((option) => (
                  <DropdownMenuItem
                    key={option.value}
                    onClick={() => onChange({ ...filters, range: option.value, start: undefined, end: undefined })}
                  >
                    {option.label}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={openCustom}>自定义时间段</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {showHarnessSelect && <div className="hidden sm:block">
              <HarnessSelect value={filters.harness} sources={sources} facets={facets.harnesses} loading={loading} onChange={(harness: HarnessFilter) => onChange({ ...filters, harness })} />
            </div>}
          </>
        )}
        <Button type="button" variant="outline" onClick={() => openDraft(false)} className="hidden h-9 rounded-lg border-border bg-card px-3 text-xs sm:inline-flex">
          <SlidersHorizontal /> 更多筛选{extraCount > 0 ? `（${extraCount}）` : ""}
        </Button>
        <Button type="button" variant="outline" onClick={() => openDraft(true)} className="h-9 rounded-lg border-border bg-card px-3 text-xs sm:hidden">
          <SlidersHorizontal /> 筛选{extraCount + (filters.harness === "all" ? 0 : 1) > 0 ? `（${extraCount + (filters.harness === "all" ? 0 : 1)}）` : ""}
        </Button>
        {hasFilters && (
          <Button type="button" variant="ghost" onClick={onReset} className="h-9 px-2.5 text-xs text-muted-foreground">
            <FilterX /> 重置
          </Button>
        )}
        {showCount && (
          <div className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
            {updating && <RefreshCw className="size-3 animate-spin" />}
            {filteredCount.toLocaleString("zh-CN")} 条请求
          </div>
        )}
      </div>

      {(chips.length > 0 || filters.harness !== "all") && (
        <div className="scrollbar-subtle mt-2 flex gap-2 overflow-x-auto pb-1">
          {filters.harness !== "all" && (
            <button type="button" onClick={() => onChange({ ...filters, harness: "all" })} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-accent px-2 text-xs text-accent-foreground sm:hidden">
              {filters.harness}<X className="size-3" />
            </button>
          )}
          {chips.map((chip) => (
            <button key={chip.key} type="button" title={`移除${chip.label}`} onClick={() => removeFilter(chip.key)} className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-xs text-muted-foreground hover:text-foreground">
              <span className="max-w-64 truncate">{chip.label}</span><X className="size-3" />
            </button>
          ))}
        </div>
      )}

      <Dialog open={customOpen} onOpenChange={setCustomOpen}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-[640px]">
          <DialogHeader>
            <DialogTitle>选择统计时间</DialogTitle>
            <DialogDescription>本机时区 · 编辑期间不会改变已应用范围</DialogDescription>
          </DialogHeader>
          {customDraft && <CustomRangePicker
            value={customDraft}
            onCancel={() => setCustomOpen(false)}
            onApply={(range) => {
              onChange({ ...filters, range: "custom", ...range });
              setCustomOpen(false);
            }}
          />}
        </DialogContent>
      </Dialog>

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent className="sm:max-w-[620px]">
          <DialogHeader>
            <DialogTitle>更多筛选</DialogTitle>
            <DialogDescription>全部条件按 AND 组合 · 本期单选</DialogDescription>
          </DialogHeader>
          <FilterFields draft={draft} facets={facets} setDraft={setDraft} />
          <p className="rounded-lg bg-warning-surface px-3 py-2 text-xs leading-5 text-warning">
            修改 Harness 不会清空这些选择；组合无结果时可逐项移除条件。
          </p>
          <div className="flex items-center justify-between border-t border-border/70 pt-4">
            <Button type="button" variant="ghost" onClick={reset}>重置全部</Button>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => setMoreOpen(false)}>取消</Button>
              <Button type="button" onClick={() => { onChange(draft); setMoreOpen(false); }}>完成</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={mobileOpen} onOpenChange={setMobileOpen}>
        <DialogContent className="inset-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-none">
          <DialogHeader className="shrink-0 border-b border-border/70 p-4 pr-12">
            <DialogTitle>筛选统计范围</DialogTitle>
            <DialogDescription>编辑尚未应用，关闭不会改变当前页面</DialogDescription>
          </DialogHeader>
          <div className="flex-1 space-y-5 overflow-y-auto p-4">
            {!calendar && (
              <label className="block space-y-2">
                <span className="text-xs font-medium text-muted-foreground">时间</span>
                <Select
                  value={draft.range}
                  onValueChange={(range) => {
                    if (range === "custom") {
                      setMobileCustomDraft(appliedCustom ?? defaultCustomRange());
                      setMobileCustom(true);
                      return;
                    }
                    setMobileCustom(false);
                    setDraft({ ...draft, range: (range as RangeKey | null) ?? "today", start: undefined, end: undefined });
                  }}
                >
                  <SelectTrigger aria-label="移动端时间范围" className="h-11 w-full bg-card">
                    <SelectValue>{RANGE_OPTIONS.find((option) => option.value === draft.range)?.label}</SelectValue>
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    {RANGE_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
            )}
            {mobileCustom && mobileCustomDraft && (
              <CustomRangePicker
                value={mobileCustomDraft}
                onCancel={() => setMobileCustom(false)}
                onApply={(range) => {
                  setDraft({ ...draft, range: "custom", ...range });
                  setMobileCustom(false);
                }}
              />
            )}
            <div className="space-y-2">
              <span className="text-xs font-medium text-muted-foreground">Harness</span>
              <HarnessSelect
                value={draft.harness}
                sources={sources}
                facets={facets.harnesses}
                loading={loading}
                onChange={(harness) => setDraft({ ...draft, harness })}
                className="h-11 w-full max-w-none border-border bg-card px-3 text-xs"
              />
            </div>
            <FilterFields draft={draft} facets={facets} setDraft={setDraft} />
          </div>
          <div className="grid shrink-0 grid-cols-2 gap-3 border-t border-border/70 bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <Button type="button" variant="outline" className="h-11" onClick={reset}>重置</Button>
            <Button
              type="button"
              className="h-11"
              disabled={draft.range === "custom" && (draft.start === undefined || draft.end === undefined)}
              onClick={() => { onChange(draft); setMobileOpen(false); }}
            >
              应用筛选
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
