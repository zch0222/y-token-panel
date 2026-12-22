"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Pencil } from "lucide-react";
import { ModelPricingBindingDialog } from "@/components/dashboard/model-pricing-binding-dialog";
import { CostComposition } from "@/components/dashboard/widgets/cost-composition";
import { DimensionLabel } from "@/components/dashboard/widgets/dimension-label";
import { GroupTable } from "@/components/dashboard/widgets/group-table";
import { KpiCard } from "@/components/dashboard/widgets/kpi-card";
import { RankingBars } from "@/components/dashboard/widgets/ranking-bars";
import { UsageTrend } from "@/components/dashboard/widgets/usage-trend";
import { Button } from "@/components/ui/button";
import { createModelPricingResolver, formatUsdCost, normalizeModelIdForPricing, type ModelPricingCatalog } from "@/lib/model-pricing";
import { fetchPricingCatalog, warmModelsDevPricing } from "@/lib/usage-api";
import { CACHE_RATE_HELP, crossBreakdown, formatCost, MIN_RANKING_SAMPLES, type GroupMetric } from "@/lib/usage-metrics";
import { formatCompact, formatPercent, getTrendGranularity, type SortOrder, type UsageQueryFilters, type UsageView } from "@/lib/usage";
import { cn } from "@/lib/utils";

export function ModelsPage({ view, filters, onLogs, onPricingChanged }: { view: UsageView; filters: UsageQueryFilters; onLogs: (dimension: "model", key: string) => void; onPricingChanged: () => void }) {
  const [catalog, setCatalog] = useState<ModelPricingCatalog | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [bindingEditor, setBindingEditor] = useState<{ modelId: string; targetModelId?: string } | null>(null);
  const [sort, setSort] = useState<{ metric: GroupMetric; order: SortOrder }>({ metric: "costUsd", order: "desc" });
  const reloadCatalog = useCallback(async () => {
    try {
      setCatalog(await fetchPricingCatalog());
      setCatalogError(false);
    } catch {
      setCatalogError(true);
    }
  }, []);
  useEffect(() => {
    warmModelsDevPricing();
    const timer = window.setTimeout(() => void reloadCatalog(), 0);
    return () => window.clearTimeout(timer);
  }, [reloadCatalog]);
  const resolver = useMemo(() => createModelPricingResolver(catalog?.models ?? [], catalog?.modelBindings ?? []), [catalog]);
  const providerRows = useMemo(() => crossBreakdown(view.breakdown, "model", "provider"), [view.breakdown]);
  const providerByModel = useMemo(() => new Map(providerRows.map((row) => [row.key, row.segments.map((segment) => segment.key)])), [providerRows]);
  const { summary } = view;
  const models = view.groups.model;
  const unpricedModels = models.filter((row) => row.unpricedRequests > 0).length;
  const topModel = [...models].sort((a, b) => b.costUsd - a.costUsd)[0];
  const average = summary.hasCost && summary.tokens > 0 ? summary.costUsd / summary.tokens * 1_000_000 : null;
  const cacheRows = models.filter((row) => row.requests >= MIN_RANKING_SAMPLES && row.cacheableInputTokens > 0).sort((a, b) => b.cacheRate - a.cacheRate).slice(0, 10);

  const catalogPrice = (price: string) => {
    const value = Number(price);
    return Number.isFinite(value) ? formatUsdCost(value) : price;
  };

  const unitPrice = (model: string) => {
    if (catalogError) return <span className="text-muted-foreground">—</span>;
    if (catalog === null) return <span className="text-muted-foreground">…</span>;
    const resolved = resolver.resolve(model);
    const existingBinding = resolved?.binding ?? catalog.modelBindings.find(
      (binding) => normalizeModelIdForPricing(binding.modelId) === normalizeModelIdForPricing(model),
    );
    const openBinding = () => setBindingEditor({ modelId: model, targetModelId: existingBinding?.targetModelId });
    if (!resolved) {
      return <Button type="button" variant="link" size="xs" aria-label={`为 ${model} 绑定价格`} className="h-auto px-1 text-warning" onClick={openBinding}>未定价 · 绑定价格</Button>;
    }
    const pricing = resolved.pricing;
    const price = (
      <span className="text-xs tabular-nums" title={`${resolved.binding ? `手动绑定 ${resolved.matchedModelId}` : `匹配 ${resolved.matchedModelId}`} · 缓存读取 ${catalogPrice(pricing.cacheReadCostPerMillion)}/1M · 缓存写入 ${catalogPrice(pricing.cacheCreationCostPerMillion)}/1M`}>
        {catalogPrice(pricing.inputCostPerMillion)} / {catalogPrice(pricing.outputCostPerMillion)}
      </span>
    );
    if (!resolved.binding) return price;
    return (
      <span className="inline-flex items-center gap-1">
        {price}
        <Button type="button" variant="ghost" size="icon-xs" aria-label={`修改 ${model} 的价格绑定`} title={`已绑定 ${resolved.matchedModelId}`} onClick={openBinding}><Pencil /></Button>
      </span>
    );
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <KpiCard label="估算费用" value={summary.hasCost ? `≈ ${formatCost(summary.costUsd)}` : "— 未定价"} detail={summary.unpricedRequests > 0 ? `${summary.unpricedRequests.toLocaleString("zh-CN")} 条未定价 · 已定价部分下限` : `${summary.requests.toLocaleString("zh-CN")} 条请求 · 全部已定价`} />
        <KpiCard label="缓存命中率" hint={CACHE_RATE_HELP} value={summary.cacheableInputTokens > 0 ? formatPercent(summary.cacheRate) : "— 未上报"} detail={`缓存读取 ${formatCompact(summary.cacheReadTokens)} / 可缓存输入 ${formatCompact(summary.cacheableInputTokens)}`} />
        <KpiCard label="每百万 Tokens 均价" value={average === null ? "—" : `${formatUsdCost(average)}${summary.unpricedRequests > 0 ? "*" : ""}`} detail={average === null ? "缺少已定价 Token" : summary.unpricedRequests > 0 ? "含未定价请求，为下限" : "按已定价请求估算"} />
        <KpiCard label="费用最高" value={topModel && topModel.hasCost ? formatCost(topModel.costUsd) : "—"} detail={topModel?.key ?? "—"} />
      </div>
      <div className="grid items-stretch gap-5 xl:grid-cols-2">
        <CostComposition groups={models} />
        <RankingBars title="模型缓存命中率排行" ariaLabel="模型缓存命中率排行" items={cacheRows.map((row) => ({ key: row.key, label: <DimensionLabel dimension="model" value={row.key} />, value: row.cacheRate, valueText: formatPercent(row.cacheRate), hint: `缓存读取 ${formatCompact(row.cacheReadTokens)} / 可缓存输入 ${formatCompact(row.cacheableInputTokens)}` }))} />
      </div>
      <div className="text-[11px] text-muted-foreground">请求少于 {MIN_RANKING_SAMPLES} 或未上报缓存字段的模型不参与排行</div>
      <UsageTrend data={view.trend} summary={summary} granularity={getTrendGranularity(filters.range, filters.start, filters.end)} defaultMetric="cacheRate" />
      <div className="text-xs text-muted-foreground">共 {models.length.toLocaleString("zh-CN")} 个模型 · {unpricedModels.toLocaleString("zh-CN")} 个含未定价请求</div>
      <GroupTable
        ariaLabel="模型用量与价格"
        dimension="model"
        rows={models}
        columns={["requests", "tokens", "cacheRate", "costUsd", "speed", "firstToken"]}
        sort={sort}
        onSort={(metric, order) => setSort({ metric, order })}
        tokenTotal={summary.tokens}
        onLogs={(key) => onLogs("model", key)}
        extraColumns={[
          {
            id: "providers",
            header: "供应商",
            className: "max-w-40",
            cell: (row) => {
              const providers = providerByModel.get(row.key) ?? [];
              return <span className={cn("block truncate text-xs text-muted-foreground")} title={providers.join("、")}>{providers[0] ?? "—"}{providers.length > 1 && ` +${providers.length - 1}`}</span>;
            },
          },
          { id: "unitPrice", header: "单价 输入 / 输出（$/1M）", align: "right", className: "min-w-40", showOnMobile: true, cell: (row) => unitPrice(row.key) },
        ]}
      />
      <div className="text-[11px] text-muted-foreground">价格来自本地价格目录；{catalog === null ? "目录加载中" : catalogError ? "目录读取失败" : `目录含 ${formatCompact(catalog.models.length)} 个模型 · ${formatCompact(catalog.modelBindings.length)} 条手动绑定`}</div>
      {bindingEditor && catalog && (
        <ModelPricingBindingDialog
          editor={bindingEditor}
          models={catalog.models}
          onClose={() => setBindingEditor(null)}
          onSaved={async () => {
            await reloadCatalog();
            onPricingChanged();
          }}
        />
      )}
    </div>
  );
}
