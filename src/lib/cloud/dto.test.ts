import { describe, expect, it } from "vitest";
import { computeCloudDiff, prepareRecord, projectionKey, recordKeyFor, stableBatchId } from "@/lib/cloud/dto";
import type { UsageRecord } from "@/lib/usage";

function record(patch: Partial<UsageRecord> = {}): UsageRecord {
  return {
    id: "claude:message-1",
    requestId: "request-secret",
    sessionId: "session-secret",
    harness: "claude",
    project: "private-project-path",
    model: "claude-sonnet",
    provider: "Anthropic",
    timestamp: 1_700_000_000_000,
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 3,
    cacheCreationTokens: 4,
    cacheCreation1hTokens: 1,
    totalTokens: 37,
    inputTokenSemantics: "fresh",
    hasTokenUsage: true,
    credits: 1.5,
    hasCredit: true,
    reportedCredits: 1.5,
    billable: true,
    totalCostUsd: 9.99,
    status: "success",
    ...patch,
  };
}

describe("cloud dto", () => {
  it("记录键由设备秘密 keyed hash 生成且稳定", () => {
    const first = recordKeyFor("secret-a", record());
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(recordKeyFor("secret-a", record())).toBe(first);
    expect(recordKeyFor("secret-b", record())).not.toBe(first);
    expect(recordKeyFor("secret-a", record({ id: "claude:message-2" }))).not.toBe(first);
  });

  it("默认载荷不包含请求 ID、会话 ID、路径或本地成本", () => {
    const prepared = prepareRecord(record(), "secret", false);
    const payload = prepared.payload as unknown as Record<string, unknown>;
    expect(payload).not.toHaveProperty("requestId");
    expect(payload).not.toHaveProperty("request_id");
    expect(payload).not.toHaveProperty("sessionId");
    expect(payload).not.toHaveProperty("session_id");
    expect(payload).not.toHaveProperty("id");
    expect(payload).not.toHaveProperty("project");
    expect(payload).not.toHaveProperty("totalCostUsd");
    expect(payload).not.toHaveProperty("inputCostUsd");
    expect(prepared.payloadJson).not.toContain("private-project-path");
    expect(prepared.payloadJson).not.toContain("request-secret");
    expect(prepared.payloadJson).not.toContain("session-secret");
    expect(prepared.payloadJson).not.toContain("9.99");
  });

  it("显式授权后才包含项目显示名", () => {
    const prepared = prepareRecord(record(), "secret", true);
    expect(prepared.payload.project).toBe("private-project-path");
    expect(prepared.payloadJson).toContain("private-project-path");
  });

  it("相同内容不产生事件，变化产生 upsert，缺失产生 delete", () => {
    const secret = "secret";
    const original = record();
    const prepared = prepareRecord(original, secret, false);
    const projection = new Map([
      [
        projectionKey(prepared.harness, prepared.recordKey),
        { payloadHash: prepared.payloadHash, occurredAt: prepared.occurredAt },
      ],
    ]);

    expect(computeCloudDiff([original], projection, secret, false)).toEqual({
      upserts: [],
      deletes: [],
    });

    const changed = record({ outputTokens: 99, totalTokens: 116 });
    const diff = computeCloudDiff([changed], projection, secret, false);
    expect(diff.upserts).toHaveLength(1);
    expect(diff.upserts[0].payload.output_tokens).toBe(99);
    expect(diff.deletes).toHaveLength(0);

    const removed = computeCloudDiff([], projection, secret, false);
    expect(removed.upserts).toHaveLength(0);
    expect(removed.deletes).toHaveLength(1);
    expect(removed.deletes[0].recordKey).toBe(prepared.recordKey);
    expect(removed.deletes[0].payloadHash).toBe(prepared.payloadHash);
    expect(removed.deletes[0].occurredAt).toBe(prepared.occurredAt);
  });

  it("差异按发生时间排序", () => {
    const older = record({ id: "claude:old", timestamp: 1_600_000_000_000 });
    const newer = record({ id: "claude:new", timestamp: 1_700_000_000_000 });
    const diff = computeCloudDiff([newer, older], new Map(), "secret", false);
    expect(diff.upserts.map((event) => event.occurredAt)).toEqual([
      1_600_000_000_000,
      1_700_000_000_000,
    ]);
  });

  it("batch_id 由流、序号和首尾 hash 确定", () => {
    const first = stableBatchId("stream", 1, 10, "hash-a", "hash-b");
    expect(first).toBe(stableBatchId("stream", 1, 10, "hash-a", "hash-b"));
    expect(first).not.toBe(stableBatchId("stream", 1, 10, "hash-a", "hash-c"));
    expect(first).not.toBe(stableBatchId("stream", 2, 10, "hash-a", "hash-b"));
  });
});
