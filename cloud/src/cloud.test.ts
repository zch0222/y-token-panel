import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCloudApp, type CloudApp } from "./app.js";

const ORIGIN = "http://127.0.0.1:4100";

interface CallOptions {
  body?: unknown;
  cookie?: string;
  token?: string;
  headers?: Record<string, string>;
}

interface CallResult {
  status: number;
  json: Record<string, unknown>;
  headers: Headers;
}

let app: CloudApp;

function call(method: string, path: string, options: CallOptions = {}): Promise<CallResult> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-requested-with": "ytp-web",
    ...(options.headers ?? {}),
  };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  return app
    .fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
    )
    .then(async (response) => ({
      status: response.status,
      json: (await response.json().catch(() => ({}))) as Record<string, unknown>,
      headers: response.headers,
    }));
}

function cookieFrom(response: CallResult): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("缺少 Set-Cookie");
  return setCookie.split(";")[0];
}

async function register(email: string, password = "correct-horse"): Promise<{
  cookie: string;
  accountId: string;
}> {
  const response = await call("POST", "/v1/auth/register", {
    body: { email, password, display_name: email.split("@")[0] },
  });
  expect(response.status).toBe(201);
  return {
    cookie: cookieFrom(response),
    accountId: (response.json.account as { id: string }).id,
  };
}

async function authorizeDevice(
  cookie: string,
  installationId = "installation-test-1",
): Promise<{
  accessToken: string;
  refreshToken: string;
  deviceId: string;
  streamId: string;
  factCount: number;
  streamLastSeq: number;
}> {
  const created = await call("POST", "/v1/device-authorizations", {
    body: {
      installation_id: installationId,
      display_name: "Test Device",
      platform: "win32",
      app_version: "0.1.0",
    },
  });
  expect(created.status).toBe(201);
  const userCode = created.json.user_code as string;
  const deviceCode = created.json.device_code as string;

  const lookup = await call(
    "GET",
    `/v1/device-authorizations/lookup?code=${encodeURIComponent(userCode)}`,
    { cookie },
  );
  expect(lookup.status).toBe(200);
  expect(lookup.json.device_name).toBe("Test Device");

  const approved = await call("POST", "/v1/device-authorizations/approve", {
    cookie,
    body: { user_code: userCode, decision: "approve" },
  });
  expect(approved.status).toBe(200);

  const token = await call("POST", "/v1/device-authorizations/token", {
    body: { device_code: deviceCode },
  });
  expect(token.status).toBe(200);
  return {
    accessToken: token.json.access_token as string,
    refreshToken: token.json.refresh_token as string,
    deviceId: token.json.device_id as string,
    streamId: token.json.stream_id as string,
    factCount: token.json.fact_count as number,
    streamLastSeq: token.json.stream_last_seq as number,
  };
}

function event(seq: number, recordKey: string, overrides: Record<string, unknown> = {}) {
  return {
    seq,
    op: "upsert",
    record_key: recordKey,
    payload_hash: `hash-${recordKey}`,
    occurred_at: Date.UTC(2026, 0, 5, 12, 0, 0),
    harness: "claude",
    provider: "Anthropic",
    model: "claude-sonnet",
    input_tokens: 100,
    output_tokens: 50,
    cache_read_tokens: 20,
    cache_creation_tokens: 0,
    cache_creation_1h_tokens: 0,
    total_tokens: 150,
    input_token_semantics: "fresh",
    has_token_usage: true,
    credits: 1.5,
    has_credit: true,
    reported_credits: 1.5,
    billable: true,
    status: "success",
    ...overrides,
  };
}

function batch(streamId: string, fromSeq: number, events: unknown[], extra: Record<string, unknown> = {}) {
  return {
    protocol_version: 1,
    stream_id: streamId,
    batch_id: `batch-${fromSeq}-${fromSeq + events.length - 1}`,
    from_seq: fromSeq,
    to_seq: fromSeq + events.length - 1,
    events,
    ...extra,
  };
}

beforeEach(async () => {
  app = await createCloudApp({
    databaseUrl: "pglite://memory",
    config: { publicOrigin: ORIGIN, devicePollIntervalSeconds: 1, cookieSecure: false },
  });
});

afterEach(async () => {
  await app.close();
});

describe("cloud auth and device authorization", () => {
  it("registers, logs in and rejects wrong passwords", async () => {
    const { cookie } = await register("user@example.com");
    const me = await call("GET", "/v1/me", { cookie });
    expect(me.status).toBe(200);
    expect((me.json.account as { email: string }).email).toBe("user@example.com");

    const duplicate = await call("POST", "/v1/auth/register", {
      body: { email: "user@example.com", password: "correct-horse" },
    });
    expect(duplicate.status).toBe(409);

    const wrong = await call("POST", "/v1/auth/login", {
      body: { email: "user@example.com", password: "wrong-password" },
    });
    expect(wrong.status).toBe(401);
  });

  it("修改密码后旧密码失效并撤销其他网页会话", async () => {
    const { cookie } = await register("password@example.com");
    const secondLogin = await call("POST", "/v1/auth/login", {
      body: { email: "password@example.com", password: "correct-horse" },
    });
    expect(secondLogin.status).toBe(200);
    const secondCookie = cookieFrom(secondLogin);

    const changed = await call("POST", "/v1/auth/password", {
      cookie,
      body: { current_password: "correct-horse", new_password: "new-password-1" },
    });
    expect(changed.status).toBe(200);

    const oldLogin = await call("POST", "/v1/auth/login", {
      body: { email: "password@example.com", password: "correct-horse" },
    });
    expect(oldLogin.status).toBe(401);
    const newLogin = await call("POST", "/v1/auth/login", {
      body: { email: "password@example.com", password: "new-password-1" },
    });
    expect(newLogin.status).toBe(200);

    const revoked = await call("GET", "/v1/me", { cookie: secondCookie });
    expect(revoked.status).toBe(401);
    const current = await call("GET", "/v1/me", { cookie });
    expect(current.status).toBe(200);
  });

  it("rejects web mutations without the same-origin marker", async () => {
    const { cookie } = await register("csrf@example.com");
    const response = await app.fetch(
      new Request(`${ORIGIN}/v1/auth/logout`, {
        method: "POST",
        headers: { cookie },
      }),
    );
    expect(response.status).toBe(403);
  });

  it("completes the device authorization flow", async () => {
    const { cookie, accountId } = await register("device@example.com");
    const device = await authorizeDevice(cookie);
    expect(device.deviceId).toBeTruthy();
    expect(device.streamId).toBeTruthy();

    const devices = await call("GET", "/v1/devices", { cookie });
    expect(devices.status).toBe(200);
    const list = devices.json.devices as Array<{
      id: string;
      status: string;
      initial_sync: boolean;
    }>;
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(device.deviceId);
    expect(list[0].status).toBe("active");
    expect(device.factCount).toBe(0);
    expect(device.streamLastSeq).toBe(0);
    expect(list[0].initial_sync).toBe(true);

    const done = await call("POST", "/v1/devices/heartbeat", {
      token: device.accessToken,
      body: { pending_count: 0, initial_sync: false },
    });
    expect(done.status).toBe(200);
    const afterDone = await call("GET", "/v1/devices", { cookie });
    expect((afterDone.json.devices as Array<{ initial_sync: boolean }>)[0].initial_sync).toBe(false);

    // 初始同步一旦完成，后续积压不能把网页重新标记为“初始同步中”。
    const backlog = await call("POST", "/v1/devices/heartbeat", {
      token: device.accessToken,
      body: { pending_count: 5, initial_sync: true },
    });
    expect(backlog.status).toBe(200);
    const afterBacklog = await call("GET", "/v1/devices", { cookie });
    expect((afterBacklog.json.devices as Array<{ initial_sync: boolean }>)[0].initial_sync).toBe(false);

    const audit = await app.db.query<{ action: string }>(
      "SELECT action FROM audit_events WHERE account_id = $1",
      [accountId],
    );
    expect(audit.rows.map((row) => row.action)).toContain("device.authorized");
  });
});

describe("usage ingestion", () => {
  it("applies batches idempotently and reports aggregates", async () => {
    const { cookie } = await register("ingest@example.com");
    const device = await authorizeDevice(cookie);

    const first = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "key-1"), event(2, "key-2")]),
    });
    expect(first.status).toBe(200);
    expect(first.json.last_seq).toBe(2);
    expect(first.json.duplicate).toBe(false);

    const duplicate = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "key-1"), event(2, "key-2")]),
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.json.duplicate).toBe(true);
    expect(duplicate.json.last_seq).toBe(2);

    const range = `from=${Date.UTC(2026, 0, 5)}&to=${Date.UTC(2026, 0, 6)}`;
    const summary = await call("GET", `/v1/usage/summary?${range}`, { cookie });
    expect(summary.status).toBe(200);
    const value = summary.json.summary as {
      requests: number;
      tokens: number;
      input_tokens: number;
      output_tokens: number;
      cache_rate: number;
      credits: number | null;
      mixed_credit_units: boolean;
      devices: number;
    };
    expect(value.requests).toBe(2);
    expect(value.tokens).toBe(300);
    expect(value.input_tokens).toBe(200);
    expect(value.output_tokens).toBe(100);
    expect(value.cache_rate).toBeCloseTo(40 / 240);
    expect(value.credits).toBe(3);
    expect(value.mixed_credit_units).toBe(false);
    expect(value.devices).toBe(1);

    const trend = await call("GET", `/v1/usage/trend?${range}&bucket=day`, { cookie });
    expect(trend.status).toBe(200);
    const points = trend.json.points as Array<{ key: string; tokens: number }>;
    expect(points).toHaveLength(1);
    expect(points[0].key).toBe("2026-01-05");
    expect(points[0].tokens).toBe(300);

    const breakdown = await call("GET", `/v1/usage/breakdown?${range}&by=model`, { cookie });
    expect(breakdown.status).toBe(200);
    const rows = breakdown.json.rows as Array<{ key: string; requests: number }>;
    expect(rows[0].key).toBe("claude-sonnet");
    expect(rows[0].requests).toBe(2);

    const facets = await call("GET", `/v1/usage/facets?${range}&harness=codex`, { cookie });
    expect(facets.status).toBe(200);
    expect(facets.json.harnesses).toContain("claude");
    expect(facets.json.models).toContain("claude-sonnet");
  });

  it("requires contiguous sequence numbers", async () => {
    const { cookie } = await register("sequence@example.com");
    const device = await authorizeDevice(cookie);

    const first = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "key-1")]),
    });
    expect(first.status).toBe(200);

    const gap = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 3, [event(3, "key-3")]),
    });
    expect(gap.status).toBe(409);
    expect(gap.json.error).toBe("sequence_gap");

    const duplicate = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "key-1")]),
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.json.duplicate).toBe(true);

    const overlap = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "key-1"), event(2, "key-2")]),
    });
    expect(overlap.status).toBe(409);
    expect(overlap.json.error).toBe("sequence_conflict");
  });

  it("applies deletes and updates existing facts", async () => {
    const { cookie } = await register("delete@example.com");
    const device = await authorizeDevice(cookie);
    const range = `from=${Date.UTC(2026, 0, 5)}&to=${Date.UTC(2026, 0, 6)}`;

    await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "key-1"), event(2, "key-2")]),
    });
    const update = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 3, [
        event(3, "key-1", { total_tokens: 999, output_tokens: 899 }),
        { ...event(4, "key-2"), op: "delete" },
      ]),
    });
    expect(update.status).toBe(200);

    const summary = await call("GET", `/v1/usage/summary?${range}`, { cookie });
    const value = summary.json.summary as { requests: number; tokens: number };
    expect(value.requests).toBe(1);
    expect(value.tokens).toBe(999);
  });

  it("重新授权同一安装实例返回原设备、流与已接收事实数", async () => {
    const { cookie } = await register("reauth@example.com");
    const first = await authorizeDevice(cookie);
    await call("POST", "/v1/usage/batches", {
      token: first.accessToken,
      body: batch(first.streamId, 1, [event(1, "key-1")]),
    });

    const again = await authorizeDevice(cookie);
    expect(again.deviceId).toBe(first.deviceId);
    expect(again.streamId).toBe(first.streamId);
    expect(again.streamLastSeq).toBe(1);
    expect(again.factCount).toBe(1);
  });

  it("同一账号两台设备上报相同记录键时分别计量", async () => {
    const { cookie } = await register("multi@example.com");
    const first = await authorizeDevice(cookie, "installation-a");
    const second = await authorizeDevice(cookie, "installation-b");
    expect(first.deviceId).not.toBe(second.deviceId);

    const firstPost = await call("POST", "/v1/usage/batches", {
      token: first.accessToken,
      body: batch(first.streamId, 1, [event(1, "same-key")]),
    });
    expect(firstPost.status).toBe(200);
    const secondPost = await call("POST", "/v1/usage/batches", {
      token: second.accessToken,
      body: batch(second.streamId, 1, [event(1, "same-key")]),
    });
    expect(secondPost.status).toBe(200);

    const range = `from=${Date.UTC(2026, 0, 5)}&to=${Date.UTC(2026, 0, 6)}`;
    const summary = await call("GET", `/v1/usage/summary?${range}`, { cookie });
    const value = summary.json.summary as { requests: number; tokens: number; devices: number };
    expect(value.requests).toBe(2);
    expect(value.tokens).toBe(300);
    expect(value.devices).toBe(2);
  });

  it("isolates accounts from each other", async () => {
    const first = await register("first@example.com");
    const second = await register("second@example.com");
    const device = await authorizeDevice(first.cookie);
    await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "key-1")]),
    });

    const range = `from=${Date.UTC(2026, 0, 5)}&to=${Date.UTC(2026, 0, 6)}`;
    const summary = await call("GET", `/v1/usage/summary?${range}`, { cookie: second.cookie });
    expect(summary.status).toBe(200);
    expect((summary.json.summary as { requests: number }).requests).toBe(0);

    const forbidden = await call("DELETE", `/v1/devices/${device.deviceId}`, {
      cookie: second.cookie,
      body: {},
    });
    expect(forbidden.status).toBe(404);
  });

  it("rejects future timestamps and invalid protocol versions", async () => {
    const { cookie } = await register("validate@example.com");
    const device = await authorizeDevice(cookie);
    const future = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [
        event(1, "key-1", { occurred_at: Date.now() + 48 * 60 * 60 * 1000 }),
      ]),
    });
    expect(future.status).toBe(422);
    expect(future.json.error).toBe("clock_skew");

    const wrongProtocol = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: { ...batch(device.streamId, 1, [event(1, "key-1")]), protocol_version: 2 },
    });
    expect(wrongProtocol.status).toBe(422);
    expect(wrongProtocol.json.error).toBe("unsupported_protocol");
  });

  it("按账号 IANA 时区切分日桶", async () => {
    const { cookie } = await register("timezone@example.com");
    const device = await authorizeDevice(cookie);
    const patched = await call("PATCH", "/v1/me", {
      cookie,
      body: { timezone: "Asia/Shanghai" },
    });
    expect(patched.status).toBe(200);

    const jan5NoonUtc = Date.UTC(2026, 0, 5, 12, 0, 0);
    const jan5EveningUtc = Date.UTC(2026, 0, 5, 20, 0, 0);
    const posted = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [
        event(1, "tz-morning", { occurred_at: jan5NoonUtc }),
        event(2, "tz-evening", { occurred_at: jan5EveningUtc }),
      ]),
    });
    expect(posted.status).toBe(200);

    const range = `from=${Date.UTC(2026, 0, 5)}&to=${Date.UTC(2026, 0, 8)}`;
    const trend = await call("GET", `/v1/usage/trend?${range}&bucket=day`, { cookie });
    expect(trend.status).toBe(200);
    const points = trend.json.points as Array<{ key: string; tokens: number }>;
    expect(points.map((point) => point.key)).toEqual(["2026-01-05", "2026-01-06"]);
    expect(points[0].tokens).toBe(150);
    expect(points[1].tokens).toBe(150);
  });

  it("guards against anomalous bulk deletes", async () => {
    const { cookie } = await register("bulk@example.com");
    const device = await authorizeDevice(cookie);
    const events = Array.from({ length: 1200 }, (_, index) => event(index + 1, `key-${index + 1}`));
    for (let offset = 0; offset < events.length; offset += 500) {
      const slice = events.slice(offset, offset + 500);
      const response = await call("POST", "/v1/usage/batches", {
        token: device.accessToken,
        body: batch(device.streamId, offset + 1, slice),
      });
      expect(response.status).toBe(200);
    }
    const deletes = Array.from({ length: 1100 }, (_, index) => ({
      ...event(1201 + index, `key-${index + 1}`),
      op: "delete",
    }));
    const rejected = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1201, deletes.slice(0, 500)),
    });
    expect(rejected.status).toBe(409);
    expect(rejected.json.error).toBe("calibration_required");
  });
});

describe("账号数据导出与删除", () => {
  it("导出包含设备与事实，删除账号需要密码并清理全部数据", async () => {
    const { cookie } = await register("export@example.com");
    const device = await authorizeDevice(cookie);
    await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "key-1")]),
    });

    const exported = await call("GET", "/v1/me/export", { cookie });
    expect(exported.status).toBe(200);
    expect((exported.json.devices as unknown[]).length).toBe(1);
    expect((exported.json.facts as unknown[]).length).toBe(1);
    expect(exported.json.truncated).toBe(false);

    const wrong = await call("DELETE", "/v1/me", {
      cookie,
      body: { password: "wrong-password" },
    });
    expect(wrong.status).toBe(403);

    const deleted = await call("DELETE", "/v1/me", {
      cookie,
      body: { password: "correct-horse" },
    });
    expect(deleted.status).toBe(200);

    const after = await call("GET", "/v1/me", { cookie });
    expect(after.status).toBe(401);
    const login = await call("POST", "/v1/auth/login", {
      body: { email: "export@example.com", password: "correct-horse" },
    });
    expect(login.status).toBe(401);
    const rejected = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 2, [event(2, "key-2")]),
    });
    expect(rejected.status).toBe(401);
  });
});

describe("device credentials", () => {
  it("rotates refresh tokens and detects reuse", async () => {
    const { cookie } = await register("refresh@example.com");
    const device = await authorizeDevice(cookie);

    const rotated = await call("POST", "/v1/device-credentials/refresh", {
      body: { refresh_token: device.refreshToken },
    });
    expect(rotated.status).toBe(200);
    expect(rotated.json.refresh_token).not.toBe(device.refreshToken);

    const reuse = await call("POST", "/v1/device-credentials/refresh", {
      body: { refresh_token: device.refreshToken },
    });
    expect(reuse.status).toBe(401);
    expect(reuse.json.error).toBe("refresh_reuse");

    const afterReuse = await call("POST", "/v1/device-credentials/refresh", {
      body: { refresh_token: rotated.json.refresh_token },
    });
    expect(afterReuse.status).toBe(401);
  });

  it("stops ingestion after device revocation", async () => {
    const { cookie } = await register("revoke@example.com");
    const device = await authorizeDevice(cookie);
    const revoked = await call("DELETE", `/v1/devices/${device.deviceId}`, {
      cookie,
      body: {},
    });
    expect(revoked.status).toBe(200);
    const rejected = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "key-1")]),
    });
    expect(rejected.status).toBe(401);
  });
});

describe("calibration", () => {
  it("stages a full snapshot and swaps it atomically", async () => {
    const { cookie } = await register("calibrate@example.com");
    const device = await authorizeDevice(cookie);
    const range = `from=${Date.UTC(2026, 0, 5)}&to=${Date.UTC(2026, 0, 6)}`;

    await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(device.streamId, 1, [event(1, "old-key"), event(2, "keep-key")]),
    });

    const started = await call("POST", "/v1/devices/self/calibration", {
      token: device.accessToken,
      body: { reason: "local database rebuilt" },
    });
    expect(started.status).toBe(201);
    const calibrationId = started.json.calibration_id as string;
    const newStream = started.json.stream_id as string;

    const staged = await call("POST", "/v1/usage/batches", {
      token: device.accessToken,
      body: batch(newStream, 1, [event(1, "keep-key", { total_tokens: 777 })], {
        calibration_id: calibrationId,
      }),
    });
    expect(staged.status).toBe(200);

    const midSummary = await call("GET", `/v1/usage/summary?${range}`, { cookie });
    expect((midSummary.json.summary as { requests: number }).requests).toBe(2);

    const completed = await call("POST", "/v1/devices/self/calibration/complete", {
      token: device.accessToken,
      body: { calibration_id: calibrationId },
    });
    expect(completed.status).toBe(200);
    expect(completed.json.records).toBe(1);

    const afterSummary = await call("GET", `/v1/usage/summary?${range}`, { cookie });
    expect((afterSummary.json.summary as { requests: number }).requests).toBe(1);
    expect((afterSummary.json.summary as { tokens: number }).tokens).toBe(777);
  });
});
