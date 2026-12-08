import { CloudHttpError, type CloudApi } from "@/lib/cloud/api-client";
import type { CloudUploader } from "@/lib/cloud/uploader";
import type { UsageStore } from "@/lib/usage-store";
import type {
  CloudBinding,
  CloudCredentialStore,
  CloudLoginStatus,
  CloudSyncStatus,
  DeviceAuthorizationTokenResponse,
  StoredCloudCredential,
} from "@/lib/cloud/types";

const APP_VERSION = process.env.CLOUD_APP_VERSION ?? "0.1.0";

interface PendingLogin {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  intervalSeconds: number;
  nextPollAt: number;
  error: string | null;
}

export interface CloudSyncServiceOptions {
  store: UsageStore;
  credentials: CloudCredentialStore | null;
  api: CloudApi;
  uploader: CloudUploader;
  enabled?: boolean;
  now?: () => number;
}

function loginIdle(): CloudLoginStatus {
  return {
    state: "idle",
    userCode: null,
    verificationUri: null,
    expiresAt: null,
    intervalSeconds: null,
    error: null,
  };
}

/** 本地云同步编排：设备授权登录、退出、校准和状态聚合。 */
export class CloudSyncService {
  private readonly options: CloudSyncServiceOptions;
  private pending: PendingLogin | null = null;

  constructor(options: CloudSyncServiceOptions) {
    this.options = options;
  }
  private get now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  private get store(): UsageStore {
    return this.options.store;
  }

  private get enabled(): boolean {
    return this.options.enabled ?? process.env.CLOUD_SYNC_ENABLED !== "false";
  }

  getLoginStatus(): CloudLoginStatus {
    if (this.pending === null) {
      if (this.store.cloudSync.getActiveBinding()?.status === "active") {
        return { ...loginIdle(), state: "connected" };
      }
      return loginIdle();
    }
    if (this.pending.expiresAt <= this.now) {
      this.pending = null;
      return { ...loginIdle(), state: "error", error: "设备授权码已过期，请重新发起登录" };
    }
    return {
      state: "pending",
      userCode: this.pending.userCode,
      verificationUri: this.pending.verificationUri,
      expiresAt: this.pending.expiresAt,
      intervalSeconds: this.pending.intervalSeconds,
      error: this.pending.error,
    };
  }

  async startLogin(): Promise<CloudLoginStatus> {
    if (!this.enabled) throw new Error("云同步已通过功能开关关闭");
    if (!this.options.credentials) {
      throw new Error("本地云同步身份文件不可用，请检查 .data/cloud/identity.json");
    }
    const active = this.store.cloudSync.getActiveBinding();
    if (active?.status === "active" && this.options.credentials.get(active.accountId)) {
      return { ...loginIdle(), state: "connected" };
    }
    if (this.pending !== null && this.pending.expiresAt > this.now) {
      return this.getLoginStatus();
    }
    const created = await this.options.api.createDeviceAuthorization({
      installation_id: this.options.credentials.installationId,
      display_name: this.options.credentials.deviceName,
      platform: this.options.credentials.platform,
      app_version: APP_VERSION,
    });
    this.pending = {
      deviceCode: created.device_code,
      userCode: created.user_code,
      verificationUri: created.verification_uri,
      expiresAt: this.now + created.expires_in * 1000,
      intervalSeconds: created.interval,
      nextPollAt: this.now + created.interval * 1000,
      error: null,
    };
    return this.getLoginStatus();
  }

  async pollLogin(): Promise<CloudLoginStatus> {
    if (!this.enabled) {
      this.pending = null;
      return loginIdle();
    }
    const pending = this.pending;
    if (pending === null) return this.getLoginStatus();
    if (pending.expiresAt <= this.now) {
      this.pending = null;
      return { ...loginIdle(), state: "error", error: "设备授权码已过期，请重新发起登录" };
    }
    if (this.now < pending.nextPollAt) return this.getLoginStatus();

    try {
      const response = (await this.options.api.pollDeviceAuthorization(
        pending.deviceCode,
      )) as DeviceAuthorizationTokenResponse;
      this.pending = null;
      await this.completeLogin(response);
      return { ...loginIdle(), state: "connected" };
    } catch (error) {
      if (error instanceof CloudHttpError) {
        if (error.code === "authorization_pending") {
          pending.nextPollAt = this.now + pending.intervalSeconds * 1000;
          pending.error = null;
          return this.getLoginStatus();
        }
        if (error.code === "slow_down") {
          const details = error.details as { interval?: unknown } | undefined;
          const interval =
            typeof details?.interval === "number"
              ? details.interval
              : pending.intervalSeconds + 5;
          pending.intervalSeconds = interval;
          pending.nextPollAt = this.now + interval * 1000;
          pending.error = null;
          return this.getLoginStatus();
        }
        if (error.status >= 400 && error.status < 500) {
          this.pending = null;
          return { ...loginIdle(), state: "error", error: error.message };
        }
      }
      pending.error =
        error instanceof Error ? error.message : "轮询设备授权失败，请稍后重试";
      pending.nextPollAt = this.now + Math.max(pending.intervalSeconds, 5) * 1000;
      return this.getLoginStatus();
    }
  }

  cancelLogin(): CloudLoginStatus {
    this.pending = null;
    return loginIdle();
  }

  private async completeLogin(response: DeviceAuthorizationTokenResponse): Promise<void> {
    const credentials = this.options.credentials;
    if (!credentials) throw new Error("本地云同步身份文件不可用");
    const existing = this.store.cloudSync.getBinding(response.account.id);
    const pendingCount = existing
      ? this.store.cloudSync.countPending(existing.streamId)
      : 0;

    let needsCalibration = false;
    if (existing) {
      if (existing.streamId !== response.stream_id) {
        needsCalibration = true;
      } else if (
        response.stream_last_seq > existing.lastAckSeq &&
        pendingCount === 0
      ) {
        // 服务端有本地未知的已提交事件（本地状态丢失），只能走校准重建。
        needsCalibration = true;
      }
    } else if (response.stream_last_seq > 0 || response.fact_count > 0) {
      // 服务端已有该安装实例的历史事实；新本地库必须通过校准替换，避免双份计数。
      needsCalibration = true;
    }

    credentials.save({
      accountId: response.account.id,
      accountEmail: response.account.email,
      accountName: response.account.display_name,
      deviceId: response.device_id,
      streamId: response.stream_id,
      accessToken: response.access_token,
      accessExpiresAt: response.access_expires_at,
      refreshToken: response.refresh_token,
      refreshExpiresAt: response.refresh_expires_at,
    });

    this.store.cloudSync.upsertBinding(
      {
        accountId: response.account.id,
        installationId: credentials.installationId,
        deviceId: response.device_id,
        streamId: response.stream_id,
        accountEmail: response.account.email,
        accountName: response.account.display_name,
        deviceName: response.device.display_name,
        uploadProject: response.account.upload_project,
        status: needsCalibration ? "needs_calibration" : "active",
      },
      this.now,
    );
    this.store.cloudSync.setActiveAccount(response.account.id);

    if (needsCalibration) {
      try {
        await this.recalibrate("登录时检测到服务端已有历史数据");
      } catch (error) {
        this.store.cloudSync.setBindingStatus(
          response.account.id,
          "needs_calibration",
          this.now,
        );
        const currentStream =
          this.store.cloudSync.getBinding(response.account.id)?.streamId ?? response.stream_id;
        this.store.cloudSync.setSyncError(
          currentStream,
          error instanceof Error ? error.message : String(error),
          null,
          this.now,
        );
      }
    } else {
      this.store.initializeCloudProjection(response.account.id, this.now);
    }
    this.options.uploader.requestFlush();
  }

  async logout(): Promise<CloudSyncStatus> {
    this.pending = null;
    const binding = this.store.cloudSync.getActiveBinding();
    const credentials = this.options.credentials;
    if (binding && credentials) {
      const stored = credentials.get(binding.accountId);
      if (stored && this.enabled) {
        try {
          await this.options.api.logoutDevice(stored.accessToken);
        } catch {
          // 远程不可达时仍然允许本地退出。
        }
      }
      credentials.remove(binding.accountId);
      this.store.cloudSync.setBindingStatus(binding.accountId, "signed_out", this.now);
      this.store.cloudSync.setActiveAccount(null);
    }
    return this.getStatus();
  }

  async retry(): Promise<CloudSyncStatus> {
    if (!this.enabled) return this.getStatus();
    this.options.uploader.resetRetry?.();
    this.options.uploader.requestFlush();
    return this.getStatus();
  }

  async recalibrate(reason = "用户主动重新校准"): Promise<CloudSyncStatus> {
    if (!this.enabled) throw new Error("云同步已通过功能开关关闭");
    const binding = this.store.cloudSync.getActiveBinding();
    if (!binding) throw new Error("当前没有已连接的账号");
    const credential = await this.ensureCredential(binding);
    const started = await this.options.api.startCalibration(credential.accessToken, reason);
    const current = this.store.cloudSync.getBinding(binding.accountId);
    const resumed =
      started.resumed &&
      current?.calibrationId === started.calibration_id &&
      current?.streamId === started.stream_id;
    if (resumed) {
      this.store.initializeCloudProjection(binding.accountId, this.now);
    } else {
      this.store.resetForCalibration(
        binding.accountId,
        started.stream_id,
        started.calibration_id,
        this.now,
      );
    }
    this.store.cloudSync.setBindingStatus(binding.accountId, "active", this.now);
    this.options.uploader.requestFlush();
    return this.getStatus();
  }

  private async ensureCredential(binding: CloudBinding): Promise<StoredCloudCredential> {
    const credentials = this.options.credentials;
    if (!credentials) throw new Error("本地云同步身份文件不可用");
    let stored = credentials.get(binding.accountId);
    if (!stored) {
      this.store.cloudSync.setBindingStatus(binding.accountId, "needs_reauth", this.now);
      throw new Error("设备凭据缺失，请重新登录");
    }
    if (stored.accessExpiresAt - this.now < 60_000) {
      try {
        const refreshed = await this.options.api.refresh(stored.refreshToken);
        stored = {
          ...stored,
          accessToken: refreshed.access_token,
          accessExpiresAt: refreshed.access_expires_at,
          refreshToken: refreshed.refresh_token,
          refreshExpiresAt: refreshed.refresh_expires_at,
        };
        credentials.save(stored);
      } catch (error) {
        if (error instanceof CloudHttpError && (error.status === 401 || error.status === 403)) {
          this.store.cloudSync.setBindingStatus(binding.accountId, "needs_reauth", this.now);
          throw new Error("设备凭据已失效，请重新登录");
        }
        throw error;
      }
    }
    return stored;
  }

  getStatus(): CloudSyncStatus {
    const enabled = this.enabled;
    const credentials = this.options.credentials;
    const binding = this.store.cloudSync.getActiveBinding();
    const state = binding ? this.store.cloudSync.getSyncState(binding.streamId) : null;
    const pendingCount = binding
      ? this.store.cloudSync.countPending(binding.streamId)
      : 0;
    const signedIn = Boolean(
      binding &&
        binding.status !== "signed_out" &&
        credentials &&
        credentials.get(binding.accountId),
    );

    const retryAt = state?.retryAt ?? null;
    let syncState: CloudSyncStatus["state"];
    if (!binding || binding.status === "signed_out") syncState = "signed_out";
    else if (binding.status === "needs_reauth") syncState = "needs_reauth";
    else if (binding.status === "needs_calibration") syncState = "needs_calibration";
    else if (binding.status === "paused") syncState = "paused";
    else if (binding.calibrationId !== null) syncState = "calibrating";
    else if (retryAt !== null && retryAt > this.now) syncState = "offline";
    else if (pendingCount > 0) syncState = "syncing";
    else syncState = "idle";

    return {
      enabled,
      signedIn,
      account: binding
        ? { id: binding.accountId, email: binding.accountEmail, name: binding.accountName }
        : null,
      device: binding
        ? { id: binding.deviceId, name: binding.deviceName, platform: credentials?.platform ?? "" }
        : null,
      state: syncState,
      pendingCount,
      lastSuccessAt: state?.lastSuccessAt ?? null,
      lastError: state?.lastError ?? null,
      retryAt: state?.retryAt ?? null,
      lastLocalCommitAt: this.store.getUsageSyncedAt(),
      uploadProject: binding?.uploadProject ?? false,
      credentialStorage: {
        mode: credentials?.storageMode ?? "file-degraded",
        degraded: true,
      },
      login: this.getLoginStatus(),
    };
  }
}
