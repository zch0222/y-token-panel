import { createHash, createHmac } from "node:crypto";
import type { HarnessId, UsageRecord } from "@/lib/usage";
import {
  toCloudPayload,
  type CloudDeleteEvent,
  type CloudDiff,
  type CloudPreparedRecord,
  type CloudProjectionEntry,
  type CloudUpsertEvent,
  type CloudUsagePayload,
} from "@/lib/cloud/types";

export function projectionKey(harness: string, recordKey: string): string {
  return `${harness}\u0000${recordKey}`;
}

/** 设备秘密只保存在本地；服务端只看到不可逆的记录键。 */
export function recordKeyFor(secret: string, record: Pick<UsageRecord, "harness" | "id">): string {
  return createHmac("sha256", secret)
    .update(`${record.harness}\n${record.id}`)
    .digest("hex");
}

export function hashPayload(payloadJson: string): string {
  return createHash("sha256").update(payloadJson).digest("hex");
}

export function prepareRecord(
  record: UsageRecord,
  secret: string,
  uploadProject: boolean,
): CloudPreparedRecord {
  const payload = toCloudPayload(record, uploadProject);
  const payloadJson = JSON.stringify(payload);
  return {
    harness: record.harness,
    recordKey: recordKeyFor(secret, record),
    occurredAt: record.timestamp,
    payload,
    payloadJson,
    payloadHash: hashPayload(payloadJson),
  };
}

function deletePayload(harness: string, occurredAt: number): CloudUsagePayload {
  return {
    occurred_at: occurredAt,
    harness,
    provider: "",
    model: "",
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    cache_creation_1h_tokens: 0,
    total_tokens: 0,
    input_token_semantics: "fresh",
    has_token_usage: false,
    credits: 0,
    has_credit: false,
    status: "success",
  };
}

/**
 * 快照差异：以 (harness, record_key) 为业务键，比较内容 hash；本地 SQLite 每次
 * 删除重写 usage_records、rowid 全部变化也不会产生多余事件。
 */
export function computeCloudDiff(
  records: UsageRecord[],
  projection: Map<string, CloudProjectionEntry>,
  secret: string,
  uploadProject: boolean,
): CloudDiff {
  const current = new Map<string, CloudPreparedRecord>();
  for (const record of records) {
    const prepared = prepareRecord(record, secret, uploadProject);
    current.set(projectionKey(prepared.harness, prepared.recordKey), prepared);
  }

  const upserts: CloudUpsertEvent[] = [];
  for (const [key, prepared] of current) {
    const existing = projection.get(key);
    if (existing?.payloadHash === prepared.payloadHash) continue;
    upserts.push({ op: "upsert", ...prepared });
  }

  const deletes: CloudDeleteEvent[] = [];
  for (const [key, entry] of projection) {
    if (current.has(key)) continue;
    const separator = key.indexOf("\u0000");
    const harness = separator < 0 ? key : key.slice(0, separator);
    const recordKey = separator < 0 ? "" : key.slice(separator + 1);
    const payload = deletePayload(harness, entry.occurredAt);
    deletes.push({
      op: "delete",
      harness,
      recordKey,
      occurredAt: entry.occurredAt,
      payload,
      payloadJson: JSON.stringify(payload),
      payloadHash: entry.payloadHash,
    });
  }

  const order = (a: { occurredAt: number; harness: string; recordKey: string }, b: typeof a) =>
    a.occurredAt - b.occurredAt ||
    a.harness.localeCompare(b.harness) ||
    a.recordKey.localeCompare(b.recordKey);
  upserts.sort(order);
  deletes.sort(order);
  return { upserts, deletes };
}

export interface CloudDeltaInput {
  /** 本轮本地新增/更新后的最终记录（含保留的历史成本，与落库一致）。 */
  upserts: UsageRecord[];
  deletes: Array<{ harness: HarnessId; id: string; timestamp: number }>;
  /** 来源级整表替换：按来源局部投影与全量 computeCloudDiff 逐事件等价。 */
  replacedHarnesses: Array<{ harness: HarnessId; records: UsageRecord[] }>;
}

/**
 * 增量云同步差异：只查询本轮涉及的 (harness, record_key) 投影，O(变更数)。
 * 与全量 computeCloudDiff 的 payload hash、delete 载荷与排序逐字段一致。
 */
export function computeCloudDelta(
  input: CloudDeltaInput,
  projectionForKeys: (
    harness: HarnessId,
    recordKeys: readonly string[],
  ) => Map<string, CloudProjectionEntry>,
  projectionForHarness: (harness: HarnessId) => Map<string, CloudProjectionEntry>,
  secret: string,
  uploadProject: boolean,
): CloudDiff {
  const upserts: CloudUpsertEvent[] = [];
  const deletes: CloudDeleteEvent[] = [];
  const upsertedKeys = new Set<string>();

  const byHarness = new Map<HarnessId, CloudPreparedRecord[]>();
  for (const record of input.upserts) {
    const prepared = prepareRecord(record, secret, uploadProject);
    const list = byHarness.get(record.harness) ?? [];
    list.push(prepared);
    byHarness.set(record.harness, list);
  }
  for (const [harness, preparedRecords] of byHarness) {
    const projection = projectionForKeys(
      harness,
      preparedRecords.map((prepared) => prepared.recordKey),
    );
    for (const prepared of preparedRecords) {
      const key = projectionKey(prepared.harness, prepared.recordKey);
      upsertedKeys.add(key);
      if (projection.get(prepared.recordKey)?.payloadHash === prepared.payloadHash) continue;
      upserts.push({ op: "upsert", ...prepared });
    }
  }

  const deletesByHarness = new Map<HarnessId, string[]>();
  for (const item of input.deletes) {
    const key = projectionKey(item.harness, recordKeyFor(secret, item));
    if (upsertedKeys.has(key)) continue;
    const list = deletesByHarness.get(item.harness) ?? [];
    list.push(item.id);
    deletesByHarness.set(item.harness, list);
  }
  for (const [harness, ids] of deletesByHarness) {
    const projection = projectionForKeys(harness, ids.map((id) => recordKeyFor(secret, { harness, id })));
    for (const id of ids) {
      const recordKey = recordKeyFor(secret, { harness, id });
      const entry = projection.get(recordKey);
      if (!entry) continue;
      const payload = deletePayload(harness, entry.occurredAt);
      deletes.push({
        op: "delete",
        harness,
        recordKey,
        occurredAt: entry.occurredAt,
        payload,
        payloadJson: JSON.stringify(payload),
        payloadHash: entry.payloadHash,
      });
    }
  }

  for (const replaced of input.replacedHarnesses) {
    const diff = computeCloudDiff(
      replaced.records,
      projectionForHarness(replaced.harness),
      secret,
      uploadProject,
    );
    upserts.push(...diff.upserts);
    deletes.push(...diff.deletes);
  }

  const order = (a: { occurredAt: number; harness: string; recordKey: string }, b: typeof a) =>
    a.occurredAt - b.occurredAt ||
    a.harness.localeCompare(b.harness) ||
    a.recordKey.localeCompare(b.recordKey);
  upserts.sort(order);
  deletes.sort(order);
  return { upserts, deletes };
}

/** 同一批重试必须使用相同 batch_id；由流、序号区间和首尾内容 hash 确定。 */
export function stableBatchId(
  streamId: string,
  fromSeq: number,
  toSeq: number,
  firstHash: string,
  lastHash: string,
): string {
  const digest = createHash("sha256")
    .update(`${streamId}|${fromSeq}|${toSeq}|${firstHash}|${lastHash}`)
    .digest("hex");
  return `b_${digest.slice(0, 40)}`;
}
