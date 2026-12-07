import { deriveProvider, type UsageRecord } from "@/lib/usage";

/**
 * StepCode 0.1.9 本地会话 JSONL 的用量口径，依据本机 step 二进制内嵌源码
 * （core/usage-totals.ts、core/request-provenance.ts、core/usage-lineage.ts、
 * step/usage/activity-engine.ts）与真实 session v3 数据核对：
 *
 * - 用量只取 assistant/toolResult 的 message.usage、compaction/branch_summary
 *   的 usage，以及增量 custom step-auto-clm-usage 的 data.usage；累计汇总
 *   step-auto-clm 不参与计量。
 * - usage.input 不含缓存；官方 normalizeUsage 要求 input/output/cacheRead/
 *   cacheWrite 都是非负安全整数，并以四项之和作为 total，忽略 totalTokens。
 * - reasoning 不参与官方 total 计算，不另加；cost 是 StepCode 自身成本字段，
 *   不是面板的 Harness Credits，故不映射到 credits。
 * - step.usage_provenance 提供 requestId、durationMs、ttftMs 和 outcome；
 *   durationMs / ttftMs 是模型请求的原生计时。
 * - step.usage_lineage.origins 记录 fork/export 复制条目的原始 session/cwd/
 *   role；记录 ID 与官方 Overview 一致，使用 originSessionId|entryId 去重。
 */

export interface StepCodeUsage {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  totalTokens?: unknown;
  reasoning?: unknown;
  cost?: unknown;
}

export interface StepCodeOrigin {
  sessionId: string;
  cwd: string;
  role: "user" | "subagent";
}

export interface StepCodeSessionEntry {
  type?: unknown;
  id?: unknown;
  parentId?: unknown;
  timestamp?: unknown;
  message?: unknown;
  usage?: unknown;
  customType?: unknown;
  data?: unknown;
}

export interface StepCodeSessionHeader {
  type?: unknown;
  version?: unknown;
  id?: unknown;
  timestamp?: unknown;
  cwd?: unknown;
  parentSession?: unknown;
  origin?: unknown;
  parentSessionId?: unknown;
}

interface NormalizedUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** activity-engine.ts 的 validID：会话与 lineage 条目的身份格式。 */
export function validStepCodeId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u.test(value);
}

function safeNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** 与 core/usage-totals.ts normalizeUsage 完全一致：四项校验，总量重新计算。 */
export function normalizeStepCodeUsage(raw: unknown): NormalizedUsage | null {
  if (!isRecord(raw)) return null;
  const { input, output, cacheRead, cacheWrite } = raw;
  if (
    !safeNonNegativeInteger(input) ||
    !safeNonNegativeInteger(output) ||
    !safeNonNegativeInteger(cacheRead) ||
    !safeNonNegativeInteger(cacheWrite)
  ) {
    return null;
  }
  const total = input + output + cacheRead + cacheWrite;
  if (!Number.isSafeInteger(total)) return null;
  return { input, output, cacheRead, cacheWrite, total };
}

/** 与 core/usage-totals.ts entryUsage 的取值集合一致。 */
export function stepCodeEntryUsage(entry: StepCodeSessionEntry): {
  raw: unknown;
  expected: boolean;
  assistant: boolean;
} {
  const message = isRecord(entry.message) ? entry.message : undefined;
  if (entry.type === "message" && message?.role === "assistant") {
    return { raw: message.usage, expected: true, assistant: true };
  }
  if (entry.type === "message" && message?.role === "toolResult") {
    return { raw: message.usage, expected: message.usage !== undefined, assistant: false };
  }
  if (entry.type === "compaction" || entry.type === "branch_summary") {
    return { raw: entry.usage, expected: entry.usage !== undefined, assistant: false };
  }
  if (entry.type === "custom" && entry.customType === "step-auto-clm-usage") {
    const data = isRecord(entry.data) ? entry.data : undefined;
    return { raw: data?.usage, expected: true, assistant: false };
  }
  return { raw: undefined, expected: false, assistant: false };
}

function timestampOf(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function entryTimestamp(entry: StepCodeSessionEntry): number | undefined {
  const data = isRecord(entry.data) ? entry.data : undefined;
  const message = isRecord(entry.message) ? entry.message : undefined;
  return timestampOf(data?.startedAt ?? entry.timestamp ?? message?.timestamp);
}

export function stepCodeProjectLabel(cwd: string): string {
  const trimmed = cwd.trim();
  if (trimmed === "") return "未知项目";
  const base = trimmed.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1)?.trim();
  return base || "未知项目";
}

interface StepCodeSessionMetadata {
  defaultOrigin: StepCodeOrigin;
  originsByEntryId: Map<string, StepCodeOrigin>;
}

function sessionMetadata(
  header: StepCodeSessionHeader,
  entries: StepCodeSessionEntry[],
): StepCodeSessionMetadata {
  const sessionId = header.id as string;
  const capabilities = entries.find((entry) => {
    if (entry.type !== "custom" || entry.customType !== "step.activity_capabilities") return false;
    const data = isRecord(entry.data) ? entry.data : undefined;
    return data?.sessionId === sessionId;
  });
  const capabilityData = isRecord(capabilities?.data) ? capabilities.data : undefined;
  const cwd =
    typeof capabilityData?.parentCwd === "string"
      ? capabilityData.parentCwd
      : typeof header.cwd === "string"
        ? header.cwd
        : "";
  const role =
    capabilityData?.sessionRole === "subagent" ||
    sessionId.startsWith("subagent-") ||
    sessionId.startsWith("workflow-")
      ? "subagent"
      : "user";

  const originsByEntryId = new Map<string, StepCodeOrigin>();
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== "step.usage_lineage") continue;
    const data = isRecord(entry.data) ? entry.data : undefined;
    if (data?.version !== 1 || data.sessionId !== sessionId || !isRecord(data.origins)) continue;
    for (const [entryId, rawOrigin] of Object.entries(data.origins)) {
      if (!validStepCodeId(entryId) || !isRecord(rawOrigin)) continue;
      const originSessionId = nonEmptyString(rawOrigin.sessionId);
      const originCwd = rawOrigin.cwd;
      const originRole = rawOrigin.role;
      if (
        !validStepCodeId(originSessionId) ||
        typeof originCwd !== "string" ||
        (originRole !== "user" && originRole !== "subagent")
      ) {
        continue;
      }
      originsByEntryId.set(entryId, {
        sessionId: originSessionId,
        cwd: originCwd,
        role: originRole,
      });
    }
  }

  return { defaultOrigin: { sessionId, cwd, role }, originsByEntryId };
}

function provenanceMaps(entries: StepCodeSessionEntry[]): {
  byUsageEntryId: Map<string, Record<string, unknown>>;
  bySummaryEntryId: Map<string, Record<string, unknown>>;
} {
  const byUsageEntryId = new Map<string, Record<string, unknown>>();
  const bySummaryEntryId = new Map<string, Record<string, unknown>>();
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== "step.usage_provenance") continue;
    const data = isRecord(entry.data) ? entry.data : undefined;
    if (!data) continue;
    const usageEntryId = nonEmptyString(data.usageEntryId);
    const summaryEntryId = nonEmptyString(data.summaryEntryId);
    if (usageEntryId) byUsageEntryId.set(usageEntryId, data);
    if (summaryEntryId) bySummaryEntryId.set(summaryEntryId, data);
  }
  return { byUsageEntryId, bySummaryEntryId };
}

function finiteNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

function requestStatus(
  message: Record<string, unknown> | undefined,
  data: Record<string, unknown> | undefined,
  provenance: Record<string, unknown> | undefined,
): UsageRecord["status"] {
  const stopReason = nonEmptyString(message?.stopReason) ?? nonEmptyString(data?.stopReason);
  const outcome = nonEmptyString(provenance?.outcome);
  return outcome === "http_error" ||
    outcome === "transport_error" ||
    stopReason === "error" ||
    stopReason === "aborted"
    ? "error"
    : "success";
}

function recordModel(
  assistant: boolean,
  autoClm: boolean,
  message: Record<string, unknown> | undefined,
  data: Record<string, unknown> | undefined,
  provenance: Record<string, unknown> | undefined,
): string {
  if (assistant) {
    return (
      nonEmptyString(message?.responseModel) ??
      nonEmptyString(message?.model) ??
      nonEmptyString(provenance?.responseModel) ??
      nonEmptyString(provenance?.requestedModel) ??
      "未知模型"
    );
  }
  if (autoClm) {
    return (
      nonEmptyString(data?.model) ??
      nonEmptyString(provenance?.responseModel) ??
      nonEmptyString(provenance?.requestedModel) ??
      "未知模型"
    );
  }
  return (
    nonEmptyString(provenance?.responseModel) ??
    nonEmptyString(provenance?.requestedModel) ??
    "未知模型"
  );
}

function recordProvider(
  assistant: boolean,
  autoClm: boolean,
  model: string,
  message: Record<string, unknown> | undefined,
  data: Record<string, unknown> | undefined,
  provenance: Record<string, unknown> | undefined,
): string {
  return (
    (assistant ? nonEmptyString(message?.provider) : undefined) ??
    (autoClm ? nonEmptyString(data?.provider) : undefined) ??
    nonEmptyString(provenance?.responseProvider) ??
    nonEmptyString(provenance?.requestedProvider) ??
    deriveProvider(model, "StepCode")
  );
}

/**
 * 解析一份 StepCode session v3 JSONL。损坏行与不完整尾行跳过；没有合法
 * session header 或 session id 时不产出记录。跨文件 first-wins 由 reader 完成。
 */
export function parseStepCodeSession(content: string): UsageRecord[] {
  const entries: StepCodeSessionEntry[] = [];
  for (const line of content.split(/\r?\n/u)) {
    if (line.trim() === "") continue;
    try {
      const entry = JSON.parse(line) as unknown;
      if (isRecord(entry)) entries.push(entry as StepCodeSessionEntry);
    } catch {
      // 与 SessionManager.parseSessionEntryLine 一致：坏行不阻塞其余条目。
    }
  }

  const header = entries[0] as StepCodeSessionHeader | undefined;
  if (!header || header.type !== "session" || !validStepCodeId(header.id)) {
    return [];
  }

  const metadata = sessionMetadata(header, entries);
  const { byUsageEntryId, bySummaryEntryId } = provenanceMaps(entries);
  const records: UsageRecord[] = [];

  for (const [index, entry] of entries.entries()) {
    const picked = stepCodeEntryUsage(entry);
    if (!picked.expected) continue;
    const usage = normalizeStepCodeUsage(picked.raw);
    if (!usage) continue;

    const entryId = typeof entry.id === "string" ? entry.id : `legacy-${index}`;
    const origin = metadata.originsByEntryId.get(entryId) ?? metadata.defaultOrigin;
    const data = isRecord(entry.data) ? entry.data : undefined;
    const message = isRecord(entry.message) ? entry.message : undefined;
    const autoClm = entry.type === "custom" && entry.customType === "step-auto-clm-usage";
    if (autoClm && data?.sessionId !== origin.sessionId) continue;

    const timestamp = entryTimestamp(entry);
    if (timestamp === undefined) continue;

    const candidateProvenance = byUsageEntryId.get(entryId) ?? bySummaryEntryId.get(entryId);
    const provenance =
      candidateProvenance &&
      (typeof candidateProvenance.originSessionId !== "string" ||
        candidateProvenance.originSessionId === origin.sessionId)
        ? candidateProvenance
        : undefined;
    const model = recordModel(picked.assistant, autoClm, message, data, provenance);
    const provider = recordProvider(
      picked.assistant,
      autoClm,
      model,
      message,
      data,
      provenance,
    );
    const durationMs = finiteNonNegativeNumber(provenance?.durationMs);
    const ttftMs = finiteNonNegativeNumber(provenance?.ttftMs);
    const firstTokenMs =
      ttftMs !== undefined && (durationMs === undefined || ttftMs <= durationMs)
        ? ttftMs
        : undefined;
    const requestId = nonEmptyString(provenance?.requestId) ?? entryId;

    records.push({
      id: `stepcode:${origin.sessionId}:${entryId}`,
      requestId,
      sessionId: origin.sessionId,
      harness: "stepcode",
      project: stepCodeProjectLabel(origin.cwd),
      model,
      provider,
      timestamp,
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheCreationTokens: usage.cacheWrite,
      totalTokens: usage.total,
      inputTokenSemantics: "fresh",
      hasTokenUsage: usage.total > 0,
      credits: 0,
      hasCredit: false,
      ...(durationMs === undefined ? {} : { estimatedDurationMs: durationMs }),
      ...(firstTokenMs === undefined ? {} : { firstTokenMs }),
      status: requestStatus(message, data, provenance),
    });
  }

  return records;
}
