import type { DatabaseSync, StatementSync } from "node:sqlite";
import type {
  CloudBatch,
  CloudBinding,
  CloudBindingStatus,
  CloudEvent,
  CloudProjectionEntry,
  CloudSyncState,
} from "@/lib/cloud/types";
import { projectionKey } from "@/lib/cloud/dto";
import type { HarnessId } from "@/lib/usage";

const PROJECTION_KEY_BATCH = 500;

export const CLOUD_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS cloud_bindings (
    account_id TEXT PRIMARY KEY,
    installation_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    next_seq INTEGER NOT NULL DEFAULT 1,
    last_ack_seq INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL
      CHECK (status IN ('active', 'signed_out', 'needs_reauth', 'needs_calibration', 'paused')),
    account_email TEXT NOT NULL DEFAULT '',
    account_name TEXT NOT NULL DEFAULT '',
    device_name TEXT NOT NULL DEFAULT '',
    upload_project INTEGER NOT NULL DEFAULT 0 CHECK (upload_project IN (0, 1)),
    calibration_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cloud_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    active_account_id TEXT
  );

  INSERT INTO cloud_meta (id, active_account_id) VALUES (1, NULL)
    ON CONFLICT (id) DO NOTHING;

  CREATE TABLE IF NOT EXISTS cloud_record_projection (
    stream_id TEXT NOT NULL,
    harness TEXT NOT NULL,
    record_key TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (stream_id, harness, record_key)
  );

  CREATE TABLE IF NOT EXISTS cloud_outbox (
    stream_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
    harness TEXT NOT NULL,
    record_key TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (stream_id, seq)
  );

  CREATE INDEX IF NOT EXISTS idx_cloud_outbox_stream_seq
    ON cloud_outbox(stream_id, seq);

  CREATE TABLE IF NOT EXISTS cloud_sync_state (
    stream_id TEXT PRIMARY KEY,
    last_success_at INTEGER,
    last_error TEXT,
    retry_at INTEGER,
    pending_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
`;

interface BindingRow {
  account_id: string;
  installation_id: string;
  device_id: string;
  stream_id: string;
  next_seq: number;
  last_ack_seq: number;
  status: CloudBindingStatus;
  account_email: string;
  account_name: string;
  device_name: string;
  upload_project: number;
  calibration_id: string | null;
  created_at: number;
  updated_at: number;
}

interface SyncStateRow {
  stream_id: string;
  last_success_at: number | null;
  last_error: string | null;
  retry_at: number | null;
  pending_count: number;
  updated_at: number;
}

function toBinding(row: BindingRow): CloudBinding {
  return {
    accountId: row.account_id,
    installationId: row.installation_id,
    deviceId: row.device_id,
    streamId: row.stream_id,
    nextSeq: row.next_seq,
    lastAckSeq: row.last_ack_seq,
    status: row.status,
    accountEmail: row.account_email,
    accountName: row.account_name,
    deviceName: row.device_name,
    uploadProject: row.upload_project === 1,
    calibrationId: row.calibration_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSyncState(row: SyncStateRow): CloudSyncState {
  return {
    streamId: row.stream_id,
    lastSuccessAt: row.last_success_at,
    lastError: row.last_error,
    retryAt: row.retry_at,
    pendingCount: row.pending_count,
    updatedAt: row.updated_at,
  };
}

export interface CloudBindingInput {
  accountId: string;
  installationId: string;
  deviceId: string;
  streamId: string;
  accountEmail: string;
  accountName: string;
  deviceName: string;
  uploadProject: boolean;
  status?: CloudBindingStatus;
  calibrationId?: string | null;
}

/** 本地 SQLite 中的云同步状态；所有写操作必须由调用方放在用量事务内。 */
export class CloudSyncRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  getActiveAccountId(): string | null {
    const row = this.db
      .prepare("SELECT active_account_id FROM cloud_meta WHERE id = 1")
      .get() as { active_account_id: string | null } | undefined;
    return row?.active_account_id ?? null;
  }

  setActiveAccount(accountId: string | null): void {
    this.db.prepare("UPDATE cloud_meta SET active_account_id = ? WHERE id = 1").run(accountId);
  }

  getBinding(accountId: string): CloudBinding | null {
    const row = this.db
      .prepare("SELECT * FROM cloud_bindings WHERE account_id = ?")
      .get(accountId) as BindingRow | undefined;
    return row ? toBinding(row) : null;
  }

  getActiveBinding(): CloudBinding | null {
    const accountId = this.getActiveAccountId();
    return accountId === null ? null : this.getBinding(accountId);
  }

  listBindings(): CloudBinding[] {
    const rows = this.db
      .prepare("SELECT * FROM cloud_bindings ORDER BY created_at")
      .all() as unknown as BindingRow[];
    return rows.map(toBinding);
  }

  upsertBinding(input: CloudBindingInput, now = Date.now()): CloudBinding {
    this.db
      .prepare(
        `INSERT INTO cloud_bindings (
          account_id, installation_id, device_id, stream_id, next_seq, last_ack_seq,
          status, account_email, account_name, device_name, upload_project,
          calibration_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET
          installation_id = excluded.installation_id,
          device_id = excluded.device_id,
          status = excluded.status,
          account_email = excluded.account_email,
          account_name = excluded.account_name,
          device_name = excluded.device_name,
          upload_project = excluded.upload_project,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.accountId,
        input.installationId,
        input.deviceId,
        input.streamId,
        input.status ?? "active",
        input.accountEmail,
        input.accountName,
        input.deviceName,
        input.uploadProject ? 1 : 0,
        input.calibrationId ?? null,
        now,
        now,
      );
    const binding = this.getBinding(input.accountId);
    if (!binding) throw new Error("云同步绑定写入失败");
    return binding;
  }

  updateBinding(
    accountId: string,
    patch: Partial<{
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
    }>,
    now = Date.now(),
  ): void {
    const columns: string[] = [];
    const values: unknown[] = [];
    const push = (column: string, value: unknown) => {
      columns.push(`${column} = ?`);
      values.push(value);
    };
    if (patch.deviceId !== undefined) push("device_id", patch.deviceId);
    if (patch.streamId !== undefined) push("stream_id", patch.streamId);
    if (patch.nextSeq !== undefined) push("next_seq", patch.nextSeq);
    if (patch.lastAckSeq !== undefined) push("last_ack_seq", patch.lastAckSeq);
    if (patch.status !== undefined) push("status", patch.status);
    if (patch.accountEmail !== undefined) push("account_email", patch.accountEmail);
    if (patch.accountName !== undefined) push("account_name", patch.accountName);
    if (patch.deviceName !== undefined) push("device_name", patch.deviceName);
    if (patch.uploadProject !== undefined) push("upload_project", patch.uploadProject ? 1 : 0);
    if (patch.calibrationId !== undefined) push("calibration_id", patch.calibrationId);
    if (columns.length === 0) return;
    push("updated_at", now);
    values.push(accountId);
    this.db
      .prepare(`UPDATE cloud_bindings SET ${columns.join(", ")} WHERE account_id = ?`)
      .run(...(values as never[]));
  }

  getProjection(streamId: string): Map<string, CloudProjectionEntry> {
    const rows = this.db
      .prepare(
        `SELECT harness, record_key, payload_hash, occurred_at
         FROM cloud_record_projection WHERE stream_id = ?`,
      )
      .all(streamId) as unknown as Array<{
      harness: string;
      record_key: string;
      payload_hash: string;
      occurred_at: number;
    }>;
    return new Map(
      rows.map((row) => [
        projectionKey(row.harness, row.record_key),
        { payloadHash: row.payload_hash, occurredAt: row.occurred_at },
      ]),
    );
  }

  /**
   * 单个来源的投影（replace_source 重建时复用全量 computeCloudDiff）。
   * 键必须与 getProjection 一致使用 projectionKey（harness\0recordKey）。
   */
  getProjectionForHarness(
    streamId: string,
    harness: HarnessId,
  ): Map<string, CloudProjectionEntry> {
    const rows = this.db
      .prepare(
        `SELECT harness, record_key, payload_hash, occurred_at
         FROM cloud_record_projection WHERE stream_id = ? AND harness = ?`,
      )
      .all(streamId, harness) as unknown as Array<{
      harness: string;
      record_key: string;
      payload_hash: string;
      occurred_at: number;
    }>;
    return new Map(
      rows.map((row) => [
        projectionKey(row.harness, row.record_key),
        { payloadHash: row.payload_hash, occurredAt: row.occurred_at },
      ]),
    );
  }

  /** 只读取候选 record_key 的投影（增量 upsert/delete 比对，O(变更数)）。 */
  getProjectionForKeys(
    streamId: string,
    harness: HarnessId,
    recordKeys: readonly string[],
  ): Map<string, CloudProjectionEntry> {
    const projection = new Map<string, CloudProjectionEntry>();
    for (let start = 0; start < recordKeys.length; start += PROJECTION_KEY_BATCH) {
      const batch = recordKeys.slice(start, start + PROJECTION_KEY_BATCH);
      if (batch.length === 0) continue;
      const rows = this.db
        .prepare(
          `SELECT record_key, payload_hash, occurred_at
           FROM cloud_record_projection
           WHERE stream_id = ? AND harness = ?
             AND record_key IN (${batch.map(() => "?").join(",")})`,
        )
        .all(streamId, harness, ...batch) as unknown as Array<{
        record_key: string;
        payload_hash: string;
        occurred_at: number;
      }>;
      for (const row of rows) {
        projection.set(row.record_key, {
          payloadHash: row.payload_hash,
          occurredAt: row.occurred_at,
        });
      }
    }
    return projection;
  }

  countProjection(streamId: string): number {
    const row = this.db
      .prepare("SELECT count(*) AS count FROM cloud_record_projection WHERE stream_id = ?")
      .get(streamId) as { count: number };
    return row.count;
  }

  /** 按 next_seq 顺序写入 Outbox 与投影；必须与用量快照在同一事务。 */
  enqueueEvents(
    binding: CloudBinding,
    events: CloudEvent[],
    now = Date.now(),
  ): { upserts: number; deletes: number } {
    if (events.length === 0) return { upserts: 0, deletes: 0 };
    const insertOutbox = this.db.prepare(
      `INSERT INTO cloud_outbox (
        stream_id, seq, op, harness, record_key, payload_json, payload_hash, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const upsertProjection = this.db.prepare(
      `INSERT INTO cloud_record_projection (
        stream_id, harness, record_key, payload_hash, occurred_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(stream_id, harness, record_key) DO UPDATE SET
        payload_hash = excluded.payload_hash,
        occurred_at = excluded.occurred_at,
        updated_at = excluded.updated_at`,
    );
    const deleteProjection = this.db.prepare(
      "DELETE FROM cloud_record_projection WHERE stream_id = ? AND harness = ? AND record_key = ?",
    );

    let seq = binding.nextSeq;
    let upserts = 0;
    let deletes = 0;
    for (const event of events) {
      insertOutbox.run(
        binding.streamId,
        seq,
        event.op,
        event.harness,
        event.recordKey,
        event.payloadJson,
        event.payloadHash,
        now,
      );
      if (event.op === "upsert") {
        upsertProjection.run(
          binding.streamId,
          event.harness,
          event.recordKey,
          event.payloadHash,
          event.occurredAt,
          now,
        );
        upserts += 1;
      } else {
        deleteProjection.run(binding.streamId, event.harness, event.recordKey);
        deletes += 1;
      }
      seq += 1;
    }
    this.db
      .prepare("UPDATE cloud_bindings SET next_seq = ?, updated_at = ? WHERE account_id = ?")
      .run(seq, now, binding.accountId);
    this.refreshPending(binding.streamId, now);
    return { upserts, deletes };
  }

  getPendingBatch(
    streamId: string,
    lastAckSeq: number,
    maxEvents: number,
    maxBytes: number,
  ): CloudBatch | null {
    const rows = this.db
      .prepare(
        `SELECT seq, op, harness, record_key, payload_json, payload_hash
         FROM cloud_outbox WHERE stream_id = ? AND seq > ?
         ORDER BY seq LIMIT ?`,
      )
      .all(streamId, lastAckSeq, maxEvents + 1) as unknown as Array<{
      seq: number;
      op: "upsert" | "delete";
      harness: string;
      record_key: string;
      payload_json: string;
      payload_hash: string;
    }>;
    if (rows.length === 0) return null;
    const selected: typeof rows = [];
    let bytes = 0;
    let expected = lastAckSeq + 1;
    for (const row of rows) {
      if (selected.length >= maxEvents) break;
      if (row.seq !== expected) break;
      const size = Buffer.byteLength(row.payload_json, "utf8") + 192;
      if (selected.length > 0 && bytes + size > maxBytes) break;
      selected.push(row);
      bytes += size;
      expected += 1;
    }
    if (selected.length === 0) return null;
    return {
      fromSeq: selected[0].seq,
      toSeq: selected[selected.length - 1].seq,
      rows: selected.map((row) => ({
        seq: row.seq,
        op: row.op,
        harness: row.harness,
        recordKey: row.record_key,
        payloadJson: row.payload_json,
        payloadHash: row.payload_hash,
      })),
    };
  }

  countPending(streamId: string): number {
    const row = this.db
      .prepare("SELECT count(*) AS count FROM cloud_outbox WHERE stream_id = ?")
      .get(streamId) as { count: number };
    return row.count;
  }

  getSyncState(streamId: string): CloudSyncState | null {
    const row = this.db
      .prepare("SELECT * FROM cloud_sync_state WHERE stream_id = ?")
      .get(streamId) as SyncStateRow | undefined;
    return row ? toSyncState(row) : null;
  }

  refreshPending(streamId: string, now = Date.now()): number {
    const count = this.countPending(streamId);
    this.db
      .prepare(
        `INSERT INTO cloud_sync_state (stream_id, pending_count, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(stream_id) DO UPDATE SET
           pending_count = excluded.pending_count,
           updated_at = excluded.updated_at`,
      )
      .run(streamId, count, now);
    return count;
  }

  applyAck(streamId: string, lastSeq: number, now = Date.now()): number {
    this.db
      .prepare("DELETE FROM cloud_outbox WHERE stream_id = ? AND seq <= ?")
      .run(streamId, lastSeq);
    this.db
      .prepare(
        `UPDATE cloud_bindings
         SET last_ack_seq = MAX(last_ack_seq, ?), updated_at = ?
         WHERE stream_id = ?`,
      )
      .run(lastSeq, now, streamId);
    const pending = this.countPending(streamId);
    this.db
      .prepare(
        `INSERT INTO cloud_sync_state (
           stream_id, last_success_at, last_error, retry_at, pending_count, updated_at
         ) VALUES (?, ?, NULL, NULL, ?, ?)
         ON CONFLICT(stream_id) DO UPDATE SET
           last_success_at = excluded.last_success_at,
           last_error = NULL,
           retry_at = NULL,
           pending_count = excluded.pending_count,
           updated_at = excluded.updated_at`,
      )
      .run(streamId, now, pending, now);
    return pending;
  }

  setSyncError(
    streamId: string,
    message: string,
    retryAt: number | null,
    now = Date.now(),
  ): void {
    const pending = this.countPending(streamId);
    this.db
      .prepare(
        `INSERT INTO cloud_sync_state (
           stream_id, last_error, retry_at, pending_count, updated_at
         ) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(stream_id) DO UPDATE SET
           last_error = excluded.last_error,
           retry_at = excluded.retry_at,
           pending_count = excluded.pending_count,
           updated_at = excluded.updated_at`,
      )
      .run(streamId, message, retryAt, pending, now);
  }

  setBindingStatus(accountId: string, status: CloudBindingStatus, now = Date.now()): void {
    this.updateBinding(accountId, { status }, now);
  }

  resetStream(streamId: string): void {
    this.db.prepare("DELETE FROM cloud_outbox WHERE stream_id = ?").run(streamId);
    this.db.prepare("DELETE FROM cloud_record_projection WHERE stream_id = ?").run(streamId);
    this.db.prepare("DELETE FROM cloud_sync_state WHERE stream_id = ?").run(streamId);
  }

  /** 校准开始：丢弃旧流的队列/投影，把绑定切到新的空流。 */
  prepareCalibration(
    accountId: string,
    newStreamId: string,
    calibrationId: string,
    now = Date.now(),
  ): CloudBinding {
    const binding = this.getBinding(accountId);
    if (!binding) throw new Error("云同步绑定不存在");
    this.resetStream(binding.streamId);
    this.updateBinding(
      accountId,
      {
        streamId: newStreamId,
        nextSeq: 1,
        lastAckSeq: 0,
        calibrationId,
        status: "active",
      },
      now,
    );
    const updated = this.getBinding(accountId);
    if (!updated) throw new Error("云同步绑定更新失败");
    return updated;
  }

  clearCalibration(accountId: string, now = Date.now()): void {
    this.updateBinding(accountId, { calibrationId: null }, now);
  }

  setUploadProject(accountId: string, uploadProject: boolean, now = Date.now()): void {
    this.updateBinding(accountId, { uploadProject }, now);
  }
}

export type { StatementSync };
