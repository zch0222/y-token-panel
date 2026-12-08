import { hashToken, newId, newSecret, newUserCode, normalizeUserCode } from "../ids.js";
import {
  ApiError,
  enforceRateLimit,
  jsonResponse,
  readJson,
  recordAudit,
  type RequestContext,
} from "../http.js";
import {
  issueDeviceTokens,
  provisionDevice,
  requireWebSession,
  serializeAccountForDevice,
} from "../auth.js";
import type { AccountRow } from "../auth.js";
import { optionalString, requireString } from "../validation.js";

interface CreateBody {
  installation_id?: unknown;
  display_name?: unknown;
  platform?: unknown;
  app_version?: unknown;
}

interface TokenBody {
  device_code?: unknown;
}

interface ApproveBody {
  user_code?: unknown;
  decision?: unknown;
}

export async function handleCreateDeviceAuthorization(ctx: RequestContext): Promise<Response> {
  const { config, db, now } = ctx.app;
  const retryAfter = ctx.app.limiters.deviceAuth.take(`device-auth:${ctx.clientIp}`);
  if (retryAfter > 0) {
    throw new ApiError(429, "rate_limited", "请求过于频繁", {
      headers: { "Retry-After": String(retryAfter) },
    });
  }
  const body = await readJson<CreateBody>(ctx.request);
  const installationId = requireString(body.installation_id, "installation_id", {
    max: 100,
    pattern: /^[A-Za-z0-9_-]+$/,
  });
  const displayName = requireString(body.display_name, "display_name", { max: 80 });
  const platform = requireString(body.platform, "platform", { max: 40 });
  const appVersion = optionalString(body.app_version, "app_version", { max: 40 });

  const deviceCode = newSecret("ytd");
  const expiresAt = now() + config.deviceCodeTtlMs;
  let userCode = newUserCode();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await db.query("SELECT 1 FROM device_authorizations WHERE user_code = $1", [
      userCode,
    ]);
    if (existing.rows.length === 0) break;
    userCode = newUserCode();
  }
  await db.query(
    `INSERT INTO device_authorizations (
       id, device_code_hash, user_code, installation_id, display_name, platform,
       app_version, status, interval_seconds, created_at, expires_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10)`,
    [
      newId("dauth"),
      hashToken(deviceCode),
      userCode,
      installationId,
      displayName,
      platform,
      appVersion,
      config.devicePollIntervalSeconds,
      now(),
      expiresAt,
    ],
  );
  return jsonResponse(
    {
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: `${config.publicOrigin}/#/authorize?code=${encodeURIComponent(userCode)}`,
      expires_in: Math.floor(config.deviceCodeTtlMs / 1000),
      interval: config.devicePollIntervalSeconds,
    },
    { status: 201 },
  );
}

export async function handleDeviceAuthorizationToken(ctx: RequestContext): Promise<Response> {
  const { config, db, now } = ctx.app;
  const retryAfter = ctx.app.limiters.deviceToken.take(`device-token:${ctx.clientIp}`);
  if (retryAfter > 0) {
    throw new ApiError(429, "rate_limited", "请求过于频繁", {
      headers: { "Retry-After": String(retryAfter) },
    });
  }
  const body = await readJson<TokenBody>(ctx.request);
  const deviceCode = requireString(body.device_code, "device_code", { max: 200 });
  const tokenHash = hashToken(deviceCode);

  const outcome = await db.transaction(async (tx) => {
    const found = await tx.query<{
      id: string;
      status: string;
      account_id: string | null;
      installation_id: string;
      display_name: string;
      platform: string;
      app_version: string | null;
      interval_seconds: number;
      expires_at: number;
      last_polled_at: number | null;
    }>(
      `SELECT id, status, account_id, installation_id, display_name, platform,
              app_version, interval_seconds, expires_at, last_polled_at
       FROM device_authorizations WHERE device_code_hash = $1 FOR UPDATE`,
      [tokenHash],
    );
    const authorization = found.rows[0];
    if (!authorization) return { kind: "invalid" as const };
    if (authorization.expires_at <= now()) return { kind: "expired" as const };

    const intervalMs = authorization.interval_seconds * 1000;
    if (
      authorization.status === "pending" &&
      authorization.last_polled_at !== null &&
      now() - authorization.last_polled_at < intervalMs
    ) {
      const nextInterval = authorization.interval_seconds + 5;
      // 限速状态必须提交，不能随轮询错误一起回滚。
      await tx.query(
        `UPDATE device_authorizations
         SET last_polled_at = $1, interval_seconds = $2 WHERE id = $3`,
        [now(), nextInterval, authorization.id],
      );
      return { kind: "slow_down" as const, interval: nextInterval };
    }
    await tx.query("UPDATE device_authorizations SET last_polled_at = $1 WHERE id = $2", [
      now(),
      authorization.id,
    ]);

    if (authorization.status === "pending") {
      return { kind: "pending" as const, interval: authorization.interval_seconds };
    }
    if (authorization.status === "denied") return { kind: "denied" as const };
    if (authorization.status !== "approved" || authorization.account_id === null) {
      return { kind: "consumed" as const };
    }

    const device = await provisionDevice(
      tx,
      {
        accountId: authorization.account_id,
        installationId: authorization.installation_id,
        displayName: authorization.display_name,
        platform: authorization.platform,
        appVersion: authorization.app_version,
      },
      now(),
    );
    const tokens = await issueDeviceTokens(tx, config, device.deviceId, now());
    await tx.query(
      `UPDATE device_authorizations SET status = 'consumed', consumed_at = $1 WHERE id = $2`,
      [now(), authorization.id],
    );
    const account = await tx.query<AccountRow>(
      `SELECT id, email, display_name, timezone, upload_project, usage_revision, created_at
       FROM accounts WHERE id = $1`,
      [authorization.account_id],
    );
    const factCount = await tx.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM usage_facts
       WHERE account_id = $1 AND device_id = $2`,
      [authorization.account_id, device.deviceId],
    );
    await recordAudit(tx, {
      accountId: authorization.account_id,
      actorType: "device",
      action: "device.authorized",
      targetType: "device",
      targetId: device.deviceId,
    });
    return {
      kind: "ok" as const,
      device,
      tokens,
      account: account.rows[0],
      factCount: factCount.rows[0]?.count ?? 0,
    };
  });

  if (outcome.kind === "invalid") {
    throw new ApiError(400, "invalid_grant", "设备授权码无效");
  }
  if (outcome.kind === "expired") {
    throw new ApiError(400, "expired_token", "设备授权码已过期，请重新发起登录");
  }
  if (outcome.kind === "slow_down") {
    throw new ApiError(400, "slow_down", "轮询过快，请降低频率", {
      details: { interval: outcome.interval },
    });
  }
  if (outcome.kind === "pending") {
    throw new ApiError(400, "authorization_pending", "等待用户在网页确认设备", {
      details: { interval: outcome.interval },
    });
  }
  if (outcome.kind === "denied") {
    throw new ApiError(400, "access_denied", "用户拒绝了设备授权");
  }
  if (outcome.kind === "consumed") {
    throw new ApiError(400, "invalid_grant", "设备授权已被使用，请重新发起登录");
  }

  return jsonResponse({
    device_id: outcome.device.deviceId,
    stream_id: outcome.device.streamId,
    stream_last_seq: outcome.device.streamLastSeq,
    fact_count: outcome.factCount,
    device: {
      id: outcome.device.deviceId,
      display_name: outcome.device.displayName,
      platform: outcome.device.platform,
    },
    account: serializeAccountForDevice(outcome.account),
    access_token: outcome.tokens.accessToken,
    access_expires_at: outcome.tokens.accessExpiresAt,
    refresh_token: outcome.tokens.refreshToken,
    refresh_expires_at: outcome.tokens.refreshExpiresAt,
  });
}

export async function handleLookupDeviceAuthorization(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config);
  enforceRateLimit(ctx, "deviceAuth", `lookup:${account.id}`);
  const code = normalizeUserCode(ctx.url.searchParams.get("code") ?? "");
  if (code === "") throw new ApiError(400, "invalid_code", "缺少设备码");
  const result = await ctx.app.db.query<{
    user_code: string;
    display_name: string;
    platform: string;
    status: string;
    expires_at: number;
    account_id: string | null;
  }>(
    `SELECT user_code, display_name, platform, status, expires_at, account_id
     FROM device_authorizations WHERE user_code = $1`,
    [code],
  );
  const row = result.rows[0];
  if (!row) throw new ApiError(404, "not_found", "设备码不存在");
  const expired = row.expires_at <= ctx.app.now();
  return jsonResponse({
    user_code: row.user_code,
    device_name: row.display_name,
    platform: row.platform,
    status: expired && row.status === "pending" ? "expired" : row.status,
    expires_at: row.expires_at,
    approved_by_self: row.account_id === account.id,
  });
}

export async function handleApproveDeviceAuthorization(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config, {
    mutating: true,
  });
  enforceRateLimit(ctx, "deviceAuth", `approve:${account.id}`);
  const body = await readJson<ApproveBody>(ctx.request);
  const code = normalizeUserCode(requireString(body.user_code, "user_code", { max: 20 }));
  if (body.decision !== "approve" && body.decision !== "deny") {
    throw new ApiError(400, "invalid_decision", "decision 必须是 approve 或 deny");
  }
  const now = ctx.app.now();
  const outcome = await ctx.app.db.transaction(async (tx) => {
    const found = await tx.query<{ id: string; status: string; expires_at: number }>(
      "SELECT id, status, expires_at FROM device_authorizations WHERE user_code = $1 FOR UPDATE",
      [code],
    );
    const row = found.rows[0];
    if (!row) throw new ApiError(404, "not_found", "设备码不存在");
    if (row.status !== "pending") {
      throw new ApiError(409, "already_decided", "该设备码已经被处理");
    }
    if (row.expires_at <= now) {
      throw new ApiError(409, "expired", "设备码已过期，请在本地重新发起登录");
    }
    await tx.query(
      `UPDATE device_authorizations
       SET status = $1, account_id = $2, approved_at = $3
       WHERE id = $4`,
      [body.decision === "approve" ? "approved" : "denied", account.id, now, row.id],
    );
    await recordAudit(tx, {
      accountId: account.id,
      actorType: "account",
      action: body.decision === "approve" ? "device.authorization_approved" : "device.authorization_denied",
      targetType: "device_authorization",
      targetId: row.id,
    });
    return { status: body.decision === "approve" ? "approved" : "denied" };
  });
  return jsonResponse(outcome);
}
