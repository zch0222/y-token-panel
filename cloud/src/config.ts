export interface CloudConfig {
  host: string;
  port: number;
  databaseUrl: string;
  publicOrigin: string;
  cookieSecure: boolean;
  sessionTtlMs: number;
  deviceCodeTtlMs: number;
  devicePollIntervalSeconds: number;
  accessTokenTtlMs: number;
  refreshTokenTtlMs: number;
  maxBatchEvents: number;
  maxBatchBytes: number;
  maxQuerySpanDays: number;
  maxBreakdownGroups: number;
  bulkDeleteMinRecords: number;
  bulkDeleteRatio: number;
  trustProxy: boolean;
  logLevel: "debug" | "info" | "warn" | "error";
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function envString(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value.trim() === "" ? fallback : value.trim();
}

function envInt(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min ? Math.floor(value) : fallback;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function envFlag(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

export function loadConfig(overrides: Partial<CloudConfig> = {}): CloudConfig {
  const host = envString("CLOUD_HOST", "127.0.0.1");
  const port = envInt("CLOUD_PORT", 4100, 1);
  const publicOrigin = envString("CLOUD_PUBLIC_ORIGIN", `http://${host}:${port}`).replace(/\/+$/, "");
  const secureDefault = publicOrigin.startsWith("https://");
  const logLevel = envString("CLOUD_LOG_LEVEL", "info");
  return {
    host,
    port,
    databaseUrl: envString("CLOUD_DATABASE_URL", "pglite://.data/cloud"),
    publicOrigin,
    cookieSecure: envFlag("CLOUD_COOKIE_SECURE", secureDefault),
    sessionTtlMs: envInt("CLOUD_SESSION_TTL_MS", 30 * DAY, MINUTE),
    deviceCodeTtlMs: envInt("CLOUD_DEVICE_CODE_TTL_MS", 10 * MINUTE, MINUTE),
    devicePollIntervalSeconds: envInt("CLOUD_DEVICE_POLL_INTERVAL", 5, 1),
    accessTokenTtlMs: envInt("CLOUD_ACCESS_TOKEN_TTL_MS", 2 * HOUR, MINUTE),
    refreshTokenTtlMs: envInt("CLOUD_REFRESH_TOKEN_TTL_MS", 30 * DAY, HOUR),
    maxBatchEvents: envInt("CLOUD_MAX_BATCH_EVENTS", 500, 1),
    maxBatchBytes: envInt("CLOUD_MAX_BATCH_BYTES", 1024 * 1024, 1024),
    maxQuerySpanDays: envInt("CLOUD_MAX_QUERY_SPAN_DAYS", 366, 1),
    maxBreakdownGroups: envInt("CLOUD_MAX_BREAKDOWN_GROUPS", 200, 1),
    bulkDeleteMinRecords: envInt("CLOUD_BULK_DELETE_MIN_RECORDS", 200, 1),
    bulkDeleteRatio: envNumber("CLOUD_BULK_DELETE_RATIO", 0.3),
    trustProxy: envFlag("CLOUD_TRUST_PROXY", false),
    logLevel: ["debug", "info", "warn", "error"].includes(logLevel)
      ? (logLevel as CloudConfig["logLevel"])
      : "info",
    ...overrides,
  };
}

/** 设备凭据只在回环地址上允许明文 HTTP，其余部署必须 HTTPS。 */
export function assertTransportSafety(config: CloudConfig): void {
  const url = new URL(config.publicOrigin);
  const loopback = ["127.0.0.1", "::1", "localhost"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) {
    throw new Error(
      `CLOUD_PUBLIC_ORIGIN 必须使用 HTTPS（当前 ${config.publicOrigin}）；本机回环开发除外`,
    );
  }
}
