import { describe, expect, it } from "vitest";
import type { UsageRecord, UsageResponse, UsageSource } from "@/lib/usage";
import { UsageStore } from "@/lib/usage-store";

const SECRET = "device-secret";

function record(patch: Partial<UsageRecord> = {}): UsageRecord {
  return {
    id: "claude:message-1",
    requestId: "message-1",
    sessionId: "session-1",
    harness: "claude",
    project: "project-a",
    model: "claude-sonnet",
    provider: "Anthropic",
    timestamp: 1_700_000_000_000,
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 3,
    cacheCreationTokens: 4,
    totalTokens: 37,
    inputTokenSemantics: "fresh",
    hasTokenUsage: true,
    credits: 0,
    hasCredit: false,
    status: "success",
    ...patch,
  };
}

function source(patch: Partial<UsageSource> = {}): UsageSource {
  return {
    harness: "claude",
    recordCount: 1,
    scannedFiles: 1,
    skippedFiles: 0,
    source: "/tmp/claude",
    sourceAvailable: true,
    ...patch,
  };
}

function usage(patch: Partial<UsageResponse> = {}): UsageResponse {
  return {
    records: [record()],
    sources: [source()],
    scannedFiles: 1,
    skippedFiles: 0,
    syncedAt: 1_700_000_100_000,
    ...patch,
  };
}

function storeWithBinding(options: { uploadProject?: boolean; secret?: string | null } = {}): UsageStore {
  const store = new UsageStore(":memory:", {
    cloudSecretProvider: () => (options.secret === undefined ? SECRET : options.secret),
  });
  store.cloudSync.upsertBinding({
    accountId: "acc_1",
    installationId: "inst_1",
    deviceId: "dev_1",
    streamId: "str_1",
    accountEmail: "user@example.com",
    accountName: "User",
    deviceName: "Device",
    uploadProject: options.uploadProject ?? false,
  });
  store.cloudSync.setActiveAccount("acc_1");
  return store;
}

describe("UsageStore 云同步 Outbox", () => {
  it("首次快照生成全量 upsert，载荷最小化", () => {
    const store = storeWithBinding();
    store.commitSnapshot(usage(), 100);

    const binding = store.cloudSync.getBinding("acc_1");
    expect(binding?.nextSeq).toBe(2);
    expect(binding?.lastAckSeq).toBe(0);
    const batch = store.cloudSync.getPendingBatch("str_1", 0, 500, 1024 * 1024);
    expect(batch).not.toBeNull();
    expect(batch?.rows).toHaveLength(1);
    const row = batch!.rows[0];
    expect(row.op).toBe("upsert");
    expect(row.payloadJson).not.toContain("message-1");
    expect(row.payloadJson).not.toContain("session-1");
    expect(row.payloadJson).not.toContain("project-a");
    expect(row.payloadJson).toContain("claude-sonnet");
    store.close();
  });

  it("ACK 后清空队列；内容未变化的提交不产生新事件", () => {
    const store = storeWithBinding();
    store.commitSnapshot(usage(), 100);
    store.cloudSync.applyAck("str_1", 1, 200);
    expect(store.cloudSync.countPending("str_1")).toBe(0);
    expect(store.cloudSync.getBinding("acc_1")?.lastAckSeq).toBe(1);

    store.commitSnapshot(usage(), 300);
    expect(store.cloudSync.countPending("str_1")).toBe(0);
    expect(store.cloudSync.getBinding("acc_1")?.nextSeq).toBe(2);
    store.close();
  });

  it("修正、增加与删除只生成对应差异，序号连续", () => {
    const store = storeWithBinding();
    const first = record({ id: "claude:a" });
    const second = record({ id: "claude:b", timestamp: 1_700_000_050_000 });
    store.commitSnapshot(usage({ records: [first, second], sources: [source({ recordCount: 2 })] }), 100);
    store.cloudSync.applyAck("str_1", 2, 200);

    const modified = record({ id: "claude:a", outputTokens: 999, totalTokens: 1016 });
    const added = record({ id: "claude:c", timestamp: 1_700_000_200_000 });
    store.commitSnapshot(
      usage({ records: [modified, added], sources: [source({ recordCount: 2 })] }),
      300,
    );

    const batch = store.cloudSync.getPendingBatch("str_1", 2, 500, 1024 * 1024);
    expect(batch?.fromSeq).toBe(3);
    expect(batch?.toSeq).toBe(5);
    expect(batch?.rows.map((row) => row.op)).toEqual(["upsert", "upsert", "delete"]);
    const deleteRow = batch?.rows[2];
    expect(deleteRow?.recordKey).toMatch(/^[a-f0-9]{64}$/);
    expect(deleteRow?.payloadHash).toMatch(/^[a-f0-9]{64}$/);
    expect(store.cloudSync.getBinding("acc_1")?.nextSeq).toBe(6);
    store.close();
  });

  it("授权项目名后事件包含项目显示名", () => {
    const store = storeWithBinding({ uploadProject: true });
    store.commitSnapshot(usage(), 100);
    const batch = store.cloudSync.getPendingBatch("str_1", 0, 500, 1024 * 1024);
    expect(batch?.rows[0].payloadJson).toContain("project-a");
    store.close();
  });

  it("退出登录的账号不再生成事件", () => {
    const store = storeWithBinding();
    store.cloudSync.setBindingStatus("acc_1", "signed_out", 100);
    store.commitSnapshot(usage(), 200);
    expect(store.cloudSync.countPending("str_1")).toBe(0);
    store.close();
  });

  it("身份秘密缺失时标记需要重新登录但不阻塞本地快照", () => {
    const store = storeWithBinding({ secret: null });
    store.commitSnapshot(usage(), 100);
    expect(store.cloudSync.getBinding("acc_1")?.status).toBe("needs_reauth");
    expect(store.cloudSync.countPending("str_1")).toBe(0);
    expect(store.getSnapshot()?.records).toHaveLength(1);
    store.close();
  });

  it("校准会切到新流并按完整快照重建队列", () => {
    const store = storeWithBinding();
    store.commitSnapshot(usage(), 100);
    store.cloudSync.applyAck("str_1", 1, 200);

    const result = store.resetForCalibration("acc_1", "str_2", "cal_1", 300);
    expect(result.upserts).toBe(1);
    const binding = store.cloudSync.getBinding("acc_1");
    expect(binding?.streamId).toBe("str_2");
    expect(binding?.calibrationId).toBe("cal_1");
    expect(binding?.nextSeq).toBe(2);
    expect(binding?.lastAckSeq).toBe(0);
    expect(store.cloudSync.countPending("str_1")).toBe(0);
    const batch = store.cloudSync.getPendingBatch("str_2", 0, 500, 1024 * 1024);
    expect(batch?.rows).toHaveLength(1);
    expect(batch?.rows[0].op).toBe("upsert");

    store.cloudSync.clearCalibration("acc_1", 400);
    expect(store.cloudSync.getBinding("acc_1")?.calibrationId).toBeNull();
    store.close();
  });
});
