import { describe, expect, it } from "vitest";
import { CloudHttpError, type CloudApi } from "@/lib/cloud/api-client";
import { CloudSyncService } from "@/lib/cloud/service";
import type { CloudUploader } from "@/lib/cloud/uploader";
import type {
  CalibrationCompleteResponse,
  CalibrationStartResponse,
  CloudBatchAck,
  CloudCredentialStore,
  DeviceAuthorizationTokenResponse,
  HeartbeatResponse,
  StoredCloudCredential,
} from "@/lib/cloud/types";
import type { UsageRecord, UsageResponse, UsageSource } from "@/lib/usage";
import { UsageStore } from "@/lib/usage-store";

function record(): UsageRecord {
  return {
    id: "claude:a",
    requestId: "message-a",
    sessionId: "session-a",
    harness: "claude",
    project: "project-a",
    model: "claude-sonnet",
    provider: "Anthropic",
    timestamp: 1_700_000_000_000,
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 30,
    inputTokenSemantics: "fresh",
    hasTokenUsage: true,
    credits: 0,
    hasCredit: false,
    status: "success",
  };
}

const SOURCE: UsageSource = {
  harness: "claude",
  recordCount: 1,
  scannedFiles: 1,
  skippedFiles: 0,
  source: "/tmp/claude",
  sourceAvailable: true,
};

const USAGE: UsageResponse = {
  records: [record()],
  sources: [SOURCE],
  scannedFiles: 1,
  skippedFiles: 0,
  syncedAt: 1_700_000_100_000,
};

class MemoryCredentials implements CloudCredentialStore {
  readonly installationId = "inst_1";
  readonly deviceName = "Device";
  readonly platform = "win32";
  readonly storageMode = "file" as const;
  private credential: StoredCloudCredential | null = null;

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

function tokenResponse(overrides: Partial<DeviceAuthorizationTokenResponse> = {}): DeviceAuthorizationTokenResponse {
  return {
    device_id: "dev_1",
    stream_id: "str_1",
    stream_last_seq: 0,
    fact_count: 0,
    device: { id: "dev_1", display_name: "Device", platform: "win32" },
    account: {
      id: "acc_1",
      email: "user@example.com",
      display_name: "User",
      timezone: "UTC",
      upload_project: false,
      usage_revision: 0,
    },
    access_token: "access-1",
    access_expires_at: 10_000_000,
    refresh_token: "refresh-1",
    refresh_expires_at: 20_000_000,
    ...overrides,
  };
}

class FakeApi implements CloudApi {
  pollResponse: DeviceAuthorizationTokenResponse = tokenResponse();
  pollError: Error | null = null;
  calibration = { calibration_id: "cal_1", stream_id: "str_2", last_seq: 0, resumed: false };
  loggedOut = false;

  async createDeviceAuthorization() {
    return {
      device_code: "device-code",
      user_code: "ABCD-EFGH",
      verification_uri: "http://cloud/#/authorize?code=ABCD-EFGH",
      expires_in: 600,
      interval: 5,
    };
  }

  async pollDeviceAuthorization(): Promise<DeviceAuthorizationTokenResponse> {
    if (this.pollError) throw this.pollError;
    return this.pollResponse;
  }

  async refresh() {
    return {
      access_token: "access-refreshed",
      access_expires_at: 10_000_000,
      refresh_token: "refresh-refreshed",
      refresh_expires_at: 20_000_000,
    };
  }

  async heartbeat(): Promise<HeartbeatResponse> {
    return { server_time: 1_000, account_revision: 0, upload_project: false };
  }

  async postBatch(): Promise<CloudBatchAck> {
    throw new Error("not used");
  }

  async startCalibration(): Promise<CalibrationStartResponse> {
    return this.calibration;
  }

  async completeCalibration(): Promise<CalibrationCompleteResponse> {
    return { ok: true, stream_id: "str_2", records: 0, account_revision: 1 };
  }

  async abortCalibration(): Promise<void> {
    throw new Error("not used");
  }

  async logoutDevice(): Promise<void> {
    this.loggedOut = true;
  }
}

function setup(api = new FakeApi(), enabled?: boolean) {
  const store = new UsageStore(":memory:", { cloudSecretProvider: () => "secret" });
  store.commitSnapshot(USAGE, 100);
  const credentials = new MemoryCredentials();
  const uploader = {
    requestFlush: () => undefined,
    resetRetry: () => undefined,
  } as unknown as CloudUploader;
  const clock = { value: 1_000 };
  const service = new CloudSyncService({
    store,
    credentials,
    api,
    uploader,
    now: () => clock.value,
    ...(enabled === undefined ? {} : { enabled }),
  });
  return { store, credentials, service, clock, api };
}

describe("CloudSyncService", () => {
  it("功能开关关闭时拒绝发起登录并返回 enabled=false", async () => {
    const { service } = setup(new FakeApi(), false);
    await expect(service.startLogin()).rejects.toThrow("功能开关关闭");
    expect(service.getStatus().enabled).toBe(false);
  });

  it("发起设备授权并等待确认", async () => {
    const { service } = setup();
    const started = await service.startLogin();
    expect(started.state).toBe("pending");
    expect(started.userCode).toBe("ABCD-EFGH");
    expect(started.verificationUri).toContain("authorize");
  });

  it("轮询 pending 时保持等待，批准后建立绑定并排入全量快照", async () => {
    const api = new FakeApi();
    api.pollError = new CloudHttpError(400, "authorization_pending", "waiting", {
      details: { interval: 5 },
    });
    const { store, credentials, service, clock } = setup(api);
    await service.startLogin();

    clock.value = 6_000;
    const pending = await service.pollLogin();
    expect(pending.state).toBe("pending");

    api.pollError = null;
    clock.value = 11_000;
    const connected = await service.pollLogin();
    expect(connected.state).toBe("connected");
    expect(store.cloudSync.getBinding("acc_1")?.status).toBe("active");
    expect(store.cloudSync.getActiveAccountId()).toBe("acc_1");
    expect(credentials.get("acc_1")?.accessToken).toBe("access-1");
    expect(store.cloudSync.countPending("str_1")).toBe(1);
    store.close();
  });

  it("服务端已有历史事实时登录自动进入校准", async () => {
    const api = new FakeApi();
    api.pollResponse = tokenResponse({ stream_last_seq: 10, fact_count: 10 });
    const { store, service, clock } = setup(api);
    await service.startLogin();
    clock.value = 6_000;
    const connected = await service.pollLogin();
    expect(connected.state).toBe("connected");

    const binding = store.cloudSync.getBinding("acc_1");
    expect(binding?.streamId).toBe("str_2");
    expect(binding?.calibrationId).toBe("cal_1");
    expect(binding?.status).toBe("active");
    expect(store.cloudSync.countPending("str_2")).toBe(1);
    store.close();
  });

  it("退出登录撤销凭据但保留本地队列与投影", async () => {
    const api = new FakeApi();
    const { store, credentials, service, clock } = setup(api);
    await service.startLogin();
    clock.value = 6_000;
    await service.pollLogin();
    const pendingBefore = store.cloudSync.countPending("str_1");

    const status = await service.logout();
    expect(api.loggedOut).toBe(true);
    expect(credentials.get("acc_1")).toBeNull();
    expect(status.signedIn).toBe(false);
    expect(store.cloudSync.getBinding("acc_1")?.status).toBe("signed_out");
    expect(store.cloudSync.getActiveAccountId()).toBeNull();
    expect(store.cloudSync.countPending("str_1")).toBe(pendingBefore);
    store.close();
  });

  it("重新校准切换到服务端新流并重置序号", async () => {
    const api = new FakeApi();
    const { store, credentials, service, clock } = setup(api);
    await service.startLogin();
    clock.value = 6_000;
    await service.pollLogin();
    store.cloudSync.applyAck("str_1", 1, 7_000);

    const status = await service.recalibrate("test");
    expect(status.state).toBe("calibrating");
    const binding = store.cloudSync.getBinding("acc_1");
    expect(binding?.streamId).toBe("str_2");
    expect(binding?.nextSeq).toBe(2);
    expect(binding?.lastAckSeq).toBe(0);
    expect(binding?.calibrationId).toBe("cal_1");
    expect(credentials.get("acc_1")?.accessToken).toBe("access-1");
    store.close();
  });
});
