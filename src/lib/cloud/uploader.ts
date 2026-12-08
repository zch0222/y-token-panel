import { CloudHttpError, type CloudApi } from "@/lib/cloud/api-client";
import { stableBatchId } from "@/lib/cloud/dto";
import type { CloudSyncRepository } from "@/lib/cloud/store";
import {
  CLOUD_MAX_BATCH_BYTES,
  CLOUD_MAX_BATCH_EVENTS,
  CLOUD_PROTOCOL_VERSION,
  type CloudBatch,
  type CloudBinding,
  type CloudCredentialStore,
  type StoredCloudCredential,
} from "@/lib/cloud/types";

export interface CloudUploadStore {
  cloudSync: CloudSyncRepository;
  initializeCloudProjection(
    accountId: string,
    now?: number,
  ): { upserts: number; deletes: number };
  getUsageSyncedAt(): number | null;
}

export interface CloudUploaderOptions {
  store: CloudUploadStore;
  credentials: CloudCredentialStore;
  api: CloudApi;
  appVersion: string;
  logger?: (event: string, meta?: Record<string, unknown>) => void;
  now?: () => number;
  random?: () => number;
  intervalMs?: number;
  heartbeatIntervalMs?: number;
  maxBatchEvents?: number;
  maxBatchBytes?: number;
  enabled?: boolean;
}

type SendOutcome = "stop" | "retry" | { credential: StoredCloudCredential };

const CALIBRATION_CODES = new Set([
  "calibration_required",
  "sequence_gap",
  "sequence_conflict",
  "unknown_stream",
  "invalid_stream_state",
  "batch_conflict",
  "invalid_calibration",
]);

/**
 * 单并发上报器：只读取本地 Outbox，远程超时/限流不会阻塞扫描和本地页面。
 * 每个设备流严格按 seq 顺序发送；只有收到 ACK 才推进 last_ack_seq。
 */
export class CloudUploader {
  private readonly options: Required<
    Pick<
      CloudUploaderOptions,
      | "logger"
      | "now"
      | "random"
      | "intervalMs"
      | "heartbeatIntervalMs"
      | "maxBatchEvents"
      | "maxBatchBytes"
    >
  > &
    CloudUploaderOptions;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private requested = false;
  private stopped = false;
  private retryAt = 0;
  private backoffMs = 0;
  private batchEvents: number;
  private batchBytes: number;
  private lastHeartbeatAt = Number.NEGATIVE_INFINITY;
  private lastHeartbeatInitialSync: boolean | null = null;
  private readonly enabled: boolean;
  private refreshPromise: Promise<StoredCloudCredential | null> | null = null;

  constructor(options: CloudUploaderOptions) {
    this.options = {
      logger: (event, meta) => console.info(`[cloud] ${event}`, meta ?? ""),
      now: () => Date.now(),
      random: Math.random,
      intervalMs: 5_000,
      heartbeatIntervalMs: 60_000,
      maxBatchEvents: CLOUD_MAX_BATCH_EVENTS,
      maxBatchBytes: CLOUD_MAX_BATCH_BYTES,
      ...options,
    };
    this.batchEvents = this.options.maxBatchEvents;
    this.batchBytes = this.options.maxBatchBytes;
    this.enabled = this.options.enabled ?? process.env.CLOUD_SYNC_ENABLED !== "false";
  }

  start(): void {
    if (!this.enabled) return;
    if (this.timer !== null) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.flush();
    }, this.options.intervalMs);
    this.timer.unref?.();
    void this.flush();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  requestFlush(): void {
    void this.flush();
  }

  resetRetry(): void {
    this.retryAt = 0;
    this.backoffMs = 0;
  }

  async flush(): Promise<void> {
    if (!this.enabled || this.stopped) return;
    if (this.running) {
      this.requested = true;
      return;
    }
    this.running = true;
    try {
      await this.runOnce();
    } catch (error) {
      this.log("uploader_error", {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.running = false;
      if (this.requested) {
        this.requested = false;
        setTimeout(() => void this.flush(), 0);
      }
    }
  }

  private async runOnce(): Promise<void> {
    const now = this.options.now();
    const binding = this.options.store.cloudSync.getActiveBinding();
    if (!binding || binding.status !== "active") return;
    if (this.retryAt === 0) {
      const persisted = this.options.store.cloudSync.getSyncState(binding.streamId)?.retryAt;
      if (persisted !== null && persisted !== undefined) this.retryAt = persisted;
    }
    if (now < this.retryAt) return;

    const stored = this.options.credentials.get(binding.accountId);
    if (!stored) {
      this.options.store.cloudSync.setBindingStatus(binding.accountId, "needs_reauth", now);
      return;
    }
    let credential = stored;
    if (credential.accessExpiresAt - now < 60_000) {
      const refreshed = await this.refreshCredential(binding.accountId, credential);
      if (!refreshed) return;
      credential = refreshed;
    }
    await this.maybeHeartbeat(binding, credential, now);
    await this.drain(credential);
    // 队列刚排空时补一次心跳，让网页尽快结束“初始同步中”状态。
    const fresh = this.options.store.cloudSync.getActiveBinding();
    if (
      fresh &&
      fresh.status === "active" &&
      this.lastHeartbeatInitialSync === true &&
      this.options.store.cloudSync.countPending(fresh.streamId) === 0
    ) {
      this.lastHeartbeatAt = Number.NEGATIVE_INFINITY;
      await this.maybeHeartbeat(fresh, credential, this.options.now());
    }
  }

  private async drain(credential: StoredCloudCredential): Promise<void> {
    for (let round = 0; round < 200; round += 1) {
      const binding = this.options.store.cloudSync.getActiveBinding();
      if (!binding || binding.status !== "active") return;
      const batch = this.options.store.cloudSync.getPendingBatch(
        binding.streamId,
        binding.lastAckSeq,
        this.batchEvents,
        this.batchBytes,
      );
      if (batch === null) {
        if (binding.calibrationId !== null) {
          await this.completeCalibration(binding, credential);
        }
        return;
      }
      const outcome = await this.sendBatch(binding, credential, batch);
      if (outcome === "stop") return;
      if (outcome === "retry") continue;
      credential = outcome.credential;
    }
    this.log("drain_round_limit", {});
  }

  private async sendBatch(
    binding: CloudBinding,
    initialCredential: StoredCloudCredential,
    batch: CloudBatch,
  ): Promise<SendOutcome> {
    let credential = initialCredential;
    const first = batch.rows[0];
    const last = batch.rows[batch.rows.length - 1];
    const batchId = stableBatchId(
      binding.streamId,
      batch.fromSeq,
      batch.toSeq,
      first.payloadHash,
      last.payloadHash,
    );
    const body = {
      protocol_version: CLOUD_PROTOCOL_VERSION,
      stream_id: binding.streamId,
      batch_id: batchId,
      ...(binding.calibrationId === null ? {} : { calibration_id: binding.calibrationId }),
      from_seq: batch.fromSeq,
      to_seq: batch.toSeq,
      events: batch.rows.map((row) => ({
        seq: row.seq,
        op: row.op,
        record_key: row.recordKey,
        payload_hash: row.payloadHash,
        ...(JSON.parse(row.payloadJson) as Record<string, unknown>),
      })),
    };

    let refreshed = false;
    for (;;) {
      try {
        const ack = await this.options.api.postBatch(credential.accessToken, body);
        const now = this.options.now();
        this.options.store.cloudSync.applyAck(binding.streamId, ack.last_seq, now);
        this.resetBackoff();
        this.log("batch_acked", {
          from_seq: batch.fromSeq,
          to_seq: ack.last_seq,
          duplicate: ack.duplicate,
        });
        return { credential };
      } catch (error) {
        if (!(error instanceof CloudHttpError)) {
          this.fail(error);
          return "stop";
        }
        if (error.status === 401 && !refreshed) {
          refreshed = true;
          const next = await this.refreshCredential(binding.accountId, credential);
          if (!next) return "stop";
          credential = next;
          continue;
        }
        if (error.status === 403) {
          this.options.store.cloudSync.setBindingStatus(
            binding.accountId,
            "needs_reauth",
            this.options.now(),
          );
          this.log("device_revoked", {});
          return "stop";
        }
        if (error.status === 413) {
          if (this.batchEvents <= 1 && this.batchBytes <= 64 * 1024) {
            this.pause(binding, error.message);
            return "stop";
          }
          this.batchEvents = Math.max(1, Math.floor(this.batchEvents / 2));
          this.batchBytes = Math.max(64 * 1024, Math.floor(this.batchBytes / 2));
          this.log("batch_shrunk", {
            max_events: this.batchEvents,
            max_bytes: this.batchBytes,
          });
          return "retry";
        }
        if (error.status === 409) {
          if (CALIBRATION_CODES.has(error.code)) {
            this.options.store.cloudSync.setBindingStatus(
              binding.accountId,
              "needs_calibration",
              this.options.now(),
            );
            this.options.store.cloudSync.setSyncError(
              binding.streamId,
              `需要校准：${error.message}`,
              null,
              this.options.now(),
            );
            this.log("calibration_required", { code: error.code });
            return "stop";
          }
        }
        if (error.status === 422) {
          this.pause(binding, error.message);
          return "stop";
        }
        if (error.status === 429) {
          this.fail(error, error.retryAfterMs ?? 60_000);
          return "stop";
        }
        this.fail(error);
        return "stop";
      }
    }
  }

  private async maybeHeartbeat(
    binding: CloudBinding,
    credential: StoredCloudCredential,
    now: number,
  ): Promise<void> {
    if (now - this.lastHeartbeatAt < this.options.heartbeatIntervalMs) return;
    this.lastHeartbeatAt = now;
    try {
      const pendingCount = this.options.store.cloudSync.countPending(binding.streamId);
      const result = await this.options.api.heartbeat(credential.accessToken, {
        app_version: this.options.appVersion,
        pending_count: pendingCount,
        last_local_commit_at: this.options.store.getUsageSyncedAt(),
        initial_sync: pendingCount > 0,
      });
      this.lastHeartbeatInitialSync = pendingCount > 0;
      if (result.upload_project !== binding.uploadProject) {
        this.options.store.cloudSync.setUploadProject(
          binding.accountId,
          result.upload_project,
          this.options.now(),
        );
        // 授权开关变化会改变所有事件的 payload hash，立即重算一次投影。
        this.options.store.initializeCloudProjection(binding.accountId, this.options.now());
      }
    } catch (error) {
      this.log("heartbeat_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async completeCalibration(
    binding: CloudBinding,
    credential: StoredCloudCredential,
  ): Promise<void> {
    const fresh = this.options.store.cloudSync.getBinding(binding.accountId);
    if (!fresh || fresh.calibrationId === null) return;
    if (this.options.store.cloudSync.countPending(fresh.streamId) > 0) return;
    try {
      await this.options.api.completeCalibration(
        credential.accessToken,
        fresh.calibrationId,
      );
      this.options.store.cloudSync.clearCalibration(fresh.accountId, this.options.now());
      this.log("calibration_completed", { account_id: fresh.accountId });
    } catch (error) {
      if (error instanceof CloudHttpError && error.status === 401) {
        const next = await this.refreshCredential(binding.accountId, credential);
        if (next) {
          try {
            await this.options.api.completeCalibration(next.accessToken, fresh.calibrationId);
            this.options.store.cloudSync.clearCalibration(fresh.accountId, this.options.now());
            return;
          } catch (retryError) {
            error = retryError;
          }
        } else {
          return;
        }
      }
      if (error instanceof CloudHttpError && error.status === 409) {
        this.options.store.cloudSync.setBindingStatus(
          binding.accountId,
          "needs_calibration",
          this.options.now(),
        );
        this.options.store.cloudSync.setSyncError(
          fresh.streamId,
          `校准失败：${error.message}`,
          null,
          this.options.now(),
        );
        return;
      }
      this.fail(error);
    }
  }

  private async refreshCredential(
    accountId: string,
    credential: StoredCloudCredential,
  ): Promise<StoredCloudCredential | null> {
    if (this.refreshPromise !== null) return this.refreshPromise;
    this.refreshPromise = (async () => {
      try {
        const result = await this.options.api.refresh(credential.refreshToken);
        const next: StoredCloudCredential = {
          ...credential,
          accessToken: result.access_token,
          accessExpiresAt: result.access_expires_at,
          refreshToken: result.refresh_token,
          refreshExpiresAt: result.refresh_expires_at,
        };
        this.options.credentials.save(next);
        this.log("credentials_refreshed", {});
        return next;
      } catch (error) {
        if (error instanceof CloudHttpError && (error.status === 401 || error.status === 403)) {
          this.options.store.cloudSync.setBindingStatus(
            accountId,
            "needs_reauth",
            this.options.now(),
          );
          this.log("refresh_rejected", { code: error.code });
        } else {
          this.fail(error);
        }
        return null;
      } finally {
        this.refreshPromise = null;
      }
    })();
    return this.refreshPromise;
  }

  private pause(binding: CloudBinding, message: string): void {
    this.options.store.cloudSync.setBindingStatus(
      binding.accountId,
      "paused",
      this.options.now(),
    );
    this.options.store.cloudSync.setSyncError(
      binding.streamId,
      message,
      null,
      this.options.now(),
    );
    this.log("upload_paused", { error: message });
  }

  private fail(error: unknown, forcedDelayMs?: number): void {
    const now = this.options.now();
    this.backoffMs =
      this.backoffMs === 0 ? 2_000 : Math.min(300_000, this.backoffMs * 2);
    const jitter = Math.floor(this.options.random() * this.backoffMs * 0.25);
    const retryAt = now + (forcedDelayMs ?? this.backoffMs + jitter);
    this.retryAt = retryAt;
    const binding = this.options.store.cloudSync.getActiveBinding();
    const message = error instanceof Error ? error.message : String(error);
    if (binding) {
      this.options.store.cloudSync.setSyncError(binding.streamId, message, retryAt, now);
    }
    this.log("upload_retry_scheduled", {
      retry_at: retryAt,
      error: message,
    });
  }

  private resetBackoff(): void {
    this.backoffMs = 0;
    this.retryAt = 0;
  }

  private log(event: string, meta: Record<string, unknown>): void {
    this.options.logger(event, meta);
  }
}
