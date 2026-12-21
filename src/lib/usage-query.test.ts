import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectFirstTokenStats, PRECISE_FIRST_TOKEN_HARNESSES } from "@/lib/first-token";
import {
  breakdownRecords,
  buildTrend,
  filterUsageRecords,
  groupRecords,
  summarizeRecords,
  type GroupDimension,
  type HarnessId,
  type UsageBucketStat,
  type UsageQueryFilters,
  type UsageRecord,
  type UsageResponse,
  type UsageSource,
} from "@/lib/usage";
import {
  DEFAULT_RECORDS_PAGE_SIZE,
  MAX_RECORDS_PAGE_SIZE,
  parseSessionQueryParams,
  parseUsageQueryParams,
  parseUsageTrendQueryParams,
} from "@/lib/usage-query";
import { UsageStore } from "@/lib/usage-store";

const stores: UsageStore[] = [];
const directories: string[] = [];

function openStore(): UsageStore {
  const directory = mkdtempSync(path.join(tmpdir(), "y-token-usage-query-"));
  directories.push(directory);
  const store = new UsageStore(path.join(directory, "usage.sqlite"));
  stores.push(store);
  return store;
}

afterEach(() => {
  while (stores.length) stores.pop()?.close();
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

/** 固定种子 LCG：随机化数据可复现，失败时能定位。 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const HARNESS_IDS: HarnessId[] = [
  "claude",
  "codebuddy",
  "qoder",
  "dsh",
  "codex",
  "zcode",
  "kcode",
  "workbuddy",
];
const PROJECTS = ["project-alpha", "project-beta", "项目中文"];
const PROVIDERS = ["Anthropic", "OpenAI", "DeepSeek"];
const MODELS = ["claude-sonnet", "gpt-5", "deepseek-v3"];
/** 会携带 firstTokenMs 的来源：精确计时（zcode/dsh/kcode）+ 估算计时（claude/codex）。 */
const FIRST_TOKEN_HARNESSES = new Set<HarnessId>([
  ...PRECISE_FIRST_TOKEN_HARNESSES,
  "claude",
  "codex",
]);

function generateRecords(count: number, seed: number): UsageRecord[] {
  const random = createRandom(seed);
  const day = 24 * 60 * 60 * 1000;
  const now = new Date(2026, 10, 8, 15, 30, 0).getTime();
  const records: UsageRecord[] = [];
  for (let index = 0; index < count; index += 1) {
    const harness = HARNESS_IDS[Math.floor(random() * HARNESS_IDS.length)];
    const hasCredit = random() < 0.5;
    const billableRoll = random();
    const billable =
      billableRoll < 0.2 ? undefined : billableRoll < 0.5 ? false : true;
    // 时间戳覆盖今天、昨天、近 7/30 天与更早的历史日期。
    const timestamp =
      now - Math.floor(random() * 40 * day) - Math.floor(random() * 3_600_000);
    const inputTokens = Math.floor(random() * 5000);
    const outputTokens = Math.floor(random() * 400);
    const cacheRead = Math.floor(random() * 3000);
    const cacheCreation = Math.floor(random() * 2000);
    records.push({
      id: `${harness}:record-${index}`,
      requestId: `request-${index}`,
      sessionId: `session-${index % 7}`,
      harness,
      project: PROJECTS[Math.floor(random() * PROJECTS.length)],
      model: MODELS[Math.floor(random() * MODELS.length)],
      provider: PROVIDERS[Math.floor(random() * PROVIDERS.length)],
      timestamp,
      inputTokens,
      outputTokens,
      cacheReadTokens: cacheRead,
      cacheCreationTokens: cacheCreation,
      totalTokens: inputTokens + outputTokens + cacheRead + cacheCreation,
      inputTokenSemantics: random() < 0.5 ? "fresh" : "total",
      hasTokenUsage: random() < 0.9,
      credits: hasCredit ? Number((random() * 3).toFixed(4)) : 0,
      hasCredit,
      ...(billable === false ? { billable, reportedCredits: Number((random() * 2).toFixed(4)) } : billable === true ? { billable } : {}),
      ...(random() < 0.3 ? { contextUsageRatio: random() } : {}),
      ...(random() < 0.7 ? { estimatedDurationMs: Math.floor(random() * 8000) + 1 } : {}),
      // error 记录也照常携带 firstTokenMs，覆盖双侧 status = 'success' 过滤。
      ...(FIRST_TOKEN_HARNESSES.has(harness) && random() < 0.8
        ? { firstTokenMs: Math.floor(random() * 6000) + 1 }
        : {}),
      status: random() < 0.95 ? "success" : "error",
    });
  }
  return records;
}

/**
 * 固定落在 2026-11-08（测试 now 当天）窗口的首字记录：
 * 精确（zcode/dsh/kcode）→ 中位数 1500；估算（其余五源）→ 中位数 2000；
 * error 记录照常携带 firstTokenMs，覆盖双侧 status = 'success' 过滤。
 * 每个 harness 都有记录，保证 harness 收窄的非复用 todaySummary 也命中非空桶。
 * 插入顺序与时间戳均打乱：无论按 rowid ASC 还是 timestamp_ms DESC 扫描，
 * 两桶序列的中间元素都不等于真中位数（覆盖 SQL ORDER BY first_token_ms 排序）。
 */
function todayFirstTokenRecords(): UsageRecord[] {
  const base = {
    sessionId: "session-ft-today",
    project: "project-alpha",
    model: "gpt-5",
    provider: "OpenAI",
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    inputTokenSemantics: "fresh" as const,
    hasTokenUsage: true,
    credits: 0,
    hasCredit: false,
    status: "success" as const,
  };
  const record = (
    harness: HarnessId,
    firstTokenMs: number,
    hour: number,
    minute: number,
    status: "success" | "error" = "success",
  ): UsageRecord => ({
    ...base,
    id: `${harness}:ft-today-${firstTokenMs}`,
    requestId: `request-ft-today-${harness}-${firstTokenMs}`,
    harness,
    firstTokenMs,
    // tokens 随 firstTokenMs 变化，避免分组排序在 (requests, tokens) 上精确打平。
    inputTokens: 100 + firstTokenMs,
    totalTokens: 110 + firstTokenMs,
    timestamp: new Date(2026, 10, 8, hour, minute, 0).getTime(),
    status,
  });
  return [
    // 精确桶 rowid 序 2500,500,1500（中间 500）；timestamp DESC 序 1500,500,2500（中间 500）。
    record("zcode", 2500, 9, 0),
    record("dsh", 500, 11, 0),
    record("kcode", 1500, 13, 0),
    // 估算桶 rowid 序 3000,800,4000,1200,2000（中间 4000）；
    // timestamp DESC 序 3000,1200,800,2000,4000（中间 800）。
    record("qoder", 3000, 14, 0),
    record("claude", 800, 10, 30),
    record("workbuddy", 4000, 9, 30),
    record("codex", 1200, 12, 30),
    record("codebuddy", 2000, 10, 0),
    record("zcode", 9999, 12, 0, "error"),
    record("claude", 7777, 11, 30, "error"),
  ];
}

function sourceOf(harness: HarnessId, recordCount: number): UsageSource {
  return {
    harness,
    recordCount,
    scannedFiles: 2,
    skippedFiles: harness === "dsh" ? 1 : 0,
    source: `/tmp/${harness}`,
    sourceAvailable: true,
  };
}

function commitRecords(store: UsageStore, records: UsageRecord[]): UsageRecord[] {
  const counts = new Map<HarnessId, number>();
  for (const record of records) counts.set(record.harness, (counts.get(record.harness) ?? 0) + 1);
  const usage: UsageResponse = {
    records,
    sources: Array.from(counts, ([harness, recordCount]) => sourceOf(harness, recordCount)),
    scannedFiles: records.length,
    skippedFiles: 1,
    syncedAt: new Date(2026, 10, 8, 15, 31, 0).getTime(),
  };
  store.commitSnapshot(usage, usage.syncedAt);
  // 返回落库后的记录：commitSnapshot 会按内置价目 enrich 成本列
  // （gpt-5 / deepseek-v3 命中定价，claude-sonnet 保持未定价），
  // 期望管线必须与存储侧同口径（含 totalCostUsd / hasCost）对比。
  return store.getSnapshot()!.records;
}

/** SQL 聚合与 JS 管线（filterUsageRecords + summarizeRecords 等）逐字段对比。 */
function expectCloseSummary(
  actual: ReturnType<typeof summarizeRecords>,
  expected: ReturnType<typeof summarizeRecords>,
): void {
  expect(actual.requests).toBe(expected.requests);
  expect(actual.tokens).toBe(expected.tokens);
  expect(actual.inputTokens).toBe(expected.inputTokens);
  expect(actual.outputTokens).toBe(expected.outputTokens);
  expect(actual.cacheReadTokens).toBe(expected.cacheReadTokens);
  expect(actual.cacheableInputTokens).toBe(expected.cacheableInputTokens);
  expect(actual.hasTokens).toBe(expected.hasTokens);
  expect(actual.hasCredit).toBe(expected.hasCredit);
  expect(actual.mixedCreditUnits).toBe(expected.mixedCreditUnits);
  expect(actual.unbilledCredits).toBeCloseTo(expected.unbilledCredits, 8);
  expect(actual.credits).toBeCloseTo(expected.credits, 8);
  expect(actual.speedOutputTokens).toBe(expected.speedOutputTokens);
  expect(actual.speedDurationMs).toBeCloseTo(expected.speedDurationMs, 6);
  expect(actual.speedSamples).toBe(expected.speedSamples);
  expect(actual.cacheRate).toBeCloseTo(expected.cacheRate, 12);
  expect(actual.successRate).toBeCloseTo(expected.successRate, 12);
  expect(actual.creditsByHarness.map((item) => item.harness)).toEqual(
    expected.creditsByHarness.map((item) => item.harness),
  );
  for (let index = 0; index < expected.creditsByHarness.length; index += 1) {
    expect(actual.creditsByHarness[index].credits).toBeCloseTo(
      expected.creditsByHarness[index].credits,
      8,
    );
  }
  expect(actual.costUsd).toBeCloseTo(expected.costUsd, 8);
  expect(actual.hasCost).toBe(expected.hasCost);
  expect(actual.unpricedRequests).toBe(expected.unpricedRequests);
  expect(actual.firstTokenMedianMs).toBe(expected.firstTokenMedianMs);
  expect(actual.estFirstTokenMedianMs).toBe(expected.estFirstTokenMedianMs);
  expect(actual.firstTokenP90Ms).toBe(expected.firstTokenP90Ms);
  expect(actual.estFirstTokenP90Ms).toBe(expected.estFirstTokenP90Ms);
  expect(actual.firstTokenSamples).toBe(expected.firstTokenSamples);
  expect(actual.estFirstTokenSamples).toBe(expected.estFirstTokenSamples);
  expect(actual.cacheCreationTokens).toBe(expected.cacheCreationTokens);
  expect(actual.inputCostUsd).toBeCloseTo(expected.inputCostUsd, 8);
  expect(actual.outputCostUsd).toBeCloseTo(expected.outputCostUsd, 8);
  expect(actual.cacheReadCostUsd).toBeCloseTo(expected.cacheReadCostUsd, 8);
  expect(actual.cacheCreationCostUsd).toBeCloseTo(expected.cacheCreationCostUsd, 8);
}

const FILTER_CASES: UsageQueryFilters[] = [
  { range: "today", harness: "all", project: "all", provider: "all", model: "all", billing: "all" },
  { range: "yesterday", harness: "all", project: "all", provider: "all", model: "all", billing: "all" },
  { range: "7d", harness: "all", project: "all", provider: "all", model: "all", billing: "all" },
  { range: "30d", harness: "all", project: "all", provider: "all", model: "all", billing: "all" },
  { range: "all", harness: "all", project: "all", provider: "all", model: "all", billing: "all" },
  { range: "today", harness: "claude", project: "all", provider: "all", model: "all", billing: "all" },
  { range: "7d", harness: "qoder", project: "project-alpha", provider: "OpenAI", model: "gpt-5", billing: "billable" },
  { range: "all", harness: "all", project: "项目中文", provider: "all", model: "all", billing: "unbilled" },
  { range: "30d", harness: "dsh", project: "all", provider: "DeepSeek", model: "all", billing: "all" },
  // custom 三档粒度：≤6h 分钟、≤7d 小时（跨午夜）、更长按日。
  {
    range: "custom",
    start: new Date(2026, 10, 8, 9, 0).getTime(),
    end: new Date(2026, 10, 8, 12, 30).getTime(),
    harness: "all", project: "all", provider: "all", model: "all", billing: "all",
  },
  {
    range: "custom",
    start: new Date(2026, 10, 7, 20, 0).getTime(),
    end: new Date(2026, 10, 8, 14, 0).getTime(),
    harness: "claude", project: "all", provider: "all", model: "all", billing: "all",
  },
  {
    range: "custom",
    start: new Date(2026, 9, 10, 0, 0).getTime(),
    end: new Date(2026, 10, 6, 23, 0).getTime(),
    harness: "all", project: "all", provider: "all", model: "all", billing: "unbilled",
  },
];


function stripCostFields(record: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!record) return record;
  const core = { ...record };
  for (const key of [
    "pricingModel", "hasCost", "inputCostUsd", "outputCostUsd",
    "cacheReadCostUsd", "cacheCreationCostUsd", "totalCostUsd",
  ]) {
    delete core[key];
  }
  return core;
}

describe("UsageStore 聚合查询与 JS 口径一致性", () => {
  it.each(FILTER_CASES.map((filters) => [JSON.stringify(filters), filters] as const))(
    "筛选 %s 的汇总、趋势与分组与 JS 全量管线一致",
    (_name, filters) => {
      const store = openStore();
      const records = [...generateRecords(400, 20261108), ...todayFirstTokenRecords()];
      const storedRecords = commitRecords(store, records);
      const now = new Date(2026, 10, 8, 15, 30, 0);
      const view = store.queryView(filters, now);

      expect(view.snapshotAvailable).toBe(true);
      const custom = { start: filters.start, end: filters.end };
      const expectedRecords = filterUsageRecords(
        storedRecords,
        filters.range,
        filters.project,
        filters.provider,
        filters.model,
        now,
        filters.harness,
        filters.billing,
        custom,
      );
      expect(view.filteredCount).toBe(expectedRecords.length);
      expectCloseSummary(view.summary, summarizeRecords(expectedRecords));

      // 侧栏今日消耗只按 Harness 过滤。
      const expectedToday = filterUsageRecords(
        storedRecords,
        "today",
        "all",
        "all",
        "all",
        now,
        filters.harness,
      );
      // range=today 且无 facet/billing 筛选时 todaySummary 复用 summary 同一对象；
      // 其余筛选走 querySummarySingle 独立计算，两者结果都必须与 JS 管线一致。
      if (
        filters.range === "today" &&
        filters.project === "all" &&
        filters.provider === "all" &&
        filters.model === "all" &&
        filters.billing === "all"
      ) {
        expect(view.todaySummary).toBe(view.summary);
      } else {
        expect(view.todaySummary).not.toBe(view.summary);
        // 非复用路径（querySingleFirstTokenMedians）必须命中非空首字中位数：
        // harness 收窄时只要求该来源对应口径的桶非空。
        if (filters.harness === "all") {
          expect(view.todaySummary.firstTokenMedianMs).not.toBeNull();
          expect(view.todaySummary.estFirstTokenMedianMs).not.toBeNull();
        } else if (PRECISE_FIRST_TOKEN_HARNESSES.has(filters.harness)) {
          expect(view.todaySummary.firstTokenMedianMs).not.toBeNull();
        } else {
          expect(view.todaySummary.estFirstTokenMedianMs).not.toBeNull();
        }
      }
      expectCloseSummary(view.todaySummary, summarizeRecords(expectedToday));

      const expectedTrend = buildTrend(expectedRecords, filters.range, now, custom);
      expect(view.trend.length).toBe(expectedTrend.length);
      for (let index = 0; index < expectedTrend.length; index += 1) {
        expect(view.trend[index].key).toBe(expectedTrend[index].key);
        expect(view.trend[index].label).toBe(expectedTrend[index].label);
        expect(view.trend[index].fullLabel).toBe(expectedTrend[index].fullLabel);
        expect(view.trend[index].requests).toBe(expectedTrend[index].requests);
        expect(view.trend[index].tokens).toBe(expectedTrend[index].tokens);
        expect(view.trend[index].credits).toBeCloseTo(expectedTrend[index].credits, 8);
        expect(view.trend[index].unbilledCredits).toBeCloseTo(expectedTrend[index].unbilledCredits, 8);
        expect(view.trend[index].inputTokens).toBe(expectedTrend[index].inputTokens);
        expect(view.trend[index].cacheReadTokens).toBe(expectedTrend[index].cacheReadTokens);
        expect(view.trend[index].cacheableInputTokens).toBe(expectedTrend[index].cacheableInputTokens);
        expect(view.trend[index].cacheRate).toBeCloseTo(expectedTrend[index].cacheRate, 12);
        expect(view.trend[index].speedOutputTokens).toBe(expectedTrend[index].speedOutputTokens);
        expect(view.trend[index].speedDurationMs).toBeCloseTo(expectedTrend[index].speedDurationMs, 6);
        expect(view.trend[index].firstTokenMedianMs).toBe(expectedTrend[index].firstTokenMedianMs);
        expect(view.trend[index].estFirstTokenMedianMs).toBe(expectedTrend[index].estFirstTokenMedianMs);
      }

      for (const dimension of ["harness", "provider", "model", "project"] as GroupDimension[]) {
        const expectedGroups = groupRecords(expectedRecords, dimension);
        const actualGroups = view.groups[dimension];
        expect(actualGroups.map((group) => group.key)).toEqual(
          expectedGroups.map((group) => group.key),
        );
        for (let index = 0; index < expectedGroups.length; index += 1) {
          expect(actualGroups[index].lastUsed).toBe(expectedGroups[index].lastUsed);
          expectCloseSummary(actualGroups[index], expectedGroups[index]);
        }
      }

      const expectedBreakdown = breakdownRecords(expectedRecords);
      expect(view.breakdown.map((row) => [row.harness, row.provider, row.model])).toEqual(
        expectedBreakdown.map((row) => [row.harness, row.provider, row.model]),
      );
      for (let index = 0; index < expectedBreakdown.length; index += 1) {
        expect(view.breakdown[index].requests).toBe(expectedBreakdown[index].requests);
        expect(view.breakdown[index].tokens).toBe(expectedBreakdown[index].tokens);
        expect(view.breakdown[index].inputTokens).toBe(expectedBreakdown[index].inputTokens);
        expect(view.breakdown[index].outputTokens).toBe(expectedBreakdown[index].outputTokens);
        expect(view.breakdown[index].cacheReadTokens).toBe(expectedBreakdown[index].cacheReadTokens);
        expect(view.breakdown[index].costUsd).toBeCloseTo(expectedBreakdown[index].costUsd, 8);
        expect(view.breakdown[index].hasCost).toBe(expectedBreakdown[index].hasCost);
      }

      // 每个 facet 应用时间、计费和其他维度，只排除自身维度。
      for (const dimension of ["harness", "project", "provider", "model"] as const) {
        const facetFilters = { ...filters, [dimension]: "all" };
        const facetRecords = filterUsageRecords(
          storedRecords,
          facetFilters.range,
          facetFilters.project,
          facetFilters.provider,
          facetFilters.model,
          now,
          facetFilters.harness,
          facetFilters.billing,
          custom,
        );
        const counts = new Map<string, number>();
        for (const record of facetRecords) {
          counts.set(record[dimension], (counts.get(record[dimension]) ?? 0) + 1);
        }
        for (const record of storedRecords) {
          if (!counts.has(record[dimension])) counts.set(record[dimension], 0);
        }
        const expected = Array.from(counts, ([value, count]) => ({ value, count }))
          .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
        const facetKey: "harnesses" | "projects" | "providers" | "models" =
          dimension === "harness" ? "harnesses" : `${dimension}s`;
        expect(view.facets[facetKey]).toEqual(expected);
      }
    },
  );

  it("首字趋势、P90 与速度样本在筛选用例中不是恒空", () => {
    const store = openStore();
    const records = [...generateRecords(400, 20261108), ...todayFirstTokenRecords()];
    commitRecords(store, records);
    const now = new Date(2026, 10, 8, 15, 30, 0);
    const views = FILTER_CASES.map((filters) => store.queryView(filters, now));
    expect(views.some((view) => view.trend.some((point) => point.firstTokenMedianMs !== null))).toBe(true);
    expect(views.some((view) => view.trend.some((point) => point.estFirstTokenMedianMs !== null))).toBe(true);
    expect(views.some((view) => view.summary.speedSamples > 0)).toBe(true);
    expect(views.some((view) => view.summary.firstTokenP90Ms !== null)).toBe(true);
    expect(views.some((view) => view.summary.estFirstTokenP90Ms !== null)).toBe(true);
  });

  it("跨午夜后同一筛选以新 now 计算得到纠正后的“今天”口径", () => {
    const store = openStore();
    const beforeMidnight = new Date(2026, 10, 8, 23, 59, 0);
    const afterMidnight = new Date(2026, 10, 9, 0, 1, 0);
    // 11-07 与 11-08 各一条。
    const records = [
      ...generateRecords(1, 1).map((record, index) => ({
        ...record,
        id: `midnight-a-${index}`,
        timestamp: new Date(2026, 10, 7, 12, 0, 0).getTime(),
      })),
      ...generateRecords(2, 2).map((record, index) => ({
        ...record,
        id: `midnight-b-${index}`,
        timestamp: new Date(2026, 10, 8, 12, 0, 0).getTime(),
      })),
    ];
    commitRecords(store, records);
    const filters: UsageQueryFilters = {
      range: "today",
      harness: "all",
      project: "all",
      provider: "all",
      model: "all",
      billing: "all",
    };
    expect(store.queryView(filters, beforeMidnight).summary.requests).toBe(2);
    const after = store.queryView(filters, afterMidnight);
    expect(after.summary.requests).toBe(0);
    // “昨天”在跨午夜后正好覆盖 11-08。
    expect(store.queryView({ ...filters, range: "yesterday" }, afterMidnight).summary.requests).toBe(2);
  });

  it("custom 时间段跨午夜按分钟分桶，SQL 分桶与 JS 管线逐字段一致", () => {
    const store = openStore();
    const now = new Date(2026, 10, 8, 15, 30, 0);
    const custom = {
      start: new Date(2026, 10, 7, 22, 0).getTime(),
      end: new Date(2026, 10, 8, 1, 0).getTime(),
    };
    const records = [
      ...generateRecords(1, 11).map((record, index) => ({
        ...record,
        id: `minute-a-${index}`,
        timestamp: new Date(2026, 10, 7, 23, 58, 20).getTime(),
      })),
      ...generateRecords(1, 12).map((record, index) => ({
        ...record,
        id: `minute-b-${index}`,
        timestamp: new Date(2026, 10, 8, 0, 2, 40).getTime(),
      })),
      // 窗口外：22:00 前与 01:00 后各一条，不应计入。
      ...generateRecords(1, 13).map((record, index) => ({
        ...record,
        id: `minute-out-early-${index}`,
        timestamp: new Date(2026, 10, 7, 21, 59, 0).getTime(),
      })),
      ...generateRecords(1, 14).map((record, index) => ({
        ...record,
        id: `minute-out-late-${index}`,
        timestamp: new Date(2026, 10, 8, 1, 0, 1).getTime(),
      })),
    ];
    commitRecords(store, records);
    const filters: UsageQueryFilters = {
      range: "custom",
      start: custom.start,
      end: custom.end,
      harness: "all",
      project: "all",
      provider: "all",
      model: "all",
      billing: "all",
    };
    const view = store.queryView(filters, now);

    expect(view.filteredCount).toBe(2);
    // 22:00 ～ 01:00 共 181 个分钟桶；边界记录落在 23:58 与 00:02 桶。
    const byKey = new Map(view.trend.map((point) => [point.key, point.requests]));
    expect(view.trend.length).toBe(181);
    expect(view.trend[0]).toMatchObject({ key: "2026-11-07 22:00", label: "22:00" });
    expect(view.trend[0].fullLabel).toBe("2026-11-07 22:00–22:01");
    // 23:59 桶跨天：右侧带完整日期。
    expect(byKey.has("2026-11-07 23:59")).toBe(true);
    expect(view.trend.find((point) => point.key === "2026-11-07 23:59")?.fullLabel).toBe(
      "2026-11-07 23:59–2026-11-08 00:00",
    );
    expect(byKey.get("2026-11-07 23:58")).toBe(1);
    expect(byKey.get("2026-11-08 00:02")).toBe(1);
    expect(Array.from(byKey.values()).reduce((sum, count) => sum + count, 0)).toBe(2);

    // 与 JS 管线对拍。
    const expectedRecords = filterUsageRecords(
      records,
      "custom",
      "all",
      "all",
      "all",
      now,
      "all",
      "all",
      custom,
    );
    const expectedTrend = buildTrend(expectedRecords, "custom", now, custom);
    expect(view.trend.length).toBe(expectedTrend.length);
    for (let index = 0; index < expectedTrend.length; index += 1) {
      expect(view.trend[index]).toMatchObject({
        key: expectedTrend[index].key,
        label: expectedTrend[index].label,
        fullLabel: expectedTrend[index].fullLabel,
        requests: expectedTrend[index].requests,
        tokens: expectedTrend[index].tokens,
      });
    }
  });

  it("显式分钟/小时/日期刻度与 JS 管线逐字段一致，且不影响自动视图", () => {
    const store = openStore();
    const records = [...generateRecords(300, 20261109), ...todayFirstTokenRecords()];
    const storedRecords = commitRecords(store, records);
    const now = new Date(2026, 10, 8, 15, 30, 0);
    const filters: UsageQueryFilters = {
      range: "today",
      harness: "all",
      project: "all",
      provider: "all",
      model: "all",
      billing: "all",
    };
    const expectedRecords = filterUsageRecords(
      storedRecords,
      "today",
      "all",
      "all",
      "all",
      now,
    );
    const autoBefore = store.queryView(filters, now).trend;

    for (const granularity of ["minute", "hour", "day"] as const) {
      const result = store.queryTrend(filters, granularity, now);
      const expectedTrend = buildTrend(expectedRecords, "today", now, undefined, granularity);
      expect(result.snapshotAvailable).toBe(true);
      expect(result.granularity).toBe(granularity);
      expect(result.trend.length).toBe(expectedTrend.length);
      expect(result.trend.length).toBeGreaterThan(0);
      for (let index = 0; index < expectedTrend.length; index += 1) {
        const actual = result.trend[index];
        const expected = expectedTrend[index];
        expect(actual.key).toBe(expected.key);
        expect(actual.label).toBe(expected.label);
        expect(actual.fullLabel).toBe(expected.fullLabel);
        expect(actual.requests).toBe(expected.requests);
        expect(actual.tokens).toBe(expected.tokens);
        expect(actual.credits).toBeCloseTo(expected.credits, 8);
        expect(actual.inputTokens).toBe(expected.inputTokens);
        expect(actual.outputTokens).toBe(expected.outputTokens ?? 0);
        expect(actual.cacheReadTokens).toBe(expected.cacheReadTokens);
        expect(actual.cacheableInputTokens).toBe(expected.cacheableInputTokens);
        expect(actual.cacheRate).toBeCloseTo(expected.cacheRate, 12);
        expect(actual.speedOutputTokens).toBe(expected.speedOutputTokens);
        expect(actual.speedDurationMs).toBeCloseTo(expected.speedDurationMs, 6);
        expect(actual.firstTokenMedianMs).toBe(expected.firstTokenMedianMs);
        expect(actual.estFirstTokenMedianMs).toBe(expected.estFirstTokenMedianMs);
      }
    }

    // 显式刻度只影响趋势查询，主视图（含用量趋势）仍保持自动口径。
    expect(store.queryView(filters, now).trend).toEqual(autoBefore);
  });

  it("parseUsageTrendQueryParams：缺省自动，合法刻度解析，非法刻度或筛选返回错误", () => {
    const missing = parseUsageTrendQueryParams(new URLSearchParams("range=today"));
    expect(missing.ok && missing.value.granularity).toBeUndefined();
    const minute = parseUsageTrendQueryParams(
      new URLSearchParams("range=7d&harness=claude&granularity=minute"),
    );
    expect(minute.ok && minute.value.granularity).toBe("minute");
    expect(minute.ok && minute.value.filters.harness).toBe("claude");
    const bad = parseUsageTrendQueryParams(new URLSearchParams("range=today&granularity=second"));
    expect(bad).toEqual({ ok: false, error: "granularity 参数非法" });
    const badRange = parseUsageTrendQueryParams(
      new URLSearchParams("range=someDay&granularity=minute"),
    );
    expect(badRange).toEqual({ ok: false, error: "range 参数非法" });
  });

  it("分页覆盖全部筛选记录且无重复，越界页码与页大小被钳制", () => {
    const store = openStore();
    const records = generateRecords(53, 77);
    commitRecords(store, records);
    const filters: UsageQueryFilters = {
      range: "all",
      harness: "all",
      project: "all",
      provider: "all",
      model: "all",
      billing: "all",
    };
    const now = new Date(2026, 10, 8, 15, 30, 0);
    const expected = filterUsageRecords(records, "all", "all", "all", "all", now, "all", "all");

    const seen: string[] = [];
    let page = 0;
    for (;;) {
      const result = store.queryRecordsPage(filters, page, 10, now);
      expect(result.pageSize).toBe(10);
      expect(result.page).toBe(page);
      // 时间戳按降序排列。
      const timestamps = result.records.map((record) => record.timestamp);
      expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
      seen.push(...result.records.map((record) => `${record.harness}:${record.id}`));
      if ((page + 1) * 10 >= result.total) break;
      page += 1;
    }
    expect(seen.length).toBe(expected.length);
    expect(new Set(seen).size).toBe(expected.length);
    expect(new Set(seen)).toEqual(new Set(expected.map((record) => `${record.harness}:${record.id}`)));

    const beyond = store.queryRecordsPage(filters, 999, 10, now);
    expect(beyond.page).toBe(Math.max(0, Math.ceil(expected.length / 10) - 1));
    const huge = store.queryRecordsPage(filters, 0, 100_000, now);
    expect(huge.records.length).toBe(expected.length);
  });

  it("日志搜索与状态筛选先于分页，导出与分页匹配相同的记录", () => {
    const store = openStore();
    const rows = generateRecords(30, 99);
    for (const [index, record] of rows.entries()) {
      record.status = index % 2 ? "error" : "success";
      record.project = index < 24 ? "Project_%ABC" : "ProjectXABC";
    }
    commitRecords(store, rows);
    const parsed = parseUsageQueryParams(new URLSearchParams({
      range: "all", search: "  _%abc  ", status: "error",
    }));
    if (!parsed.ok) throw new Error(parsed.error);
    const { filters } = parsed.value;
    const exported = store.queryRecordsForExport(filters);
    expect(exported).toHaveLength(12);
    expect(exported.every((row) => row.project === "Project_%ABC" && row.status === "error")).toBe(true);
    expect(store.queryRecordsPage(filters, 1, 10)).toMatchObject({ total: 12, records: exported.slice(10) });
    expect(store.queryRecordsPage({ ...filters, search: "REQUEST-23" }, 0, 10).total).toBe(1);
    expect(store.queryRecordsPage({ ...filters, search: "session-3" }, 0, 10).total).toBe(2);
    expect(store.queryView(filters).summary.requests).toBe(30);
    expect(parseUsageQueryParams(new URLSearchParams({ status: "unknown" })).ok).toBe(false);
    expect(parseUsageQueryParams(new URLSearchParams({ search: "a".repeat(301) })).ok).toBe(false);
  });

  it("日志排序作用于全量结果，空值始终置后且 CSV 与分页同序", () => {
    const store = openStore();
    commitRecords(store, generateRecords(53, 177));
    const filters: UsageQueryFilters = {
      range: "all",
      harness: "all",
      project: "all",
      provider: "all",
      model: "all",
      billing: "all",
    };
    const now = new Date(2026, 10, 8, 15, 30, 0);
    const cases = [
      { key: "costUsd", value: (record: UsageRecord) => record.totalCostUsd },
      { key: "totalTokens", value: (record: UsageRecord) => record.hasTokenUsage ? record.totalTokens : undefined },
      { key: "speed", value: (record: UsageRecord) =>
        record.estimatedDurationMs !== undefined && record.estimatedDurationMs >= 1000 && record.outputTokens >= 200
          ? record.outputTokens * 1000 / record.estimatedDurationMs
          : undefined },
      { key: "firstToken", value: (record: UsageRecord) => record.firstTokenMs },
    ] as const;
    for (const { key, value } of cases) {
      for (const order of ["asc", "desc"] as const) {
        const result = store.queryRecordsPage(filters, 0, 100, now, key, order);
        const present = result.records.map(value).filter((entry) => entry !== undefined);
        const expected = [...present].sort((a, b) => order === "asc" ? a - b : b - a);
        expect(present, `${key} ${order}`).toEqual(expected);
        const missing = result.records.slice(present.length);
        expect(missing.every((record) => value(record) === undefined), `${key} ${order} 空值置后`).toBe(true);
        const exported = store.queryRecordsForExport(filters, now, key, order);
        expect(exported.map((record) => record.id)).toEqual(result.records.map((record) => record.id));
      }
    }

    const exported = store.queryRecordsForExport(filters, now, "costUsd", "desc");
    const paged: string[] = [];
    for (let page = 0; page < Math.ceil(exported.length / 7); page += 1) {
      paged.push(...store.queryRecordsPage(filters, page, 7, now, "costUsd", "desc").records.map((record) => record.id));
    }
    expect(paged).toEqual(exported.map((record) => record.id));
    expect(new Set(paged).size).toBe(exported.length);
  });

  it("单条详情按 harness 与 record ID 查询", () => {
    const store = openStore();
    const records = generateRecords(5, 9);
    // 造一个跨 harness 同 ID 的记录，验证复合键。
    const target = { ...records[0], harness: "claude" as HarnessId, id: "claude:shared-id" };
    records[0] = target;
    records.push({ ...target, harness: "codebuddy", id: "claude:shared-id" });
    commitRecords(store, records);
    const found = store.queryRecordDetail(target.harness, target.id);
    expect(stripCostFields(found as unknown as Record<string, unknown>)).toEqual(target);
    expect(stripCostFields(store.queryRecordDetail("codebuddy", target.id) as unknown as Record<string, unknown>)).toEqual({
      ...target,
      harness: "codebuddy",
    });
    expect(store.queryRecordDetail("claude", "missing")).toBeNull();
  });

  it("空库视图不伪造零用量，分页与详情安全返回", () => {
    const store = openStore();
    const filters: UsageQueryFilters = {
      range: "today",
      harness: "all",
      project: "all",
      provider: "all",
      model: "all",
      billing: "all",
    };
    const view = store.queryView(filters);
    expect(view.snapshotAvailable).toBe(false);
    expect(view.summary.requests).toBe(0);
    expect(view.breakdown).toEqual([]);
    expect(view.syncedAt).toBe(0);
    expect(store.queryRecordsPage(filters, 0, 10)).toMatchObject({
      total: 0,
      page: 0,
      records: [],
    });
  });
});

describe("parseUsageQueryParams", () => {
  it("缺省参数回落默认筛选与分页", () => {
    const parsed = parseUsageQueryParams(new URLSearchParams());
    expect(parsed).toEqual({
      ok: true,
      value: {
        filters: {
          range: "today",
          harness: "all",
          project: "all",
          provider: "all",
          model: "all",
          billing: "all",
        },
        page: 0,
        pageSize: DEFAULT_RECORDS_PAGE_SIZE,
        sort: "timestamp",
        order: "desc",
      },
    });
  });

  it("合法参数完整解析，pageSize 超上限被钳制", () => {
    const parsed = parseUsageQueryParams(
      new URLSearchParams(
        "range=7d&harness=claude&project=p%20one&provider=Anthropic&model=claude-sonnet&billing=unbilled&page=3&pageSize=5000&sort=costUsd&order=asc",
      ),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.filters).toEqual({
      range: "7d",
      harness: "claude",
      project: "p one",
      provider: "Anthropic",
      model: "claude-sonnet",
      billing: "unbilled",
    });
    expect(parsed.value.page).toBe(3);
    expect(parsed.value.pageSize).toBe(MAX_RECORDS_PAGE_SIZE);
    expect(parsed.value.sort).toBe("costUsd");
    expect(parsed.value.order).toBe("asc");
  });

  it("非法枚举、非数字页码与超长文本返回错误", () => {
    expect(parseUsageQueryParams(new URLSearchParams("range=90d"))).toMatchObject({
      ok: false,
      error: "range 参数非法",
    });
    expect(parseUsageQueryParams(new URLSearchParams("harness=nope"))).toMatchObject({
      ok: false,
      error: "harness 参数非法",
    });
    expect(parseUsageQueryParams(new URLSearchParams("billing=free"))).toMatchObject({
      ok: false,
      error: "billing 参数非法",
    });
    expect(parseUsageQueryParams(new URLSearchParams("page=-1"))).toMatchObject({
      ok: false,
      error: "page 参数非法",
    });
    expect(parseUsageQueryParams(new URLSearchParams("page=1.5"))).toMatchObject({
      ok: false,
      error: "page 参数非法",
    });
    expect(parseUsageQueryParams(new URLSearchParams("pageSize=abc"))).toMatchObject({
      ok: false,
      error: "pageSize 参数非法",
    });
    expect(parseUsageQueryParams(new URLSearchParams("pageSize=0"))).toMatchObject({
      ok: false,
      error: "pageSize 参数非法",
    });
    expect(parseUsageQueryParams(new URLSearchParams("sort=record_id"))).toMatchObject({
      ok: false,
      error: "sort 参数非法",
    });
    expect(parseUsageQueryParams(new URLSearchParams("order=sideways"))).toMatchObject({
      ok: false,
      error: "order 参数非法",
    });
    expect(
      parseUsageQueryParams(new URLSearchParams(`project=${"x".repeat(301)}`)),
    ).toMatchObject({ ok: false, error: "project 参数非法" });
  });

  it("custom 时间段解析：合法毫秒区间通过，非法参数返回 400 文案", () => {
    const ok = parseUsageQueryParams(
      new URLSearchParams("range=custom&start=1000&end=2000&harness=claude"),
    );
    expect(ok).toEqual({
      ok: true,
      value: {
        filters: {
          range: "custom",
          start: 1000,
          end: 2000,
          harness: "claude",
          project: "all",
          provider: "all",
          model: "all",
          billing: "all",
        },
        page: 0,
        pageSize: DEFAULT_RECORDS_PAGE_SIZE,
        sort: "timestamp",
        order: "desc",
      },
    });

    // 缺参 / 非数字 / 超长数字 / start ≥ end。
    expect(parseUsageQueryParams(new URLSearchParams("range=custom"))).toMatchObject({
      ok: false,
      error: "start/end 参数非法",
    });
    expect(
      parseUsageQueryParams(new URLSearchParams("range=custom&start=1000")),
    ).toMatchObject({ ok: false, error: "start/end 参数非法" });
    expect(
      parseUsageQueryParams(new URLSearchParams("range=custom&start=abc&end=2000")),
    ).toMatchObject({ ok: false, error: "start/end 参数非法" });
    expect(
      parseUsageQueryParams(
        new URLSearchParams(`range=custom&start=${"1".repeat(17)}&end=2000`),
      ),
    ).toMatchObject({ ok: false, error: "start/end 参数非法" });
    expect(
      parseUsageQueryParams(new URLSearchParams("range=custom&start=2000&end=2000")),
    ).toMatchObject({ ok: false, error: "自定义时间段 start 需早于 end" });

    // 预设范围携带多余 start/end：忽略，不进筛选。
    const ignored = parseUsageQueryParams(
      new URLSearchParams("range=7d&start=1000&end=2000"),
    );
    expect(ignored.ok).toBe(true);
    if (ignored.ok) {
      expect(ignored.value.filters.start).toBeUndefined();
      expect(ignored.value.filters.end).toBeUndefined();
    }
  });
});

describe("UsageStore 统计面板聚合", () => {
  const pad2 = (value: number) => String(value).padStart(2, "0");
  const dayKeyOf = (timestamp: number): string => {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  };
  const monthKeyOf = (timestamp: number): string => dayKeyOf(timestamp).slice(0, 7);

  function bucketOf(records: UsageRecord[], keyOf: (timestamp: number) => string) {
    const map = new Map<string, UsageRecord[]>();
    for (const record of records) {
      const key = keyOf(record.timestamp);
      map.set(key, [...(map.get(key) ?? []), record]);
    }
    return map;
  }

  /** UsageBucketStat 与 summarizeRecords 逐字段对比（无首字/速度字段）。 */
  function expectBucket(
    actual: UsageBucketStat,
    expected: ReturnType<typeof summarizeRecords>,
  ): void {
    expect(actual.requests).toBe(expected.requests);
    expect(actual.tokens).toBe(expected.tokens);
    expect(actual.inputTokens).toBe(expected.inputTokens);
    expect(actual.outputTokens).toBe(expected.outputTokens);
    expect(actual.cacheReadTokens).toBe(expected.cacheReadTokens);
    expect(actual.cacheableInputTokens).toBe(expected.cacheableInputTokens);
    expect(actual.hasTokens).toBe(expected.hasTokens);
    expect(actual.hasCredit).toBe(expected.hasCredit);
    expect(actual.mixedCreditUnits).toBe(expected.mixedCreditUnits);
    expect(actual.unbilledCredits).toBeCloseTo(expected.unbilledCredits, 8);
    expect(actual.credits).toBeCloseTo(expected.credits, 8);
    expect(actual.cacheRate).toBeCloseTo(expected.cacheRate, 12);
    expect(actual.successRate).toBeCloseTo(expected.successRate, 12);
    expect(actual.creditsByHarness.map((item) => item.harness)).toEqual(
      expected.creditsByHarness.map((item) => item.harness),
    );
    for (let index = 0; index < expected.creditsByHarness.length; index += 1) {
      expect(actual.creditsByHarness[index].credits).toBeCloseTo(
        expected.creditsByHarness[index].credits,
        8,
      );
    }
    expect(actual.costUsd).toBeCloseTo(expected.costUsd, 8);
    expect(actual.hasCost).toBe(expected.hasCost);
    expect(actual.unpricedRequests).toBe(expected.unpricedRequests);
  }

  it.each(FILTER_CASES.map((filters) => [JSON.stringify(filters), filters] as const))(
    "筛选 %s 的日/月与日×模型聚合与 JS 全量管线一致",
    (_name, filters) => {
      const store = openStore();
      const records = generateRecords(400, 20261108);
      const storedRecords = commitRecords(store, records);
      const now = new Date(2026, 10, 8, 15, 30, 0);
      const stats = store.queryStats(filters, now);

      expect(stats.snapshotAvailable).toBe(true);
      const custom = { start: filters.start, end: filters.end };
      const expectedRecords = filterUsageRecords(
        storedRecords,
        filters.range,
        filters.project,
        filters.provider,
        filters.model,
        now,
        filters.harness,
        filters.billing,
        custom,
      );

      // 日/月桶：只含有记录的桶，降序，逐桶与 JS 汇总一致。
      const byDay = bucketOf(expectedRecords, dayKeyOf);
      expect(stats.daily.map((bucket) => bucket.key)).toEqual(
        Array.from(byDay.keys()).sort().reverse(),
      );
      for (const bucket of stats.daily) {
        expectBucket(bucket, summarizeRecords(byDay.get(bucket.key)!));
      }
      const byMonth = bucketOf(expectedRecords, monthKeyOf);
      expect(stats.monthly.map((bucket) => bucket.key)).toEqual(
        Array.from(byMonth.keys()).sort().reverse(),
      );
      for (const bucket of stats.monthly) {
        expectBucket(bucket, summarizeRecords(byMonth.get(bucket.key)!));
      }

      // 日×模型：行集合与逐组合计一致；日降序、同日 Tokens 降序。
      const pairs = new Map<string, UsageRecord[]>();
      for (const record of expectedRecords) {
        const key = `${dayKeyOf(record.timestamp)}|${record.model}`;
        pairs.set(key, [...(pairs.get(key) ?? []), record]);
      }
      expect(stats.dailyModelsTruncated).toBe(false);
      expect(stats.dailyModels.length).toBe(pairs.size);
      const dayOrder = stats.dailyModels.map((row) => row.day);
      expect(dayOrder).toEqual([...dayOrder].sort().reverse());
      for (const row of stats.dailyModels) {
        const rows = pairs.get(`${row.day}|${row.model}`)!;
        expect(rows).toBeDefined();
        expect(row.requests).toBe(rows.length);
        expect(row.tokens).toBe(rows.reduce((sum, record) => sum + record.totalTokens, 0));
        expect(row.inputTokens).toBe(rows.reduce((sum, record) => sum + record.inputTokens, 0));
        expect(row.outputTokens).toBe(rows.reduce((sum, record) => sum + record.outputTokens, 0));
        expect(row.cacheReadTokens).toBe(
          rows.reduce((sum, record) => sum + record.cacheReadTokens, 0),
        );
        expect(row.credits).toBeCloseTo(
          rows.reduce((sum, record) => sum + record.credits, 0),
          8,
        );
        expect(row.hasTokens).toBe(rows.some((record) => record.hasTokenUsage));
        expect(row.hasCredit).toBe(rows.some((record) => record.hasCredit));
        expect(row.costUsd).toBeCloseTo(
          rows.reduce((sum, record) => sum + (record.totalCostUsd ?? 0), 0),
          8,
        );
        expect(row.hasCost).toBe(rows.some((record) => record.hasCost === true));
        expect(row.unpricedRequests).toBe(
          rows.filter((record) => record.hasTokenUsage && record.hasCost !== true).length,
        );
        // provider 取组内字典序最小值。
        expect(row.provider).toBe(
          Array.from(new Set(rows.map((record) => record.provider))).sort()[0],
        );
      }

      // 月×模型：同口径不截断；月降序、同月 Tokens 降序。
      const monthPairs = new Map<string, UsageRecord[]>();
      for (const record of expectedRecords) {
        const key = `${monthKeyOf(record.timestamp)}|${record.model}`;
        monthPairs.set(key, [...(monthPairs.get(key) ?? []), record]);
      }
      expect(stats.monthlyModels.length).toBe(monthPairs.size);
      const monthOrder = stats.monthlyModels.map((row) => row.month);
      expect(monthOrder).toEqual([...monthOrder].sort().reverse());
      for (const row of stats.monthlyModels) {
        const rows = monthPairs.get(`${row.month}|${row.model}`)!;
        expect(rows).toBeDefined();
        expect(row.requests).toBe(rows.length);
        expect(row.tokens).toBe(rows.reduce((sum, record) => sum + record.totalTokens, 0));
        expect(row.credits).toBeCloseTo(
          rows.reduce((sum, record) => sum + record.credits, 0),
          8,
        );
        expect(row.costUsd).toBeCloseTo(
          rows.reduce((sum, record) => sum + (record.totalCostUsd ?? 0), 0),
          8,
        );
        expect(row.hasCost).toBe(rows.some((record) => record.hasCost === true));
        expect(row.unpricedRequests).toBe(
          rows.filter((record) => record.hasTokenUsage && record.hasCost !== true).length,
        );
        expect(row.provider).toBe(
          Array.from(new Set(rows.map((record) => record.provider))).sort()[0],
        );
      }
    },
  );

  it("日×模型天数超上限时截断到最近 370 天，单日不切断", () => {
    const store = openStore();
    const day = 24 * 60 * 60 * 1000;
    const base = new Date(2026, 10, 8, 15, 30, 0).getTime();
    // 380 个不同日期的记录（每天 1 条，同一可定价模型，覆盖截断回退 SQL 的成本列）。
    const records: UsageRecord[] = Array.from({ length: 380 }, (_, index) => ({
      id: `claude:day-${index}`,
      requestId: `request-day-${index}`,
      sessionId: "session-1",
      harness: "claude" as const,
      project: "project-alpha",
      model: "gpt-5",
      provider: "Anthropic",
      timestamp: base - index * day,
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 110,
      inputTokenSemantics: "fresh" as const,
      hasTokenUsage: true,
      credits: 0,
      hasCredit: false,
      status: "success" as const,
    }));
    const storedRecords = commitRecords(store, records);
    const stats = store.queryStats(
      { range: "all", harness: "all", project: "all", provider: "all", model: "all", billing: "all" },
      new Date(2026, 10, 8, 15, 30, 0),
    );
    expect(stats.dailyModelsTruncated).toBe(true);
    expect(stats.dailyModels.length).toBe(370);
    const days = stats.dailyModels.map((row) => row.day);
    expect(days[0]).toBe(dayKeyOf(base));
    expect(days[days.length - 1]).toBe(dayKeyOf(base - 369 * day));
    // 日桶与月×模型不受截断影响：回退 SQL 必须把全部 380 天计入，含最早月份。
    expect(stats.daily.length).toBe(380);
    const monthPairs = new Map<string, UsageRecord[]>();
    for (const record of storedRecords) {
      const key = `${monthKeyOf(record.timestamp)}|${record.model}`;
      monthPairs.set(key, [...(monthPairs.get(key) ?? []), record]);
    }
    expect(stats.monthlyModels.length).toBe(monthPairs.size);
    expect(stats.monthlyModels.reduce((sum, row) => sum + row.requests, 0)).toBe(380);
    expect(stats.monthlyModels.map((row) => row.month)).toContain(
      monthKeyOf(base - 379 * day),
    );
    for (const row of stats.monthlyModels) {
      const rows = monthPairs.get(`${row.month}|${row.model}`)!;
      expect(rows).toBeDefined();
      expect(row.requests).toBe(rows.length);
      expect(row.tokens).toBe(rows.reduce((sum, record) => sum + record.totalTokens, 0));
      expect(row.credits).toBeCloseTo(
        rows.reduce((sum, record) => sum + record.credits, 0),
        8,
      );
      expect(row.costUsd).toBeCloseTo(
        rows.reduce((sum, record) => sum + (record.totalCostUsd ?? 0), 0),
        8,
      );
      expect(row.hasCost).toBe(rows.some((record) => record.hasCost === true));
      expect(row.unpricedRequests).toBe(
        rows.filter((record) => record.hasTokenUsage && record.hasCost !== true).length,
      );
      expect(row.provider).toBe(
        Array.from(new Set(rows.map((record) => record.provider))).sort()[0],
      );
    }
  });

  it("空库统计视图不伪造零用量", () => {
    const store = openStore();
    const stats = store.queryStats({
      range: "all",
      harness: "all",
      project: "all",
      provider: "all",
      model: "all",
      billing: "all",
    });
    expect(stats.snapshotAvailable).toBe(false);
    expect(stats.daily).toEqual([]);
    expect(stats.monthly).toEqual([]);
    expect(stats.dailyModels).toEqual([]);
    expect(stats.dailyModelsTruncated).toBe(false);
    expect(stats.monthlyModels).toEqual([]);
  });
});

describe("facets 内存缓存", () => {
  it("同一 revision 复用且返回防污染副本，提交后新值立即生效", () => {
    const store = openStore();
    commitRecords(store, generateRecords(50, 20261108));
    const filters: UsageQueryFilters = {
      range: "all",
      harness: "all",
      project: "all",
      provider: "all",
      model: "all",
      billing: "all",
    };
    const first = store.queryView(filters);
    const expectedProjects = [...first.facets.projects];

    // 外部修改返回数组不得污染缓存。
    first.facets.projects.push({ value: "mutated-project", count: 1 });
    first.facets.providers.push({ value: "mutated-provider", count: 1 });
    const second = store.queryView(filters);
    expect(second.facets.projects).toEqual(expectedProjects);
    expect(second.facets.projects).not.toContainEqual({ value: "mutated-project", count: 1 });
    expect(second.facets.providers).not.toContainEqual({ value: "mutated-provider", count: 1 });

    // 新提交递增 revision 后，新项目/供应商/模型立即出现在 facets。
    const extra = generateRecords(1, 424242).map((record) => ({
      ...record,
      id: "extra-record",
      project: "project-new",
      provider: "NewProvider",
      model: "new-model",
    }));
    commitRecords(store, extra);
    const third = store.queryView(filters);
    expect(third.facets.projects).toContainEqual({ value: "project-new", count: 1 });
    expect(third.facets.providers).toContainEqual({ value: "NewProvider", count: 1 });
    expect(third.facets.models).toContainEqual({ value: "new-model", count: 1 });
  });
});

describe("UsageStore 会话聚合", () => {
  const ALL: UsageQueryFilters = {
    range: "all",
    harness: "all",
    project: "all",
    provider: "all",
    model: "all",
    billing: "all",
  };
  const NOW = new Date(2026, 10, 8, 15, 30, 0);

  function sessionGroups(records: UsageRecord[]): Map<string, UsageRecord[]> {
    const groups = new Map<string, UsageRecord[]>();
    for (const record of records) {
      const key = `${record.harness} ${record.sessionId}`;
      const list = groups.get(key) ?? [];
      list.push(record);
      groups.set(key, list);
    }
    return groups;
  }

  it("会话列表聚合与 JS 参考口径一致（多组筛选）", () => {
    const store = openStore();
    const stored = commitRecords(store, generateRecords(400, 20261108));
    for (const filters of [
      ALL,
      { ...ALL, harness: "claude" as const },
      { ...ALL, project: "project-alpha" },
      { ...ALL, range: "7d" as const },
    ]) {
      const expected = filterUsageRecords(
        stored,
        filters.range,
        filters.project,
        filters.provider,
        filters.model,
        NOW,
        filters.harness,
        filters.billing,
      );
      const groups = sessionGroups(expected);
      const view = store.querySessions(
        filters,
        { page: 0, pageSize: MAX_RECORDS_PAGE_SIZE, sort: "lastActive", order: "desc" },
        NOW,
      );
      expect(view.snapshotAvailable).toBe(true);
      expect(view.overview.sessionCount).toBe(groups.size);
      expect(view.total).toBe(groups.size);
      const byKey = new Map(view.sessions.map((session) => [session.key, session]));
      expect(byKey.size).toBe(groups.size);
      for (const [key, rows] of groups) {
        const summary = summarizeRecords(rows);
        const session = byKey.get(key.replace(" ", ":"));
        expect(session, key).toBeDefined();
        expect(session!.requests).toBe(summary.requests);
        expect(session!.tokens).toBe(summary.tokens);
        expect(session!.cacheReadTokens).toBe(summary.cacheReadTokens);
        expect(session!.cacheableInputTokens).toBe(summary.cacheableInputTokens);
        expect(session!.cacheRate).toBeCloseTo(summary.cacheRate, 10);
        expect(session!.costUsd).toBeCloseTo(summary.costUsd, 10);
        expect(session!.credits).toBeCloseTo(summary.credits, 10);
        expect(session!.creditsByHarness.map((item) => item.harness)).toEqual(
          summary.creditsByHarness.map((item) => item.harness),
        );
        for (const [ci, item] of summary.creditsByHarness.entries()) {
          expect(session!.creditsByHarness[ci]!.credits).toBeCloseTo(item.credits, 8);
        }
        expect(session!.startedAt).toBe(Math.min(...rows.map((row) => row.timestamp)));
        expect(session!.endedAt).toBe(Math.max(...rows.map((row) => row.timestamp)));
        expect(session!.endedAt).toBe(session!.lastUsed);
      }
    }
  });

  it("概览统计与命中率分桶来自全部会话，搜索不改动概览", () => {
    const store = openStore();
    const records = generateRecords(400, 20261108);
    commitRecords(store, records);
    const view = store.querySessions(
      ALL,
      { page: 0, pageSize: MAX_RECORDS_PAGE_SIZE, sort: "lastActive", order: "desc" },
      NOW,
    );
    const filtered = filterUsageRecords(records, "all", "all", "all", "all", NOW, "all", "all");
    const groups = sessionGroups(filtered);
    const summaries = Array.from(groups.values(), summarizeRecords);
    expect(view.overview.sessionCount).toBe(groups.size);
    const reported = summaries.filter((summary) => summary.cacheableInputTokens > 0);
    expect(view.overview.cacheReportedSessions).toBe(reported.length);
    expect(view.overview.cacheRateBuckets).toHaveLength(10);
    expect(view.overview.cacheRateBuckets.reduce((sum, bucket) => sum + bucket.sessions, 0)).toBe(reported.length);
    const bucketTotals = new Array<number>(10).fill(0);
    for (const summary of reported) {
      bucketTotals[Math.min(9, Math.floor(summary.cacheRate * 10 + 1e-9))] += summary.tokens;
    }
    for (const [index, bucket] of view.overview.cacheRateBuckets.entries()) {
      expect(bucket.tokens).toBeCloseTo(bucketTotals[index]!, 10);
    }

    // 搜索命中会话 ID / 项目 / 模型；概览不变。
    const someSession = view.sessions[0]!;
    const byId = store.querySessions(
      ALL,
      { search: someSession.sessionId, page: 0, pageSize: 20, sort: "lastActive", order: "desc" },
      NOW,
    );
    expect(byId.sessions.map((session) => session.key)).toContain(someSession.key);
    expect(byId.overview).toEqual(view.overview);
    const byProject = store.querySessions(
      ALL,
      { search: someSession.project.slice(0, 6), page: 0, pageSize: 200, sort: "lastActive", order: "desc" },
      NOW,
    );
    for (const session of byProject.sessions) {
      expect(
        session.sessionId.toLowerCase().includes(someSession.project.slice(0, 6).toLowerCase()) ||
          session.projects.some((project) => project.toLowerCase().includes(someSession.project.slice(0, 6).toLowerCase())) ||
          session.models.some((model) => model.model.toLowerCase().includes(someSession.project.slice(0, 6).toLowerCase())),
      ).toBe(true);
    }
    const byModel = store.querySessions(
      ALL,
      { search: "sonnet", page: 0, pageSize: 200, sort: "lastActive", order: "desc" },
      NOW,
    );
    expect(byModel.total).toBeGreaterThan(0);
    for (const session of byModel.sessions) {
      expect(
        session.sessionId.toLowerCase().includes("sonnet") ||
          session.projects.some((project) => project.toLowerCase().includes("sonnet")) ||
          session.models.some((model) => model.model.toLowerCase().includes("sonnet")),
      ).toBe(true);
    }
  });

  it("排序按 Tokens 降序；命中率空值在两个方向都置后；页码越界钳制", () => {
    const store = openStore();
    const records = generateRecords(200, 555);
    // 造两个无可缓存输入的会话（cacheable = 0 → cacheRate 排序值为 null）。
    for (const sessionId of ["no-cache-a", "no-cache-b"]) {
      records.push({
        ...records[0]!,
        id: `${sessionId}-record`,
        requestId: `${sessionId}-request`,
        sessionId,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        totalTokens: 0,
        inputTokenSemantics: "fresh",
        hasTokenUsage: false,
        firstTokenMs: undefined,
      });
    }
    commitRecords(store, records);

    const tokensDesc = store.querySessions(
      ALL,
      { page: 0, pageSize: 200, sort: "tokens", order: "desc" },
      NOW,
    );
    // hasTokenUsage 全为 false 的会话排序值为 null，即使 tokens > 0 也置后。
    const tokens = tokensDesc.sessions.map((session) =>
      session.hasTokens ? session.tokens : null,
    );
    const presentTokens = tokens.filter((value) => value !== null);
    expect([...presentTokens].sort((a, b) => b - a)).toEqual(presentTokens);
    expect(tokens.slice(presentTokens.length).every((value) => value === null)).toBe(true);

    for (const order of ["asc", "desc"] as const) {
      const view = store.querySessions(
        ALL,
        { page: 0, pageSize: 200, sort: "cacheRate", order },
        NOW,
      );
      const values = view.sessions.map((session) =>
        session.cacheableInputTokens > 0 ? session.cacheRate : null,
      );
      const present = values.filter((value) => value !== null);
      const sorted = [...present].sort((a, b) => (order === "asc" ? a - b : b - a));
      expect(present).toEqual(sorted);
      expect(values.slice(present.length).every((value) => value === null)).toBe(true);
      expect(values.filter((value) => value === null).length).toBe(2);
    }

    const total = store.querySessions(
      ALL,
      { page: 0, pageSize: 5, sort: "lastActive", order: "desc" },
      NOW,
    ).total;
    const beyond = store.querySessions(
      ALL,
      { page: 999, pageSize: 5, sort: "lastActive", order: "desc" },
      NOW,
    );
    expect(beyond.page).toBe(Math.max(0, Math.ceil(total / 5) - 1));
    expect(beyond.sessions.length).toBeGreaterThan(0);
  });

  it("当前页会话带首字统计，与记录级 collectFirstTokenStats 一致", () => {
    const store = openStore();
    const records = generateRecords(400, 20261108);
    commitRecords(store, records);
    const filtered = filterUsageRecords(records, "all", "all", "all", "all", NOW, "all", "all");
    const groups = sessionGroups(filtered);
    const view = store.querySessions(
      ALL,
      { page: 0, pageSize: 10, sort: "requests", order: "desc" },
      NOW,
    );
    for (const session of view.sessions) {
      const rows = groups.get(`${session.harness} ${session.sessionId}`)!;
      const stats = collectFirstTokenStats(rows);
      expect(session.firstTokenMedianMs).toBe(stats.firstTokenMedianMs);
      expect(session.estFirstTokenMedianMs).toBe(stats.estFirstTokenMedianMs);
      expect(session.firstTokenP90Ms).toBe(stats.firstTokenP90Ms);
      expect(session.estFirstTokenP90Ms).toBe(stats.estFirstTokenP90Ms);
      expect(session.firstTokenSamples).toBe(stats.firstTokenSamples);
      expect(session.estFirstTokenSamples).toBe(stats.estFirstTokenSamples);
    }
  });

  it("会话详情聚合整会话（忽略全局筛选），时间线升序，模型分组与参考一致", () => {
    const store = openStore();
    const stored = commitRecords(store, generateRecords(400, 20261108));
    const target = stored.find((record) => record.sessionId === "session-3")!;
    const detail = store.querySessionDetail(target.harness, "session-3");
    expect(detail).not.toBeNull();
    const whole = stored.filter(
      (record) => record.harness === target.harness && record.sessionId === "session-3",
    );
    const summary = summarizeRecords(whole);
    expect(detail!.session.requests).toBe(summary.requests);
    expect(detail!.session.tokens).toBe(summary.tokens);
    expect(detail!.session.cacheReadTokens).toBe(summary.cacheReadTokens);
    expect(detail!.session.cacheableInputTokens).toBe(summary.cacheableInputTokens);
    expect(detail!.session.cacheRate).toBeCloseTo(summary.cacheRate, 10);
    expect(detail!.session.costUsd).toBeCloseTo(summary.costUsd, 10);
    expect(detail!.session.startedAt).toBe(Math.min(...whole.map((row) => row.timestamp)));
    expect(detail!.session.endedAt).toBe(Math.max(...whole.map((row) => row.timestamp)));
    const firstToken = collectFirstTokenStats(whole);
    expect(detail!.session.firstTokenMedianMs).toBe(firstToken.firstTokenMedianMs);

    const timestamps = detail!.timeline.map((point) => point.timestamp);
    expect([...timestamps].sort((a, b) => a - b)).toEqual(timestamps);
    expect(detail!.timeline).toHaveLength(whole.length);
    expect(detail!.timelineTruncated).toBe(false);

    const modelGroups = groupRecords(whole, "model");
    expect(detail!.models.map((row) => row.key)).toEqual(modelGroups.map((row) => row.key));
    for (const [index, row] of detail!.models.entries()) {
      expect(row.requests).toBe(modelGroups[index]!.requests);
      expect(row.tokens).toBe(modelGroups[index]!.tokens);
      expect(row.cacheRate).toBeCloseTo(modelGroups[index]!.cacheRate, 10);
    }

    expect(store.querySessionDetail(target.harness, "no-such-session")).toBeNull();
    // 会话键是 (harness, session_id)：另一 harness 的同名会话是独立行。
    const other = stored.find((record) => record.sessionId === "session-3" && record.harness !== target.harness);
    expect(store.querySessionDetail("qoder", "no-such-session")).toBeNull();
    if (other) {
      const otherDetail = store.querySessionDetail(other.harness, "session-3");
      const otherWhole = stored.filter(
        (record) => record.harness === other.harness && record.sessionId === "session-3",
      );
      expect(otherDetail).not.toBeNull();
      expect(otherDetail!.session.requests).toBe(otherWhole.length);
    }
  });

  it("记录的 session 过滤是精确匹配，session-3 不会命中 session-30", () => {
    const store = openStore();
    const records = generateRecords(20, 31);
    records.push({
      ...records[0]!,
      id: "extra:session-30",
      requestId: "request-session-30",
      sessionId: "session-30",
      harness: "claude",
    });
    commitRecords(store, records);
    const page = store.queryRecordsPage(
      { ...ALL, session: "session-3" },
      0,
      100,
      NOW,
    );
    expect(page.records.length).toBeGreaterThan(0);
    expect(page.records.every((record) => record.sessionId === "session-3")).toBe(true);
    const exported = store.queryRecordsForExport({ ...ALL, session: "session-30" });
    expect(exported).toHaveLength(1);
    expect(exported[0]!.sessionId).toBe("session-30");
  });

  it("parseSessionQueryParams 默认值、非法排序与页大小钳制", () => {
    const parsed = parseSessionQueryParams(new URLSearchParams());
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.filters).toEqual({
        range: "today",
        harness: "all",
        project: "all",
        provider: "all",
        model: "all",
        billing: "all",
      });
      expect(parsed.value.query).toEqual({
        page: 0,
        pageSize: DEFAULT_RECORDS_PAGE_SIZE,
        sort: "lastActive",
        order: "desc",
      });
    }
    expect(
      parseSessionQueryParams(new URLSearchParams({ sort: "bogus" })).ok,
    ).toBe(false);
    const clamped = parseSessionQueryParams(new URLSearchParams({ pageSize: "500" }));
    expect(clamped.ok && clamped.value.query.pageSize).toBe(MAX_RECORDS_PAGE_SIZE);
    const withSearch = parseSessionQueryParams(
      new URLSearchParams({ search: "abc", session: "session-9", sort: "cacheRate", order: "asc" }),
    );
    expect(withSearch.ok).toBe(true);
    if (withSearch.ok) {
      expect(withSearch.value.query.search).toBe("abc");
      expect(withSearch.value.query.sort).toBe("cacheRate");
      expect(withSearch.value.query.order).toBe("asc");
      expect(withSearch.value.filters).not.toHaveProperty("session");
    }
  });
});
