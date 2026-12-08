import { newId, newSecret, hashToken } from "./ids.js";
import type { CloudConfig } from "./config.js";
import type { Db } from "./db.js";
import { ApiError, parseCookies, recordAudit, serializeCookie } from "./http.js";
import { parseBearerToken } from "./validation.js";

export const SESSION_COOKIE = "ytp_session";

export interface AccountRow {
  id: string;
  email: string;
  display_name: string;
  timezone: string;
  upload_project: boolean;
  usage_revision: number;
  created_at: number;
}

export interface DeviceContext {
  deviceId: string;
  accountId: string;
  streamId: string;
  streamLastSeq: number;
  deviceName: string;
  platform: string;
  account: AccountRow;
}

const ACCOUNT_COLUMNS =
  "id, email, display_name, timezone, upload_project, usage_revision, created_at";

export function serializeAccountForDevice(account: AccountRow) {
  return {
    id: account.id,
    email: account.email,
    display_name: account.display_name,
    timezone: account.timezone,
    upload_project: account.upload_project,
    usage_revision: account.usage_revision,
  };
}

export function sessionCookie(token: string, config: CloudConfig): string {
  return serializeCookie(SESSION_COOKIE, token, {
    maxAgeSeconds: Math.floor(config.sessionTtlMs / 1000),
    secure: config.cookieSecure,
    httpOnly: true,
    sameSite: "Lax",
  });
}

export function revokedSessionCookie(config: CloudConfig): string {
  return serializeCookie(SESSION_COOKIE, "", {
    maxAgeSeconds: 0,
    secure: config.cookieSecure,
    httpOnly: true,
    sameSite: "Lax",
  });
}

export async function createWebSession(
  db: Db,
  config: CloudConfig,
  accountId: string,
  now = Date.now(),
): Promise<string> {
  const token = newSecret("yws");
  await db.query(
    `INSERT INTO web_sessions (token_hash, account_id, created_at, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [hashToken(token), accountId, now, now + config.sessionTtlMs],
  );
  return token;
}

export function assertSameOrigin(request: Request, config: CloudConfig): void {
  if (request.headers.get("x-requested-with") !== "ytp-web") {
    throw new ApiError(403, "csrf_rejected", "缺少同源请求标记");
  }
  const origin = request.headers.get("origin");
  if (origin !== null) {
    let originValue: string;
    try {
      originValue = new URL(origin).origin;
    } catch {
      throw new ApiError(403, "csrf_rejected", "Origin 不合法");
    }
    if (originValue !== new URL(config.publicOrigin).origin) {
      throw new ApiError(403, "csrf_rejected", "拒绝跨站请求");
    }
  }
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") {
    throw new ApiError(403, "csrf_rejected", "拒绝跨站请求");
  }
}

export async function requireWebSession(
  request: Request,
  db: Db,
  config: CloudConfig,
  options: { mutating?: boolean; now?: number } = {},
): Promise<{ account: AccountRow; tokenHash: string }> {
  if (options.mutating) assertSameOrigin(request, config);
  const cookies = parseCookies(request.headers.get("cookie"));
  const token = cookies[SESSION_COOKIE];
  if (!token) throw new ApiError(401, "unauthorized", "未登录");
  const tokenHash = hashToken(token);
  const now = options.now ?? Date.now();
  const result = await db.query<AccountRow>(
    `SELECT ${ACCOUNT_COLUMNS.split(", ").map((column) => `a.${column}`).join(", ")}
     FROM web_sessions s JOIN accounts a ON a.id = s.account_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2
       AND a.deleted_at IS NULL`,
    [tokenHash, now],
  );
  const account = result.rows[0];
  if (!account) throw new ApiError(401, "unauthorized", "会话已过期，请重新登录");
  return { account, tokenHash };
}

export async function revokeWebSession(db: Db, tokenHash: string, now = Date.now()): Promise<void> {
  await db.query("UPDATE web_sessions SET revoked_at = $1 WHERE token_hash = $2", [now, tokenHash]);
}

export async function requireDevice(
  request: Request,
  db: Db,
  now = Date.now(),
): Promise<DeviceContext> {
  const token = parseBearerToken(request);
  const result = await db.query<{
    id: string;
    account_id: string;
    status: string;
    display_name: string;
    platform: string;
    email: string;
    account_name: string;
    timezone: string;
    upload_project: boolean;
    usage_revision: number;
    created_at: number;
  }>(
    `SELECT d.id, d.account_id, d.status, d.display_name, d.platform,
            a.email, a.display_name AS account_name, a.timezone, a.upload_project,
            a.usage_revision, a.created_at
     FROM device_access_tokens t
     JOIN devices d ON d.id = t.device_id
     JOIN accounts a ON a.id = d.account_id
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > $2
       AND a.deleted_at IS NULL`,
    [hashToken(token), now],
  );
  const row = result.rows[0];
  if (!row) throw new ApiError(401, "invalid_token", "设备访问凭据无效或已过期");
  if (row.status !== "active") throw new ApiError(403, "device_revoked", "设备已被撤销，需要重新授权");
  const stream = await db.query<{ stream_id: string; last_seq: number }>(
    "SELECT stream_id, last_seq FROM device_streams WHERE device_id = $1 AND status = 'active'",
    [row.id],
  );
  const active = stream.rows[0];
  if (!active) throw new ApiError(409, "no_active_stream", "设备没有活动上报流");
  return {
    deviceId: row.id,
    accountId: row.account_id,
    streamId: active.stream_id,
    streamLastSeq: active.last_seq,
    deviceName: row.display_name,
    platform: row.platform,
    account: {
      id: row.account_id,
      email: row.email,
      display_name: row.account_name,
      timezone: row.timezone,
      upload_project: row.upload_project,
      usage_revision: row.usage_revision,
      created_at: row.created_at,
    },
  };
}

export interface IssuedTokens {
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  refreshExpiresAt: number;
}

export async function issueAccessToken(
  db: Db,
  config: CloudConfig,
  deviceId: string,
  now = Date.now(),
): Promise<{ token: string; expiresAt: number }> {
  const token = newSecret("yta");
  const expiresAt = now + config.accessTokenTtlMs;
  await db.query(
    `INSERT INTO device_access_tokens (token_hash, device_id, created_at, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [hashToken(token), deviceId, now, expiresAt],
  );
  return { token, expiresAt };
}

export async function issueRefreshToken(
  db: Db,
  config: CloudConfig,
  deviceId: string,
  familyId: string,
  generation: number,
  now = Date.now(),
): Promise<{ token: string; expiresAt: number }> {
  const token = newSecret("ytr");
  const expiresAt = now + config.refreshTokenTtlMs;
  await db.query(
    `INSERT INTO device_refresh_tokens (
       token_hash, device_id, family_id, generation, created_at, expires_at
     ) VALUES ($1, $2, $3, $4, $5, $6)`,
    [hashToken(token), deviceId, familyId, generation, now, expiresAt],
  );
  return { token, expiresAt };
}

export async function issueDeviceTokens(
  db: Db,
  config: CloudConfig,
  deviceId: string,
  now = Date.now(),
): Promise<IssuedTokens> {
  const access = await issueAccessToken(db, config, deviceId, now);
  const refresh = await issueRefreshToken(db, config, deviceId, newId("fam"), 1, now);
  return {
    accessToken: access.token,
    accessExpiresAt: access.expiresAt,
    refreshToken: refresh.token,
    refreshExpiresAt: refresh.expiresAt,
  };
}

export async function revokeDeviceCredentials(
  db: Db,
  deviceId: string,
  now = Date.now(),
): Promise<void> {
  await db.query(
    "UPDATE device_access_tokens SET revoked_at = $1 WHERE device_id = $2 AND revoked_at IS NULL",
    [now, deviceId],
  );
  await db.query(
    "UPDATE device_refresh_tokens SET revoked_at = $1 WHERE device_id = $2 AND revoked_at IS NULL",
    [now, deviceId],
  );
}

export interface ProvisionedDevice {
  deviceId: string;
  streamId: string;
  streamLastSeq: number;
  displayName: string;
  platform: string;
}

/**
 * 设备授权通过后创建（或复用）设备身份。被撤销过的设备重新授权时重新激活并
 * 生成新的空流；本地必须通过校准把历史事实重建到新流上。
 */
export async function provisionDevice(
  tx: Db,
  input: {
    accountId: string;
    installationId: string;
    displayName: string;
    platform: string;
    appVersion: string | null;
  },
  now = Date.now(),
): Promise<ProvisionedDevice> {
  const existing = await tx.query<{ id: string; status: string }>(
    `SELECT id, status FROM devices
     WHERE account_id = $1 AND installation_id = $2 FOR UPDATE`,
    [input.accountId, input.installationId],
  );
  let deviceId: string;
  const row = existing.rows[0];
  if (row === undefined) {
    deviceId = newId("dev");
    await tx.query(
      `INSERT INTO devices (
         id, account_id, installation_id, display_name, platform, app_version,
         status, initial_sync, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, 'active', TRUE, $7)`,
      [
        deviceId,
        input.accountId,
        input.installationId,
        input.displayName,
        input.platform,
        input.appVersion,
        now,
      ],
    );
  } else {
    deviceId = row.id;
    await tx.query(
      `UPDATE devices
       SET status = 'active', display_name = $1, platform = $2, app_version = $3,
           revoked_at = NULL, initial_sync = TRUE
       WHERE id = $4`,
      [input.displayName, input.platform, input.appVersion, deviceId],
    );
    if (row.status === "revoked") {
      await tx.query(
        `UPDATE device_streams SET status = 'retired', retired_at = $1
         WHERE device_id = $2 AND status IN ('active', 'calibrating')`,
        [now, deviceId],
      );
    }
  }

  const active = await tx.query<{ stream_id: string; last_seq: number }>(
    "SELECT stream_id, last_seq FROM device_streams WHERE device_id = $1 AND status = 'active'",
    [deviceId],
  );
  let stream = active.rows[0];
  if (stream === undefined) {
    const streamId = newId("str");
    await tx.query(
      `INSERT INTO device_streams (stream_id, device_id, last_seq, status, created_at)
       VALUES ($1, $2, 0, 'active', $3)`,
      [streamId, deviceId, now],
    );
    stream = { stream_id: streamId, last_seq: 0 };
  }
  return {
    deviceId,
    streamId: stream.stream_id,
    streamLastSeq: stream.last_seq,
    displayName: input.displayName,
    platform: input.platform,
  };
}

export interface RotatedCredentials extends IssuedTokens {
  deviceId: string;
}

/**
 * 刷新凭据轮换：每次刷新都作废旧 refresh token。已轮换的 token 再次出现视为
 * 泄露重放，撤销整个设备的所有凭据，而不是继续发新 token。
 */
export async function rotateRefreshToken(
  db: Db,
  config: CloudConfig,
  refreshToken: string,
  now = Date.now(),
): Promise<RotatedCredentials> {
  const tokenHash = hashToken(refreshToken);
  const outcome = await db.transaction(async (tx) => {
    const result = await tx.query<{
      token_hash: string;
      device_id: string;
      family_id: string;
      generation: number;
      expires_at: number;
      rotated_at: number | null;
      revoked_at: number | null;
      status: string;
    }>(
      `SELECT t.token_hash, t.device_id, t.family_id, t.generation, t.expires_at,
              t.rotated_at, t.revoked_at, d.status
       FROM device_refresh_tokens t JOIN devices d ON d.id = t.device_id
       WHERE t.token_hash = $1 FOR UPDATE`,
      [tokenHash],
    );
    const row = result.rows[0];
    if (!row) return { kind: "invalid" as const };
    if (row.revoked_at !== null || row.status !== "active") {
      return { kind: "invalid" as const };
    }
    if (row.rotated_at !== null) {
      // 已轮换的 token 再次出现视为泄露重放；撤销必须提交，不能随错误回滚。
      await tx.query(
        "UPDATE device_refresh_tokens SET revoked_at = $1 WHERE family_id = $2 AND revoked_at IS NULL",
        [now, row.family_id],
      );
      await tx.query(
        "UPDATE device_access_tokens SET revoked_at = $1 WHERE device_id = $2 AND revoked_at IS NULL",
        [now, row.device_id],
      );
      await recordAudit(tx, {
        accountId: null,
        actorType: "system",
        action: "device.refresh_reuse_detected",
        targetType: "device",
        targetId: row.device_id,
      });
      return { kind: "reuse" as const };
    }
    if (row.expires_at <= now) return { kind: "invalid" as const };

    await tx.query("UPDATE device_refresh_tokens SET rotated_at = $1 WHERE token_hash = $2", [
      now,
      tokenHash,
    ]);
    const refresh = await issueRefreshToken(
      tx,
      config,
      row.device_id,
      row.family_id,
      row.generation + 1,
      now,
    );
    const access = await issueAccessToken(tx, config, row.device_id, now);
    return {
      kind: "ok" as const,
      credentials: {
        deviceId: row.device_id,
        accessToken: access.token,
        accessExpiresAt: access.expiresAt,
        refreshToken: refresh.token,
        refreshExpiresAt: refresh.expiresAt,
      },
    };
  });

  if (outcome.kind === "reuse") {
    throw new ApiError(401, "refresh_reuse", "检测到刷新凭据重放，设备凭据已全部撤销");
  }
  if (outcome.kind === "invalid") {
    throw new ApiError(401, "invalid_grant", "刷新凭据无效或已过期");
  }
  return outcome.credentials;
}
