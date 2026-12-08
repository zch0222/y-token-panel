import { createHash, createHmac } from "node:crypto";
import type { UsageRecord } from "@/lib/usage";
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
