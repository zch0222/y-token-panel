import {
  ApiError,
  jsonResponse,
  recordAudit,
  type RequestContext,
} from "../http.js";
import { hashRequest } from "../ids.js";
import { requireDevice, revokeDeviceCredentials } from "../auth.js";
import { notifyRevision } from "../notifier.js";
import {
  optionalString,
  requireBoolean,
  requireInteger,
  requireNumber,
  requireString,
} from "../validation.js";

export const PROTOCOL_VERSION = 1;
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

export interface UsageEventInput {
  seq: number;
  op: "upsert" | "delete";
  record_key: string;
  payload_hash: string;
  occurred_at: number;
  harness: string;
  provider: string;
  model: string;
  project: string | null;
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
  reported_credits: number | null;
  billable: boolean | null;
  status: "success" | "error";
}

interface BatchBody {
  protocol_version?: unknown;
  stream_id?: unknown;
  batch_id?: unknown;
  calibration_id?: unknown;
  from_seq?: unknown;
  to_seq?: unknown;
  events?: unknown;
}

async function readBatchJson(request: Request, maxBytes: number): Promise<{ body: BatchBody; raw: string }> {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) {
    throw new ApiError(413, "payload_too_large", `批次超过 ${maxBytes} 字节，请减小批次`);
  }
  if (raw.trim() === "") throw new ApiError(400, "invalid_json", "请求体不能为空");
  try {
    return { body: JSON.parse(raw) as BatchBody, raw };
  } catch {
    throw new ApiError(400, "invalid_json", "请求体不是合法 JSON");
  }
}

function tokenField(value: unknown, field: string): number {
  if (value === undefined || value === null) return 0;
  return requireInteger(value, field, { min: 0, max: Number.MAX_SAFE_INTEGER });
}

function optionalNumberField(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  return requireNumber(value, field, { min: 0 });
}

function parseEvent(
  value: unknown,
  index: number,
  uploadProject: boolean,
  now: number,
): UsageEventInput {
  if (typeof value !== "object" || value === null) {
    throw new ApiError(422, "invalid_event", `events[${index}] 必须是对象`);
  }
  const event = value as Record<string, unknown>;
  const prefix = `events[${index}]`;
  const seq = requireInteger(event.seq, `${prefix}.seq`, { min: 1 });
  if (event.op !== "upsert" && event.op !== "delete") {
    throw new ApiError(422, "invalid_event", `${prefix}.op 必须是 upsert 或 delete`);
  }
  const recordKey = requireString(event.record_key, `${prefix}.record_key`, {
    max: 128,
    pattern: /^[A-Za-z0-9_-]+$/,
  });
  const payloadHash = requireString(event.payload_hash, `${prefix}.payload_hash`, {
    max: 128,
    pattern: /^[A-Za-z0-9_-]+$/,
  });
  const occurredAt = requireInteger(event.occurred_at, `${prefix}.occurred_at`, { min: 1 });
  if (occurredAt > now + MAX_FUTURE_SKEW_MS) {
    throw new ApiError(422, "clock_skew", `${prefix}.occurred_at 超前服务端时间超过 24 小时`);
  }
  const harness = requireString(event.harness, `${prefix}.harness`, { max: 40 });
  if (event.input_token_semantics !== "fresh" && event.input_token_semantics !== "total") {
    throw new ApiError(422, "invalid_event", `${prefix}.input_token_semantics 不合法`);
  }
  if (event.status !== "success" && event.status !== "error") {
    throw new ApiError(422, "invalid_event", `${prefix}.status 不合法`);
  }
  const billable =
    event.billable === undefined || event.billable === null
      ? null
      : requireBoolean(event.billable, `${prefix}.billable`);
  const project = uploadProject
    ? optionalString(event.project, `${prefix}.project`, { max: 200 })
    : null;
  return {
    seq,
    op: event.op,
    record_key: recordKey,
    payload_hash: payloadHash,
    occurred_at: occurredAt,
    harness,
    provider: optionalString(event.provider, `${prefix}.provider`, { max: 200 }) ?? "",
    model: optionalString(event.model, `${prefix}.model`, { max: 200 }) ?? "",
    project,
    input_tokens: tokenField(event.input_tokens, `${prefix}.input_tokens`),
    output_tokens: tokenField(event.output_tokens, `${prefix}.output_tokens`),
    cache_read_tokens: tokenField(event.cache_read_tokens, `${prefix}.cache_read_tokens`),
    cache_creation_tokens: tokenField(
      event.cache_creation_tokens,
      `${prefix}.cache_creation_tokens`,
    ),
    cache_creation_1h_tokens: tokenField(
      event.cache_creation_1h_tokens,
      `${prefix}.cache_creation_1h_tokens`,
    ),
    total_tokens: tokenField(event.total_tokens, `${prefix}.total_tokens`),
    input_token_semantics: event.input_token_semantics,
    has_token_usage: requireBoolean(event.has_token_usage, `${prefix}.has_token_usage`),
    credits: event.credits === undefined ? 0 : requireNumber(event.credits, `${prefix}.credits`, { min: 0 }),
    has_credit: requireBoolean(event.has_credit, `${prefix}.has_credit`),
    reported_credits: optionalNumberField(event.reported_credits, `${prefix}.reported_credits`),
    billable,
    status: event.status,
  };
}

const FACT_COLUMNS = [
  "occurred_at", "received_at", "provider", "model", "project",
  "input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens",
  "cache_creation_1h_tokens", "total_tokens", "input_token_semantics",
  "has_token_usage", "credits", "has_credit", "reported_credits", "billable",
  "status", "payload_hash",
];

function factValues(event: UsageEventInput, receivedAt: number): unknown[] {
  return [
    event.occurred_at,
    receivedAt,
    event.provider,
    event.model,
    event.project,
    event.input_tokens,
    event.output_tokens,
    event.cache_read_tokens,
    event.cache_creation_tokens,
    event.cache_creation_1h_tokens,
    event.total_tokens,
    event.input_token_semantics,
    event.has_token_usage,
    event.credits,
    event.has_credit,
    event.reported_credits,
    event.billable,
    event.status,
    event.payload_hash,
  ];
}

const FACT_UPDATE_SET = FACT_COLUMNS.map((column) => `${column} = excluded.${column}`).join(", ");

const UPSERT_FACT_SQL = `INSERT INTO usage_facts (
    account_id, device_id, harness, record_key, ${FACT_COLUMNS.join(", ")}
  ) VALUES (${Array.from({ length: FACT_COLUMNS.length + 4 }, (_, index) => `$${index + 1}`).join(", ")})
  ON CONFLICT (account_id, device_id, harness, record_key)
  DO UPDATE SET ${FACT_UPDATE_SET}`;

const UPSERT_CALIBRATION_SQL = `INSERT INTO calibration_facts (
    calibration_id, harness, record_key, ${FACT_COLUMNS.join(", ")}
  ) VALUES (${Array.from({ length: FACT_COLUMNS.length + 3 }, (_, index) => `$${index + 1}`).join(", ")})
  ON CONFLICT (calibration_id, harness, record_key)
  DO UPDATE SET ${FACT_UPDATE_SET}`;

export async function handleUsageBatch(ctx: RequestContext): Promise<Response> {
  const { db, config, log } = ctx.app;
  const device = await requireDevice(ctx.request, db, ctx.app.now());
  const retryAfter = ctx.app.limiters.ingest.take(`ingest:${device.deviceId}`);
  if (retryAfter > 0) {
    throw new ApiError(429, "rate_limited", "上报过于频繁", {
      headers: { "Retry-After": String(retryAfter) },
    });
  }

  const { body, raw } = await readBatchJson(ctx.request, config.maxBatchBytes);
  if (body.protocol_version !== PROTOCOL_VERSION) {
    throw new ApiError(422, "unsupported_protocol", `仅支持 protocol_version=${PROTOCOL_VERSION}`);
  }
  const streamId = requireString(body.stream_id, "stream_id", { max: 100 });
  const batchId = requireString(body.batch_id, "batch_id", { max: 200 });
  const calibrationId = optionalString(body.calibration_id, "calibration_id", { max: 100 });
  const fromSeq = requireInteger(body.from_seq, "from_seq", { min: 1 });
  const toSeq = requireInteger(body.to_seq, "to_seq", { min: 1 });
  if (!Array.isArray(body.events)) {
    throw new ApiError(422, "invalid_batch", "events 必须是数组");
  }
  if (body.events.length === 0) {
    throw new ApiError(422, "invalid_batch", "events 不能为空");
  }
  if (body.events.length > config.maxBatchEvents) {
    throw new ApiError(422, "invalid_batch", `单批最多 ${config.maxBatchEvents} 条事件`);
  }
  if (toSeq - fromSeq + 1 !== body.events.length) {
    throw new ApiError(422, "invalid_batch", "to_seq 与事件数量不一致");
  }

  const now = ctx.app.now();
  const events = body.events.map((event, index) =>
    parseEvent(event, index, device.account.upload_project, now),
  );
  const seen = new Set<string>();
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event.seq !== fromSeq + index) {
      throw new ApiError(422, "invalid_batch", "事件序号必须从 from_seq 起连续递增");
    }
    const key = `${event.harness}\u0000${event.record_key}`;
    if (seen.has(key)) {
      throw new ApiError(422, "invalid_batch", "同一批次内不能重复出现同一记录键");
    }
    seen.add(key);
  }

  const requestHash = hashRequest(raw);

  const outcome = await db.transaction(async (tx) => {
    const streamResult = await tx.query<{
      stream_id: string;
      device_id: string;
      last_seq: number;
      status: string;
      account_id: string;
    }>(
      `SELECT s.stream_id, s.device_id, s.last_seq, s.status, d.account_id
       FROM device_streams s JOIN devices d ON d.id = s.device_id
       WHERE s.stream_id = $1 FOR UPDATE`,
      [streamId],
    );
    const stream = streamResult.rows[0];
    if (!stream || stream.device_id !== device.deviceId) {
      throw new ApiError(409, "unknown_stream", "上报流不存在或不属于当前设备");
    }

    let calibration: { id: string } | null = null;
    if (calibrationId !== null) {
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
        session.account_id !== device.accountId ||
        session.status !== "active" ||
        session.new_stream_id !== streamId
      ) {
        throw new ApiError(409, "invalid_calibration", "校准会话不存在或已结束");
      }
      if (stream.status !== "calibrating") {
        throw new ApiError(409, "invalid_calibration", "校准流状态异常");
      }
      calibration = { id: session.id };
    } else {
      if (stream.status !== "active") {
        throw new ApiError(409, "invalid_stream_state", "上报流当前不可写入");
      }
      if (streamId !== device.streamId) {
        throw new ApiError(409, "unknown_stream", "上报流不是当前活动流");
      }
    }

    const batchRecord = await tx.query<{
      request_hash: string;
      account_revision: number;
      to_seq: number;
      duplicate_count: number;
    }>(
      `SELECT request_hash, account_revision, to_seq, duplicate_count
       FROM ingest_batches WHERE device_id = $1 AND batch_id = $2`,
      [device.deviceId, batchId],
    );
    const existing = batchRecord.rows[0];
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new ApiError(409, "batch_conflict", "同一 batch_id 的内容不一致");
      }
      await tx.query(
        `UPDATE ingest_batches SET duplicate_count = duplicate_count + 1
         WHERE device_id = $1 AND batch_id = $2`,
        [device.deviceId, batchId],
      );
      return {
        duplicate: true,
        last_seq: existing.to_seq,
        account_revision: existing.account_revision,
        received_at: now,
      };
    }

    const lastSeq = stream.last_seq;
    if (fromSeq <= lastSeq) {
      if (toSeq <= lastSeq) {
        const revision = await tx.query<{ usage_revision: number }>(
          "SELECT usage_revision FROM accounts WHERE id = $1",
          [device.accountId],
        );
        return {
          duplicate: true,
          last_seq: lastSeq,
          account_revision: revision.rows[0]?.usage_revision ?? 0,
          received_at: now,
        };
      }
      throw new ApiError(409, "sequence_conflict", "批次与已提交序号部分重叠，需要校准", {
        details: { last_seq: lastSeq, from_seq: fromSeq, to_seq: toSeq },
      });
    }
    if (fromSeq !== lastSeq + 1) {
      throw new ApiError(409, "sequence_gap", "批次序号不连续，需要校准", {
        details: { last_seq: lastSeq, expected: lastSeq + 1, from_seq: fromSeq },
      });
    }

    if (calibration === null) {
      const deletes = events.filter((event) => event.op === "delete").length;
      if (deletes > 0) {
        const countResult = await tx.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM usage_facts WHERE account_id = $1 AND device_id = $2",
          [device.accountId, device.deviceId],
        );
        const total = countResult.rows[0]?.count ?? 0;
        const wipesDevice = total > 0 && deletes >= total;
        const anomalous =
          deletes >= config.bulkDeleteMinRecords && deletes > total * config.bulkDeleteRatio;
        if (wipesDevice || anomalous) {
          throw new ApiError(
            409,
            "calibration_required",
            "检测到异常大规模删除，请通过校准流程确认",
            { details: { deletes, existing_records: total } },
          );
        }
      }
    }

    const upsert = calibration === null ? UPSERT_FACT_SQL : UPSERT_CALIBRATION_SQL;
    for (const event of events) {
      if (event.op === "delete") {
        if (calibration === null) {
          await tx.query(
            `DELETE FROM usage_facts
             WHERE account_id = $1 AND device_id = $2 AND harness = $3 AND record_key = $4`,
            [device.accountId, device.deviceId, event.harness, event.record_key],
          );
        } else {
          await tx.query(
            `DELETE FROM calibration_facts
             WHERE calibration_id = $1 AND harness = $2 AND record_key = $3`,
            [calibration.id, event.harness, event.record_key],
          );
        }
        continue;
      }
      const values = factValues(event, now);
      if (calibration === null) {
        await tx.query(upsert, [
          device.accountId,
          device.deviceId,
          event.harness,
          event.record_key,
          ...values,
        ]);
      } else {
        await tx.query(upsert, [calibration.id, event.harness, event.record_key, ...values]);
      }
    }

    await tx.query("UPDATE device_streams SET last_seq = $1 WHERE stream_id = $2", [
      toSeq,
      streamId,
    ]);
    if (calibration !== null) {
      await tx.query("UPDATE calibration_sessions SET last_seq = $1 WHERE id = $2", [
        toSeq,
        calibration.id,
      ]);
    }
    await tx.query("UPDATE devices SET last_report_at = $1 WHERE id = $2", [
      now,
      device.deviceId,
    ]);
    const revisionResult = await tx.query<{ usage_revision: number }>(
      "UPDATE accounts SET usage_revision = usage_revision + 1 WHERE id = $1 RETURNING usage_revision",
      [device.accountId],
    );
    const accountRevision = revisionResult.rows[0]?.usage_revision ?? 0;
    await tx.query(
      `INSERT INTO ingest_batches (
         device_id, batch_id, stream_id, request_hash, from_seq, to_seq,
         account_revision, received_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [device.deviceId, batchId, streamId, requestHash, fromSeq, toSeq, accountRevision, now],
    );
    return { duplicate: false, last_seq: toSeq, account_revision: accountRevision, received_at: now };
  });

  if (!outcome.duplicate) {
    try {
      await notifyRevision(db, device.accountId, outcome.account_revision);
    } catch (error) {
      log.warn("NOTIFY 失败，SSE 将依赖轮询兜底", { error: String(error) });
    }
    ctx.app.hub.publish(device.accountId, outcome.account_revision);
  }

  return jsonResponse(
    {
      protocol_version: PROTOCOL_VERSION,
      last_seq: outcome.last_seq,
      account_revision: outcome.account_revision,
      received_at: outcome.received_at,
      duplicate: outcome.duplicate,
    },
    { headers: { "X-Account-Revision": String(outcome.account_revision) } },
  );
}

export async function handleDeviceHeartbeat(ctx: RequestContext): Promise<Response> {
  const { db, now } = ctx.app;
  const device = await requireDevice(ctx.request, db, now());
  const body = (await ctx.request.json().catch(() => ({}))) as {
    app_version?: unknown;
    pending_count?: unknown;
    last_local_commit_at?: unknown;
    initial_sync?: unknown;
    last_error?: unknown;
  };
  const appVersion = optionalString(body.app_version, "app_version", { max: 40 });
  const pendingCount =
    body.pending_count === undefined
      ? null
      : requireInteger(body.pending_count, "pending_count", { min: 0 });
  const lastLocalCommitAt =
    body.last_local_commit_at === undefined || body.last_local_commit_at === null
      ? null
      : requireInteger(body.last_local_commit_at, "last_local_commit_at", { min: 0 });
  const initialSync =
    body.initial_sync === undefined
      ? null
      : requireBoolean(body.initial_sync, "initial_sync");

  await db.query(
    `UPDATE devices SET
       last_heartbeat_at = $1,
       app_version = COALESCE($2, app_version),
       pending_count = COALESCE($3, pending_count),
       last_local_commit_at = COALESCE($4, last_local_commit_at),
       initial_sync = initial_sync AND COALESCE($5, initial_sync)
     WHERE id = $6`,
    [now(), appVersion, pendingCount, lastLocalCommitAt, initialSync, device.deviceId],
  );
  return jsonResponse({
    server_time: now(),
    account_revision: device.account.usage_revision,
    upload_project: device.account.upload_project,
  });
}

export async function handleDeviceLogout(ctx: RequestContext): Promise<Response> {
  const { db } = ctx.app;
  const device = await requireDevice(ctx.request, db, ctx.app.now());
  await revokeDeviceCredentials(db, device.deviceId, ctx.app.now());
  await recordAudit(db, {
    accountId: device.accountId,
    actorType: "device",
    action: "device.logout",
    targetType: "device",
    targetId: device.deviceId,
  });
  return jsonResponse({ ok: true });
}
