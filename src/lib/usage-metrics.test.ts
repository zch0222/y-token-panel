import { describe, expect, it } from "vitest";
import {
  formatDateTime,
  formatDuration,
  shortSessionId,
  tokenComposition,
  crossBreakdown,
  firstTokenView,
  formatCost,
  formatFirstToken,
  formatGroupMetric,
  formatSpeed,
  groupMetricValue,
  rankGroups,
  requestFirstTokenText,
  requestSpeedText,
  trendMetricValue,
} from "@/lib/usage-metrics";
import {
  summarizeRecords,
  type BreakdownRow,
  type GroupStat,
  type TrendPoint,
  type UsageRecord,
} from "@/lib/usage";

function group(overrides: Partial<GroupStat> = {}): GroupStat {
  return {
    ...summarizeRecords([]),
    key: "group",
    lastUsed: 0,
    ...overrides,
  };
}

function record(overrides: Partial<UsageRecord>): UsageRecord {
  return {
    id: "r1",
    requestId: "r1",
    sessionId: "s1",
    harness: "claude",
    project: "p",
    model: "m",
    provider: "p",
    timestamp: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 0,
    inputTokenSemantics: "fresh",
    hasTokenUsage: true,
    credits: 0,
    hasCredit: false,
    status: "success",
    ...overrides,
  };
}

describe("firstTokenView", () => {
  it("精确样本优先，缺失时回落估算并标记 estimated", () => {
    expect(firstTokenView(group({
      firstTokenMedianMs: 100,
      firstTokenP90Ms: 200,
      firstTokenSamples: 2,
      estFirstTokenMedianMs: 500,
      estFirstTokenP90Ms: 900,
      estFirstTokenSamples: 3,
    }))).toEqual({ p50: 100, p90: 200, samples: 2, estimated: false });
    expect(firstTokenView(group({
      estFirstTokenMedianMs: 500,
      estFirstTokenP90Ms: 900,
      estFirstTokenSamples: 3,
    }))).toEqual({ p50: 500, p90: 900, samples: 3, estimated: true });
    expect(firstTokenView(group())).toEqual({ p50: null, p90: null, samples: 0, estimated: false });
  });
});

describe("rankGroups", () => {
  const low = group({ key: "low", speedOutputTokens: 100, speedDurationMs: 1000, requests: 1, tokens: 10 });
  const high = group({ key: "high", speedOutputTokens: 200, speedDurationMs: 1000, requests: 1, tokens: 5 });
  const missing = group({ key: "missing", requests: 100, tokens: 999 });

  it("null 在升序与降序中都排最后", () => {
    expect(rankGroups([missing, low, high], "speed", "desc").map((stat) => stat.key)).toEqual(["high", "low", "missing"]);
    expect(rankGroups([missing, low, high], "speed", "asc").map((stat) => stat.key)).toEqual(["low", "high", "missing"]);
  });

  it("并列时按请求数、Tokens、名称依次决胜，且不修改原数组", () => {
    const few = group({ key: "z", speedOutputTokens: 100, speedDurationMs: 1000, requests: 1, tokens: 100 });
    const many = group({ key: "y", speedOutputTokens: 100, speedDurationMs: 1000, requests: 3, tokens: 1 });
    const tokenTie = group({ key: "x", speedOutputTokens: 100, speedDurationMs: 1000, requests: 3, tokens: 50 });
    const input = [few, tokenTie, many];
    expect(rankGroups(input, "speed", "desc").map((stat) => stat.key)).toEqual(["x", "y", "z"]);
    expect(input.map((stat) => stat.key)).toEqual(["z", "x", "y"]);
  });
});

describe("formatGroupMetric 与 groupMetricValue", () => {
  it("formatCost 将大额费用固定两位，小额费用保留可读精度", () => {
    expect(formatCost(58.4285)).toBe("$58.43");
    expect(formatCost(0.493)).toBe("$0.493");
    expect(formatCost(undefined)).toBe("—");
    expect(formatCost(Number.NaN)).toBe("—");
  });

  it("未定价或未上报时输出 —，已定价但存在未定价请求时费用带 *", () => {
    const stat = group({ hasCost: true, costUsd: 1.25, unpricedRequests: 2 });
    expect(formatGroupMetric(stat, "costUsd")).toBe("$1.25*");
    expect(formatGroupMetric(group({ hasCost: true, costUsd: 1.25 }), "costUsd")).toBe("$1.25");
    expect(formatGroupMetric(group(), "costUsd")).toBe("—");
    expect(formatGroupMetric(group(), "tokens")).toBe("—");
    expect(groupMetricValue(group({ mixedCreditUnits: true, hasCredit: true, credits: 3 }), "credits")).toBeNull();
  });

  it("占比、样本、速度与首字格式化", () => {
    const stat = group({
      hasTokens: true,
      tokens: 250,
      speedOutputTokens: 186,
      speedDurationMs: 2000,
      speedSamples: 2,
      firstTokenMedianMs: 2400,
      firstTokenP90Ms: 3000,
      firstTokenSamples: 4,
    });
    expect(formatGroupMetric(stat, "share", { tokenTotal: 1000 })).toBe("25.0%");
    expect(formatGroupMetric(stat, "share", { tokenTotal: 0 })).toBe("—");
    expect(formatGroupMetric(stat, "speedSamples")).toBe("2");
    expect(formatGroupMetric(stat, "speed")).toBe("93 tok/s");
    expect(formatGroupMetric(stat, "firstToken")).toBe("2.4s");
  });
});

describe("request 与 trend 指标", () => {
  it("单请求速度与首字文本", () => {
    expect(requestSpeedText(record({ outputTokens: 400, estimatedDurationMs: 2000 }))).toBe("200 tok/s");
    expect(requestSpeedText(record({ outputTokens: 100, estimatedDurationMs: 2000 }))).toBe("—");
    expect(requestFirstTokenText(record({ harness: "claude", firstTokenMs: 2400 }))).toBe("≈ 2.4s");
    expect(requestFirstTokenText(record({ harness: "zcode", firstTokenMs: 2400 }))).toBe("2.4s");
    expect(requestFirstTokenText(record({ harness: "zcode" }))).toBe("—");
    expect(formatSpeed(null)).toBe("—");
    expect(formatFirstToken(null, false)).toBe("—");
  });

  it("trendMetricValue 按口径取首字，速度按聚合分子分母", () => {
    const point = {
      key: "k", label: "k", fullLabel: "k", tokens: 10, requests: 2, credits: 0, cost: 1,
      unbilledCredits: 0, cacheRate: 0.5, inputTokens: 4, cacheReadTokens: 2,
      cacheableInputTokens: 4, speedOutputTokens: 200, speedDurationMs: 2000,
      firstTokenMedianMs: 100, estFirstTokenMedianMs: 300,
    } satisfies TrendPoint;
    expect(trendMetricValue(point, "firstToken", "precise")).toBe(100);
    expect(trendMetricValue(point, "firstToken", "estimated")).toBe(300);
    expect(trendMetricValue(point, "speed", "precise")).toBe(100);
    expect(trendMetricValue(point, "cacheRate", "precise")).toBe(0.5);
    expect(trendMetricValue({ ...point, cacheableInputTokens: 0 }, "cacheRate", "precise")).toBeNull();
  });
});

describe("crossBreakdown", () => {
  it("按主维度聚合、次维度拆分，并按 Tokens / 请求数 / 键排序", () => {
    const row = (harness: BreakdownRow["harness"], provider: string, model: string, tokens: number, requests: number, costUsd: number): BreakdownRow => ({
      harness, provider, model, tokens, requests, costUsd,
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, hasCost: costUsd > 0,
    });
    const result = crossBreakdown([
      row("claude", "Anthropic", "sonnet", 10, 1, 0.1),
      row("claude", "Anthropic", "opus", 30, 2, 0.2),
      row("zcode", "OpenAI", "gpt", 20, 1, 0.3),
      row("zcode", "Anthropic", "sonnet", 40, 4, 0.4),
    ], "harness", "provider");
    expect(result.map((item) => [item.key, item.tokens, item.requests])).toEqual([
      ["zcode", 60, 5],
      ["claude", 40, 3],
    ]);
    expect(result[0].segments.map((item) => [item.key, item.tokens])).toEqual([
      ["Anthropic", 40],
      ["OpenAI", 20],
    ]);
    expect(result[1].segments.map((item) => [item.key, item.tokens])).toEqual([
      ["Anthropic", 40],
    ]);
    expect(result[1].costUsd).toBeCloseTo(0.3, 8);
  });
});

describe("tokenComposition", () => {
  it("拆分新鲜输入、缓存读写与输出，并防止负输入", () => {
    expect(tokenComposition({ cacheableInputTokens: 100, cacheReadTokens: 30, cacheCreationTokens: 20, outputTokens: 10 })).toEqual({ freshInput: 50, cacheRead: 30, cacheWrite: 20, output: 10 });
    expect(tokenComposition({ cacheableInputTokens: 10, cacheReadTokens: 30, cacheCreationTokens: 20, outputTokens: 5 }).freshInput).toBe(0);
  });
});

describe("formatDuration / formatDateTime / shortSessionId", () => {
  it("时长按秒、分、时、天逐级显示两段", () => {
    expect(formatDuration(12_000)).toBe("12 秒");
    expect(formatDuration(999)).toBe("0 秒");
    expect(formatDuration(5 * 60_000 + 3_000)).toBe("5 分 03 秒");
    expect(formatDuration(2 * 3_600_000 + 7 * 60_000)).toBe("2 小时 07 分");
    expect(formatDuration(27 * 3_600_000)).toBe("1 天 3 小时");
    expect(formatDuration(Number.NaN)).toBe("—");
  });

  it("formatDateTime 输出本地 YYYY-MM-DD HH:mm:ss", () => {
    expect(formatDateTime(new Date(2026, 0, 5, 9, 8, 7).getTime())).toMatch(
      /^2026-01-05 09:08:07$/,
    );
  });

  it("shortSessionId 只折叠超过 16 字符的 ID", () => {
    expect(shortSessionId("short")).toBe("short");
    expect(shortSessionId("0123456789abcdef")).toBe("0123456789abcdef");
    expect(shortSessionId("0123456789abcdefg1234")).toBe("01234567…1234");
  });
});
