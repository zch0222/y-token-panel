import type { ModelPricingBinding, ModelPricingCatalog } from "@/lib/model-pricing";
import type {
  HarnessId,
  RecordSortKey,
  SessionListQuery,
  SortOrder,
  TrendGranularity,
  UsageQueryFilters,
  UsageRecordFilters,
  UsageRecordsPage,
  UsageSessionDetail,
  UsageSessionsView,
  UsageStatsView,
  UsageSyncResult,
  UsageTrendView,
  UsageView,
} from "@/lib/usage";

export function usageQuerySearch(filters: UsageRecordFilters, extra: Record<string, string> = {}): string {
  return new URLSearchParams({
    range: filters.range,
    ...(filters.range === "custom" && filters.start !== undefined && filters.end !== undefined ? { start: String(filters.start), end: String(filters.end) } : {}),
    harness: filters.harness,
    project: filters.project,
    provider: filters.provider,
    model: filters.model,
    billing: filters.billing,
    ...(filters.status && { status: filters.status }),
    ...(filters.search && { search: filters.search }),
    ...(filters.session && { session: filters.session }),
    ...extra,
  }).toString();
}

export async function fetchUsageView(filters: UsageQueryFilters): Promise<UsageView> {
  const response = await fetch(`/api/usage/query?${usageQuerySearch(filters)}`, { cache: "no-store" });
  if (!response.ok) throw new Error("读取用量统计失败");
  return (await response.json()) as UsageView;
}

export async function fetchUsageTrend(
  filters: UsageQueryFilters,
  granularity: TrendGranularity,
  signal?: AbortSignal,
): Promise<UsageTrendView> {
  const response = await fetch(`/api/usage/trend?${usageQuerySearch(filters, { granularity })}`, {
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error("读取趋势数据失败");
  return (await response.json()) as UsageTrendView;
}

export async function fetchUsageRecordsPage(
  filters: UsageRecordFilters,
  page: number,
  pageSize: number,
  sort: RecordSortKey,
  order: SortOrder,
): Promise<UsageRecordsPage> {
  const response = await fetch(`/api/usage/records?${usageQuerySearch(filters, { page: String(page), pageSize: String(pageSize), sort, order })}`, { cache: "no-store" });
  if (!response.ok) throw new Error("读取请求日志失败");
  return (await response.json()) as UsageRecordsPage;
}

export async function fetchUsageStats(filters: UsageQueryFilters): Promise<UsageStatsView> {
  const response = await fetch(`/api/usage/stats?${usageQuerySearch({ ...filters, range: "all", start: undefined, end: undefined })}`, { cache: "no-store" });
  if (!response.ok) throw new Error("读取用量日历失败");
  return (await response.json()) as UsageStatsView;
}

export async function fetchUsageSessions(
  filters: UsageQueryFilters,
  query: SessionListQuery,
): Promise<UsageSessionsView> {
  const search = usageQuerySearch(filters, {
    page: String(query.page),
    pageSize: String(query.pageSize),
    sort: query.sort,
    order: query.order,
    ...(query.search && { search: query.search }),
  });
  const response = await fetch(`/api/usage/sessions?${search}`, { cache: "no-store" });
  if (!response.ok) throw new Error("读取会话统计失败");
  return (await response.json()) as UsageSessionsView;
}

export async function fetchUsageSessionDetail(
  harness: HarnessId,
  sessionId: string,
): Promise<UsageSessionDetail> {
  const params = new URLSearchParams({ harness, sessionId });
  const response = await fetch(`/api/usage/sessions/detail?${params}`, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(response.status === 404 ? "未找到该会话，可能尚未同步或已被清理" : "读取会话详情失败");
  }
  return (await response.json()) as UsageSessionDetail;
}

export async function syncUsageResult(harness?: HarnessId): Promise<UsageSyncResult> {
  const response = await fetch("/api/usage/sync", {
    method: "POST",
    cache: "no-store",
    ...(harness === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify({ harness }) }),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { detail?: string; error?: string } | null;
    throw new Error(payload?.detail ?? payload?.error ?? "同步用量数据失败");
  }
  return (await response.json()) as UsageSyncResult;
}

export async function downloadUsageCsv(
  filters: UsageRecordFilters,
  sort: RecordSortKey,
  order: SortOrder,
): Promise<void> {
  const response = await fetch(`/api/usage/export?${usageQuerySearch(filters, { sort, order })}`);
  if (!response.ok) throw new Error("导出失败");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = response.headers.get("Content-Disposition")?.match(/filename="?([^";]+)"?/)?.[1] ?? `ai-harness-usage-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export async function fetchPricingCatalog(): Promise<ModelPricingCatalog> {
  const response = await fetch("/api/pricing", { cache: "no-store" });
  if (!response.ok) throw new Error("读取模型价格失败");
  const payload = (await response.json()) as Partial<ModelPricingCatalog>;
  return { models: payload.models ?? [], modelBindings: payload.modelBindings ?? [] };
}

export async function saveModelPricingBinding(
  modelId: string,
  targetModelId: string,
): Promise<{ binding: ModelPricingBinding; recalculated: number }> {
  const response = await fetch("/api/pricing/bindings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ modelId, targetModelId }),
  });
  const payload = await response.json() as { error?: string; binding: ModelPricingBinding; recalculated: number };
  if (!response.ok) throw new Error(payload.error ?? "保存模型价格绑定失败");
  return { binding: payload.binding, recalculated: payload.recalculated };
}

export async function deleteModelPricingBinding(modelId: string): Promise<void> {
  const response = await fetch(`/api/pricing/bindings?modelId=${encodeURIComponent(modelId)}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(payload?.error ?? "解除模型价格绑定失败");
  }
}

export function warmModelsDevPricing(): void {
  void fetch("/api/pricing/models-dev", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ force: false }),
  }).catch(() => undefined);
}
