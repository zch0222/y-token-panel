import { describe, expect, it } from "vitest";
import type { UsageRecord, UsageResponse, UsageSource } from "@/lib/usage";
import { UsageStore } from "@/lib/usage-store";
import type { HarnessSyncDelta } from "@/lib/incremental-core";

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

  it("commitDeltas 的云事件序列与全量 commitSnapshot 逐条等价", () => {
    const deltaStore = storeWithBinding();
    const snapshotStore = storeWithBinding();
    const summary = {
      scannedFiles: 3,
      skippedFiles: 0,
      source: "/tmp/claude",
      sourceAvailable: true,
    };
    const outbox = (store: UsageStore) =>
      (store.cloudSync.getPendingBatch("str_1", 0, 10_000, 10_000_000)?.rows ?? []).map(
        (row) => ({
          op: row.op,
          harness: row.harness,
          recordKey: row.recordKey,
          payloadHash: row.payloadHash,
          payloadJson: row.payloadJson,
        }),
      );
    const full = (records: UsageRecord[]) =>
      snapshotStore.commitSnapshot(usage({ records, sources: [source({ recordCount: records.length })] }), 1);

    const a = record({ id: "claude:a" });
    const b = record({ id: "claude:b", timestamp: 1_700_000_050_000 });
    const c = record({ id: "claude:c", timestamp: 1_700_000_100_000 });
    const d = record({ id: "claude:d", timestamp: 1_700_000_200_000 });

    const step = (deltas: HarnessSyncDelta[], records: UsageRecord[]) => {
      deltaStore.commitDeltas(deltas, 1);
      full(records);
      expect(outbox(deltaStore)).toEqual(outbox(snapshotStore));
    };

    // 冷导入。
    step(
      [{
        mode: "replace_source",
        harness: "claude",
        records: [
          { record: a, sourceFile: "/f1" },
          { record: b, sourceFile: "/f1" },
          { record: c, sourceFile: "/f2" },
        ],
        sourceSummary: summary,
        cursors: [],
        resetDedup: true,
      }],
      [a, b, c],
    );
    // 增量新增。
    step(
      [{
        mode: "incremental",
        harness: "claude",
        upserts: [{ record: d, sourceFile: "/f3", overwrite: "if_missing" }],
        deleteSourceFiles: [],
        deleteRecordIds: [],
        sourceSummary: summary,
        changedCursors: [],
        deletedCursorPaths: [],
      }],
      [a, b, c, d],
    );
    // 增量更新。
    const a2 = { ...a, outputTokens: 999, totalTokens: 1016 };
    step(
      [{
        mode: "incremental",
        harness: "claude",
        upserts: [{ record: a2, sourceFile: "/f1", overwrite: "always" }],
        deleteSourceFiles: [],
        deleteRecordIds: [],
        sourceSummary: summary,
        changedCursors: [],
        deletedCursorPaths: [],
      }],
      [a2, b, c, d],
    );
    // 单文件重写：1 条未变 + 1 条改，不产生多余 delete+upsert。
    step(
      [{
        mode: "incremental",
        harness: "claude",
        upserts: [
          { record: a2, sourceFile: "/f1", overwrite: "always" },
          { record: b, sourceFile: "/f1", overwrite: "always" },
        ],
        deleteSourceFiles: ["/f1"],
        deleteRecordIds: [],
        sourceSummary: summary,
        changedCursors: [],
        deletedCursorPaths: [],
      }],
      [a2, b, c, d],
    );
    // 单文件删除。
    step(
      [{
        mode: "incremental",
        harness: "claude",
        upserts: [],
        deleteSourceFiles: ["/f2"],
        deleteRecordIds: [],
        sourceSummary: summary,
        changedCursors: [],
        deletedCursorPaths: [],
      }],
      [a2, b, d],
    );
    // 来源级重建。
    const a3 = { ...a2, outputTokens: 1234, totalTokens: 1251 };
    step(
      [{
        mode: "replace_source",
        harness: "claude",
        records: [
          { record: a3, sourceFile: "/f1" },
          { record: b, sourceFile: "/f1" },
          { record: d, sourceFile: "/f3" },
        ],
        sourceSummary: summary,
        cursors: [],
        resetDedup: true,
      }],
      [a3, b, d],
    );
    deltaStore.close();
    snapshotStore.close();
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
