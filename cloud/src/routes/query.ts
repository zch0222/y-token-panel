import {
  ApiError,
  enforceRateLimit,
  jsonResponse,
  type RequestContext,
} from "../http.js";
import { requireWebSession, type AccountRow } from "../auth.js";
import { requireInteger } from "../validation.js";

const DAY_MS = 24 * 60 * 60 * 1000;

type BreakdownDimension = "device" | "harness" | "provider" | "model" | "project";
const BREAKDOWN_DIMENSIONS: BreakdownDimension[] = [
  "device", "harness", "provider", "model", "project",
];

interface UsageFilters {
  accountId: string;
  from: number;
  to: number;
  deviceIds: string[];
  harness: string | null;
  provider: string | null;
  model: string | null;
  project: string | null;
}

interface FilterSql {
  where: string;
  params: unknown[];
}

function parseFilters(ctx: RequestContext, account: AccountRow): UsageFilters {
  const params = ctx.url.searchParams;
  const now = ctx.app.now();
  const fromRaw = params.get("from");
  const toRaw = params.get("to");
  const from =
    fromRaw === null
      ? now - DAY_MS
      : requireInteger(Number(fromRaw), "from", { min: 0, max: Number.MAX_SAFE_INTEGER });
  const to =
    toRaw === null
      ? now
      : requireInteger(Number(toRaw), "to", { min: 0, max: Number.MAX_SAFE_INTEGER });
  if (from > to) throw new ApiError(400, "invalid_range", "from 不能晚于 to");
  const maxSpan = ctx.app.config.maxQuerySpanDays * DAY_MS;
  if (to - from > maxSpan) {
    throw new ApiError(
      400,
      "range_too_large",
      `查询跨度不能超过 ${ctx.app.config.maxQuerySpanDays} 天`,
    );
  }
  const devices = new Set<string>();
  for (const value of params.getAll("device")) {
    for (const item of value.split(",")) {
      const trimmed = item.trim();
      if (trimmed === "") continue;
      if (trimmed.length > 100) throw new ApiError(400, "invalid_device", "设备 ID 过长");
      devices.add(trimmed);
    }
  }
  if (devices.size > 100) throw new ApiError(400, "too_many_devices", "设备筛选最多 100 个");
  const pick = (name: string, max = 200): string | null => {
    const value = params.get(name);
    if (value === null || value.trim() === "" || value === "all") return null;
    if (value.length > max) throw new ApiError(400, "invalid_filter", `${name} 过长`);
    return value;
  };
  return {
    accountId: account.id,
    from,
    to,
    deviceIds: Array.from(devices),
    harness: pick("harness", 40),
    provider: pick("provider"),
    model: pick("model"),
    project: account.upload_project ? pick("project") : null,
  };
}

function column(alias: string, name: string): string {
  return alias === "" ? name : `${alias}.${name}`;
}

function buildFilterSql(filters: UsageFilters, alias = ""): FilterSql {
  const where = [
    `${column(alias, "account_id")} = $1`,
    `${column(alias, "occurred_at")} >= $2`,
    `${column(alias, "occurred_at")} <= $3`,
  ];
  const params: unknown[] = [filters.accountId, filters.from, filters.to];
  if (filters.deviceIds.length > 0) {
    params.push(filters.deviceIds);
    where.push(`${column(alias, "device_id")} = ANY($${params.length})`);
  }
  for (const [name, value] of [
    ["harness", filters.harness],
    ["provider", filters.provider],
    ["model", filters.model],
    ["project", filters.project],
  ] as const) {
    if (value !== null) {
      params.push(value);
      where.push(`${column(alias, name)} = $${params.length}`);
    }
  }
  return { where: where.join(" AND "), params };
}

function aggregateSelect(alias = ""): string {
  const c = (name: string) => column(alias, name);
  return `
    count(*)::int AS requests,
    count(*) FILTER (WHERE ${c("has_token_usage")})::int AS token_requests,
    COALESCE(bool_or(${c("has_token_usage")}), FALSE) AS has_tokens,
    COALESCE(sum(${c("total_tokens")}), 0)::float8 AS tokens,
    COALESCE(sum(${c("input_tokens")}), 0)::float8 AS input_tokens,
    COALESCE(sum(${c("output_tokens")}), 0)::float8 AS output_tokens,
    COALESCE(sum(${c("cache_read_tokens")}), 0)::float8 AS cache_read_tokens,
    COALESCE(sum(${c("cache_creation_tokens")}), 0)::float8 AS cache_creation_tokens,
    COALESCE(sum(CASE WHEN ${c("input_token_semantics")} = 'fresh'
      THEN ${c("input_tokens")} + ${c("cache_read_tokens")} + ${c("cache_creation_tokens")}
      ELSE ${c("input_tokens")} END), 0)::float8 AS cacheable_input_tokens,
    count(*) FILTER (WHERE ${c("status")} = 'success')::int AS success_requests,
    count(DISTINCT ${c("device_id")})::int AS devices,
    max(${c("received_at")}) AS last_received_at,
    COALESCE(sum(${c("reported_credits")}) FILTER (WHERE ${c("billable")} = FALSE), 0)::float8
      AS unbilled_credits
  `;
}

interface AggregateRow {
  requests: number;
  token_requests: number;
  has_tokens: boolean;
  tokens: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  cacheable_input_tokens: number;
  success_requests: number;
  devices: number;
  last_received_at: number | null;
  unbilled_credits: number;
}

function cacheRate(cacheRead: number, cacheable: number): number {
  return cacheable > 0 ? cacheRead / cacheable : 0;
}

async function accountRevision(ctx: RequestContext, accountId: string): Promise<number> {
  const result = await ctx.app.db.query<{ usage_revision: number }>(
    "SELECT usage_revision FROM accounts WHERE id = $1",
    [accountId],
  );
  return result.rows[0]?.usage_revision ?? 0;
}

function takeQueryLimit(ctx: RequestContext, accountId: string): void {
  const retryAfter = ctx.app.limiters.query.take(`query:${accountId}`);
  if (retryAfter > 0) {
    throw new ApiError(429, "rate_limited", "查询过于频繁", {
      headers: { "Retry-After": String(retryAfter) },
    });
  }
}

async function creditsByHarness(
  ctx: RequestContext,
  filter: FilterSql,
): Promise<{ harness: string; credits: number; requests: number }[]> {
  const result = await ctx.app.db.query<{ harness: string; credits: number; requests: number }>(
    `SELECT harness, COALESCE(sum(credits), 0)::float8 AS credits, count(*)::int AS requests
     FROM usage_facts WHERE ${filter.where} AND has_credit = TRUE
     GROUP BY harness ORDER BY credits DESC`,
    filter.params,
  );
  return result.rows;
}

export async function handleUsageSummary(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config);
  takeQueryLimit(ctx, account.id);
  const filters = parseFilters(ctx, account);
  const filter = buildFilterSql(filters);
  const [aggregate, credits, revision] = await Promise.all([
    ctx.app.db.query<AggregateRow>(
      `SELECT ${aggregateSelect()} FROM usage_facts WHERE ${filter.where}`,
      filter.params,
    ),
    creditsByHarness(ctx, filter),
    accountRevision(ctx, account.id),
  ]);
  const row = aggregate.rows[0];
  const mixed = credits.length > 1;
  return jsonResponse({
    revision,
    generated_at: ctx.app.now(),
    timezone: account.timezone,
    range: { from: filters.from, to: filters.to },
    summary: {
      requests: row?.requests ?? 0,
      token_requests: row?.token_requests ?? 0,
      has_tokens: row?.has_tokens ?? false,
      tokens: row?.tokens ?? 0,
      input_tokens: row?.input_tokens ?? 0,
      output_tokens: row?.output_tokens ?? 0,
      cache_read_tokens: row?.cache_read_tokens ?? 0,
      cache_creation_tokens: row?.cache_creation_tokens ?? 0,
      cacheable_input_tokens: row?.cacheable_input_tokens ?? 0,
      cache_rate: cacheRate(row?.cache_read_tokens ?? 0, row?.cacheable_input_tokens ?? 0),
      success_requests: row?.success_requests ?? 0,
      success_rate:
        (row?.requests ?? 0) > 0 ? (row?.success_requests ?? 0) / (row?.requests ?? 1) : 0,
      devices: row?.devices ?? 0,
      last_received_at: row?.last_received_at ?? null,
      credits_by_harness: credits,
      mixed_credit_units: mixed,
      credits: mixed || credits.length === 0 ? null : credits[0].credits,
      unbilled_credits: row?.unbilled_credits ?? 0,
    },
  });
}

export async function handleUsageTrend(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config);
  takeQueryLimit(ctx, account.id);
  const filters = parseFilters(ctx, account);
  const bucket = ctx.url.searchParams.get("bucket") ?? "day";
  if (bucket !== "hour" && bucket !== "day") {
    throw new ApiError(400, "invalid_bucket", "bucket 必须是 hour 或 day");
  }
  const filter = buildFilterSql(filters);
  const params = [...filter.params, account.timezone];
  const format = bucket === "day" ? "YYYY-MM-DD" : "YYYY-MM-DD HH24";
  const keyExpression =
    `to_char(date_trunc('${bucket}', ` +
    `to_timestamp((occurred_at / 1000.0)::float8) AT TIME ZONE $${params.length}), '${format}')`;
  const [result, revision] = await Promise.all([
    ctx.app.db.query<AggregateRow & { key: string }>(
      `SELECT ${keyExpression} AS key, ${aggregateSelect()}
       FROM usage_facts WHERE ${filter.where}
       GROUP BY 1 ORDER BY 1`,
      params,
    ),
    accountRevision(ctx, account.id),
  ]);
  return jsonResponse({
    revision,
    generated_at: ctx.app.now(),
    timezone: account.timezone,
    bucket,
    range: { from: filters.from, to: filters.to },
    points: result.rows.map((row) => ({
      key: row.key,
      requests: row.requests,
      token_requests: row.token_requests,
      has_tokens: row.has_tokens,
      tokens: row.tokens,
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      cache_read_tokens: row.cache_read_tokens,
      cache_creation_tokens: row.cache_creation_tokens,
      cacheable_input_tokens: row.cacheable_input_tokens,
      cache_rate: cacheRate(row.cache_read_tokens, row.cacheable_input_tokens),
      success_requests: row.success_requests,
    })),
  });
}

export async function handleUsageBreakdown(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config);
  takeQueryLimit(ctx, account.id);
  const filters = parseFilters(ctx, account);
  const by = (ctx.url.searchParams.get("by") ?? "device") as BreakdownDimension;
  if (!BREAKDOWN_DIMENSIONS.includes(by)) {
    throw new ApiError(400, "invalid_dimension", "by 必须是 device/harness/provider/model/project");
  }
  if (by === "project" && !account.upload_project) {
    throw new ApiError(400, "project_disabled", "当前账号未开启项目名称上传");
  }
  const filter = buildFilterSql(filters, "f");
  const limit = ctx.app.config.maxBreakdownGroups;
  const params = [...filter.params, limit + 1];
  const join = by === "device" ? "LEFT JOIN devices d ON d.id = f.device_id" : "";
  const keyExpression =
    by === "device" ? "f.device_id AS key, COALESCE(d.display_name, f.device_id) AS label" : `f.${by} AS key, f.${by} AS label`;
  const groupBy = by === "device" ? "f.device_id, d.display_name" : `f.${by}`;

  const [result, revision, creditsResult] = await Promise.all([
    ctx.app.db.query<AggregateRow & { key: string; label: string; last_used: number }>(
      `SELECT ${keyExpression}, ${aggregateSelect("f")}, max(f.occurred_at) AS last_used
       FROM usage_facts f ${join}
       WHERE ${filter.where}
       GROUP BY ${groupBy}
       ORDER BY tokens DESC, requests DESC
       LIMIT $${params.length}`,
      params,
    ),
    accountRevision(ctx, account.id),
    ctx.app.db.query<{ key: string; credits: number }>(
      `SELECT ${by === "device" ? "f.device_id" : `f.${by}`} AS key,
              COALESCE(sum(f.credits), 0)::float8 AS credits
       FROM usage_facts f ${join}
       WHERE ${filter.where} AND f.has_credit = TRUE
       GROUP BY 1`,
      filter.params,
    ),
  ]);
  const creditByKey = new Map(creditsResult.rows.map((row) => [row.key, row.credits]));
  const rows = result.rows.slice(0, limit).map((row) => ({
    key: row.key,
    label: row.label === "" ? "未知" : row.label,
    requests: row.requests,
    token_requests: row.token_requests,
    has_tokens: row.has_tokens,
    tokens: row.tokens,
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
    cache_read_tokens: row.cache_read_tokens,
    cache_creation_tokens: row.cache_creation_tokens,
    cacheable_input_tokens: row.cacheable_input_tokens,
    cache_rate: cacheRate(row.cache_read_tokens, row.cacheable_input_tokens),
    success_requests: row.success_requests,
    success_rate: row.requests > 0 ? row.success_requests / row.requests : 0,
    credits: creditByKey.get(row.key) ?? null,
    last_used: row.last_used ?? null,
  }));
  return jsonResponse({
    revision,
    generated_at: ctx.app.now(),
    timezone: account.timezone,
    by,
    range: { from: filters.from, to: filters.to },
    truncated: result.rows.length > limit,
    rows,
  });
}

export async function handleUsageFacets(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config);
  enforceRateLimit(ctx, "query", `facets:${account.id}`);
  const filters = parseFilters(ctx, account);
  // facet 不受自身维度筛选影响，否则选中一个 Harness 后下拉里只剩它自己。
  const filter = buildFilterSql({
    ...filters,
    harness: null,
    provider: null,
    model: null,
    project: null,
  });
  const distinct = (columnName: string, extra = "") =>
    ctx.app.db.query<{ value: string }>(
      `SELECT DISTINCT ${columnName} AS value FROM usage_facts
       WHERE ${filter.where}${extra} ORDER BY 1 LIMIT 500`,
      filter.params,
    );
  const [harnesses, providers, models, projects] = await Promise.all([
    distinct("harness"),
    distinct("provider", " AND provider <> ''"),
    distinct("model", " AND model <> ''"),
    account.upload_project
      ? distinct("project", " AND project IS NOT NULL AND project <> ''")
      : Promise.resolve({ rows: [] as { value: string }[] }),
  ]);
  return jsonResponse({
    harnesses: harnesses.rows.map((row) => row.value),
    providers: providers.rows.map((row) => row.value),
    models: models.rows.map((row) => row.value),
    projects: projects.rows.map((row) => row.value),
    project_upload_enabled: account.upload_project,
  });
}

export async function handleUsageStream(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config);
  enforceRateLimit(ctx, "query", `stream:${account.id}`);
  const { db, hub, now } = ctx.app;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let lastRevision = account.usage_revision;
      let closed = false;
      const send = (revision: number) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(
              `event: revision\ndata: ${JSON.stringify({
                account_revision: revision,
                server_time: now(),
              })}\n\n`,
            ),
          );
        } catch {
          closed = true;
        }
      };
      const onRevision = (revision: number) => {
        if (revision <= lastRevision) return;
        lastRevision = revision;
        send(revision);
      };
      send(lastRevision);

      const unsubscribe = hub.subscribe(account.id, onRevision);
      const poll = setInterval(async () => {
        if (closed) return;
        try {
          const result = await db.query<{ usage_revision: number }>(
            "SELECT usage_revision FROM accounts WHERE id = $1",
            [account.id],
          );
          const revision = result.rows[0]?.usage_revision ?? lastRevision;
          if (revision > lastRevision) {
            lastRevision = revision;
            send(revision);
          }
        } catch {
          // 下一轮重试；连接本身保持。
        }
      }, 5_000);
      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping ${now()}\n\n`));
        } catch {
          closed = true;
        }
      }, 15_000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(poll);
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // 已关闭。
        }
      };
      ctx.request.signal.addEventListener("abort", cleanup);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
