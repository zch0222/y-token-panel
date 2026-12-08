import { describe, expect, it } from "vitest";
import type {
  CalibrationCompleteResponse,
  CalibrationStartResponse,
  CloudBatchAck,
  CloudCredentialStore,
  HeartbeatResponse,
  StoredCloudCredential,
} from "@/lib/cloud/types";
import type { CloudApi } from "@/lib/cloud/api-client";
import { CloudHttpError } from "@/lib/cloud/api-client";
import { CloudUploader } from "@/lib/cloud/uploader";
import type { UsageRecord, UsageResponse, UsageSource } from "@/lib/usage";
import { UsageStore } from "@/lib/usage-store";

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

function source(): UsageSource {
  return {
    harness: "claude",
    recordCount: 2,
    scannedFiles: 1,
    skippedFiles: 0,
    source: "/tmp/claude",
    sourceAvailable: true,
  };
}

function usage(): UsageResponse {
  return {
    records: [record({ id: "claude:a" }), record({ id: "claude:b" })],
    sources: [source()],
    scannedFiles: 1,
    skippedFiles: 0,
    syncedAt: 1_700_000_100_000,
  };
}

class MemoryCredentials implements CloudCredentialStore {
  readonly installationId = "inst_1";
  readonly deviceName = "Device";
  readonly platform = "win32";
  readonly storageMode = "file" as const;
  private credential: StoredCloudCredential | null;

  constructor() {
    this.credential = {
      accountId: "acc_1",
      accountEmail: "user@example.com",
      accountName: "User",
      deviceId: "dev_1",
      streamId: "str_1",
      accessToken: "access-1",
      accessExpiresAt: 10_000_000,
      refreshToken: "refresh-1",
      refreshExpiresAt: 20_000_000,
    };
  }

  get(accountId: string): StoredCloudCredential | null {
    return this.credential?.accountId === accountId ? this.credential : null;
  }

  save(credential: StoredCloudCredential): void {
    this.credential = credential;
  }

  remove(): void {
    this.credential = null;
  }

  deviceSecret(): string {
    return "secret";
  }
}

interface BatchBody {
  protocol_version: number;
  stream_id: string;
  batch_id: string;
  calibration_id?: string;
  from_seq: number;
  to_seq: number;
  events: Array<Record<string, unknown>>;
}

interface FakeApiOptions {
  postBatch?: (token: string, body: BatchBody) => Promise<CloudBatchAck>;
  refresh?: (token: string) => Promise<{
    access_token: string;
    access_expires_at: number;
    refresh_token: string;
    refresh_expires_at: number;
  }>;
  heartbeat?: (token: string, body: unknown) => Promise<HeartbeatResponse>;
}

class FakeApi implements CloudApi {
  batches: Array<{ token: string; body: BatchBody }> = [];
  refreshes = 0;
  heartbeats = 0;
  heartbeatBodies: Array<Record<string, unknown>> = [];
  completions: string[] = [];
  options: FakeApiOptions;

  constructor(options: FakeApiOptions = {}) {
    this.options = options;
  }

  async postBatch(token: string, body: BatchBody): Promise<CloudBatchAck> {
    this.batches.push({ token, body });
    if (this.options.postBatch) return this.options.postBatch(token, body);
    return {
      protocol_version: 1,
      last_seq: body.to_seq,
      account_revision: 1,
      received_at: 1_000,
      duplicate: false,
    };
  }

  async refresh(refreshToken: string) {
    this.refreshes += 1;
    if (this.options.refresh) return this.options.refresh(refreshToken);
    return {
      access_token: "access-2",
      access_expires_at: 10_000_000,
      refresh_token: "refresh-2",
      refresh_expires_at: 20_000_000,
    };
  }

  async heartbeat(token: string, body: unknown): Promise<HeartbeatResponse> {
    this.heartbeats += 1;
    this.heartbeatBodies.push((body ?? {}) as Record<string, unknown>);
    if (this.options.heartbeat) return this.options.heartbeat(token, body);
    return { server_time: 1_000, account_revision: 1, upload_project: false };
  }

  async completeCalibration(): Promise<CalibrationCompleteResponse> {
    this.completions.push("complete");
    return { ok: true, stream_id: "str_1", records: 0, account_revision: 2 };
  }

  async createDeviceAuthorization(): Promise<never> {
    throw new Error("not used");
  }
  async pollDeviceAuthorization(): Promise<never> {
    throw new Error("not used");
  }
  async startCalibration(): Promise<CalibrationStartResponse> {
    throw new Error("not used");
  }
  async abortCalibration(): Promise<void> {
    throw new Error("not used");
  }
  async logoutDevice(): Promise<void> {
    throw new Error("not used");
  }
}

function setup(
  api = new FakeApi(),
  now = 1_000,
  maxBatchEvents?: number,
  enabled?: boolean,
) {
  const store = new UsageStore(":memory:", { cloudSecretProvider: () => "secret" });
  store.cloudSync.upsertBinding({
    accountId: "acc_1",
    installationId: "inst_1",
    deviceId: "dev_1",
    streamId: "str_1",
    accountEmail: "user@example.com",
    accountName: "User",
    deviceName: "Device",
    uploadProject: false,
  });
  store.cloudSync.setActiveAccount("acc_1");
  store.commitSnapshot(usage(), 100);
  const credentials = new MemoryCredentials();
  const clock = { value: now };
  const uploader = new CloudUploader({
    store,
    credentials,
    api,
    appVersion: "test",
    now: () => clock.value,
    random: () => 0,
    logger: () => undefined,
    ...(maxBatchEvents === undefined ? {} : { maxBatchEvents }),
    ...(enabled === undefined ? {} : { enabled }),
  });
  return { store, credentials, uploader, clock };
}

describe("CloudUploader", () => {
  it("未登录时不发起任何远程请求", async () => {
    const api = new FakeApi();
    const store = new UsageStore(":memory:", { cloudSecretProvider: () => "secret" });
    store.commitSnapshot(usage(), 100);
    const credentials = new MemoryCredentials();
    const uploader = new CloudUploader({
      store,
      credentials,
      api,
      appVersion: "test",
      logger: () => undefined,
    });
    await uploader.flush();
    expect(api.batches).toHaveLength(0);
    expect(api.heartbeats).toBe(0);
    store.close();
  });

  it("功能开关关闭时不发起任何远程请求", async () => {
    const api = new FakeApi();
    const { store, uploader } = setup(api, 1_000, undefined, false);
    await uploader.flush();
    uploader.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.batches).toHaveLength(0);
    expect(api.heartbeats).toBe(0);
    expect(store.cloudSync.countPending("str_1")).toBe(2);
    uploader.stop();
    store.close();
  });

  it("按序上报并只在 ACK 后删除 Outbox", async () => {
    const api = new FakeApi();
    const { store, uploader } = setup(api);
    await uploader.flush();

    expect(api.batches).toHaveLength(1);
    const body = api.batches[0].body;
    expect(body.protocol_version).toBe(1);
    expect(body.from_seq).toBe(1);
    expect(body.to_seq).toBe(2);
    expect(body.events).toHaveLength(2);
    expect(body.events[0].record_key).toMatch(/^[a-f0-9]{64}$/);
    expect(body.events[0].request_id).toBeUndefined();
    expect(store.cloudSync.countPending("str_1")).toBe(0);
    expect(store.cloudSync.getBinding("acc_1")?.lastAckSeq).toBe(2);
    expect(store.cloudSync.getSyncState("str_1")?.lastSuccessAt).toBe(1_000);
    store.close();
  });

  it("初始同步中发送 initial_sync=true，排空后补发 false", async () => {
    const api = new FakeApi();
    const { store, uploader } = setup(api);
    await uploader.flush();

    expect(api.heartbeatBodies.length).toBeGreaterThanOrEqual(2);
    expect(api.heartbeatBodies[0].initial_sync).toBe(true);
    expect(api.heartbeatBodies.at(-1)?.initial_sync).toBe(false);
    store.close();
  });

  it("访问凭据过期时刷新一次并重放原批次", async () => {
    let first = true;
    const api = new FakeApi({
      postBatch: async (_token, body) => {
        if (first) {
          first = false;
          throw new CloudHttpError(401, "invalid_token", "expired");
        }
        return {
          protocol_version: 1,
          last_seq: body.to_seq,
          account_revision: 2,
          received_at: 1_000,
          duplicate: false,
        };
      },
    });
    const { store, credentials, uploader } = setup(api);
    await uploader.flush();

    expect(api.refreshes).toBe(1);
    expect(credentials.get("acc_1")?.accessToken).toBe("access-2");
    expect(api.batches).toHaveLength(2);
    expect(api.batches[1].token).toBe("access-2");
    expect(store.cloudSync.countPending("str_1")).toBe(0);
    store.close();
  });

  it("409 校准要求停止自动重试并标记状态", async () => {
    const api = new FakeApi({
      postBatch: async () => {
        throw new CloudHttpError(409, "calibration_required", "需要校准");
      },
    });
    const { store, uploader } = setup(api);
    await uploader.flush();

    expect(store.cloudSync.getBinding("acc_1")?.status).toBe("needs_calibration");
    expect(store.cloudSync.countPending("str_1")).toBe(2);
    expect(store.cloudSync.getSyncState("str_1")?.lastError).toContain("需要校准");
    store.close();
  });

  it("413 将批次减半后继续上报", async () => {
    let rejected = false;
    const api = new FakeApi({
      postBatch: async (_token, body) => {
        if (!rejected && body.events.length > 1) {
          rejected = true;
          throw new CloudHttpError(413, "payload_too_large", "too large");
        }
        return {
          protocol_version: 1,
          last_seq: body.to_seq,
          account_revision: 1,
          received_at: 1_000,
          duplicate: false,
        };
      },
    });
    const { store, uploader } = setup(api, 1_000, 2);
    await uploader.flush();
    expect(api.batches[0].body.events).toHaveLength(2);
    expect(api.batches[1].body.events).toHaveLength(1);
    expect(api.batches[2].body.events).toHaveLength(1);
    expect(store.cloudSync.countPending("str_1")).toBe(0);
    expect(store.cloudSync.getBinding("acc_1")?.lastAckSeq).toBe(2);
    store.close();
  });

  it("429 遵守 Retry-After 且退避期内不再请求", async () => {
    let calls = 0;
    const api = new FakeApi({
      postBatch: async () => {
        calls += 1;
        throw new CloudHttpError(429, "rate_limited", "slow down", { retryAfterMs: 5_000 });
      },
    });
    const { store, uploader, clock } = setup(api);
    await uploader.flush();
    expect(calls).toBe(1);
    expect(store.cloudSync.getSyncState("str_1")?.retryAt).toBe(1_000 + 5_000);

    await uploader.flush();
    expect(calls).toBe(1);

    clock.value = 6_001;
    await uploader.flush();
    expect(calls).toBe(2);
    store.close();
  });

  it("队列清空后完成校准会话", async () => {
    const api = new FakeApi();
    const { store, uploader } = setup(api);
    store.cloudSync.updateBinding("acc_1", { calibrationId: "cal_1" }, 1_000);
    // 先清空已有队列，模拟校准批次已经全部 ACK。
    store.cloudSync.applyAck("str_1", 2, 1_000);

    await uploader.flush();
    expect(api.completions).toHaveLength(1);
    expect(store.cloudSync.getBinding("acc_1")?.calibrationId).toBeNull();
    store.close();
  });

  it("心跳返回项目授权变化时重算投影并上报项目名", async () => {
    const api = new FakeApi({
      heartbeat: async () => ({
        server_time: 1_000,
        account_revision: 1,
        upload_project: true,
      }),
    });
    const { store, uploader } = setup(api);
    await uploader.flush();

    expect(store.cloudSync.getBinding("acc_1")?.uploadProject).toBe(true);
    const allEvents = api.batches.flatMap((batch) => batch.body.events);
    expect(allEvents.some((event) => event.project === "project-a")).toBe(true);
    store.close();
  });
});
