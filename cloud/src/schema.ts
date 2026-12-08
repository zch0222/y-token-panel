export const CLOUD_SCHEMA_VERSION = 4;

export const CLOUD_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS cloud_schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  upload_project BOOLEAN NOT NULL DEFAULT FALSE,
  usage_revision BIGINT NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  deleted_at BIGINT
);

CREATE TABLE IF NOT EXISTS account_credentials (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS web_sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_web_sessions_account ON web_sessions(account_id);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  installation_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  app_version TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  pending_count BIGINT NOT NULL DEFAULT 0,
  last_local_commit_at BIGINT,
  last_heartbeat_at BIGINT,
  last_report_at BIGINT,
  created_at BIGINT NOT NULL,
  revoked_at BIGINT,
  UNIQUE (account_id, installation_id)
);
CREATE INDEX IF NOT EXISTS idx_devices_account ON devices(account_id);

CREATE TABLE IF NOT EXISTS device_authorizations (
  id TEXT PRIMARY KEY,
  device_code_hash TEXT NOT NULL UNIQUE,
  user_code TEXT NOT NULL UNIQUE,
  installation_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  app_version TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'consumed')),
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  interval_seconds INTEGER NOT NULL DEFAULT 5,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  last_polled_at BIGINT,
  approved_at BIGINT,
  consumed_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_device_authorizations_account
  ON device_authorizations(account_id);

CREATE TABLE IF NOT EXISTS device_access_tokens (
  token_hash TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_device_access_tokens_device
  ON device_access_tokens(device_id);

CREATE TABLE IF NOT EXISTS device_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  family_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  rotated_at BIGINT,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_device_refresh_tokens_device
  ON device_refresh_tokens(device_id);
CREATE INDEX IF NOT EXISTS idx_device_refresh_tokens_family
  ON device_refresh_tokens(family_id);

CREATE TABLE IF NOT EXISTS device_streams (
  stream_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  last_seq BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('active', 'calibrating', 'retired')),
  created_at BIGINT NOT NULL,
  retired_at BIGINT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_device_streams_one_active
  ON device_streams(device_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_device_streams_device ON device_streams(device_id);

CREATE TABLE IF NOT EXISTS usage_facts (
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  harness TEXT NOT NULL,
  record_key TEXT NOT NULL,
  occurred_at BIGINT NOT NULL,
  received_at BIGINT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  project TEXT,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cache_read_tokens BIGINT NOT NULL DEFAULT 0,
  cache_creation_tokens BIGINT NOT NULL DEFAULT 0,
  cache_creation_1h_tokens BIGINT NOT NULL DEFAULT 0,
  total_tokens BIGINT NOT NULL DEFAULT 0,
  input_token_semantics TEXT NOT NULL CHECK (input_token_semantics IN ('fresh', 'total')),
  has_token_usage BOOLEAN NOT NULL DEFAULT FALSE,
  credits DOUBLE PRECISION NOT NULL DEFAULT 0,
  has_credit BOOLEAN NOT NULL DEFAULT FALSE,
  reported_credits DOUBLE PRECISION,
  billable BOOLEAN,
  status TEXT NOT NULL CHECK (status IN ('success', 'error')),
  payload_hash TEXT NOT NULL,
  PRIMARY KEY (account_id, device_id, harness, record_key)
);
CREATE INDEX IF NOT EXISTS idx_usage_facts_account_time
  ON usage_facts(account_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_usage_facts_account_device_time
  ON usage_facts(account_id, device_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_usage_facts_account_harness_time
  ON usage_facts(account_id, harness, occurred_at);
CREATE INDEX IF NOT EXISTS idx_usage_facts_account_provider_model_time
  ON usage_facts(account_id, provider, model, occurred_at);

CREATE TABLE IF NOT EXISTS ingest_batches (
  device_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  stream_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  from_seq BIGINT NOT NULL,
  to_seq BIGINT NOT NULL,
  account_revision BIGINT NOT NULL,
  received_at BIGINT NOT NULL,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id, batch_id)
);

CREATE TABLE IF NOT EXISTS calibration_sessions (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  new_stream_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'aborted')),
  last_seq BIGINT NOT NULL DEFAULT 0,
  reason TEXT,
  created_at BIGINT NOT NULL,
  completed_at BIGINT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_calibration_one_active
  ON calibration_sessions(device_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS calibration_facts (
  calibration_id TEXT NOT NULL,
  harness TEXT NOT NULL,
  record_key TEXT NOT NULL,
  occurred_at BIGINT NOT NULL,
  received_at BIGINT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  project TEXT,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cache_read_tokens BIGINT NOT NULL DEFAULT 0,
  cache_creation_tokens BIGINT NOT NULL DEFAULT 0,
  cache_creation_1h_tokens BIGINT NOT NULL DEFAULT 0,
  total_tokens BIGINT NOT NULL DEFAULT 0,
  input_token_semantics TEXT NOT NULL CHECK (input_token_semantics IN ('fresh', 'total')),
  has_token_usage BOOLEAN NOT NULL DEFAULT FALSE,
  credits DOUBLE PRECISION NOT NULL DEFAULT 0,
  has_credit BOOLEAN NOT NULL DEFAULT FALSE,
  reported_credits DOUBLE PRECISION,
  billable BOOLEAN,
  status TEXT NOT NULL CHECK (status IN ('success', 'error')),
  payload_hash TEXT NOT NULL,
  PRIMARY KEY (calibration_id, harness, record_key)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  actor_type TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  metadata_json TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_events_account_time
  ON audit_events(account_id, created_at);
`;

export async function applySchema(db: {
  exec(sql: string): Promise<void>;
  query<T>(text: string, params?: readonly unknown[]): Promise<{ rows: T[] }>;
}): Promise<void> {
  await db.exec(
    `CREATE TABLE IF NOT EXISTS cloud_schema_migrations (
       version INTEGER PRIMARY KEY,
       applied_at BIGINT NOT NULL
     )`,
  );
  const existing = await db.query<{ version: number }>(
    "SELECT COALESCE(max(version), 0)::int AS version FROM cloud_schema_migrations",
  );
  let current = existing.rows[0]?.version ?? 0;
  if (current > CLOUD_SCHEMA_VERSION) {
    throw new Error(
      `云端数据库 schema 版本 ${current} 高于当前服务支持的 ${CLOUD_SCHEMA_VERSION}`,
    );
  }
  if (current === 0) {
    await db.exec(CLOUD_SCHEMA_SQL);
    await db.query(
      `INSERT INTO cloud_schema_migrations (version, applied_at)
       VALUES (1, $1) ON CONFLICT (version) DO NOTHING`,
      [Date.now()],
    );
    current = 1;
  }
  // 增量迁移按版本顺序执行；每条迁移自身幂等，失败时停在原版本。
  if (current < 2) {
    await db.exec(
      "ALTER TABLE devices ADD COLUMN IF NOT EXISTS initial_sync BOOLEAN NOT NULL DEFAULT FALSE",
    );
    await db.query(
      `INSERT INTO cloud_schema_migrations (version, applied_at)
       VALUES (2, $1) ON CONFLICT (version) DO NOTHING`,
      [Date.now()],
    );
    current = 2;
  }
  if (current < 3) {
    // 早期 v2 默认把“初始同步中”当作 true；没有心跳的设备按已完成处理。
    await db.exec(
      `ALTER TABLE devices ALTER COLUMN initial_sync SET DEFAULT FALSE;
       UPDATE devices SET initial_sync = FALSE
       WHERE last_heartbeat_at IS NULL AND initial_sync = TRUE`,
    );
    await db.query(
      `INSERT INTO cloud_schema_migrations (version, applied_at)
       VALUES (3, $1) ON CONFLICT (version) DO NOTHING`,
      [Date.now()],
    );
    current = 3;
  }
  if (current < 4) {
    // 队列已排空说明首批快照已全部 ACK；修正历史遗留的“初始同步中”标记。
    await db.exec(
      "UPDATE devices SET initial_sync = FALSE WHERE initial_sync = TRUE AND pending_count = 0",
    );
    await db.query(
      `INSERT INTO cloud_schema_migrations (version, applied_at)
       VALUES (4, $1) ON CONFLICT (version) DO NOTHING`,
      [Date.now()],
    );
  }
}
