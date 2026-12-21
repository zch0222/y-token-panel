import type { DatabaseSync } from "node:sqlite";
import {
  medianOfSorted,
  percentileOfSorted,
  PRECISE_FIRST_TOKEN_HARNESSES,
  type FirstTokenStats,
} from "@/lib/first-token";
import {
  getAggregateTokensPerSecond,
  getEstimatedTokensPerSecond,
  SPEED_ESTIMATE_MIN_DURATION_MS,
  SPEED_ESTIMATE_MIN_OUTPUT_TOKENS,
} from "@/lib/speed";
import {
  BILLING_OPTIONS,
  compareBreakdownRows,
  createTrendPoints,
  getCacheableInputTokens,
  getTrendGranularity,
  HARNESS_OPTIONS,
  RANGE_OPTIONS,
  resolveRangeBounds,
  summarizeRecords,
  type BillingFilter,
  type GroupDimension,
  type GroupStat,
  type HarnessFilter,
  type HarnessId,
  type TrendGranularity,
  type TrendPoint,
  type BreakdownRow,
  type UsageBucketStat,
  type UsageDayModelStat,
  type UsageMonthModelStat,
  type UsageFacets,
  type UsageQueryFilters,
  type UsageRecord,
  type UsageRecordFilters,
  type UsageRecordsPage,
  type RecordSortKey,
  type SessionListQuery,
  type SessionScatterPoint,
  type SessionSortKey,
  type SessionTimelinePoint,
  type SortOrder,
  type UsageSessionDetail,
  type UsageSessionsOverview,
  type UsageSessionsView,
  type UsageSessionStat,
  type UsageSource,
  type UsageStatsView,
  type UsageSummary,
  type UsageSyncStatus,
  type UsageView,
} from "@/lib/usage";

/** 分页页大小上限；防止一次拉走全部历史记录。 */
export const MAX_RECORDS_PAGE_SIZE = 100;
export const DEFAULT_RECORDS_PAGE_SIZE = 20;
const MAX_FILTER_TEXT_LENGTH = 300;
/** getRangeBounds 对 all 返回 Infinity；SQL 绑定安全整数上界即可等价。 */
const MAX_TIMESTAMP_MS = Number.MAX_SAFE_INTEGER;

interface SummaryRow {
  requests: number;
  credits: number;
  has_credit: number;
  unbilled_credits: number;
  tokens: number;
  has_token_usage: number;
  cost_usd: number;
  has_cost: number;
  unpriced_requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cacheable_input_tokens: number;
  successful: number;
  speed_output_tokens: number;
  speed_duration_ms: number;
  speed_samples: number;
  cache_creation_tokens: number;
  input_cost_usd: number;
  output_cost_usd: number;
  cache_read_cost_usd: number;
  cache_creation_cost_usd: number;
}

interface TrendRow {
  bucket: string;
  tokens: number;
  requests: number;
  credits: number;
  cost_usd: number;
  unbilled_credits: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cacheable_input_tokens: number;
  speed_output_tokens: number;
  speed_duration_ms: number;
}

export interface RecordRow {
  id: number;
  record_id: string;
  request_id: string;
  session_id: string;
  harness: HarnessId;
  project: string;
  model: string;
  provider: string;
  timestamp_ms: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  cache_creation_1h_tokens: number;
  total_tokens: number;
  input_token_semantics: "fresh" | "total";
  has_token_usage: number;
  credits: number;
  has_credit: number;
  reported_credits: number | null;
  billable: number | null;
  context_usage_ratio: number | null;
  estimated_duration_ms: number | null;
  first_token_ms: number | null;
  pricing_model: string | null;
  input_cost_usd: number | null;
  output_cost_usd: number | null;
  cache_read_cost_usd: number | null;
  cache_creation_cost_usd: number | null;
  total_cost_usd: number | null;
  /** v7 记录级溯源列；不暴露到 UsageRecord（GET /api/usage 字段不变）。 */
  source_file: string | null;
  status: "success" | "error";
}

/** 供分页、详情与 readNormalizedRecords 共用的行映射；可选字段保持 undefined 语义。 */
export function mapRecordRow(row: RecordRow, includeCost = false): UsageRecord {
  return {
    id: row.record_id,
    requestId: row.request_id,
    sessionId: row.session_id,
    harness: row.harness,
    project: row.project,
    model: row.model,
    provider: row.provider,
    timestamp: row.timestamp_ms,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cacheReadTokens: row.cache_read_tokens,
    cacheCreationTokens: row.cache_creation_tokens,
    ...(row.cache_creation_1h_tokens === 0
      ? {}
      : { cacheCreation1hTokens: row.cache_creation_1h_tokens }),
    totalTokens: row.total_tokens,
    inputTokenSemantics: row.input_token_semantics,
    hasTokenUsage: row.has_token_usage === 1,
    credits: row.credits,
    hasCredit: row.has_credit === 1,
    ...(row.reported_credits === null ? {} : { reportedCredits: row.reported_credits }),
    ...(row.billable === null ? {} : { billable: row.billable === 1 }),
    ...(row.context_usage_ratio === null
      ? {}
      : { contextUsageRatio: row.context_usage_ratio }),
    ...(row.estimated_duration_ms === null
      ? {}
      : { estimatedDurationMs: row.estimated_duration_ms }),
    ...(row.first_token_ms === null ? {} : { firstTokenMs: row.first_token_ms }),
    ...(includeCost && row.pricing_model !== null ? { pricingModel: row.pricing_model } : {}),
    ...(includeCost && row.input_cost_usd !== null ? { inputCostUsd: row.input_cost_usd } : {}),
    ...(includeCost && row.output_cost_usd !== null ? { outputCostUsd: row.output_cost_usd } : {}),
    ...(includeCost && row.cache_read_cost_usd !== null ? { cacheReadCostUsd: row.cache_read_cost_usd } : {}),
    ...(includeCost && row.cache_creation_cost_usd !== null ? { cacheCreationCostUsd: row.cache_creation_cost_usd } : {}),
    ...(includeCost && row.total_cost_usd !== null ? { totalCostUsd: row.total_cost_usd } : {}),
    ...(includeCost && row.total_cost_usd !== null ? { hasCost: true } : {}),
    status: row.status,
  };
}

/**
 * 与 matchesBilling 相同的 SQL 口径：没有计费标记（NULL）的记录按计费处理。
 */
function billingCondition(billing: BillingFilter): string {
  if (billing === "billable") return "(billable IS NULL OR billable = 1)";
  if (billing === "unbilled") return "(billable = 0)";
  return "1 = 1";
}

interface FilterSql {
  where: string;
  params: Array<string | number>;
}

/** 与 filterUsageRecords 相同筛选条件的 SQL 形态；调用方决定是否省略部分维度。 */
function filterSql(filters: UsageQueryFilters, now: Date, options: {
  skipRange?: boolean;
  skipBilling?: boolean;
  skipHarness?: boolean;
  skipFacet?: Array<"project" | "provider" | "model">;
} = {}): FilterSql {
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (!options.skipRange) {
    const { start, end } = resolveRangeBounds(filters, now);
    conditions.push("timestamp_ms >= ?", "timestamp_ms <= ?");
    params.push(start, Math.min(end, MAX_TIMESTAMP_MS));
  }
  if (filters.harness !== "all" && !options.skipHarness) {
    conditions.push("harness = ?");
    params.push(filters.harness);
  }
  const skip = new Set(options.skipFacet ?? []);
  if (filters.project !== "all" && !skip.has("project")) {
    conditions.push("project = ?");
    params.push(filters.project);
  }
  if (filters.provider !== "all" && !skip.has("provider")) {
    conditions.push("provider = ?");
    params.push(filters.provider);
  }
  if (filters.model !== "all" && !skip.has("model")) {
    conditions.push("model = ?");
    params.push(filters.model);
  }
  if (!options.skipBilling) conditions.push(billingCondition(filters.billing));
  return { where: conditions.length > 0 ? conditions.join(" AND ") : "1 = 1", params };
}

// 与 summarizeRecords 逐字段等价的聚合表达式；credits 合计不含 hasCredit 门槛
// （口径与 JS 一致：不计费记录 credits 恒为 0），creditsByHarness 另按来源分组。
const SUMMARY_SQL = `
  COUNT(*) AS requests,
  COALESCE(SUM(credits), 0) AS credits,
  COALESCE(MAX(has_credit), 0) AS has_credit,
  COALESCE(SUM(CASE WHEN billable = 0 THEN COALESCE(reported_credits, 0) ELSE 0 END), 0) AS unbilled_credits,
  COALESCE(SUM(total_tokens), 0) AS tokens,
  COALESCE(MAX(has_token_usage), 0) AS has_token_usage,
  COALESCE(SUM(total_cost_usd), 0) AS cost_usd,
  COALESCE(MAX(CASE WHEN total_cost_usd IS NULL THEN 0 ELSE 1 END), 0) AS has_cost,
  COALESCE(SUM(CASE WHEN has_token_usage = 1 AND total_cost_usd IS NULL THEN 1 ELSE 0 END), 0) AS unpriced_requests,
  COALESCE(SUM(input_tokens), 0) AS input_tokens,
  COALESCE(SUM(output_tokens), 0) AS output_tokens,
  COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
  COALESCE(SUM(CASE WHEN input_token_semantics = 'total'
    THEN input_tokens ELSE input_tokens + cache_read_tokens + cache_creation_tokens END), 0) AS cacheable_input_tokens,
  COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS successful,
  COALESCE(SUM(CASE WHEN estimated_duration_ms IS NOT NULL
    AND estimated_duration_ms >= ${SPEED_ESTIMATE_MIN_DURATION_MS}
    AND output_tokens >= ${SPEED_ESTIMATE_MIN_OUTPUT_TOKENS}
    THEN output_tokens ELSE 0 END), 0) AS speed_output_tokens,
  COALESCE(SUM(CASE WHEN estimated_duration_ms IS NOT NULL
    AND estimated_duration_ms >= ${SPEED_ESTIMATE_MIN_DURATION_MS}
    AND output_tokens >= ${SPEED_ESTIMATE_MIN_OUTPUT_TOKENS}
    THEN estimated_duration_ms ELSE 0 END), 0) AS speed_duration_ms,
  COALESCE(SUM(CASE WHEN estimated_duration_ms IS NOT NULL
    AND estimated_duration_ms >= ${SPEED_ESTIMATE_MIN_DURATION_MS}
    AND output_tokens >= ${SPEED_ESTIMATE_MIN_OUTPUT_TOKENS}
    THEN 1 ELSE 0 END), 0) AS speed_samples,
  COALESCE(SUM(cache_creation_tokens), 0) AS cache_creation_tokens,
  COALESCE(SUM(input_cost_usd), 0) AS input_cost_usd,
  COALESCE(SUM(output_cost_usd), 0) AS output_cost_usd,
  COALESCE(SUM(cache_read_cost_usd), 0) AS cache_read_cost_usd,
  COALESCE(SUM(cache_creation_cost_usd), 0) AS cache_creation_cost_usd
`;

const EMPTY_SUMMARY = summarizeRecords([]);

const GROUP_DIMENSIONS: Record<GroupDimension, string> = {
  harness: "harness",
  provider: "provider",
  model: "model",
  project: "project",
};

const GROUP_DIMENSION_KEYS = Object.keys(GROUP_DIMENSIONS) as GroupDimension[];

interface FirstTokenBuckets {
  precise: number[];
  estimated: number[];
}

function emptyFirstTokenBuckets(): FirstTokenBuckets {
  return { precise: [], estimated: [] };
}

function pushFirstToken(
  bucket: FirstTokenBuckets,
  harness: HarnessId,
  value: number,
): void {
  (PRECISE_FIRST_TOKEN_HARNESSES.has(harness) ? bucket.precise : bucket.estimated).push(
    value,
  );
}

function statsOf(bucket: FirstTokenBuckets): FirstTokenStats {
  return {
    firstTokenMedianMs: medianOfSorted(bucket.precise),
    estFirstTokenMedianMs: medianOfSorted(bucket.estimated),
    firstTokenP90Ms: percentileOfSorted(bucket.precise, 0.9),
    estFirstTokenP90Ms: percentileOfSorted(bucket.estimated, 0.9),
    firstTokenSamples: bucket.precise.length,
    estFirstTokenSamples: bucket.estimated.length,
  };
}

const EMPTY_FIRST_TOKEN: FirstTokenStats = statsOf(emptyFirstTokenBuckets());

interface FirstTokenScan {
  overall: FirstTokenStats;
  byDimension: Record<GroupDimension, Map<string, FirstTokenStats>>;
  byBucket: Map<string, FirstTokenStats>;
}

/**
 * 单趟扫描首 token 双口径统计（P50 / P90 / 样本数）：一次 SQL 按 first_token_ms
 * 升序取出，同时写入 overall、harness/provider/model/project 四个维度桶与趋势
 * 时间桶。SQL 已排序，所有桶天然升序，直接用 medianOfSorted / percentileOfSorted
 * 计算，避免多次全表查询与排序。
 */
function queryAllFirstTokenStats(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
  bucketFormat: string,
): FirstTokenScan {
  const rows = db
    .prepare(
      `SELECT harness, provider, model, project, first_token_ms,
              strftime('${bucketFormat}', timestamp_ms / 1000, 'unixepoch', 'localtime') AS trend_bucket
       FROM usage_records
       WHERE ${where} AND first_token_ms IS NOT NULL AND status = 'success'
       ORDER BY first_token_ms`,
    )
    .all(...params) as unknown as Array<{
    harness: HarnessId;
    provider: string;
    model: string;
    project: string;
    first_token_ms: number;
    trend_bucket: string;
  }>;

  const overall = emptyFirstTokenBuckets();
  const dimensionBuckets = {
    harness: new Map<string, FirstTokenBuckets>(),
    provider: new Map<string, FirstTokenBuckets>(),
    model: new Map<string, FirstTokenBuckets>(),
    project: new Map<string, FirstTokenBuckets>(),
  } satisfies Record<GroupDimension, Map<string, FirstTokenBuckets>>;
  const trendBuckets = new Map<string, FirstTokenBuckets>();

  for (const row of rows) {
    pushFirstToken(overall, row.harness, row.first_token_ms);
    let trendBucket = trendBuckets.get(row.trend_bucket);
    if (trendBucket === undefined) {
      trendBucket = emptyFirstTokenBuckets();
      trendBuckets.set(row.trend_bucket, trendBucket);
    }
    pushFirstToken(trendBucket, row.harness, row.first_token_ms);
    for (const dimension of GROUP_DIMENSION_KEYS) {
      const key = row[GROUP_DIMENSIONS[dimension] as "harness" | "provider" | "model" | "project"];
      let bucket = dimensionBuckets[dimension].get(key);
      if (bucket === undefined) {
        bucket = emptyFirstTokenBuckets();
        dimensionBuckets[dimension].set(key, bucket);
      }
      pushFirstToken(bucket, row.harness, row.first_token_ms);
    }
  }

  const convert = (source: Map<string, FirstTokenBuckets>) =>
    new Map(Array.from(source, ([key, bucket]) => [key, statsOf(bucket)]));
  return {
    overall: statsOf(overall),
    byDimension: {
      harness: convert(dimensionBuckets.harness),
      provider: convert(dimensionBuckets.provider),
      model: convert(dimensionBuckets.model),
      project: convert(dimensionBuckets.project),
    },
    byBucket: convert(trendBuckets),
  };
}

/** 单桶首 token 统计（todaySummary 无法复用主 summary 时使用）。 */
function querySingleFirstTokenStats(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
): FirstTokenStats {
  const rows = db
    .prepare(
      `SELECT harness, first_token_ms
       FROM usage_records
       WHERE ${where} AND first_token_ms IS NOT NULL AND status = 'success'
       ORDER BY first_token_ms`,
    )
    .all(...params) as unknown as Array<{ harness: HarnessId; first_token_ms: number }>;
  const buckets = emptyFirstTokenBuckets();
  for (const row of rows) pushFirstToken(buckets, row.harness, row.first_token_ms);
  return statsOf(buckets);
}

function summaryFromRow(
  row: SummaryRow,
  creditsByHarness: UsageSummary["creditsByHarness"],
  firstToken: FirstTokenStats = EMPTY_FIRST_TOKEN,
): UsageSummary {
  return {
    requests: row.requests,
    credits: row.credits,
    hasCredit: row.has_credit === 1 || creditsByHarness.length > 0,
    creditsByHarness,
    mixedCreditUnits: creditsByHarness.length > 1,
    unbilledCredits: row.unbilled_credits,
    tokens: row.tokens,
    hasTokens: row.has_token_usage === 1,
    costUsd: row.cost_usd,
    hasCost: row.has_cost === 1,
    unpricedRequests: row.unpriced_requests,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cacheReadTokens: row.cache_read_tokens,
    cacheableInputTokens: row.cacheable_input_tokens,
    cacheRate: row.cacheable_input_tokens > 0 ? row.cache_read_tokens / row.cacheable_input_tokens : 0,
    successRate: row.requests > 0 ? row.successful / row.requests : 0,
    speedOutputTokens: row.speed_output_tokens,
    speedDurationMs: row.speed_duration_ms,
    speedSamples: row.speed_samples,
    firstTokenMedianMs: firstToken.firstTokenMedianMs,
    estFirstTokenMedianMs: firstToken.estFirstTokenMedianMs,
    firstTokenP90Ms: firstToken.firstTokenP90Ms,
    estFirstTokenP90Ms: firstToken.estFirstTokenP90Ms,
    firstTokenSamples: firstToken.firstTokenSamples,
    estFirstTokenSamples: firstToken.estFirstTokenSamples,
    cacheCreationTokens: row.cache_creation_tokens,
    inputCostUsd: row.input_cost_usd,
    outputCostUsd: row.output_cost_usd,
    cacheReadCostUsd: row.cache_read_cost_usd,
    cacheCreationCostUsd: row.cache_creation_cost_usd,
  };
}

function creditsByHarnessFromRows(
  creditRows: Array<{ harness: HarnessId; credits: number }>,
): UsageSummary["creditsByHarness"] {
  const creditTotals = new Map(creditRows.map((creditRow) => [creditRow.harness, creditRow.credits]));
  return HARNESS_OPTIONS.flatMap((option) => {
    const credits = creditTotals.get(option.id);
    return credits === undefined ? [] : [{ harness: option.id, label: option.label, credits }];
  });
}

const CREDITED_CREDITS_SQL =
  "COALESCE(SUM(CASE WHEN has_credit = 1 THEN credits ELSE 0 END), 0) AS credited_credits";

interface HarnessAggregateRow extends SummaryRow {
  group_key: HarnessId;
  credited_credits: number;
  last_used: number;
}

interface DimensionAggregateRow extends SummaryRow {
  group_key: string;
  harness: HarnessId;
  credited_credits: number;
  last_used: number;
}

function emptySummaryRow(): SummaryRow {
  return {
    requests: 0,
    credits: 0,
    has_credit: 0,
    unbilled_credits: 0,
    tokens: 0,
    has_token_usage: 0,
    cost_usd: 0,
    has_cost: 0,
    unpriced_requests: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cacheable_input_tokens: 0,
    successful: 0,
    speed_output_tokens: 0,
    speed_duration_ms: 0,
    speed_samples: 0,
    cache_creation_tokens: 0,
    input_cost_usd: 0,
    output_cost_usd: 0,
    cache_read_cost_usd: 0,
    cache_creation_cost_usd: 0,
  };
}

function addSummaryRow(target: SummaryRow, row: SummaryRow): void {
  target.requests += row.requests;
  target.credits += row.credits;
  target.has_credit = Math.max(target.has_credit, row.has_credit);
  target.unbilled_credits += row.unbilled_credits;
  target.tokens += row.tokens;
  target.has_token_usage = Math.max(target.has_token_usage, row.has_token_usage);
  target.cost_usd += row.cost_usd;
  target.has_cost = Math.max(target.has_cost, row.has_cost);
  target.unpriced_requests += row.unpriced_requests;
  target.input_tokens += row.input_tokens;
  target.output_tokens += row.output_tokens;
  target.cache_read_tokens += row.cache_read_tokens;
  target.cacheable_input_tokens += row.cacheable_input_tokens;
  target.successful += row.successful;
  target.speed_output_tokens += row.speed_output_tokens;
  target.speed_duration_ms += row.speed_duration_ms;
  target.speed_samples += row.speed_samples;
  target.cache_creation_tokens += row.cache_creation_tokens;
  target.input_cost_usd += row.input_cost_usd;
  target.output_cost_usd += row.output_cost_usd;
  target.cache_read_cost_usd += row.cache_read_cost_usd;
  target.cache_creation_cost_usd += row.cache_creation_cost_usd;
}

function queryHarnessAggregates(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
): HarnessAggregateRow[] {
  return db
    .prepare(
      `SELECT harness AS group_key, ${SUMMARY_SQL}, ${CREDITED_CREDITS_SQL},
              MAX(timestamp_ms) AS last_used
       FROM usage_records WHERE ${where} GROUP BY harness`,
    )
    .all(...params) as unknown as HarnessAggregateRow[];
}

function queryDimensionAggregates(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
  column: string,
): DimensionAggregateRow[] {
  return db
    .prepare(
      `SELECT ${column} AS group_key, harness, ${SUMMARY_SQL}, ${CREDITED_CREDITS_SQL},
              MAX(timestamp_ms) AS last_used
       FROM usage_records WHERE ${where} GROUP BY ${column}, harness`,
    )
    .all(...params) as unknown as DimensionAggregateRow[];
}

/** 由 ≤13 条 harness 聚合行内存 rollup 出整体 summary（替代一条全表 SQL）。 */
function summaryFromHarnessRows(
  rows: HarnessAggregateRow[],
  firstToken: FirstTokenStats,
): UsageSummary {
  const totals = emptySummaryRow();
  const creditTotals = new Map<HarnessId, number>();
  for (const row of rows) {
    addSummaryRow(totals, row);
    if (row.has_credit === 1) creditTotals.set(row.group_key, row.credited_credits);
  }
  return summaryFromRow(
    totals,
    creditsByHarnessFromRows(
      Array.from(creditTotals, ([harness, credits]) => ({ harness, credits })),
    ),
    firstToken,
  );
}

function querySummarySingle(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
): UsageSummary {
  return summaryFromHarnessRows(
    queryHarnessAggregates(db, where, params),
    querySingleFirstTokenStats(db, where, params),
  );
}

/** provider/model/project 维度：SQL 已按 (group_key, harness) 分组，内存合并。 */
function mergeDimensionRows(
  rows: DimensionAggregateRow[],
  firstTokenByKey: Map<string, FirstTokenStats>,
): GroupStat[] {
  const merged = new Map<
    string,
    { totals: SummaryRow; creditTotals: Map<HarnessId, number>; lastUsed: number }
  >();
  for (const row of rows) {
    let group = merged.get(row.group_key);
    if (group === undefined) {
      group = { totals: emptySummaryRow(), creditTotals: new Map(), lastUsed: 0 };
      merged.set(row.group_key, group);
    }
    addSummaryRow(group.totals, row);
    group.lastUsed = Math.max(group.lastUsed, row.last_used);
    if (row.has_credit === 1) group.creditTotals.set(row.harness, row.credited_credits);
  }
  return Array.from(merged, ([key, group]) => ({
    key,
    ...summaryFromRow(
      group.totals,
      creditsByHarnessFromRows(
        Array.from(group.creditTotals, ([harness, credits]) => ({ harness, credits })),
      ),
      firstTokenByKey.get(key) ?? EMPTY_FIRST_TOKEN,
    ),
    lastUsed: group.lastUsed,
  })).sort((a, b) => b.requests - a.requests || b.tokens - a.tokens);
}

/** 4 条 GROUP BY 查询产出全部维度分组与整体 summary（harness 行内存 rollup）。 */
function queryGroupsAndSummary(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
  firstToken: FirstTokenScan,
): { groups: UsageView["groups"]; summary: UsageSummary } {
  const harnessRows = queryHarnessAggregates(db, where, params);
  const harness: GroupStat[] = harnessRows
    .map((row) => ({
      key: row.group_key,
      ...summaryFromRow(
        row,
        row.has_credit === 1
          ? creditsByHarnessFromRows([
              { harness: row.group_key, credits: row.credited_credits },
            ])
          : [],
        firstToken.byDimension.harness.get(row.group_key) ?? EMPTY_FIRST_TOKEN,
      ),
      lastUsed: row.last_used,
    }))
    .sort((a, b) => b.requests - a.requests || b.tokens - a.tokens);
  return {
    groups: {
      harness,
      provider: mergeDimensionRows(
        queryDimensionAggregates(db, where, params, "provider"),
        firstToken.byDimension.provider,
      ),
      model: mergeDimensionRows(
        queryDimensionAggregates(db, where, params, "model"),
        firstToken.byDimension.model,
      ),
      project: mergeDimensionRows(
        queryDimensionAggregates(db, where, params, "project"),
        firstToken.byDimension.project,
      ),
    },
    summary: summaryFromHarnessRows(harnessRows, firstToken.overall),
  };
}

/** 与 buildTrend 相同的空桶 + 本地时区分桶；聚合值来自 SQL GROUP BY。 */
function trendBucketFormat(granularity: TrendGranularity): string {
  return granularity === "minute" ? "%Y-%m-%d %H:%M" : granularity === "hour" ? "%Y-%m-%d %H" : "%Y-%m-%d";
}

function queryTrend(
  db: DatabaseSync,
  filters: UsageQueryFilters,
  now: Date,
  granularity: TrendGranularity,
  firstTokenByBucket: Map<string, FirstTokenStats>,
): TrendPoint[] {
  const bucketFormat = trendBucketFormat(granularity);
  const { where, params } = filterSql(filters, now);
  const rows = db
    .prepare(
      `SELECT strftime('${bucketFormat}', timestamp_ms / 1000, 'unixepoch', 'localtime') AS bucket,
        COALESCE(SUM(total_tokens), 0) AS tokens,
        COUNT(*) AS requests,
        COALESCE(SUM(credits), 0) AS credits,
        COALESCE(SUM(total_cost_usd), 0) AS cost_usd,
        COALESCE(SUM(CASE WHEN billable = 0 THEN COALESCE(reported_credits, 0) ELSE 0 END), 0) AS unbilled_credits,
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
        COALESCE(SUM(CASE WHEN input_token_semantics = 'total'
          THEN input_tokens ELSE input_tokens + cache_read_tokens + cache_creation_tokens END), 0) AS cacheable_input_tokens,
        COALESCE(SUM(CASE WHEN estimated_duration_ms IS NOT NULL
          AND estimated_duration_ms >= ${SPEED_ESTIMATE_MIN_DURATION_MS}
          AND output_tokens >= ${SPEED_ESTIMATE_MIN_OUTPUT_TOKENS}
          THEN output_tokens ELSE 0 END), 0) AS speed_output_tokens,
        COALESCE(SUM(CASE WHEN estimated_duration_ms IS NOT NULL
          AND estimated_duration_ms >= ${SPEED_ESTIMATE_MIN_DURATION_MS}
          AND output_tokens >= ${SPEED_ESTIMATE_MIN_OUTPUT_TOKENS}
          THEN estimated_duration_ms ELSE 0 END), 0) AS speed_duration_ms
      FROM usage_records WHERE ${where}
      GROUP BY bucket`,
    )
    .all(...params) as unknown as TrendRow[];
  const points = createTrendPoints(filters.range, now, rows.map((row) => row.bucket), {
    start: filters.start,
    end: filters.end,
  }, granularity);
  for (const row of rows) {
    const point = points.get(row.bucket);
    if (!point) continue;
    point.tokens += row.tokens;
    point.requests += row.requests;
    point.credits += row.credits;
    point.cost += row.cost_usd;
    point.unbilledCredits += row.unbilled_credits;
    point.inputTokens += row.input_tokens;
    point.outputTokens = (point.outputTokens ?? 0) + row.output_tokens;
    point.cacheReadTokens += row.cache_read_tokens;
    point.cacheableInputTokens += row.cacheable_input_tokens;
    point.speedOutputTokens += row.speed_output_tokens;
    point.speedDurationMs += row.speed_duration_ms;
  }
  return Array.from(points.values()).map((point) => ({
    ...point,
    firstTokenMedianMs: firstTokenByBucket.get(point.key)?.firstTokenMedianMs ?? null,
    estFirstTokenMedianMs: firstTokenByBucket.get(point.key)?.estFirstTokenMedianMs ?? null,
    cacheRate:
      point.cacheableInputTokens > 0
        ? point.cacheReadTokens / point.cacheableInputTokens
        : 0,
  }));
}

interface BreakdownSqlRow {
  harness: HarnessId;
  provider: string;
  model: string;
  requests: number;
  tokens: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cost_usd: number;
  has_cost: number;
}

function queryBreakdown(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
): BreakdownRow[] {
  const rows = db
    .prepare(
      `SELECT harness, provider, model,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS tokens,
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
        COALESCE(SUM(total_cost_usd), 0) AS cost_usd,
        COALESCE(MAX(CASE WHEN total_cost_usd IS NULL THEN 0 ELSE 1 END), 0) AS has_cost
       FROM usage_records WHERE ${where}
       GROUP BY harness, provider, model`,
    )
    .all(...params) as unknown as BreakdownSqlRow[];
  return rows
    .map((row) => ({
      harness: row.harness,
      provider: row.provider,
      model: row.model,
      requests: row.requests,
      tokens: row.tokens,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cacheReadTokens: row.cache_read_tokens,
      costUsd: row.cost_usd,
      hasCost: row.has_cost === 1,
    }))
    .sort(compareBreakdownRows);
}

function facetValues(
  db: DatabaseSync,
  column: "harness" | "project" | "provider" | "model",
  where: string,
  params: Array<string | number>,
  selected: string,
): Array<{ value: string; count: number }> {
  const items = (
    db
      .prepare(
        `SELECT ${column} AS value, COUNT(*) AS count FROM usage_records
         WHERE ${where} GROUP BY ${column} ORDER BY count DESC, value ASC`,
      )
      .all(...params) as unknown as Array<{ value: string; count: number }>
  ).map((row) => ({ value: row.value, count: row.count }));
  const allValues = db
    .prepare(`SELECT DISTINCT ${column} AS value FROM usage_records`)
    .all() as unknown as Array<{ value: string }>;
  for (const { value } of allValues) {
    if (!items.some((item) => item.value === value)) items.push({ value, count: 0 });
  }
  if (selected !== "all" && !items.some((item) => item.value === selected)) {
    items.push({ value: selected, count: 0 });
  }
  return items.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, "zh-CN"));
}

/** 动态 facet 按其他所有全局条件计数，仅排除正在选择的维度。 */
export function queryFacets(
  db: DatabaseSync,
  filters: UsageQueryFilters,
  now = new Date(),
): UsageFacets {
  const harnessSql = filterSql(filters, now, { skipHarness: true });
  const projectSql = filterSql(filters, now, { skipFacet: ["project"] });
  const providerSql = filterSql(filters, now, { skipFacet: ["provider"] });
  const modelSql = filterSql(filters, now, { skipFacet: ["model"] });
  return {
    harnesses: facetValues(db, "harness", harnessSql.where, harnessSql.params, filters.harness),
    projects: facetValues(db, "project", projectSql.where, projectSql.params, filters.project),
    providers: facetValues(db, "provider", providerSql.where, providerSql.params, filters.provider),
    models: facetValues(db, "model", modelSql.where, modelSql.params, filters.model),
  };
}

export interface UsageViewContext {
  status: UsageSyncStatus;
  sources: UsageSource[];
  /** 可选：由 UsageStore 提供按 revision 失效的 facets 内存缓存。 */
  resolveFacets?: (filters: UsageQueryFilters) => UsageFacets;
}

/** 服务端聚合视图；status/sources 由调用方在只读事务内提供。 */
export function buildUsageView(
  db: DatabaseSync,
  filters: UsageQueryFilters,
  now: Date,
  context: UsageViewContext,
): UsageView {
  const { status, sources } = context;
  const scannedFiles = sources.reduce((sum, source) => sum + source.scannedFiles, 0);
  const skippedFiles = sources.reduce((sum, source) => sum + source.skippedFiles, 0);
  if (!status.hasSnapshot) {
    return {
      revision: status.revision,
      snapshotAvailable: false,
      syncedAt: status.syncedAt ?? 0,
      sync: status,
      sources,
      scannedFiles,
      skippedFiles,
      summary: EMPTY_SUMMARY,
      todaySummary: EMPTY_SUMMARY,
      trend: [],
      groups: { harness: [], provider: [], model: [], project: [] },
      facets: { harnesses: [], projects: [], providers: [], models: [] },
      filteredCount: 0,
      breakdown: [],
    };
  }

  const { where, params } = filterSql(filters, now);
  const granularity = getTrendGranularity(filters.range, filters.start, filters.end);
  const bucketFormat = trendBucketFormat(granularity);
  // 单趟首字扫描同时产出 overall、四维分组与趋势桶统计；4 条 GROUP BY 产出 groups 与 summary。
  const firstToken = queryAllFirstTokenStats(db, where, params, bucketFormat);
  const { groups, summary } = queryGroupsAndSummary(db, where, params, firstToken);
  // 侧栏今日消耗只按 Harness 过滤（range=today），与改造前前端口径一致。
  const todayFilters: UsageQueryFilters = { ...filters, range: "today" };
  const todaySql = filterSql(todayFilters, now, {
    skipBilling: true,
    skipFacet: ["project", "provider", "model"],
  });
  // range=today 且无额外 facet/billing 筛选时，todaySql 与主 where 完全一致，
  // 直接复用 summary（0 条 SQL）。
  const reuseToday =
    filters.range === "today" &&
    filters.project === "all" &&
    filters.provider === "all" &&
    filters.model === "all" &&
    filters.billing === "all";
  return {
    revision: status.revision,
    snapshotAvailable: true,
    syncedAt: status.syncedAt ?? 0,
    sync: status,
    sources,
    scannedFiles,
    skippedFiles,
    summary,
    todaySummary: reuseToday ? summary : querySummarySingle(db, todaySql.where, todaySql.params),
    trend: queryTrend(db, filters, now, granularity, firstToken.byBucket),
    groups,
    facets: context.resolveFacets
      ? context.resolveFacets(filters)
      : queryFacets(db, filters),
    filteredCount: summary.requests,
    breakdown: queryBreakdown(db, where, params),
  };
}

/** 按指定刻度（缺省按跨度自动）构建性能趋势数据；与 buildUsageView 的自动口径互不影响。 */
export function buildTrendSeries(
  db: DatabaseSync,
  filters: UsageQueryFilters,
  now: Date,
  granularityOverride?: TrendGranularity,
): TrendPoint[] {
  const granularity = getTrendGranularity(
    filters.range,
    filters.start,
    filters.end,
    granularityOverride,
  );
  const { where, params } = filterSql(filters, now);
  const firstToken = queryAllFirstTokenStats(db, where, params, trendBucketFormat(granularity));
  return queryTrend(db, filters, now, granularity, firstToken.byBucket);
}

/** 日×模型透视的最大天数；超出时保留最近日期（单日行不切断）。约一年窗口。 */
export const STATS_DAILY_MODEL_MAX_DAYS = 370;

const LOCAL_DAY_BUCKET = "strftime('%Y-%m-%d', timestamp_ms / 1000, 'unixepoch', 'localtime')";

interface BucketRollupItem {
  key: string;
  totals: SummaryRow;
  creditTotals: Map<HarnessId, number>;
}

function bucketStatOf(item: BucketRollupItem): UsageBucketStat {
  const creditsByHarness = creditsByHarnessFromRows(
    Array.from(item.creditTotals, ([harness, credits]) => ({ harness, credits })),
  );
  const row = item.totals;
  return {
    key: item.key,
    requests: row.requests,
    credits: row.credits,
    hasCredit: row.has_credit === 1 || creditsByHarness.length > 0,
    creditsByHarness,
    mixedCreditUnits: creditsByHarness.length > 1,
    unbilledCredits: row.unbilled_credits,
    tokens: row.tokens,
    hasTokens: row.has_token_usage === 1,
    costUsd: row.cost_usd,
    hasCost: row.has_cost === 1,
    unpricedRequests: row.unpriced_requests,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cacheReadTokens: row.cache_read_tokens,
    cacheableInputTokens: row.cacheable_input_tokens,
    cacheRate:
      row.cacheable_input_tokens > 0
        ? row.cache_read_tokens / row.cacheable_input_tokens
        : 0,
    successRate: row.requests > 0 ? row.successful / row.requests : 0,
  };
}

/**
 * 日桶单趟聚合：1 条 GROUP BY day, harness 同时得到 daily 与月度 rollup 所需的
 * 原始字段（含 successful 与 credited_credits），替代原来 daily/monthly 各 2 条。
 */
function queryDailyRollups(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
): BucketRollupItem[] {
  const rows = db
    .prepare(
      `SELECT ${LOCAL_DAY_BUCKET} AS bucket, harness, ${SUMMARY_SQL}, ${CREDITED_CREDITS_SQL}
       FROM usage_records WHERE ${where} GROUP BY bucket, harness ORDER BY bucket DESC`,
    )
    .all(...params) as unknown as Array<
    SummaryRow & { bucket: string; harness: HarnessId; credited_credits: number }
  >;
  const byKey = new Map<string, BucketRollupItem>();
  for (const row of rows) {
    let item = byKey.get(row.bucket);
    if (item === undefined) {
      item = { key: row.bucket, totals: emptySummaryRow(), creditTotals: new Map() };
      byKey.set(row.bucket, item);
    }
    addSummaryRow(item.totals, row);
    if (row.has_credit === 1) item.creditTotals.set(row.harness, row.credited_credits);
  }
  return Array.from(byKey.values()).sort((a, b) =>
    a.key < b.key ? 1 : a.key > b.key ? -1 : 0,
  );
}

/** 月度由日桶内存 rollup（跨日累加 successful 等整数，避免平均成功率误差）。 */
function monthlyRollups(daily: BucketRollupItem[]): BucketRollupItem[] {
  const byMonth = new Map<string, BucketRollupItem>();
  for (const item of daily) {
    const month = item.key.slice(0, 7);
    let target = byMonth.get(month);
    if (target === undefined) {
      target = { key: month, totals: emptySummaryRow(), creditTotals: new Map() };
      byMonth.set(month, target);
    }
    addSummaryRow(target.totals, item.totals);
    for (const [harness, credits] of item.creditTotals) {
      target.creditTotals.set(harness, (target.creditTotals.get(harness) ?? 0) + credits);
    }
  }
  return Array.from(byMonth.values()).sort((a, b) =>
    a.key < b.key ? 1 : a.key > b.key ? -1 : 0,
  );
}

interface ModelBucketRow {
  bucket: string;
  model: string;
  provider: string;
  requests: number;
  tokens: number;
  has_token_usage: number;
  cost_usd: number;
  has_cost: number;
  unpriced_requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  credits: number;
  has_credit: number;
}

/** 周期×模型共用的聚合列；bucketExpr 决定粒度（日/月）。 */
function queryModelBuckets(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
  bucketExpr: string,
  extraWhere = "",
  extraParams: Array<string | number> = [],
): ModelBucketRow[] {
  return db
    .prepare(
      `SELECT ${bucketExpr} AS bucket, model, MIN(provider) AS provider,
        COUNT(*) AS requests,
        COALESCE(SUM(total_tokens), 0) AS tokens,
        COALESCE(MAX(has_token_usage), 0) AS has_token_usage,
        COALESCE(SUM(total_cost_usd), 0) AS cost_usd,
        COALESCE(MAX(CASE WHEN total_cost_usd IS NULL THEN 0 ELSE 1 END), 0) AS has_cost,
        COALESCE(SUM(CASE WHEN has_token_usage = 1 AND total_cost_usd IS NULL THEN 1 ELSE 0 END), 0) AS unpriced_requests,
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
        COALESCE(SUM(credits), 0) AS credits,
        COALESCE(MAX(has_credit), 0) AS has_credit
      FROM usage_records WHERE ${where} ${extraWhere}
      GROUP BY bucket, model
      ORDER BY bucket DESC, tokens DESC`,
    )
    .all(...params, ...extraParams) as unknown as ModelBucketRow[];
}

function modelBucketStat(row: ModelBucketRow) {
  return {
    model: row.model,
    provider: row.provider,
    requests: row.requests,
    tokens: row.tokens,
    hasTokens: row.has_token_usage === 1,
    costUsd: row.cost_usd,
    hasCost: row.has_cost === 1,
    unpricedRequests: row.unpriced_requests,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cacheReadTokens: row.cache_read_tokens,
    credits: row.credits,
    hasCredit: row.has_credit === 1,
  };
}

/**
 * 日×模型聚合；天数超上限时用子查询取最近 N 天（模型列完整，不会出现单日被切断）。
 * provider 取该 日×模型 组内字典序最小值，仅作标识色用途。
 */
function queryDailyModels(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
  daily: UsageBucketStat[],
): { rows: UsageDayModelStat[]; truncated: boolean } {
  // daily 已按 YYYY-MM-DD DESC 排好：天数与截断点都无需额外 COUNT/子查询。
  if (daily.length === 0) return { rows: [], truncated: false };
  const truncated = daily.length > STATS_DAILY_MODEL_MAX_DAYS;
  const extraWhere = truncated ? `AND ${LOCAL_DAY_BUCKET} >= ?` : "";
  const extraParams = truncated ? [daily[STATS_DAILY_MODEL_MAX_DAYS - 1]!.key] : [];
  const rows = queryModelBuckets(
    db,
    where,
    params,
    LOCAL_DAY_BUCKET,
    extraWhere,
    extraParams,
  );
  return {
    rows: rows.map((row) => ({ day: row.bucket, ...modelBucketStat(row) })),
    truncated,
  };
}

const LOCAL_MONTH_BUCKET = "strftime('%Y-%m', timestamp_ms / 1000, 'unixepoch', 'localtime')";

/** 月×模型聚合；月份数有界（历史长度），不截断。 */
function queryMonthlyModels(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
): UsageMonthModelStat[] {
  return queryModelBuckets(db, where, params, LOCAL_MONTH_BUCKET).map((row) => ({
    month: row.bucket,
    ...modelBucketStat(row),
  }));
}

/** 未截断时由 dailyModels 内存 rollup 月度模型，省去一条月×模型全表扫描。 */
function rollupMonthlyModels(rows: UsageDayModelStat[]): UsageMonthModelStat[] {
  const byKey = new Map<string, UsageMonthModelStat>();
  for (const row of rows) {
    const month = row.day.slice(0, 7);
    const key = `${month}\u0000${row.model}`;
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, {
        month,
        model: row.model,
        provider: row.provider,
        requests: row.requests,
        tokens: row.tokens,
        hasTokens: row.hasTokens,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheReadTokens: row.cacheReadTokens,
        credits: row.credits,
        hasCredit: row.hasCredit,
        costUsd: row.costUsd,
        hasCost: row.hasCost,
        unpricedRequests: row.unpricedRequests,
      });
      continue;
    }
    // SQLite MIN(provider) 是二进制码位比较；JS 字符串 < 对 ASCII/UTF-8 等价。
    existing.provider = row.provider < existing.provider ? row.provider : existing.provider;
    existing.requests += row.requests;
    existing.tokens += row.tokens;
    existing.hasTokens = existing.hasTokens || row.hasTokens;
    existing.inputTokens += row.inputTokens;
    existing.outputTokens += row.outputTokens;
    existing.cacheReadTokens += row.cacheReadTokens;
    existing.credits += row.credits;
    existing.hasCredit = existing.hasCredit || row.hasCredit;
    existing.costUsd += row.costUsd;
    existing.hasCost = existing.hasCost || row.hasCost;
    existing.unpricedRequests += row.unpricedRequests;
  }
  return Array.from(byKey.values()).sort((a, b) =>
    a.month > b.month ? -1 : a.month < b.month ? 1 : b.tokens - a.tokens,
  );
}

/** 统计面板聚合视图；status 由调用方在只读事务内提供。 */
export function buildStatsView(
  db: DatabaseSync,
  filters: UsageQueryFilters,
  now: Date,
  status: UsageSyncStatus,
): UsageStatsView {
  if (!status.hasSnapshot) {
    return {
      revision: status.revision,
      snapshotAvailable: false,
      daily: [],
      monthly: [],
      dailyModels: [],
      dailyModelsTruncated: false,
      monthlyModels: [],
    };
  }
  const { where, params } = filterSql(filters, now);
  // daily 单趟 GROUP BY day, harness；monthly 与 monthlyModels 均由内存 rollup。
  const dailyRollups = queryDailyRollups(db, where, params);
  const daily = dailyRollups.map(bucketStatOf);
  const dailyModels = queryDailyModels(db, where, params, daily);
  return {
    revision: status.revision,
    snapshotAvailable: true,
    daily,
    monthly: monthlyRollups(dailyRollups).map(bucketStatOf),
    dailyModels: dailyModels.rows,
    dailyModelsTruncated: dailyModels.truncated,
    monthlyModels: dailyModels.truncated
      ? queryMonthlyModels(db, where, params)
      : rollupMonthlyModels(dailyModels.rows),
  };
}

function recordFilterSql(filters: UsageRecordFilters, now: Date): FilterSql {
  const query = filterSql(filters, now);
  if (filters.status) {
    query.where += " AND status = ?";
    query.params.push(filters.status);
  }
  if (filters.session) {
    // 精确匹配会话 ID；会话详情页的请求表靠它取数。
    query.where += " AND session_id = ?";
    query.params.push(filters.session);
  }
  if (filters.search) {
    // 按字面匹配，ID 或模型名里的 % 和 _ 也可直接检索。
    const fields = ["model", "project", "request_id", "session_id"];
    const matches = fields.map((field) => `instr(lower(${field}), lower(?)) > 0`);
    query.where += ` AND (${matches.join(" OR ")})`;
    query.params.push(...Array(fields.length).fill(filters.search));
  }
  return query;
}

const RECORD_SORT_EXPRESSIONS: Record<RecordSortKey, string> = {
  timestamp: "timestamp_ms",
  harness: "harness COLLATE NOCASE",
  project: "project COLLATE NOCASE",
  model: "model COLLATE NOCASE",
  inputTokens: "CASE WHEN has_token_usage = 1 THEN input_tokens END",
  outputTokens: "CASE WHEN has_token_usage = 1 THEN output_tokens END",
  cacheReadTokens: "CASE WHEN has_token_usage = 1 THEN cache_read_tokens END",
  totalTokens: "CASE WHEN has_token_usage = 1 THEN total_tokens END",
  costUsd: "total_cost_usd",
  speed: `CASE WHEN estimated_duration_ms >= ${SPEED_ESTIMATE_MIN_DURATION_MS}
    AND output_tokens >= ${SPEED_ESTIMATE_MIN_OUTPUT_TOKENS}
    THEN output_tokens * 1000.0 / estimated_duration_ms END`,
  firstToken: "first_token_ms",
  credits: "CASE WHEN has_credit = 1 THEN credits END",
  status: "CASE status WHEN 'success' THEN 0 ELSE 1 END",
};

function recordOrderBySql(sort: RecordSortKey, order: SortOrder): string {
  const expression = RECORD_SORT_EXPRESSIONS[sort];
  const direction = order === "asc" ? "ASC" : "DESC";
  if (sort === "timestamp") return `timestamp_ms ${direction}, id ASC`;
  return `CASE WHEN ${expression} IS NULL THEN 1 ELSE 0 END ASC,
    ${expression} ${direction}, timestamp_ms DESC, id ASC`;
}

/** 请求日志分页；所有排序在服务端作用于完整命中集，空值始终置后。 */
export function buildRecordsPage(
  db: DatabaseSync,
  filters: UsageRecordFilters,
  page: number,
  pageSize: number,
  now: Date,
  revision: number,
  sort: RecordSortKey = "timestamp",
  order: SortOrder = "desc",
): UsageRecordsPage {
  const { where, params } = recordFilterSql(filters, now);
  const total = (
    db
      .prepare(`SELECT COUNT(*) AS total FROM usage_records WHERE ${where}`)
      .get(...params) as unknown as { total: number }
  ).total;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(Math.max(0, page), pageCount - 1);
  const rows = db
    .prepare(
      `SELECT * FROM usage_records WHERE ${where}
       ORDER BY ${recordOrderBySql(sort, order)}
       LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, currentPage * pageSize) as unknown as RecordRow[];
  return {
    revision,
    total,
    page: currentPage,
    pageSize,
    records: rows.map((row) => mapRecordRow(row, true)),
  };
}

/** 单条详情按 (harness, record_id) 查询；不存在返回 null。 */
export function findUsageRecord(
  db: DatabaseSync,
  harness: HarnessId,
  recordId: string,
): UsageRecord | null {
  const row = db
    .prepare("SELECT * FROM usage_records WHERE harness = ? AND record_id = ?")
    .get(harness, recordId) as unknown as RecordRow | undefined;
  return row === undefined ? null : mapRecordRow(row, true);
}

/** CSV 导出用：同筛选的全部记录，排序与分页一致。 */
export function findAllUsageRecords(
  db: DatabaseSync,
  filters: UsageRecordFilters,
  now: Date,
  sort: RecordSortKey = "timestamp",
  order: SortOrder = "desc",
): UsageRecord[] {
  const { where, params } = recordFilterSql(filters, now);
  const rows = db
    .prepare(
      `SELECT * FROM usage_records WHERE ${where} ORDER BY ${recordOrderBySql(sort, order)}`,
    )
    .all(...params) as unknown as RecordRow[];
  return rows.map((row) => mapRecordRow(row, true));
}

export interface UsageQueryParams {
  filters: UsageRecordFilters;
  page: number;
  pageSize: number;
  sort: RecordSortKey;
  order: SortOrder;
}

export type ParseUsageQueryResult =
  | { ok: true; value: UsageQueryParams }
  | { ok: false; error: string };

const RANGE_VALUES = new Set(RANGE_OPTIONS.map((option) => option.value));
const BILLING_VALUES = new Set(BILLING_OPTIONS.map((option) => option.value));
const HARNESS_VALUES = new Set<string>(HARNESS_OPTIONS.map((option) => option.id));
const RECORD_SORT_VALUES = new Set<string>(Object.keys(RECORD_SORT_EXPRESSIONS));
const SORT_ORDER_VALUES = new Set<string>(["asc", "desc"]);

function parseEnum<T extends string>(
  searchParams: URLSearchParams,
  key: string,
  allowed: Set<string>,
  fallback: T,
): T | null {
  const raw = searchParams.get(key);
  if (raw === null || raw === "") return fallback;
  return allowed.has(raw) ? (raw as T) : null;
}

function parseFilterText(
  searchParams: URLSearchParams,
  key: string,
): string | null {
  const raw = searchParams.get(key);
  if (raw === null || raw === "") return "all";
  if (raw.length > MAX_FILTER_TEXT_LENGTH) return null;
  return raw;
}

function parsePositiveInteger(
  searchParams: URLSearchParams,
  key: string,
  fallback: number,
): number | null {
  const raw = searchParams.get(key);
  if (raw === null || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

/** custom 时间段的毫秒时间戳；缺省或非法都返回 null（非预设范围不静默回退）。 */
function parseTimestampMs(
  searchParams: URLSearchParams,
  key: string,
): number | null {
  const raw = searchParams.get(key);
  if (raw === null || raw === "") return null;
  if (!/^\d{1,16}$/.test(raw)) return null;
  const value = Number(raw);
  if (value > MAX_TIMESTAMP_MS) return null;
  return value;
}

/** 路由共享的查询参数解析；非法值返回 400 文案而不是静默回退。 */
export function parseUsageQueryParams(searchParams: URLSearchParams): ParseUsageQueryResult {
  const filters: UsageRecordFilters = {
    range: "today",
    harness: "all",
    project: "all",
    provider: "all",
    model: "all",
    billing: "all",
  };
  const range = parseEnum(searchParams, "range", RANGE_VALUES, filters.range);
  if (range === null) return { ok: false, error: "range 参数非法" };
  filters.range = range;
  if (filters.range === "custom") {
    const start = parseTimestampMs(searchParams, "start");
    const end = parseTimestampMs(searchParams, "end");
    if (start === null || end === null) return { ok: false, error: "start/end 参数非法" };
    if (start >= end) return { ok: false, error: "自定义时间段 start 需早于 end" };
    filters.start = start;
    filters.end = end;
  }
  const harness = parseEnum(
    searchParams,
    "harness",
    new Set(["all", ...HARNESS_VALUES]),
    filters.harness,
  );
  if (harness === null) return { ok: false, error: "harness 参数非法" };
  filters.harness = harness as HarnessFilter;
  const billing = parseEnum(searchParams, "billing", BILLING_VALUES, filters.billing);
  if (billing === null) return { ok: false, error: "billing 参数非法" };
  filters.billing = billing;
  const status = searchParams.get("status");
  if (status) {
    if (status !== "success" && status !== "error") return { ok: false, error: "status 参数非法" };
    filters.status = status;
  }
  const search = searchParams.get("search")?.trim();
  if (search) {
    if (search.length > MAX_FILTER_TEXT_LENGTH) return { ok: false, error: "search 参数过长" };
    filters.search = search;
  }
  const session = searchParams.get("session");
  if (session !== null && session !== "") {
    if (session.length > MAX_FILTER_TEXT_LENGTH) return { ok: false, error: "session 参数过长" };
    filters.session = session;
  }
  for (const key of ["project", "provider", "model"] as const) {
    const value = parseFilterText(searchParams, key);
    if (value === null) return { ok: false, error: `${key} 参数非法` };
    filters[key] = value;
  }

  const page = parsePositiveInteger(searchParams, "page", 0);
  if (page === null) return { ok: false, error: "page 参数非法" };
  const rawPageSize = parsePositiveInteger(
    searchParams,
    "pageSize",
    DEFAULT_RECORDS_PAGE_SIZE,
  );
  if (rawPageSize === null || rawPageSize < 1) return { ok: false, error: "pageSize 参数非法" };
  const pageSize = Math.min(rawPageSize, MAX_RECORDS_PAGE_SIZE);
  const sort = parseEnum(searchParams, "sort", RECORD_SORT_VALUES, "timestamp" as RecordSortKey);
  if (sort === null) return { ok: false, error: "sort 参数非法" };
  const order = parseEnum(searchParams, "order", SORT_ORDER_VALUES, "desc" as SortOrder);
  if (order === null) return { ok: false, error: "order 参数非法" };
  return { ok: true, value: { filters, page, pageSize, sort, order } };
}

export interface ParseUsageTrendQueryResult {
  ok: true;
  value: { filters: UsageQueryFilters; granularity?: TrendGranularity };
}

const TREND_GRANULARITY_VALUES = new Set<string>(["minute", "hour", "day"]);

/** 性能趋势查询参数：复用全局筛选解析，并校验可选的显式刻度。 */
export function parseUsageTrendQueryParams(
  searchParams: URLSearchParams,
): ParseUsageTrendQueryResult | { ok: false; error: string } {
  const parsed = parseUsageQueryParams(searchParams);
  if (!parsed.ok) return parsed;
  const raw = searchParams.get("granularity");
  if (raw === null || raw === "") {
    return { ok: true, value: { filters: parsed.value.filters } };
  }
  if (!TREND_GRANULARITY_VALUES.has(raw)) {
    return { ok: false, error: "granularity 参数非法" };
  }
  return {
    ok: true,
    value: { filters: parsed.value.filters, granularity: raw as TrendGranularity },
  };
}

// ---------------------------------------------------------------------------
// 会话维度：会话列表（受全局筛选影响，聚合只计命中记录）与会话详情（整会话）。
// ---------------------------------------------------------------------------

/** 散点图最多返回的会话数（按 Tokens 取前 N）。 */
export const SESSION_SCATTER_MAX_POINTS = 500;
/** 会话详情逐请求时间线最多返回的请求数（保留最近）。 */
export const SESSION_TIMELINE_MAX_POINTS = 2000;

interface SessionAggregateRow extends SummaryRow {
  harness: HarnessId;
  session_id: string;
  project: string;
  model: string;
  provider: string;
  credited_credits: number;
  started_at: number;
  ended_at: number;
}

interface SessionModelRollup {
  model: string;
  provider: string;
  requests: number;
  tokens: number;
}

interface SessionRollup {
  harness: HarnessId;
  sessionId: string;
  totals: SummaryRow;
  /** 会话固定单 Harness，只存一个 credited_credits 累计即可。 */
  creditedCredits: number;
  hasCredited: boolean;
  startedAt: number;
  endedAt: number;
  projects: Map<string, number>;
  models: Map<string, SessionModelRollup>;
}

/**
 * 一条 SQL 按 (harness, session_id, project, model, provider) 聚合，JS 再按
 * (harness, session_id) rollup 出整会话。与 mergeDimensionRows 不同：一个会话
 * 有多行同 Harness 明细，credited_credits 必须累加而不是覆盖。
 */
function querySessionRollups(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
): SessionRollup[] {
  const rows = db
    .prepare(
      `SELECT harness, session_id, project, model, provider,
        ${SUMMARY_SQL}, ${CREDITED_CREDITS_SQL},
        MIN(timestamp_ms) AS started_at, MAX(timestamp_ms) AS ended_at
       FROM usage_records WHERE ${where}
       GROUP BY harness, session_id, project, model, provider`,
    )
    .all(...params) as unknown as SessionAggregateRow[];

  const bySession = new Map<string, SessionRollup>();
  for (const row of rows) {
    const mapKey = `${row.harness}:${row.session_id}`;
    let rollup = bySession.get(mapKey);
    if (rollup === undefined) {
      rollup = {
        harness: row.harness,
        sessionId: row.session_id,
        totals: emptySummaryRow(),
        creditedCredits: 0,
        hasCredited: false,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        projects: new Map(),
        models: new Map(),
      };
      bySession.set(mapKey, rollup);
    }
    addSummaryRow(rollup.totals, row);
    if (row.has_credit === 1) {
      rollup.hasCredited = true;
      rollup.creditedCredits += row.credited_credits;
    }
    rollup.startedAt = Math.min(rollup.startedAt, row.started_at);
    rollup.endedAt = Math.max(rollup.endedAt, row.ended_at);
    rollup.projects.set(
      row.project,
      (rollup.projects.get(row.project) ?? 0) + row.requests,
    );
    let model = rollup.models.get(row.model);
    if (model === undefined) {
      model = { model: row.model, provider: row.provider, requests: 0, tokens: 0 };
      rollup.models.set(row.model, model);
    }
    model.requests += row.requests;
    model.tokens += row.tokens;
    if (row.provider < model.provider) model.provider = row.provider;
  }
  return Array.from(bySession.values());
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 由会话 rollup 定稿为 UsageSessionStat；firstToken 由调用方按需补入。 */
function finalizeSessionRollup(
  rollup: SessionRollup,
  firstToken: FirstTokenStats = EMPTY_FIRST_TOKEN,
): UsageSessionStat {
  const creditsByHarness = rollup.hasCredited
    ? creditsByHarnessFromRows([
        { harness: rollup.harness, credits: rollup.creditedCredits },
      ])
    : [];
  const projects = Array.from(rollup.projects.entries())
    .sort((a, b) => b[1] - a[1] || compareCodePoint(a[0], b[0]))
    .map(([name]) => name);
  const models = Array.from(rollup.models.values()).sort(
    (a, b) =>
      b.tokens - a.tokens ||
      b.requests - a.requests ||
      compareCodePoint(a.model, b.model),
  );
  return {
    key: `${rollup.harness}:${rollup.sessionId}`,
    ...summaryFromRow(rollup.totals, creditsByHarness, firstToken),
    lastUsed: rollup.endedAt,
    harness: rollup.harness,
    sessionId: rollup.sessionId,
    project: projects[0] ?? "",
    projects,
    models,
    startedAt: rollup.startedAt,
    endedAt: rollup.endedAt,
  };
}

const SESSION_CACHE_RATE_BUCKET_LABELS = [
  "0–10%",
  "10–20%",
  "20–30%",
  "30–40%",
  "40–50%",
  "50–60%",
  "60–70%",
  "70–80%",
  "80–90%",
  "90–100%",
];

/** 会话列表概览：基于全部会话（搜索前）计算中位数、命中率分布与散点。 */
function sessionsOverview(sessions: UsageSessionStat[]): UsageSessionsOverview {
  const cacheReported = sessions.filter((session) => session.cacheableInputTokens > 0);
  const buckets = SESSION_CACHE_RATE_BUCKET_LABELS.map((label, index) => ({
    from: index / 10,
    to: (index + 1) / 10,
    label,
    sessions: 0,
    tokens: 0,
  }));
  for (const session of cacheReported) {
    const index = Math.min(9, Math.floor(session.cacheRate * 10 + 1e-9));
    buckets[index]!.sessions += 1;
    buckets[index]!.tokens += session.tokens;
  }
  const withTokens = sessions.filter((session) => session.hasTokens);
  const durations = sessions
    .filter((session) => session.requests >= 2)
    .map((session) => session.endedAt - session.startedAt)
    .sort((a, b) => a - b);
  const scatterAll = sessions
    .filter(
      (session) =>
        session.cacheableInputTokens > 0 && session.hasTokens && session.tokens > 0,
    )
    .sort((a, b) => b.tokens - a.tokens);
  const scatter: SessionScatterPoint[] = scatterAll
    .slice(0, SESSION_SCATTER_MAX_POINTS)
    .map((session) => ({
      harness: session.harness,
      sessionId: session.sessionId,
      project: session.project,
      tokens: session.tokens,
      cacheRate: session.cacheRate,
      requests: session.requests,
    }));
  return {
    sessionCount: sessions.length,
    cacheReportedSessions: cacheReported.length,
    cacheRateMedian: medianOfSorted(
      cacheReported.map((session) => session.cacheRate).sort((a, b) => a - b),
    ),
    tokensMedian: medianOfSorted(
      withTokens.map((session) => session.tokens).sort((a, b) => a - b),
    ),
    tokensMean:
      withTokens.length > 0
        ? withTokens.reduce((sum, session) => sum + session.tokens, 0) /
          withTokens.length
        : null,
    requestsMean:
      sessions.length > 0
        ? sessions.reduce((sum, session) => sum + session.requests, 0) /
          sessions.length
        : null,
    durationMedianMs: medianOfSorted(durations),
    cacheRateBuckets: buckets,
    scatter,
    scatterTruncated: scatterAll.length > SESSION_SCATTER_MAX_POINTS,
  };
}

function emptySessionsOverview(): UsageSessionsOverview {
  return {
    sessionCount: 0,
    cacheReportedSessions: 0,
    cacheRateMedian: null,
    tokensMedian: null,
    tokensMean: null,
    requestsMean: null,
    durationMedianMs: null,
    cacheRateBuckets: SESSION_CACHE_RATE_BUCKET_LABELS.map((label, index) => ({
      from: index / 10,
      to: (index + 1) / 10,
      label,
      sessions: 0,
      tokens: 0,
    })),
    scatter: [],
    scatterTruncated: false,
  };
}

function sessionSortValue(
  session: UsageSessionStat,
  sort: SessionSortKey,
): number | null {
  switch (sort) {
    case "lastActive":
      return session.endedAt;
    case "startedAt":
      return session.startedAt;
    case "duration":
      return session.endedAt - session.startedAt;
    case "requests":
      return session.requests;
    case "tokens":
      return session.hasTokens ? session.tokens : null;
    case "cacheRate":
      return session.cacheableInputTokens > 0 ? session.cacheRate : null;
    case "costUsd":
      return session.hasCost ? session.costUsd : null;
    case "speed":
      return getAggregateTokensPerSecond(
        session.speedOutputTokens,
        session.speedDurationMs,
      );
  }
}

/** 空值始终置后；打平按最近活跃降序，再按会话键码元升序。 */
function compareSessions(
  a: UsageSessionStat,
  b: UsageSessionStat,
  sort: SessionSortKey,
  order: SortOrder,
): number {
  const left = sessionSortValue(a, sort);
  const right = sessionSortValue(b, sort);
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const primary = left - right;
  if (primary !== 0) return order === "asc" ? primary : -primary;
  return b.endedAt - a.endedAt || compareCodePoint(a.key, b.key);
}

/** 只对当前页会话补首字统计：一条带 (harness, session_id) 白名单的排序查询。 */
function attachPageFirstTokenStats(
  db: DatabaseSync,
  where: string,
  params: Array<string | number>,
  sessions: UsageSessionStat[],
): UsageSessionStat[] {
  if (sessions.length === 0) return sessions;
  const tuples = sessions.map(() => "(?, ?)").join(", ");
  const rows = db
    .prepare(
      `SELECT harness, session_id, first_token_ms
       FROM usage_records
       WHERE ${where} AND first_token_ms IS NOT NULL AND status = 'success'
         AND (harness, session_id) IN (VALUES ${tuples})
       ORDER BY first_token_ms`,
    )
    .all(
      ...params,
      ...sessions.flatMap((session) => [session.harness, session.sessionId]),
    ) as unknown as Array<{
    harness: HarnessId;
    session_id: string;
    first_token_ms: number;
  }>;

  const buckets = new Map<string, FirstTokenBuckets>();
  for (const row of rows) {
    const key = `${row.harness}:${row.session_id}`;
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = emptyFirstTokenBuckets();
      buckets.set(key, bucket);
    }
    pushFirstToken(bucket, row.harness, row.first_token_ms);
  }
  return sessions.map((session) => {
    const bucket = buckets.get(`${session.harness}:${session.sessionId}`);
    return bucket === undefined ? session : { ...session, ...statsOf(bucket) };
  });
}

/** 会话列表页：全局筛选约束会话是否出现与其聚合口径；搜索只作用于列表。 */
export function buildSessionsView(
  db: DatabaseSync,
  filters: UsageQueryFilters,
  query: SessionListQuery,
  now: Date,
  status: UsageSyncStatus,
): UsageSessionsView {
  if (!status.hasSnapshot) {
    return {
      revision: status.revision,
      snapshotAvailable: false,
      overview: emptySessionsOverview(),
      total: 0,
      page: 0,
      pageSize: query.pageSize,
      sessions: [],
    };
  }
  const { where, params } = filterSql(filters, now);
  const sessions = querySessionRollups(db, where, params).map((rollup) =>
    finalizeSessionRollup(rollup),
  );
  const overview = sessionsOverview(sessions);
  const needle = query.search?.toLowerCase();
  const matched =
    needle === undefined || needle === ""
      ? sessions
      : sessions.filter(
          (session) =>
            session.sessionId.toLowerCase().includes(needle) ||
            session.projects.some((project) =>
              project.toLowerCase().includes(needle),
            ) ||
            session.models.some((model) =>
              model.model.toLowerCase().includes(needle),
            ),
        );
  matched.sort((a, b) => compareSessions(a, b, query.sort, query.order));
  const total = matched.length;
  const pageCount = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(Math.max(0, query.page), pageCount - 1);
  const pageSessions = attachPageFirstTokenStats(
    db,
    where,
    params,
    matched.slice(page * query.pageSize, (page + 1) * query.pageSize),
  );
  return {
    revision: status.revision,
    snapshotAvailable: true,
    overview,
    total,
    page,
    pageSize: query.pageSize,
    sessions: pageSessions,
  };
}

/** 会话详情：聚合整会话全部请求（只按 harness + session_id 定位，忽略全局筛选）。 */
export function buildSessionDetail(
  db: DatabaseSync,
  harness: HarnessId,
  sessionId: string,
  revision: number,
): UsageSessionDetail | null {
  const where = "harness = ? AND session_id = ?";
  const params: Array<string | number> = [harness, sessionId];
  const rollups = querySessionRollups(db, where, params);
  if (rollups.length === 0) return null;
  const scan = queryAllFirstTokenStats(db, where, params, "%Y-%m-%d %H");
  const session = finalizeSessionRollup(rollups[0]!, scan.overall);
  const models = mergeDimensionRows(
    queryDimensionAggregates(db, where, params, "model"),
    scan.byDimension.model,
  );
  const rows = db
    .prepare(
      `SELECT * FROM usage_records WHERE ${where}
       ORDER BY timestamp_ms DESC, id DESC
       LIMIT ${SESSION_TIMELINE_MAX_POINTS + 1}`,
    )
    .all(...params) as unknown as RecordRow[];
  const timelineTruncated = rows.length > SESSION_TIMELINE_MAX_POINTS;
  const timeline: SessionTimelinePoint[] = rows
    .slice(0, SESSION_TIMELINE_MAX_POINTS)
    .reverse()
    .map((row) => {
      const record = mapRecordRow(row, true);
      const cacheable = getCacheableInputTokens(record);
      return {
        id: record.id,
        timestamp: record.timestamp,
        model: record.model,
        status: record.status,
        hasTokenUsage: record.hasTokenUsage,
        inputTokens: record.inputTokens,
        freshInputTokens: Math.max(
          0,
          cacheable - record.cacheReadTokens - record.cacheCreationTokens,
        ),
        outputTokens: record.outputTokens,
        cacheReadTokens: record.cacheReadTokens,
        cacheCreationTokens: record.cacheCreationTokens,
        cacheableInputTokens: cacheable,
        totalTokens: record.totalTokens,
        cacheRate: cacheable > 0 ? record.cacheReadTokens / cacheable : null,
        costUsd: record.totalCostUsd ?? null,
        firstTokenMs: record.firstTokenMs ?? null,
        speed: getEstimatedTokensPerSecond(record),
        durationMs: record.estimatedDurationMs ?? null,
        contextUsageRatio: record.contextUsageRatio ?? null,
      };
    });
  return { revision, session, timeline, timelineTruncated, models };
}

const SESSION_SORT_VALUES = new Set<string>([
  "lastActive",
  "startedAt",
  "duration",
  "requests",
  "tokens",
  "cacheRate",
  "costUsd",
  "speed",
]);

export type ParseSessionQueryResult =
  | { ok: true; value: { filters: UsageQueryFilters; query: SessionListQuery } }
  | { ok: false; error: string };

/** 会话列表参数：复用全局筛选解析（剔除 sort/order/status/session），排序单独校验。 */
export function parseSessionQueryParams(
  searchParams: URLSearchParams,
): ParseSessionQueryResult {
  const copied = new URLSearchParams(searchParams);
  for (const key of ["sort", "order", "status", "session"]) copied.delete(key);
  const parsed = parseUsageQueryParams(copied);
  if (!parsed.ok) return parsed;
  const sort = parseEnum(
    searchParams,
    "sort",
    SESSION_SORT_VALUES,
    "lastActive" as SessionSortKey,
  );
  if (sort === null) return { ok: false, error: "sort 参数非法" };
  const order = parseEnum(
    searchParams,
    "order",
    SORT_ORDER_VALUES,
    "desc" as SortOrder,
  );
  if (order === null) return { ok: false, error: "order 参数非法" };
  const { search } = parsed.value.filters;
  const filters = { ...parsed.value.filters };
  delete filters.search;
  delete filters.status;
  delete filters.session;
  return {
    ok: true,
    value: {
      filters,
      query: {
        ...(search !== undefined ? { search } : {}),
        page: parsed.value.page,
        pageSize: parsed.value.pageSize,
        sort,
        order,
      },
    },
  };
}
