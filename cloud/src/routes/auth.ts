import { hashPassword, verifyPassword, dummyPasswordCheck } from "../passwords.js";
import { newId } from "../ids.js";
import {
  ApiError,
  enforceRateLimit,
  jsonResponse,
  readJson,
  recordAudit,
} from "../http.js";
import {
  createWebSession,
  requireWebSession,
  revokedSessionCookie,
  revokeWebSession,
  sessionCookie,
  type AccountRow,
} from "../auth.js";
import type { RequestContext } from "../http.js";
import {
  normalizeEmail,
  normalizeTimezone,
  optionalString,
  requireBoolean,
  requirePassword,
  requireString,
} from "../validation.js";

interface RegisterBody {
  email?: unknown;
  password?: unknown;
  display_name?: unknown;
  timezone?: unknown;
}

interface LoginBody {
  email?: unknown;
  password?: unknown;
}

interface PatchMeBody {
  display_name?: unknown;
  timezone?: unknown;
  upload_project?: unknown;
}

interface DeleteMeBody {
  password?: unknown;
}

interface ChangePasswordBody {
  current_password?: unknown;
  new_password?: unknown;
}

const ACCOUNT_COLUMNS =
  "id, email, display_name, timezone, upload_project, usage_revision, created_at";

export function serializeAccount(account: AccountRow) {
  return {
    id: account.id,
    email: account.email,
    display_name: account.display_name,
    timezone: account.timezone,
    upload_project: account.upload_project,
    usage_revision: account.usage_revision,
    created_at: account.created_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (code === "23505") return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && message.includes("duplicate key");
}

async function loadAccount(ctx: RequestContext, accountId: string): Promise<AccountRow> {
  const result = await ctx.app.db.query<AccountRow>(
    `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = $1 AND deleted_at IS NULL`,
    [accountId],
  );
  const account = result.rows[0];
  if (!account) throw new ApiError(401, "unauthorized", "账号不存在");
  return account;
}

export async function handleRegister(ctx: RequestContext): Promise<Response> {
  enforceRateLimit(ctx, "auth", `register:${ctx.clientIp}`);
  const body = await readJson<RegisterBody>(ctx.request);
  const email = normalizeEmail(body.email);
  const password = requirePassword(body.password);
  const displayName = optionalString(body.display_name, "display_name", { max: 80 })
    ?? email.split("@")[0];
  const timezone = body.timezone === undefined ? "UTC" : normalizeTimezone(body.timezone);
  const now = ctx.app.now();
  const accountId = newId("acc");
  const passwordHash = await hashPassword(password);

  try {
    await ctx.app.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO accounts (
           id, email, display_name, timezone, upload_project, usage_revision, created_at
         ) VALUES ($1, $2, $3, $4, FALSE, 0, $5)`,
        [accountId, email, displayName, timezone, now],
      );
      await tx.query(
        `INSERT INTO account_credentials (account_id, password_hash, email_verified, updated_at)
         VALUES ($1, $2, FALSE, $3)`,
        [accountId, passwordHash, now],
      );
      await recordAudit(tx, {
        accountId,
        actorType: "account",
        action: "account.register",
        targetType: "account",
        targetId: accountId,
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ApiError(409, "email_taken", "该邮箱已注册");
    }
    throw error;
  }

  const sessionToken = await createWebSession(ctx.app.db, ctx.app.config, accountId, now);
  const account = await loadAccount(ctx, accountId);
  return jsonResponse(
    { account: serializeAccount(account) },
    { status: 201, headers: { "Set-Cookie": sessionCookie(sessionToken, ctx.app.config) } },
  );
}

export async function handleLogin(ctx: RequestContext): Promise<Response> {
  enforceRateLimit(ctx, "auth", `login:${ctx.clientIp}`);
  const body = await readJson<LoginBody>(ctx.request);
  const email = normalizeEmail(body.email);
  if (typeof body.password !== "string" || body.password.length === 0) {
    throw new ApiError(400, "invalid_password", "密码不能为空");
  }
  const now = ctx.app.now();
  const result = await ctx.app.db.query<AccountRow & { password_hash: string }>(
    `SELECT ${ACCOUNT_COLUMNS.split(", ").map((column) => `a.${column}`).join(", ")},
            c.password_hash
     FROM accounts a JOIN account_credentials c ON c.account_id = a.id
     WHERE a.email = $1 AND a.deleted_at IS NULL`,
    [email],
  );
  const row = result.rows[0];
  if (!row) {
    await dummyPasswordCheck(body.password);
    throw new ApiError(401, "invalid_credentials", "邮箱或密码不正确");
  }
  const valid = await verifyPassword(body.password, row.password_hash);
  if (!valid) throw new ApiError(401, "invalid_credentials", "邮箱或密码不正确");

  const sessionToken = await createWebSession(ctx.app.db, ctx.app.config, row.id, now);
  await recordAudit(ctx.app.db, {
    accountId: row.id,
    actorType: "account",
    action: "account.login",
    targetType: "account",
    targetId: row.id,
  });
  return jsonResponse(
    { account: serializeAccount(row) },
    { headers: { "Set-Cookie": sessionCookie(sessionToken, ctx.app.config) } },
  );
}

export async function handleLogout(ctx: RequestContext): Promise<Response> {
  const { tokenHash } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config, {
    mutating: true,
  });
  await revokeWebSession(ctx.app.db, tokenHash, ctx.app.now());
  return jsonResponse(
    { ok: true },
    { headers: { "Set-Cookie": revokedSessionCookie(ctx.app.config) } },
  );
}

export async function handleMe(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config);
  const [devices, facts] = await Promise.all([
    ctx.app.db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM devices WHERE account_id = $1 AND status = 'active'",
      [account.id],
    ),
    ctx.app.db.query<{ count: number; last_received_at: number | null }>(
      `SELECT count(*)::int AS count, max(received_at) AS last_received_at
       FROM usage_facts WHERE account_id = $1`,
      [account.id],
    ),
  ]);
  return jsonResponse({
    account: serializeAccount(account),
    active_devices: devices.rows[0]?.count ?? 0,
    fact_count: facts.rows[0]?.count ?? 0,
    last_received_at: facts.rows[0]?.last_received_at ?? null,
  });
}

export async function handlePatchMe(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config, {
    mutating: true,
  });
  const body = await readJson<PatchMeBody>(ctx.request);
  const updates: string[] = [];
  const params: unknown[] = [];
  if (body.display_name !== undefined) {
    params.push(requireString(body.display_name, "display_name", { max: 80 }));
    updates.push(`display_name = $${params.length}`);
  }
  if (body.timezone !== undefined) {
    params.push(normalizeTimezone(body.timezone));
    updates.push(`timezone = $${params.length}`);
  }
  if (body.upload_project !== undefined) {
    params.push(requireBoolean(body.upload_project, "upload_project"));
    updates.push(`upload_project = $${params.length}`);
  }
  if (updates.length === 0) throw new ApiError(400, "no_changes", "没有需要更新的字段");
  params.push(account.id);
  await ctx.app.db.query(
    `UPDATE accounts SET ${updates.join(", ")} WHERE id = $${params.length}`,
    params,
  );
  await recordAudit(ctx.app.db, {
    accountId: account.id,
    actorType: "account",
    action: "account.update",
    targetType: "account",
    targetId: account.id,
    metadata: { fields: Object.keys(body) },
  });
  return jsonResponse({ account: serializeAccount(await loadAccount(ctx, account.id)) });
}

export async function handleChangePassword(ctx: RequestContext): Promise<Response> {
  const { account, tokenHash } = await requireWebSession(
    ctx.request,
    ctx.app.db,
    ctx.app.config,
    { mutating: true },
  );
  enforceRateLimit(ctx, "auth", `password:${account.id}`);
  const body = await readJson<ChangePasswordBody>(ctx.request);
  if (typeof body.current_password !== "string" || body.current_password.length === 0) {
    throw new ApiError(400, "invalid_password", "请输入当前密码");
  }
  const newPassword = requirePassword(body.new_password);
  const credentials = await ctx.app.db.query<{ password_hash: string }>(
    "SELECT password_hash FROM account_credentials WHERE account_id = $1",
    [account.id],
  );
  const stored = credentials.rows[0]?.password_hash;
  if (!stored || !(await verifyPassword(body.current_password, stored))) {
    throw new ApiError(403, "invalid_password", "当前密码不正确");
  }
  const newHash = await hashPassword(newPassword);
  const now = ctx.app.now();
  await ctx.app.db.transaction(async (tx) => {
    await tx.query(
      "UPDATE account_credentials SET password_hash = $1, updated_at = $2 WHERE account_id = $3",
      [newHash, now, account.id],
    );
    // 改密后撤销其他网页会话，保留当前会话。
    await tx.query(
      `UPDATE web_sessions SET revoked_at = $1
       WHERE account_id = $2 AND token_hash <> $3 AND revoked_at IS NULL`,
      [now, account.id, tokenHash],
    );
    await recordAudit(tx, {
      accountId: account.id,
      actorType: "account",
      action: "account.password_changed",
      targetType: "account",
      targetId: account.id,
    });
  });
  return jsonResponse({ ok: true });
}

export async function handleDeleteMe(ctx: RequestContext): Promise<Response> {  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config, {
    mutating: true,
  });
  const body = await readJson<DeleteMeBody>(ctx.request);
  const password = requirePassword(body.password);
  const credentials = await ctx.app.db.query<{ password_hash: string }>(
    "SELECT password_hash FROM account_credentials WHERE account_id = $1",
    [account.id],
  );
  const stored = credentials.rows[0]?.password_hash;
  if (!stored || !(await verifyPassword(password, stored))) {
    throw new ApiError(403, "invalid_password", "密码不正确，账号未删除");
  }

  await ctx.app.db.transaction(async (tx) => {
    await recordAudit(tx, {
      accountId: account.id,
      actorType: "account",
      action: "account.delete",
      targetType: "account",
      targetId: account.id,
    });
    await tx.query("DELETE FROM usage_facts WHERE account_id = $1", [account.id]);
    await tx.query(
      `DELETE FROM ingest_batches WHERE device_id IN
         (SELECT id FROM devices WHERE account_id = $1)`,
      [account.id],
    );
    await tx.query(
      `DELETE FROM calibration_facts WHERE calibration_id IN
         (SELECT id FROM calibration_sessions WHERE account_id = $1)`,
      [account.id],
    );
    await tx.query("DELETE FROM calibration_sessions WHERE account_id = $1", [account.id]);
    await tx.query("DELETE FROM accounts WHERE id = $1", [account.id]);
  });
  return jsonResponse(
    { ok: true },
    { headers: { "Set-Cookie": revokedSessionCookie(ctx.app.config) } },
  );
}

export async function handleExport(ctx: RequestContext): Promise<Response> {
  const { account } = await requireWebSession(ctx.request, ctx.app.db, ctx.app.config);
  enforceRateLimit(ctx, "auth", `export:${account.id}`);
  const limit = 500_000;
  const [devices, facts] = await Promise.all([
    ctx.app.db.query<{
      id: string;
      display_name: string;
      platform: string;
      status: string;
      created_at: number;
    }>(
      `SELECT id, display_name, platform, status, created_at
       FROM devices WHERE account_id = $1 ORDER BY created_at`,
      [account.id],
    ),
    ctx.app.db.query<Record<string, unknown>>(
      `SELECT device_id, harness, record_key, occurred_at, received_at, provider, model,
              project, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens,
              cache_creation_1h_tokens, total_tokens, input_token_semantics, has_token_usage,
              credits, has_credit, reported_credits, billable, status
       FROM usage_facts WHERE account_id = $1
       ORDER BY occurred_at LIMIT ${limit + 1}`,
      [account.id],
    ),
  ]);
  const truncated = facts.rows.length > limit;
  return jsonResponse(
    {
      exported_at: ctx.app.now(),
      account: serializeAccount(account),
      devices: devices.rows,
      facts: truncated ? facts.rows.slice(0, limit) : facts.rows,
      truncated,
    },
    {
      headers: {
        "Content-Disposition": `attachment; filename="ytp-export-${account.id}.json"`,
      },
    },
  );
}
