import { newId } from "../ids.js";
import {
  ApiError,
  enforceRateLimit,
  jsonResponse,
  readJson,
  recordAudit,
  type RequestContext,
} from "../http.js";
import {
  requireDevice,
  requireWebSession,
  revokeDeviceCredentials,
  rotateRefreshToken,
} from "../auth.js";
import { notifyRevision } from "../notifier.js";
import { optionalString, requireString } from "../validation.js";

interface RefreshBody {
  refresh_token?: unknown;
}

interface PatchDeviceBody {
  display_name?: unknown;
}

interface ConfirmBody {
  confirm?: unknown;
}

interface CalibrationBody {
  calibration_id?: unknown;
  reason?: unknown;
}

export async function handleRefreshDeviceCredentials(ctx: RequestContext): Promise<Response> {
  const retryAfter = ctx.app.limiters.deviceToken.take(`refresh:${ctx.clientIp}`);
  if (retryAfter > 0) {
    throw new ApiError(429, "rate_limited", "请求过于频繁", {
      headers: { "Retry-After": String(retryAfter) },
    });
  }
  const body = await readJson<RefreshBody>(ctx.request);
  const refreshToken = requireString(body.refresh_token, "refresh_token", { max: 200 });
  const rotated = await rotateRefreshToken(ctx.app.db, ctx.app.config, refreshToken, ctx.app.now());
  return jsonResponse({
    access_token: rotated.accessToken,
    access_expires_at: rotated.accessExpiresAt,
    refresh_token: rotated.refreshToken,
    refresh_expires_at: rotated.refreshExpiresAt,
  });
}

export async function handleListDevices(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config);
  enforceRateLimit(ctx, "auth", `devices:${account.id}`);
  const now = ctx.app.now();
  const result = await ctx.app.db.query<{
    id: string;
    display_name: string;
    platform: string;
    app_version: string | null;
    status: string;
    pending_count: number;
    last_local_commit_at: number | null;
    last_heartbeat_at: number | null;
    last_report_at: number | null;
    created_at: number;
    initial_sync: boolean;
    stream_id: string | null;
    last_seq: number | null;
    fact_count: number;
    last_fact_at: number | null;
  }>(
    `SELECT d.id, d.display_name, d.platform, d.app_version, d.status, d.pending_count,
            d.last_local_commit_at, d.last_heartbeat_at, d.last_report_at, d.created_at,
            d.initial_sync, s.stream_id, s.last_seq,
            (SELECT count(*)::int FROM usage_facts f WHERE f.device_id = d.id) AS fact_count,
            (SELECT max(f.received_at) FROM usage_facts f WHERE f.device_id = d.id) AS last_fact_at
     FROM devices d
     LEFT JOIN device_streams s ON s.device_id = d.id AND s.status = 'active'
     WHERE d.account_id = $1
     ORDER BY d.created_at`,
    [account.id],
  );
  return jsonResponse({
    devices: result.rows.map((row) => ({
      id: row.id,
      display_name: row.display_name,
      platform: row.platform,
      app_version: row.app_version,
      status: row.status,
      pending_count: row.pending_count,
      last_local_commit_at: row.last_local_commit_at,
      last_heartbeat_at: row.last_heartbeat_at,
      last_report_at: row.last_report_at,
      created_at: row.created_at,
      stream_id: row.stream_id,
      last_seq: row.last_seq,
      fact_count: row.fact_count,
      last_fact_at: row.last_fact_at,
      online: row.last_heartbeat_at !== null && now - row.last_heartbeat_at < 90_000,
      initial_sync: row.initial_sync,
    })),
  });
}

async function loadOwnedDevice(ctx: RequestContext, deviceId: string, accountId: string) {
  const result = await ctx.app.db.query<{ id: string; status: string }>(
    "SELECT id, status FROM devices WHERE id = $1 AND account_id = $2",
    [deviceId, accountId],
  );
  const device = result.rows[0];
  if (!device) throw new ApiError(404, "not_found", "设备不存在");
  return device;
}

export async function handlePatchDevice(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config, {
    mutating: true,
  });
  await loadOwnedDevice(ctx, ctx.params.id, account.id);
  const body = await readJson<PatchDeviceBody>(ctx.request);
  const displayName = requireString(body.display_name, "display_name", { max: 80 });
  await ctx.app.db.query(
    "UPDATE devices SET display_name = $1 WHERE id = $2 AND account_id = $3",
    [displayName, ctx.params.id, account.id],
  );
  await recordAudit(ctx.app.db, {
    accountId: account.id,
    actorType: "account",
    action: "device.rename",
    targetType: "device",
    targetId: ctx.params.id,
    metadata: { display_name: displayName },
  });
  return jsonResponse({ ok: true });
}

export async function handleRevokeDevice(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config, {
    mutating: true,
  });
  const device = await loadOwnedDevice(ctx, ctx.params.id, account.id);
  if (device.status === "revoked") return jsonResponse({ ok: true });
  const now = ctx.app.now();
  await ctx.app.db.transaction(async (tx) => {
    await tx.query(
      "UPDATE devices SET status = 'revoked', revoked_at = $1 WHERE id = $2 AND account_id = $3",
      [now, device.id, account.id],
    );
    await tx.query(
      `DELETE FROM calibration_facts WHERE calibration_id IN
         (SELECT id FROM calibration_sessions WHERE device_id = $1)`,
      [device.id],
    );
    await tx.query(
      `UPDATE calibration_sessions SET status = 'aborted', completed_at = $1
       WHERE device_id = $2 AND status = 'active'`,
      [now, device.id],
    );
    await tx.query(
      `UPDATE device_streams SET status = 'retired', retired_at = $1
       WHERE device_id = $2 AND status = 'active'`,
      [now, device.id],
    );
    await tx.query(
      "DELETE FROM device_streams WHERE device_id = $1 AND status = 'calibrating'",
      [device.id],
    );
    await revokeDeviceCredentials(tx, device.id, now);
    await recordAudit(tx, {
      accountId: account.id,
      actorType: "account",
      action: "device.revoke",
      targetType: "device",
      targetId: device.id,
    });
  });
  return jsonResponse({ ok: true });
}

export async function handleDeleteDeviceData(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config, {
    mutating: true,
  });
  const device = await loadOwnedDevice(ctx, ctx.params.id, account.id);
  const body = await readJson<ConfirmBody>(ctx.request);
  if (body.confirm !== true) {
    throw new ApiError(400, "confirmation_required", "删除设备数据必须显式确认");
  }
  const now = ctx.app.now();
  const revision = await ctx.app.db.transaction(async (tx) => {
    await tx.query("DELETE FROM usage_facts WHERE account_id = $1 AND device_id = $2", [
      account.id,
      device.id,
    ]);
    await tx.query("DELETE FROM ingest_batches WHERE device_id = $1", [device.id]);
    await tx.query(
      `DELETE FROM calibration_facts WHERE calibration_id IN
         (SELECT id FROM calibration_sessions WHERE device_id = $1)`,
      [device.id],
    );
    await tx.query("DELETE FROM calibration_sessions WHERE device_id = $1", [device.id]);
    await tx.query(
      `UPDATE device_streams SET status = 'retired', retired_at = $1
       WHERE device_id = $2 AND status IN ('active', 'calibrating')`,
      [now, device.id],
    );
    if (device.status === "active") {
      await tx.query(
        `INSERT INTO device_streams (stream_id, device_id, last_seq, status, created_at)
         VALUES ($1, $2, 0, 'active', $3)`,
        [newId("str"), device.id, now],
      );
      await tx.query("UPDATE devices SET initial_sync = TRUE WHERE id = $1", [device.id]);
    }
    const result = await tx.query<{ usage_revision: number }>(
      "UPDATE accounts SET usage_revision = usage_revision + 1 WHERE id = $1 RETURNING usage_revision",
      [account.id],
    );
    await recordAudit(tx, {
      accountId: account.id,
      actorType: "account",
      action: "device.delete_data",
      targetType: "device",
      targetId: device.id,
    });
    return result.rows[0]?.usage_revision ?? 0;
  });
  try {
    await notifyRevision(ctx.app.db, account.id, revision);
  } catch {
    // 轮询兜底。
  }
  ctx.app.hub.publish(account.id, revision);
  return jsonResponse({ ok: true, revision });
}

export async function handleStartCalibration(ctx: RequestContext): Promise<Response> {
  const { db, now } = ctx.app;
  const device = await requireDevice(ctx.request, db, now());
  const body = await readJson<CalibrationBody>(ctx.request).catch(() => ({}) as CalibrationBody);
  const reason = optionalString(body.reason, "reason", { max: 200 });

  const existing = await db.query<{ id: string; new_stream_id: string; last_seq: number }>(
    `SELECT id, new_stream_id, last_seq FROM calibration_sessions
     WHERE device_id = $1 AND status = 'active'`,
    [device.deviceId],
  );
  const active = existing.rows[0];
  if (active) {
    return jsonResponse({
      calibration_id: active.id,
      stream_id: active.new_stream_id,
      last_seq: active.last_seq,
      resumed: true,
    });
  }

  const calibrationId = newId("cal");
  const streamId = newId("str");
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO device_streams (stream_id, device_id, last_seq, status, created_at)
       VALUES ($1, $2, 0, 'calibrating', $3)`,
      [streamId, device.deviceId, now()],
    );
    await tx.query("UPDATE devices SET initial_sync = TRUE WHERE id = $1", [device.deviceId]);
    await tx.query(
      `INSERT INTO calibration_sessions (
         id, device_id, account_id, new_stream_id, status, last_seq, reason, created_at
       ) VALUES ($1, $2, $3, $4, 'active', 0, $5, $6)`,
      [calibrationId, device.deviceId, device.accountId, streamId, reason, now()],
    );
    await recordAudit(tx, {
      accountId: device.accountId,
      actorType: "device",
      action: "device.calibration_started",
      targetType: "device",
      targetId: device.deviceId,
      metadata: { calibration_id: calibrationId, reason },
    });
  });
  return jsonResponse(
    { calibration_id: calibrationId, stream_id: streamId, last_seq: 0, resumed: false },
    { status: 201 },
  );
}

const FACT_COLUMNS = [
  "occurred_at", "received_at", "provider", "model", "project",
  "input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens",
  "cache_creation_1h_tokens", "total_tokens", "input_token_semantics",
  "has_token_usage", "credits", "has_credit", "reported_credits", "billable",
  "status", "payload_hash",
];

export async function handleCompleteCalibration(ctx: RequestContext): Promise<Response> {
  const { db, now } = ctx.app;
  const device = await requireDevice(ctx.request, db, now());
  const body = await readJson<CalibrationBody>(ctx.request);
  const calibrationId = requireString(body.calibration_id, "calibration_id", { max: 100 });

  const outcome = await db.transaction(async (tx) => {
    const sessionResult = await tx.query<{
      id: string;
      device_id: string;
      account_id: string;
      new_stream_id: string;
      status: string;
    }>(
      `SELECT id, device_id, account_id, new_stream_id, status
       FROM calibration_sessions WHERE id = $1 FOR UPDATE`,
      [calibrationId],
    );
    const session = sessionResult.rows[0];
    if (
      !session ||
      session.device_id !== device.deviceId ||
      session.account_id !== device.accountId
    ) {
      throw new ApiError(404, "not_found", "校准会话不存在");
    }
    if (session.status !== "active") {
      throw new ApiError(409, "invalid_calibration", "校准会话已结束");
    }
    const staging = await tx.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM calibration_facts WHERE calibration_id = $1",
      [calibrationId],
    );
    const stagingCount = staging.rows[0]?.count ?? 0;

    await tx.query(
      `UPDATE device_streams SET status = 'retired', retired_at = $1
       WHERE device_id = $2 AND status = 'active'`,
      [now(), device.deviceId],
    );
    await tx.query(
      "UPDATE device_streams SET status = 'active' WHERE stream_id = $1",
      [session.new_stream_id],
    );
    await tx.query("DELETE FROM usage_facts WHERE account_id = $1 AND device_id = $2", [
      device.accountId,
      device.deviceId,
    ]);
    await tx.query(
      `INSERT INTO usage_facts (account_id, device_id, harness, record_key, ${FACT_COLUMNS.join(", ")})
       SELECT $1, $2, harness, record_key, ${FACT_COLUMNS.join(", ")}
       FROM calibration_facts WHERE calibration_id = $3`,
      [device.accountId, device.deviceId, calibrationId],
    );
    await tx.query("DELETE FROM calibration_facts WHERE calibration_id = $1", [calibrationId]);
    await tx.query(
      "UPDATE calibration_sessions SET status = 'completed', completed_at = $1 WHERE id = $2",
      [now(), calibrationId],
    );
    const revision = await tx.query<{ usage_revision: number }>(
      "UPDATE accounts SET usage_revision = usage_revision + 1 WHERE id = $1 RETURNING usage_revision",
      [device.accountId],
    );
    await recordAudit(tx, {
      accountId: device.accountId,
      actorType: "device",
      action: "device.calibration_completed",
      targetType: "device",
      targetId: device.deviceId,
      metadata: { calibration_id: calibrationId, records: stagingCount },
    });
    return {
      revision: revision.rows[0]?.usage_revision ?? 0,
      records: stagingCount,
      stream_id: session.new_stream_id,
    };
  });

  try {
    await notifyRevision(db, device.accountId, outcome.revision);
  } catch {
    // 轮询兜底。
  }
  ctx.app.hub.publish(device.accountId, outcome.revision);
  return jsonResponse({
    ok: true,
    stream_id: outcome.stream_id,
    records: outcome.records,
    account_revision: outcome.revision,
  });
}

export async function handleAbortCalibration(ctx: RequestContext): Promise<Response> {
  const { db, now } = ctx.app;
  const device = await requireDevice(ctx.request, db, now());
  const body = await readJson<CalibrationBody>(ctx.request);
  const calibrationId = requireString(body.calibration_id, "calibration_id", { max: 100 });
  await db.transaction(async (tx) => {
    const sessionResult = await tx.query<{
      id: string;
      device_id: string;
      new_stream_id: string;
      status: string;
    }>(
      `SELECT id, device_id, new_stream_id, status FROM calibration_sessions
       WHERE id = $1 FOR UPDATE`,
      [calibrationId],
    );
    const session = sessionResult.rows[0];
    if (!session || session.device_id !== device.deviceId) {
      throw new ApiError(404, "not_found", "校准会话不存在");
    }
    if (session.status !== "active") return;
    await tx.query("DELETE FROM calibration_facts WHERE calibration_id = $1", [calibrationId]);
    await tx.query("DELETE FROM device_streams WHERE stream_id = $1 AND status = 'calibrating'", [
      session.new_stream_id,
    ]);
    await tx.query(
      "UPDATE calibration_sessions SET status = 'aborted', completed_at = $1 WHERE id = $2",
      [now(), calibrationId],
    );
    await recordAudit(tx, {
      accountId: device.accountId,
      actorType: "device",
      action: "device.calibration_aborted",
      targetType: "device",
      targetId: device.deviceId,
      metadata: { calibration_id: calibrationId },
    });
  });
  return jsonResponse({ ok: true });
}
