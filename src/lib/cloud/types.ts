import type { UsageRecord } from "@/lib/usage";

export const CLOUD_PROTOCOL_VERSION = 1;
export const CLOUD_MAX_BATCH_EVENTS = 500;
export const CLOUD_MAX_BATCH_BYTES = 1024 * 1024;

export type CloudBindingStatus =
  | "active"
  | "signed_out"
  | "needs_reauth"
  | "needs_calibration"
  | "paused";

export interface CloudBinding {
  accountId: string;
  installationId: string;
  deviceId: string;
  streamId: string;
  nextSeq: number;
  lastAckSeq: number;
  status: CloudBindingStatus;
  accountEmail: string;
  accountName: string;
  deviceName: string;
  uploadProject: boolean;
  calibrationId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CloudSyncState {
  streamId: string;
  lastSuccessAt: number | null;
  lastError: string | null;
  retryAt: number | null;
  pendingCount: number;
  updatedAt: number;
}

export interface CloudProjectionEntry {
  payloadHash: string;
  occurredAt: number;
}

/** 事件载荷：只包含统计必需字段，不含请求 ID、会话 ID、路径或本地成本。 */
export interface CloudUsagePayload {
  occurred_at: number;
  harness: string;
  provider: string;
  model: string;
  project?: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  cache_creation_1h_tokens: number;
  total_tokens: number;
  input_token_semantics: "fresh" | "total";
  has_token_usage: boolean;
  credits: number;
  has_credit: boolean;
  reported_credits?: number;
  billable?: boolean;
  status: "success" | "error";
}

export interface CloudPreparedRecord {
  harness: string;
  recordKey: string;
  occurredAt: number;
  payload: CloudUsagePayload;
  payloadJson: string;
  payloadHash: string;
}

export interface CloudUpsertEvent extends CloudPreparedRecord {
  op: "upsert";
}

export interface CloudDeleteEvent {
  op: "delete";
  harness: string;
  recordKey: string;
  occurredAt: number;
  payload: CloudUsagePayload;
  payloadJson: string;
  payloadHash: string;
}

export type CloudEvent = CloudUpsertEvent | CloudDeleteEvent;

export interface CloudDiff {
  upserts: CloudUpsertEvent[];
  deletes: CloudDeleteEvent[];
}

export interface CloudOutboxRow {
  seq: number;
  op: "upsert" | "delete";
  harness: string;
  recordKey: string;
  payloadJson: string;
  payloadHash: string;
}

export interface CloudBatch {
  fromSeq: number;
  toSeq: number;
  rows: CloudOutboxRow[];
}

export interface CloudBatchAck {
  protocol_version: number;
  last_seq: number;
  account_revision: number;
  received_at: number;
  duplicate: boolean;
}

export interface StoredCloudCredential {
  accountId: string;
  accountEmail: string;
  accountName: string;
  deviceId: string;
  streamId: string;
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  refreshExpiresAt: number;
}

export interface CloudIdentityFile {
  version: 1;
  installationId: string;
  deviceSecret: string;
  deviceName: string;
  platform: string;
  createdAt: number;
  aclHardened: boolean;
  credentials: Record<string, StoredCloudCredential>;
}

export interface CloudCredentialStore {
  readonly installationId: string;
  readonly deviceName: string;
  readonly platform: string;
  readonly storageMode: "file" | "file-acl" | "file-degraded";
  get(accountId: string): StoredCloudCredential | null;
  save(credential: StoredCloudCredential): void;
  remove(accountId: string): void;
  deviceSecret(): string;
}

export interface CloudDeviceAuthorizationStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  intervalSeconds: number;
}

export type CloudLoginState = "idle" | "pending" | "connected" | "error";

export interface CloudLoginStatus {
  state: CloudLoginState;
  userCode: string | null;
  verificationUri: string | null;
  expiresAt: number | null;
  intervalSeconds: number | null;
  error: string | null;
}

export interface CloudSyncStatus {
  enabled: boolean;
  signedIn: boolean;
  account: { id: string; email: string; name: string } | null;
  device: { id: string; name: string; platform: string } | null;
  state:
    | "signed_out"
    | "idle"
    | "syncing"
    | "calibrating"
    | "offline"
    | "needs_reauth"
    | "needs_calibration"
    | "paused";
  pendingCount: number;
  lastSuccessAt: number | null;
  lastError: string | null;
  retryAt: number | null;
  lastLocalCommitAt: number | null;
  uploadProject: boolean;
  credentialStorage: {
    mode: "file" | "file-acl" | "file-degraded";
    degraded: boolean;
  };
  login: CloudLoginStatus;
}

export interface DeviceAuthorizationTokenResponse {
  device_id: string;
  stream_id: string;
  stream_last_seq: number;
  fact_count: number;
  device: { id: string; display_name: string; platform: string };
  account: {
    id: string;
    email: string;
    display_name: string;
    timezone: string;
    upload_project: boolean;
    usage_revision: number;
  };
  access_token: string;
  access_expires_at: number;
  refresh_token: string;
  refresh_expires_at: number;
}

export interface CloudApiErrorBody {
  error?: string;
  message?: string;
  details?: unknown;
}

export interface HeartbeatResponse {
  server_time: number;
  account_revision: number;
  upload_project: boolean;
}

export interface CalibrationStartResponse {
  calibration_id: string;
  stream_id: string;
  last_seq: number;
  resumed: boolean;
}

export interface CalibrationCompleteResponse {
  ok: boolean;
  stream_id: string;
  records: number;
  account_revision: number;
}

/** 把本地规范化记录转换成云端事件载荷；项目名只有在显式授权后才会出现。 */
export function toCloudPayload(record: UsageRecord, uploadProject: boolean): CloudUsagePayload {
  const payload: CloudUsagePayload = {
    occurred_at: record.timestamp,
    harness: record.harness,
    provider: record.provider,
    model: record.model,
    ...(uploadProject && record.project !== "" ? { project: record.project } : {}),
    input_tokens: record.inputTokens,
    output_tokens: record.outputTokens,
    cache_read_tokens: record.cacheReadTokens,
    cache_creation_tokens: record.cacheCreationTokens,
    cache_creation_1h_tokens: record.cacheCreation1hTokens ?? 0,
    total_tokens: record.totalTokens,
    input_token_semantics: record.inputTokenSemantics,
    has_token_usage: record.hasTokenUsage,
    credits: record.credits,
    has_credit: record.hasCredit,
    ...(record.reportedCredits === undefined ? {} : { reported_credits: record.reportedCredits }),
    ...(record.billable === undefined ? {} : { billable: record.billable }),
    status: record.status,
  };
  return payload;
}
