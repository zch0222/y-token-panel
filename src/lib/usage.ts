import { collectFirstTokenStats } from "@/lib/first-token";
import { isSpeedEstimateEligible, sumSpeedTotals } from "@/lib/speed";

export const HARNESS_OPTIONS = [
  { id: "codebuddy", label: "CodeBuddy", description: "CodeBuddy CLI 本地会话" },
  { id: "workbuddy", label: "WorkBuddy", description: "WorkBuddy Desktop / CLI 本地会话" },
  { id: "qoder", label: "Qoder", description: "Qoder Desktop / CLI 本地会话" },
  { id: "zcode", label: "ZCode", description: "ZCode Desktop / CLI 本地会话" },
  { id: "opencode", label: "OpenCode", description: "OpenCode 编程助手" },
  { id: "kcode", label: "KCode", description: "Kimi Code Desktop / CLI 本地会话" },
  { id: "claude", label: "Claude Code", description: "Claude Code CLI / Desktop 本地会话" },
  { id: "codex", label: "Codex / ChatGPT", description: "Codex CLI / Desktop 本地会话" },
  { id: "dsh", label: "DeepSeek Harness", description: "DeepSeek Harness CLI / Desktop 本地会话" },
  { id: "antigravity", label: "Antigravity", description: "Google Antigravity IDE / CLI 本地会话" },
  { id: "pidesktop", label: "Pi Desktop", description: "PI-Desktop 桌面端本地会话" },
  { id: "devin", label: "Devin", description: "Devin Desktop / CLI 本地会话" },
  { id: "stepcode", label: "StepCode", description: "StepCode CLI 本地会话" },
] as const;

export type HarnessId = (typeof HARNESS_OPTIONS)[number]["id"];
export type HarnessFilter = "all" | HarnessId;
export type RangeKey = "today" | "yesterday" | "7d" | "30d" | "all" | "custom";

/** 趋势图聚合粒度；缺省时 custom 按跨度自适应分档，也可显式指定。 */
export type TrendGranularity = "minute" | "hour" | "day";
export type MetricKey = "cost" | "credits" | "requests" | "tokens" | "cacheRate";
export type GroupDimension = "model" | "provider" | "project" | "harness";
export type InputTokenSemantics = "fresh" | "total";
export type BillingFilter = "all" | "billable" | "unbilled";
export type SortOrder = "asc" | "desc";
export type RecordSortKey =
  | "timestamp"
  | "harness"
  | "project"
  | "model"
  | "inputTokens"
  | "outputTokens"
  | "cacheReadTokens"
  | "totalTokens"
  | "costUsd"
  | "speed"
  | "firstToken"
  | "credits"
  | "status";

export interface UsageRecord {
  id: string;
  requestId: string;
  sessionId: string;
  harness: HarnessId;
  project: string;
  model: string;
  provider: string;
  timestamp: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** cacheCreationTokens 中按 1 小时 TTL 写入的子集（Claude 单独计价）。 */
  cacheCreation1hTokens?: number;
  totalTokens: number;
  inputTokenSemantics: InputTokenSemantics;
  hasTokenUsage: boolean;
  /** 实际计费的 Credits；服务端标记为不计费的请求记为 0。 */
  credits: number;
  /** 计量信息完整（能确定计费金额，包括确定不计费）。 */
  hasCredit: boolean;
  /** 服务端报告的原始 Credits；不计费请求也会报告非零值。 */
  reportedCredits?: number;
  billable?: boolean;
  contextUsageRatio?: number;
  /**
   * 估算的请求耗时（毫秒）。CodeBuddy 会话日志按时间戳推算（完成时刻 −
   * 请求起点，含首字等待）；推不出时为 undefined。Qoder 记录没有该字段。
   */
  estimatedDurationMs?: number;
  /**
   * 首 token 耗时（毫秒）。ZCode / KCode / Antigravity / DSH / Devin / StepCode
   * 为原生精确计时；Claude / Codex 按时间戳推算（见 first-token.ts）；其余没有。
   */
  firstTokenMs?: number;
  /** 实际查价使用的归一化/命中模型；找不到价格时缺失。 */
  pricingModel?: string;
  inputCostUsd?: number;
  outputCostUsd?: number;
  cacheReadCostUsd?: number;
  cacheCreationCostUsd?: number;
  /** 本地价格表估算总成本（美元）；hasCost 为 false 时不是 0 美元而是未定价。 */
  totalCostUsd?: number;
  hasCost?: boolean;
  status: "success" | "error";
}

export interface CreditBreakdownItem {
  harness: HarnessId;
  label: string;
  credits: number;
}

export interface HarnessUsage {
  harness: HarnessId;
  records: UsageRecord[];
  scannedFiles: number;
  skippedFiles: number;
  source: string;
  sourceAvailable: boolean;
}

export interface UsageSource extends Omit<HarnessUsage, "records"> {
  recordCount: number;
}

export type UsageSyncPhase = "empty" | "importing" | "ready" | "error";

export interface UsageSyncStatus {
  phase: UsageSyncPhase;
  revision: number;
  hasSnapshot: boolean;
  startedAt: number | null;
  syncedAt: number | null;
  durationMs: number | null;
  error: string | null;
  recordCount: number;
}

export interface UsageResponse {
  records: UsageRecord[];
  sources: UsageSource[];
  scannedFiles: number;
  skippedFiles: number;
  syncedAt: number;
  /** 以下字段由持久化查询层附加；reader 的原始扫描结果不包含它们。 */
  revision?: number;
  snapshotAvailable?: boolean;
  sync?: UsageSyncStatus;
}

export interface UsageSnapshotResponse extends UsageResponse {
  revision: number;
  snapshotAvailable: boolean;
  sync: UsageSyncStatus;
}

/** 聚合查询的筛选条件；与前端筛选栏一一对应。 */
export interface UsageQueryFilters {
  range: RangeKey;
  /** 自定义时间段的起点（epoch 毫秒，闭区间）；仅 range === "custom" 时有效。 */
  start?: number;
  /** 自定义时间段的终点（epoch 毫秒，闭区间）；仅 range === "custom" 时有效。 */
  end?: number;
  harness: HarnessFilter;
  project: string;
  provider: string;
  model: string;
  billing: BillingFilter;
}

/** 日志表内的检索仅作用于分页和导出，保留上方整个时间范围的统计。 */
export interface LogFilters {
  status?: UsageRecord["status"];
  search?: string;
  /** 精确匹配 session_id；会话详情页的请求表用。 */
  session?: string;
}

export type UsageRecordFilters = UsageQueryFilters & LogFilters;

export const DEFAULT_USAGE_FILTERS: UsageQueryFilters = {
  range: "today",
  harness: "all",
  project: "all",
  provider: "all",
  model: "all",
  billing: "all",
};

/** POST /api/usage/sync 的小结果；不再随同步返回全部历史记录（M6）。 */
export interface UsageSyncResult {
  revision: number;
  changed: boolean;
  recordCount: number;
  syncedAt: number;
  sync: UsageSyncStatus;
}

export interface UsageGroups {
  harness: GroupStat[];
  provider: GroupStat[];
  model: GroupStat[];
  project: GroupStat[];
}

export interface FacetItem {
  value: string;
  count: number;
}

/** 每个 facet 排除自身维度，并应用其余全局条件。 */
export interface UsageFacets {
  harnesses: FacetItem[];
  projects: FacetItem[];
  providers: FacetItem[];
  models: FacetItem[];
}

/** 服务端聚合视图；页面默认只下载该响应，不再下载全部历史 records。 */
export interface UsageView {
  revision: number;
  snapshotAvailable: boolean;
  syncedAt: number;
  sync: UsageSyncStatus;
  sources: UsageSource[];
  scannedFiles: number;
  skippedFiles: number;
  summary: UsageSummary;
  /** 侧栏“今日消耗”；只按 Harness 过滤，不随所选范围变化。 */
  todaySummary: UsageSummary;
  trend: TrendPoint[];
  groups: UsageGroups;
  facets: UsageFacets;
  /** 当前筛选命中的记录总数；用于日志 tab 计数与导出入口。 */
  filteredCount: number;
  /** Harness × 供应商 × 模型交叉明细。 */
  breakdown: BreakdownRow[];
}

export interface BreakdownRow {
  harness: HarnessId;
  provider: string;
  model: string;
  requests: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  hasCost: boolean;
}

/** 请求日志分页页；页大小受服务端钳制。 */
export interface UsageRecordsPage {
  revision: number;
  total: number;
  page: number;
  pageSize: number;
  records: UsageRecord[];
}

/** 统计页按时间桶（日/月）的聚合行；不含首字与速度（分桶中位数成本高）。 */
export interface UsageBucketStat {
  /** 桶键：daily 为 "YYYY-MM-DD"，monthly 为 "YYYY-MM"（本地时区）。 */
  key: string;
  requests: number;
  credits: number;
  hasCredit: boolean;
  /** 按 Harness 分列的计费 Credits，不同 Harness 的 Credits 单位不同。 */
  creditsByHarness: CreditBreakdownItem[];
  mixedCreditUnits: boolean;
  /** 服务端报告了 Credits 但标记为不计费的部分。 */
  unbilledCredits: number;
  tokens: number;
  hasTokens: boolean;
  /** 本地价格表估算成本（美元）；unpricedRequests > 0 时为已定价部分的下限。 */
  costUsd: number;
  hasCost: boolean;
  /** 有 Token 用量但价格表未命中的请求数。 */
  unpricedRequests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheableInputTokens: number;
  cacheRate: number;
  successRate: number;
}

/** 统计页 日×模型 明细行；按 model 透视展示。 */
export interface UsageDayModelStat {
  day: string;
  model: string;
  provider: string;
  requests: number;
  tokens: number;
  hasTokens: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  credits: number;
  hasCredit: boolean;
  /** 本地价格表估算成本（美元）。 */
  costUsd: number;
  hasCost: boolean;
  unpricedRequests: number;
}

/** 统计页 月×模型 明细行；不截断，覆盖全部有记录的月份。 */
export interface UsageMonthModelStat extends Omit<UsageDayModelStat, "day"> {
  /** 桶键 "YYYY-MM"（本地时区）。 */
  month: string;
}

/** 统计面板聚合视图（/api/usage/stats）；与 /api/usage/query 共用筛选口径。 */
export interface UsageStatsView {
  revision: number;
  snapshotAvailable: boolean;
  /** 按日聚合（本地时区），日期降序，只含有记录的日期。 */
  daily: UsageBucketStat[];
  /** 按月聚合，月份降序，只含有记录的月份。 */
  monthly: UsageBucketStat[];
  /** 按 日×模型 聚合（日降序、Tokens 降序）；天数受 STATS_DAILY_MODEL_MAX_DAYS 限制。 */
  dailyModels: UsageDayModelStat[];
  /** dailyModels 因天数上限被截断（保留最近日期，单日不会被切断）。 */
  dailyModelsTruncated: boolean;
  /** 按 月×模型 聚合（月降序、Tokens 降序），不截断。 */
  monthlyModels: UsageMonthModelStat[];
}

export interface UsageSummary {
  requests: number;
  /** 计费 Credits 合计；mixedCreditUnits 为 true 时跨 Harness 相加，没有意义，不应展示。 */
  credits: number;
  hasCredit: boolean;
  /** 按 Harness 分列的计费 Credits，不同 Harness 的 Credits 单位不同。 */
  creditsByHarness: CreditBreakdownItem[];
  mixedCreditUnits: boolean;
  /** 服务端报告了 Credits 但标记为不计费的部分。 */
  unbilledCredits: number;
  tokens: number;
  hasTokens: boolean;
  /** 本地价格表估算成本（美元）；unpricedRequests > 0 时为已定价部分的下限。 */
  costUsd: number;
  hasCost: boolean;
  /** 有 Token 用量但价格表未命中的请求数。 */
  unpricedRequests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheableInputTokens: number;
  cacheRate: number;
  successRate: number;
  /** 速度分子：可估算速度的请求（输出 ≥ 200 token 且估算耗时 ≥ 1s）的输出 token 之和。 */
  speedOutputTokens: number;
  /** 速度分母：同批请求的估算耗时之和（毫秒）。汇总速度 = 分子 ÷ (分母 / 1000)。 */
  speedDurationMs: number;
  /** 满足速度门槛的请求样本数。 */
  speedSamples: number;
  /** 首 token 中位数（毫秒）：原生计时来源的成功请求；没有时为 null。 */
  firstTokenMedianMs: number | null;
  /** 估算首 token 中位数（毫秒）：Claude / Codex 按时间戳推出的请求；展示带 ≈。 */
  estFirstTokenMedianMs: number | null;
  firstTokenP90Ms: number | null;
  estFirstTokenP90Ms: number | null;
  firstTokenSamples: number;
  estFirstTokenSamples: number;
  cacheCreationTokens: number;
  inputCostUsd: number;
  outputCostUsd: number;
  cacheReadCostUsd: number;
  cacheCreationCostUsd: number;
}

export interface GroupStat extends UsageSummary {
  key: string;
  lastUsed: number;
}

export type SessionSortKey =
  | "lastActive"
  | "startedAt"
  | "duration"
  | "requests"
  | "tokens"
  | "cacheRate"
  | "costUsd"
  | "speed";

export interface SessionModelShare {
  model: string;
  provider: string;
  requests: number;
  tokens: number;
}

/** key = `${harness}:${sessionId}`，lastUsed = endedAt。 */
export interface UsageSessionStat extends GroupStat {
  harness: HarnessId;
  sessionId: string;
  /** 请求数最多的项目（并列取码元序最小）。 */
  project: string;
  projects: string[];
  models: SessionModelShare[];
  startedAt: number;
  endedAt: number;
}

export interface SessionCacheRateBucket {
  from: number;
  to: number;
  label: string;
  sessions: number;
  tokens: number;
}

export interface SessionScatterPoint {
  harness: HarnessId;
  sessionId: string;
  project: string;
  tokens: number;
  cacheRate: number;
  requests: number;
}

export interface UsageSessionsOverview {
  sessionCount: number;
  /** 上报了可缓存输入（cacheableInputTokens > 0）的会话数。 */
  cacheReportedSessions: number;
  /** cacheReportedSessions 个会话的命中率中位数。 */
  cacheRateMedian: number | null;
  tokensMedian: number | null;
  tokensMean: number | null;
  requestsMean: number | null;
  /** 仅统计请求数 ≥ 2 的会话的时长中位数。 */
  durationMedianMs: number | null;
  /** 固定 10 桶：[0,.1)…[.9,1]，标签 "0–10%"…"90–100%"。 */
  cacheRateBuckets: SessionCacheRateBucket[];
  /** 上报缓存且有 Tokens 的会话，按 tokens 取前 SESSION_SCATTER_MAX_POINTS。 */
  scatter: SessionScatterPoint[];
  scatterTruncated: boolean;
}

export interface UsageSessionsView {
  revision: number;
  snapshotAvailable: boolean;
  overview: UsageSessionsOverview;
  /** 搜索后的会话总数。 */
  total: number;
  page: number;
  pageSize: number;
  sessions: UsageSessionStat[];
}

export interface SessionListQuery {
  search?: string;
  page: number;
  pageSize: number;
  sort: SessionSortKey;
  order: SortOrder;
}

export interface SessionTimelinePoint {
  id: string;
  timestamp: number;
  model: string;
  status: "success" | "error";
  hasTokenUsage: boolean;
  inputTokens: number;
  /** max(0, cacheable - cacheRead - cacheCreation)，与 tokenComposition 同口径。 */
  freshInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheableInputTokens: number;
  totalTokens: number;
  /** cacheable = 0 时为 null。 */
  cacheRate: number | null;
  costUsd: number | null;
  firstTokenMs: number | null;
  speed: number | null;
  durationMs: number | null;
  contextUsageRatio: number | null;
}

export interface UsageSessionDetail {
  revision: number;
  /** 整个会话的聚合（含首字统计），不受全局筛选影响。 */
  session: UsageSessionStat;
  /** 按时间升序；超过 SESSION_TIMELINE_MAX_POINTS 时保留最近的请求。 */
  timeline: SessionTimelinePoint[];
  timelineTruncated: boolean;
  /** 会话内按模型聚合（key = model），含首字统计。 */
  models: GroupStat[];
}

export interface TrendPoint {
  key: string;
  label: string;
  fullLabel: string;
  tokens: number;
  requests: number;
  credits: number;
  /** 本地价格表估算成本（美元）。 */
  cost: number;
  /** 服务端报告但标记为不计费的 Credits，用于在趋势图上叠加显示。 */
  unbilledCredits: number;
  cacheRate: number;
  inputTokens: number;
  outputTokens?: number;
  cacheReadTokens: number;
  cacheableInputTokens: number;
  speedOutputTokens: number;
  speedDurationMs: number;
  firstTokenMedianMs: number | null;
  estFirstTokenMedianMs: number | null;
}

/** 性能趋势图按显式刻度查询时的响应；不影响自动口径的用量趋势数据。 */
export interface UsageTrendView {
  revision: number;
  snapshotAvailable: boolean;
  granularity: TrendGranularity;
  trend: TrendPoint[];
}

export const RANGE_OPTIONS: Array<{ value: RangeKey; label: string }> = [
  { value: "today", label: "今天" },
  { value: "yesterday", label: "昨天" },
  { value: "7d", label: "近 7 天" },
  { value: "30d", label: "近 30 天" },
  { value: "custom", label: "自定义时间段" },
  { value: "all", label: "全部时间" },
];

export const BILLING_OPTIONS: Array<{ value: BillingFilter; label: string }> = [
  { value: "all", label: "全部计费状态" },
  { value: "billable", label: "计费" },
  { value: "unbilled", label: "未计费" },
];

/** 没有计费标记的记录（如 CodeBuddy）按计费处理。 */
function matchesBilling(record: UsageRecord, billing: BillingFilter): boolean {
  if (billing === "billable") return record.billable !== false;
  if (billing === "unbilled") return record.billable === false;
  return true;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
/** custom 跨度 ≤ 6 小时按分钟聚合，≤ 7 天按小时，更长按日期。 */
const MINUTE_GRANULARITY_MAX_SPAN_MS = 6 * HOUR_MS;
const HOUR_GRANULARITY_MAX_SPAN_MS = 7 * DAY_MS;
/** custom 按日期聚合时最多铺满 366 天空桶；更长跨度只为出现过的日期建桶（同 all）。 */
const DAY_SCAFFOLD_MAX_SPAN_MS = 366 * DAY_MS;
/** 显式选择分钟/小时刻度时最多铺满的桶数（约 7 天分钟桶）；更长跨度只为出现过的桶建点（同 all）。 */
export const MAX_DENSE_TREND_BUCKETS = 10_080;
const pad = (value: number) => String(value).padStart(2, "0");

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function getRangeBounds(range: RangeKey, now = new Date()) {
  const today = startOfDay(now).getTime();
  if (range === "today") return { start: today, end: now.getTime() };
  if (range === "yesterday") {
    return { start: today - DAY_MS, end: today - 1 };
  }
  if (range === "7d") return { start: today - 6 * DAY_MS, end: now.getTime() };
  if (range === "30d") return { start: today - 29 * DAY_MS, end: now.getTime() };
  return { start: 0, end: Number.POSITIVE_INFINITY };
}

/**
 * 解析筛选条件的时间边界；custom 必须显式给出 start/end，缺失时直接抛错，
 * 避免静默退化为全部时间（解析层已在 400 拦截，这里是纵深防御）。
 */
export function resolveRangeBounds(
  filters: Pick<UsageQueryFilters, "range" | "start" | "end">,
  now = new Date(),
): { start: number; end: number } {
  if (filters.range === "custom") {
    const { start, end } = filters;
    if (start === undefined || end === undefined) {
      throw new Error("自定义时间段缺少 start/end");
    }
    return { start, end };
  }
  return getRangeBounds(filters.range, now);
}

/**
 * 趋势聚合粒度：显式 override 优先；缺省时预设沿用原有口径
 * （当天/昨天按小时，其余按日期），custom 按跨度分档。
 */
export function getTrendGranularity(
  range: RangeKey,
  start?: number,
  end?: number,
  override?: TrendGranularity,
): TrendGranularity {
  if (override === "minute" || override === "hour" || override === "day") return override;
  if (range === "today" || range === "yesterday") return "hour";
  if (range !== "custom" || start === undefined || end === undefined) return "day";
  const span = end - start;
  if (span <= MINUTE_GRANULARITY_MAX_SPAN_MS) return "minute";
  if (span <= HOUR_GRANULARITY_MAX_SPAN_MS) return "hour";
  return "day";
}

/** 进入自定义时间段的默认窗口：今天 00:00:00.000 ～ 今天 23:59:59.999。 */
export function defaultCustomRange(now = new Date()): { start: number; end: number } {
  const day = startOfDay(now);
  const end = new Date(day.getTime());
  end.setHours(23, 59, 59, 999);
  return { start: day.getTime(), end: end.getTime() };
}

/** 筛选触发器显示的自定义时间段文案：同天 “11-15 10:00–11:30”，跨天带各自日期。 */
export function formatCustomRangeLabel(start: number, end: number): string {
  const startDate = new Date(start);
  const endDate = new Date(end);
  const day = (date: Date) => `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const clock = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const startText = `${day(startDate)} ${clock(startDate)}`;
  const endText = dateKey(end) === dateKey(start) ? clock(endDate) : `${day(endDate)} ${clock(endDate)}`;
  return `${startText}–${endText}`;
}

export function filterUsageRecords(
  records: UsageRecord[],
  range: RangeKey,
  project = "all",
  provider = "all",
  model = "all",
  now = new Date(),
  harness: HarnessFilter = "all",
  billing: BillingFilter = "all",
  custom?: { start?: number; end?: number },
): UsageRecord[] {
  const { start, end } = resolveRangeBounds(
    { range, start: custom?.start, end: custom?.end },
    now,
  );
  return records
    .filter(
      (record) =>
        record.timestamp >= start &&
        record.timestamp <= end &&
        (harness === "all" || record.harness === harness) &&
        (project === "all" || record.project === project) &&
        (provider === "all" || record.provider === provider) &&
        (model === "all" || record.model === model) &&
        matchesBilling(record, billing),
    )
    .sort((a, b) => b.timestamp - a.timestamp);
}

export function getCacheableInputTokens(record: UsageRecord): number {
  if (record.inputTokenSemantics === "total") return record.inputTokens;
  return record.inputTokens + record.cacheReadTokens + record.cacheCreationTokens;
}

export function summarizeRecords(records: UsageRecord[]): UsageSummary {
  const inputTokens = records.reduce((sum, record) => sum + record.inputTokens, 0);
  const cacheReadTokens = records.reduce(
    (sum, record) => sum + record.cacheReadTokens,
    0,
  );
  const cacheableInputTokens = records.reduce(
    (sum, record) => sum + getCacheableInputTokens(record),
    0,
  );
  const successful = records.filter((record) => record.status === "success").length;
  const creditTotals = new Map<HarnessId, number>();
  let unbilledCredits = 0;
  for (const record of records) {
    if (record.hasCredit) {
      creditTotals.set(record.harness, (creditTotals.get(record.harness) ?? 0) + record.credits);
    }
    if (record.billable === false) unbilledCredits += record.reportedCredits ?? 0;
  }
  const creditsByHarness = HARNESS_OPTIONS.flatMap((option) => {
    const credits = creditTotals.get(option.id);
    return credits === undefined ? [] : [{ harness: option.id, label: option.label, credits }];
  });
  const speedTotals = sumSpeedTotals(records);
  const firstToken = collectFirstTokenStats(records);
  return {
    requests: records.length,
    credits: records.reduce((sum, record) => sum + record.credits, 0),
    hasCredit: creditsByHarness.length > 0,
    creditsByHarness,
    mixedCreditUnits: creditsByHarness.length > 1,
    unbilledCredits,
    tokens: records.reduce((sum, record) => sum + record.totalTokens, 0),
    hasTokens: records.some((record) => record.hasTokenUsage),
    costUsd: records.reduce((sum, record) => sum + (record.totalCostUsd ?? 0), 0),
    hasCost: records.some((record) => record.hasCost === true),
    unpricedRequests: records.filter((record) => record.hasTokenUsage && record.hasCost !== true).length,
    inputTokens,
    outputTokens: records.reduce((sum, record) => sum + record.outputTokens, 0),
    cacheReadTokens,
    cacheableInputTokens,
    cacheRate: cacheableInputTokens > 0 ? cacheReadTokens / cacheableInputTokens : 0,
    successRate: records.length > 0 ? successful / records.length : 0,
    speedOutputTokens: speedTotals.speedOutputTokens,
    speedDurationMs: speedTotals.speedDurationMs,
    speedSamples: records.filter(isSpeedEstimateEligible).length,
    firstTokenMedianMs: firstToken.firstTokenMedianMs,
    estFirstTokenMedianMs: firstToken.estFirstTokenMedianMs,
    firstTokenP90Ms: firstToken.firstTokenP90Ms,
    estFirstTokenP90Ms: firstToken.estFirstTokenP90Ms,
    firstTokenSamples: firstToken.firstTokenSamples,
    estFirstTokenSamples: firstToken.estFirstTokenSamples,
    cacheCreationTokens: records.reduce((sum, record) => sum + record.cacheCreationTokens, 0),
    inputCostUsd: records.reduce((sum, record) => sum + (record.inputCostUsd ?? 0), 0),
    outputCostUsd: records.reduce((sum, record) => sum + (record.outputCostUsd ?? 0), 0),
    cacheReadCostUsd: records.reduce((sum, record) => sum + (record.cacheReadCostUsd ?? 0), 0),
    cacheCreationCostUsd: records.reduce((sum, record) => sum + (record.cacheCreationCostUsd ?? 0), 0),
  };
}

export function groupRecords(
  records: UsageRecord[],
  dimension: GroupDimension,
): GroupStat[] {
  const groups = new Map<string, UsageRecord[]>();
  for (const record of records) {
    const key = record[dimension];
    const group = groups.get(key) ?? [];
    group.push(record);
    groups.set(key, group);
  }
  return Array.from(groups, ([key, rows]) => ({
    key,
    ...summarizeRecords(rows),
    lastUsed: Math.max(...rows.map((record) => record.timestamp)),
  })).sort((a, b) => b.requests - a.requests || b.tokens - a.tokens);
}

function dateKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 与 SQL strftime('%Y-%m-%d %H', …, 'localtime') 一致的小时桶 key。 */
function hourKey(timestamp: number): string {
  return `${dateKey(timestamp)} ${pad(new Date(timestamp).getHours())}`;
}

/** 与 SQL strftime('%Y-%m-%d %H:%M', …, 'localtime') 一致的分钟桶 key。 */
function minuteKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${dateKey(timestamp)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function floorHour(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours()).getTime();
}

function floorMinute(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
  ).getTime();
}

function emptyPoint(key: string, label: string, fullLabel: string): TrendPoint {
  return {
    key,
    label,
    fullLabel,
    tokens: 0,
    requests: 0,
    credits: 0,
    cost: 0,
    unbilledCredits: 0,
    cacheRate: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheableInputTokens: 0,
    speedOutputTokens: 0,
    speedDurationMs: 0,
    firstTokenMedianMs: null,
    estFirstTokenMedianMs: null,
  };
}

function dateFromTrendBucket(key: string): Date {
  const [year, month, day, hour = "0", minute = "0"] = key.split(/[- :]/);
  return new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
}

function presentTrendPoint(key: string, granularity: TrendGranularity): TrendPoint {
  if (granularity === "day") {
    const date = new Date(`${key}T00:00:00`);
    return emptyPoint(key, `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`, key);
  }
  if (granularity === "hour") {
    const date = dateFromTrendBucket(key);
    const clock = `${pad(date.getHours())}:00`;
    return emptyPoint(
      key,
      `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`,
      `${key}:00–${pad((date.getHours() + 1) % 24)}:00`,
    );
  }
  const next = minuteKey(dateFromTrendBucket(key).getTime() + MINUTE_MS);
  const fullLabel =
    key.slice(0, 10) === next.slice(0, 10) ? `${key}–${next.slice(11)}` : `${key}–${next}`;
  return emptyPoint(key, `${key.slice(5, 10)} ${key.slice(11)}`, fullLabel);
}

/**
 * 趋势桶脚手架：按范围生成从早到晚的空桶。`all` 或超出铺桶上限的长跨度
 * 只为出现过的桶（presentKeys，升序）建点；服务端聚合时传入 SQL 分组得到的桶键。
 * `custom` 的缺省粒度仍按跨度分档；显式 override 可取 minute / hour / day
 * （边界缺省时返回空脚手架，正常链路由 resolveRangeBounds 先行拦截）。
 */
export function createTrendPoints(
  range: RangeKey,
  now = new Date(),
  presentKeys: string[] = [],
  custom?: { start?: number; end?: number },
  override?: TrendGranularity,
): Map<string, TrendPoint> {
  const points = new Map<string, TrendPoint>();
  const granularity = getTrendGranularity(range, custom?.start, custom?.end, override);
  const addPresent = () => {
    for (const key of Array.from(new Set(presentKeys)).sort()) {
      if (key) points.set(key, presentTrendPoint(key, granularity));
    }
  };

  if (granularity === "day") {
    if (range === "all") {
      addPresent();
      return points;
    }
    let start: number;
    let end: number;
    if (range === "custom") {
      const bounds = custom ?? {};
      if (bounds.start === undefined || bounds.end === undefined) return points;
      start = bounds.start;
      end = bounds.end;
      // 超长跨度只为出现过的日期建桶，与 all 分支一致。
      if (end - start > DAY_SCAFFOLD_MAX_SPAN_MS) {
        addPresent();
        return points;
      }
    } else {
      ({ start, end } = getRangeBounds(range, now));
    }
    for (let timestamp = startOfDay(new Date(start)).getTime(); timestamp <= end; timestamp += DAY_MS) {
      const key = dateKey(timestamp);
      const date = new Date(timestamp);
      points.set(
        key,
        emptyPoint(key, `${pad(date.getMonth() + 1)}/${pad(date.getDate())}`, key),
      );
    }
    return points;
  }

  if (range === "all") {
    addPresent();
    return points;
  }
  let start: number;
  let end: number;
  if (range === "custom") {
    const bounds = custom ?? {};
    if (bounds.start === undefined || bounds.end === undefined) return points;
    start = bounds.start;
    end = bounds.end;
  } else {
    ({ start, end } = getRangeBounds(range, now));
  }
  const minute = granularity === "minute";
  const anchor = minute ? floorMinute(start) : floorHour(start);
  const last = minute ? floorMinute(end) : floorHour(end);
  const step = minute ? MINUTE_MS : HOUR_MS;
  // 分钟/小时刻度在超过上限的长跨度上退化为只展示出现过的桶，避免生成数万个空点。
  if (last < anchor || (last - anchor) / step + 1 > MAX_DENSE_TREND_BUCKETS) {
    addPresent();
    return points;
  }
  if (minute) {
    for (let timestamp = anchor; timestamp <= end; timestamp += MINUTE_MS) {
      const key = minuteKey(timestamp);
      const next = minuteKey(timestamp + MINUTE_MS);
      // 桶区间文案与小时桶一致：同天右侧只带时间，跨天带完整日期。
      const fullLabel =
        key.slice(0, 10) === next.slice(0, 10) ? `${key}–${next.slice(11)}` : `${key}–${next}`;
      points.set(key, emptyPoint(key, key.slice(11), fullLabel));
    }
    return points;
  }
  // 跨天的小时桶在 label 上带日期前缀，避免连续多天出现重复的 “10:00”。
  const sameDay = dateKey(start) === dateKey(end);
  for (let timestamp = anchor; timestamp <= end; timestamp += HOUR_MS) {
    const key = hourKey(timestamp);
    const date = new Date(timestamp);
    const clock = `${pad(date.getHours())}:00`;
    points.set(
      key,
      emptyPoint(
        key,
        sameDay ? clock : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`,
        `${key}:00–${pad((date.getHours() + 1) % 24)}:00`,
      ),
    );
  }

  return points;
}

export function buildTrend(
  records: UsageRecord[],
  range: RangeKey,
  now = new Date(),
  custom?: { start?: number; end?: number },
  override?: TrendGranularity,
): TrendPoint[] {
  const granularity = getTrendGranularity(range, custom?.start, custom?.end, override);
  const keyOf = (timestamp: number) =>
    granularity === "minute" ? minuteKey(timestamp) : granularity === "hour" ? hourKey(timestamp) : dateKey(timestamp);
  const points = createTrendPoints(
    range,
    now,
    records.map((record) => keyOf(record.timestamp)),
    custom,
    granularity,
  );
  const firstTokenRecords = new Map<string, UsageRecord[]>();

  for (const record of records) {
    const key = keyOf(record.timestamp);
    const point = points.get(key);
    if (!point) continue;
    point.tokens += record.totalTokens;
    point.requests += 1;
    point.credits += record.credits;
    point.cost += record.totalCostUsd ?? 0;
    if (record.billable === false) point.unbilledCredits += record.reportedCredits ?? 0;
    point.inputTokens += record.inputTokens;
    point.outputTokens = (point.outputTokens ?? 0) + record.outputTokens;
    point.cacheReadTokens += record.cacheReadTokens;
    point.cacheableInputTokens += getCacheableInputTokens(record);
    if (isSpeedEstimateEligible(record)) {
      point.speedOutputTokens += record.outputTokens;
      point.speedDurationMs += record.estimatedDurationMs as number;
    }
    const bucketRecords = firstTokenRecords.get(key) ?? [];
    bucketRecords.push(record);
    firstTokenRecords.set(key, bucketRecords);
  }

  return Array.from(points.values()).map((point) => {
    const firstToken = collectFirstTokenStats(firstTokenRecords.get(point.key) ?? []);
    return {
      ...point,
      firstTokenMedianMs: firstToken.firstTokenMedianMs,
      estFirstTokenMedianMs: firstToken.estFirstTokenMedianMs,
      cacheRate:
        point.cacheableInputTokens > 0
          ? point.cacheReadTokens / point.cacheableInputTokens
          : 0,
    };
  });
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 交叉明细排序：Tokens 降序、请求数降序，再按维度键做码元升序。 */
export function compareBreakdownRows(a: BreakdownRow, b: BreakdownRow): number {
  return (
    b.tokens - a.tokens ||
    b.requests - a.requests ||
    compareText(a.harness, b.harness) ||
    compareText(a.provider, b.provider) ||
    compareText(a.model, b.model)
  );
}

/** Harness × 供应商 × 模型交叉明细（与服务端 SQL 口径一致）。 */
export function breakdownRecords(records: UsageRecord[]): BreakdownRow[] {
  const groups = new Map<string, BreakdownRow>();
  for (const record of records) {
    const key = JSON.stringify([record.harness, record.provider, record.model]);
    let row = groups.get(key);
    if (row === undefined) {
      row = {
        harness: record.harness,
        provider: record.provider,
        model: record.model,
        requests: 0,
        tokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        costUsd: 0,
        hasCost: false,
      };
      groups.set(key, row);
    }
    row.requests += 1;
    row.tokens += record.totalTokens;
    row.inputTokens += record.inputTokens;
    row.outputTokens += record.outputTokens;
    row.cacheReadTokens += record.cacheReadTokens;
    row.costUsd += record.totalCostUsd ?? 0;
    row.hasCost ||= record.hasCost === true;
  }
  return Array.from(groups.values()).sort(compareBreakdownRows);
}

/** 从模型名推断供应商；兜底值由调用方给定（如 CodeBuddy / KCode）。 */
export function deriveProvider(model: string, fallback = "CodeBuddy"): string {
  const normalized = model.toLowerCase();
  if (normalized.includes("deepseek")) return "DeepSeek";
  if (normalized.includes("kimi") || /^k\d/.test(normalized)) return "Moonshot AI";
  if (normalized.includes("claude")) return "Anthropic";
  if (/(gpt|openai|^o[134])/.test(normalized)) return "OpenAI";
  if (normalized.includes("gemini")) return "Google";
  if (normalized.includes("qwen")) return "Alibaba Cloud";
  if (normalized.includes("doubao")) return "Volcengine";
  if (normalized.includes("minimax")) return "MiniMax";
  return fallback;
}

export function formatCompact(value: number): string {
  const absolute = Math.abs(value);
  // 999.5K 四舍五入后是 1000K，所以从这里开始就进位到下一个单位。
  if (absolute >= 999.5e6) return `${trimNumber(value / 1e9)}B`;
  if (absolute >= 999.5e3) return `${trimNumber(value / 1e6)}M`;
  if (absolute >= 1e3) return `${trimNumber(value / 1e3)}K`;
  return Math.round(value).toLocaleString("zh-CN");
}

function trimNumber(value: number): string {
  const absolute = Math.abs(value);
  const digits = absolute >= 100 ? 0 : absolute >= 10 ? 1 : 2;
  return String(Number(value.toFixed(digits)));
}

export function formatPercent(value: number): string {
  const percent = Math.max(0, Math.min(100, value * 100));
  return `${percent.toFixed(percent >= 99.95 || percent === 0 ? 0 : 1)}%`;
}

export function formatCredits(value: number, hasCredit = true): string {
  if (!hasCredit) return "—";
  return value.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

export function getHarnessLabel(harness: HarnessId): string {
  return HARNESS_OPTIONS.find((option) => option.id === harness)?.label ?? harness;
}

export function getProjectLabel(directory: string): string {
  return directory.replace(/^[a-z]--?code-/i, "") || directory;
}
