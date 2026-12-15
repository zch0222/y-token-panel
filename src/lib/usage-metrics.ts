import { formatFirstTokenSeconds, PRECISE_FIRST_TOKEN_HARNESSES } from "@/lib/first-token";
import { formatUsdCost } from "@/lib/model-pricing";
import {
  formatTokensPerSecond,
  getAggregateTokensPerSecond,
  getEstimatedTokensPerSecond,
} from "@/lib/speed";
import {
  formatCompact,
  formatCredits,
  formatPercent,
  formatTime,
  type BreakdownRow,
  type GroupStat,
  type SortOrder,
  type TrendPoint,
  type UsageRecord,
  type UsageSummary,
} from "@/lib/usage";

export const SPEED_HELP = "输出速度 = Σ输出 Tokens ÷ Σ耗时，只统计输出 ≥ 200 且耗时 ≥ 1s 的请求；会话日志的耗时包含首 Token 等待，结果偏保守。";
export const FIRST_TOKEN_HELP = "首 Token 时间（TTFT）= 请求发出到开始输出的等待，取成功请求的 P50 / P90。带 ≈ 的值按会话时间戳推算（Claude Code / Codex 等），未上报不以 0 代替。";
export const CACHE_RATE_HELP = "缓存命中率 = 缓存读取 Tokens ÷ 可缓存输入 Tokens（输入 + 缓存读取 + 缓存写入）。只统计上报了缓存字段的请求。";
export const MIN_RANKING_SAMPLES = 5;

export type GroupMetric =
  | "key"
  | "requests"
  | "tokens"
  | "share"
  | "inputTokens"
  | "outputTokens"
  | "cacheReadTokens"
  | "costUsd"
  | "credits"
  | "speed"
  | "speedSamples"
  | "firstToken"
  | "firstTokenP90"
  | "firstTokenSamples"
  | "cacheRate"
  | "successRate"
  | "lastUsed";

export interface MetricMeta {
  label: string;
  defaultOrder: SortOrder;
  help?: string;
}

export const GROUP_METRICS: Record<GroupMetric, MetricMeta> = {
  key: { label: "名称", defaultOrder: "asc" },
  requests: { label: "请求数", defaultOrder: "desc" },
  tokens: { label: "Tokens", defaultOrder: "desc" },
  share: { label: "占比", defaultOrder: "desc" },
  inputTokens: { label: "输入", defaultOrder: "desc" },
  outputTokens: { label: "输出", defaultOrder: "desc" },
  cacheReadTokens: { label: "缓存读取", defaultOrder: "desc" },
  costUsd: { label: "估算费用", defaultOrder: "desc" },
  credits: { label: "Credits", defaultOrder: "desc" },
  speed: { label: "输出速度", defaultOrder: "desc", help: SPEED_HELP },
  speedSamples: { label: "速度样本", defaultOrder: "desc" },
  firstToken: { label: "首 Token P50", defaultOrder: "asc", help: FIRST_TOKEN_HELP },
  firstTokenP90: { label: "首 Token P90", defaultOrder: "asc", help: FIRST_TOKEN_HELP },
  firstTokenSamples: { label: "首 Token 样本", defaultOrder: "desc" },
  cacheRate: { label: "缓存命中率", defaultOrder: "desc", help: CACHE_RATE_HELP },
  successRate: { label: "成功率", defaultOrder: "desc" },
  lastUsed: { label: "最近使用", defaultOrder: "desc" },
};

export interface FirstTokenView {
  p50: number | null;
  p90: number | null;
  samples: number;
  estimated: boolean;
}

export function firstTokenView(
  stat: Pick<
    UsageSummary,
    | "firstTokenMedianMs"
    | "estFirstTokenMedianMs"
    | "firstTokenP90Ms"
    | "estFirstTokenP90Ms"
    | "firstTokenSamples"
    | "estFirstTokenSamples"
  >,
): FirstTokenView {
  if (stat.firstTokenSamples > 0) {
    return {
      p50: stat.firstTokenMedianMs,
      p90: stat.firstTokenP90Ms,
      samples: stat.firstTokenSamples,
      estimated: false,
    };
  }
  if (stat.estFirstTokenSamples > 0) {
    return {
      p50: stat.estFirstTokenMedianMs,
      p90: stat.estFirstTokenP90Ms,
      samples: stat.estFirstTokenSamples,
      estimated: true,
    };
  }
  return { p50: null, p90: null, samples: 0, estimated: false };
}

export function speedOf(
  stat: Pick<UsageSummary, "speedOutputTokens" | "speedDurationMs">,
): number | null {
  return getAggregateTokensPerSecond(stat.speedOutputTokens, stat.speedDurationMs);
}

export function groupMetricValue(stat: GroupStat, metric: GroupMetric): number | null {
  switch (metric) {
    case "key":
      return null;
    case "requests":
      return stat.requests;
    case "tokens":
    case "share":
      return stat.hasTokens ? stat.tokens : null;
    case "inputTokens":
      return stat.hasTokens ? stat.inputTokens : null;
    case "outputTokens":
      return stat.hasTokens ? stat.outputTokens : null;
    case "cacheReadTokens":
      return stat.hasTokens ? stat.cacheReadTokens : null;
    case "costUsd":
      return stat.hasCost ? stat.costUsd : null;
    case "credits":
      return stat.mixedCreditUnits || !stat.hasCredit ? null : stat.credits;
    case "speed":
      return speedOf(stat);
    case "speedSamples":
      return stat.speedSamples;
    case "firstToken":
      return firstTokenView(stat).p50;
    case "firstTokenP90":
      return firstTokenView(stat).p90;
    case "firstTokenSamples":
      return firstTokenView(stat).samples;
    case "cacheRate":
      return stat.cacheableInputTokens > 0 ? stat.cacheRate : null;
    case "successRate":
      return stat.requests > 0 ? stat.successRate : null;
    case "lastUsed":
      return stat.lastUsed;
  }
}

export function formatCost(value: number | undefined, hasCost = value !== undefined): string {
  if (!hasCost || value === undefined || !Number.isFinite(value)) return "—";
  return Math.abs(value) >= 1 ? `$${value.toFixed(2)}` : formatUsdCost(value);
}

export function formatSpeed(tps: number | null): string {
  const text = formatTokensPerSecond(tps);
  return text === null ? "—" : `${text} tok/s`;
}

export function formatFirstToken(ms: number | null, estimated: boolean): string {
  const text = formatFirstTokenSeconds(ms);
  if (text === null) return "—";
  return estimated ? `≈ ${text}` : text;
}

export function formatGroupMetric(
  stat: GroupStat,
  metric: GroupMetric,
  context: { tokenTotal?: number } = {},
): string {
  if (metric === "key") return stat.key;
  const value = groupMetricValue(stat, metric);
  if (value === null) return "—";
  switch (metric) {
    case "requests":
    case "speedSamples":
    case "firstTokenSamples":
      return value.toLocaleString("zh-CN");
    case "tokens":
    case "inputTokens":
    case "outputTokens":
    case "cacheReadTokens":
      return formatCompact(value);
    case "share":
      return context.tokenTotal !== undefined && context.tokenTotal > 0
        ? formatPercent(stat.tokens / context.tokenTotal)
        : "—";
    case "costUsd":
      return formatCost(value) + (stat.unpricedRequests > 0 ? "*" : "");
    case "credits":
      return formatCredits(value);
    case "speed":
      return formatSpeed(value);
    case "firstToken":
    case "firstTokenP90":
      return formatFirstToken(value, firstTokenView(stat).estimated);
    case "cacheRate":
    case "successRate":
      return formatPercent(value);
    case "lastUsed":
      return formatTime(value);
    default:
      return "—";
  }
}

function comparePrimary(
  a: GroupStat,
  b: GroupStat,
  metric: GroupMetric,
  order: SortOrder,
): number {
  if (metric === "key") {
    const result = a.key.localeCompare(b.key, "zh-CN");
    return order === "asc" ? result : -result;
  }
  const left = groupMetricValue(a, metric);
  const right = groupMetricValue(b, metric);
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const result = left - right;
  return order === "asc" ? result : -result;
}

export function rankGroups(
  groups: GroupStat[],
  metric: GroupMetric,
  order: SortOrder = GROUP_METRICS[metric].defaultOrder,
): GroupStat[] {
  return [...groups].sort((a, b) => {
    const primary = comparePrimary(a, b, metric, order);
    if (primary !== 0) return primary;
    if (metric !== "requests" && b.requests !== a.requests) return b.requests - a.requests;
    if (metric !== "tokens" && metric !== "share" && b.tokens !== a.tokens) return b.tokens - a.tokens;
    return a.key.localeCompare(b.key, "zh-CN");
  });
}

export function requestSpeedText(record: UsageRecord): string {
  return formatSpeed(getEstimatedTokensPerSecond(record));
}

export function requestFirstTokenText(record: UsageRecord): string {
  return formatFirstToken(
    record.firstTokenMs ?? null,
    !PRECISE_FIRST_TOKEN_HARNESSES.has(record.harness),
  );
}

export type TrendMetric = "tokens" | "costUsd" | "requests" | "cacheRate" | "speed" | "firstToken";

export function trendMetricValue(
  point: TrendPoint,
  metric: TrendMetric,
  firstTokenCaliber: "precise" | "estimated",
): number | null {
  switch (metric) {
    case "tokens":
      return point.tokens;
    case "costUsd":
      return point.cost;
    case "requests":
      return point.requests;
    case "cacheRate":
      return point.cacheableInputTokens > 0 ? point.cacheRate : null;
    case "speed":
      return getAggregateTokensPerSecond(point.speedOutputTokens, point.speedDurationMs);
    case "firstToken":
      return firstTokenCaliber === "precise" ? point.firstTokenMedianMs : point.estFirstTokenMedianMs;
  }
}

export interface TokenCompositionParts {
  freshInput: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export function tokenComposition(
  stat: Pick<UsageSummary, "cacheableInputTokens" | "cacheReadTokens" | "cacheCreationTokens" | "outputTokens">,
): TokenCompositionParts {
  return {
    freshInput: Math.max(0, stat.cacheableInputTokens - stat.cacheReadTokens - stat.cacheCreationTokens),
    cacheRead: stat.cacheReadTokens,
    cacheWrite: stat.cacheCreationTokens,
    output: stat.outputTokens,
  };
}

export interface CrossSegment {
  key: string;
  tokens: number;
  requests: number;
  costUsd: number;
}

export interface CrossGroup extends CrossSegment {
  segments: CrossSegment[];
}

export type BreakdownKey = "harness" | "provider" | "model";

function compareCross(a: CrossSegment, b: CrossSegment): number {
  return (
    b.tokens - a.tokens ||
    b.requests - a.requests ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
}

export function crossBreakdown(
  rows: BreakdownRow[],
  primary: BreakdownKey,
  secondary: BreakdownKey,
): CrossGroup[] {
  const groups = new Map<string, CrossGroup & { segmentMap: Map<string, CrossSegment> }>();
  for (const row of rows) {
    const groupKey = String(row[primary]);
    const segmentKey = String(row[secondary]);
    let group = groups.get(groupKey);
    if (group === undefined) {
      group = { key: groupKey, tokens: 0, requests: 0, costUsd: 0, segments: [], segmentMap: new Map() };
      groups.set(groupKey, group);
    }
    group.tokens += row.tokens;
    group.requests += row.requests;
    group.costUsd += row.costUsd;
    let segment = group.segmentMap.get(segmentKey);
    if (segment === undefined) {
      segment = { key: segmentKey, tokens: 0, requests: 0, costUsd: 0 };
      group.segmentMap.set(segmentKey, segment);
    }
    segment.tokens += row.tokens;
    segment.requests += row.requests;
    segment.costUsd += row.costUsd;
  }
  return Array.from(groups.values())
    .map(({ segmentMap, ...group }) => ({
      ...group,
      segments: Array.from(segmentMap.values()).sort(compareCross),
    }))
    .sort(compareCross);
}

export const SESSION_CACHE_RATE_HELP = "会话命中率 = 该会话内 Σ缓存读取 ÷ Σ可缓存输入；只对上报了缓存字段的会话计算，未上报的会话不计入中位数与分布。";

const pad2 = (value: number) => String(value).padStart(2, "0");

/** 时长文案：秒以下取整秒，之后逐级进位（分→时→天），各显示两段。 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes} 分 ${pad2(totalSeconds % 60)} 秒`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时 ${pad2(minutes % 60)} 分`;
  const days = Math.floor(hours / 24);
  return `${days} 天 ${hours % 24} 小时`;
}

/** 本地时区 "YYYY-MM-DD HH:mm:ss"。 */
export function formatDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** 会话 ID 超过 16 字符时折叠为 前8…后4。 */
export function shortSessionId(id: string): string {
  return id.length <= 16 ? id : `${id.slice(0, 8)}…${id.slice(-4)}`;
}
