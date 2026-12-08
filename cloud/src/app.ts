import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig, assertTransportSafety, type CloudConfig } from "./config.js";
import { openDb, type Db } from "./db.js";
import { applySchema, CLOUD_SCHEMA_VERSION } from "./schema.js";
import { createLogger } from "./logger.js";
import { createChangeHub } from "./notifier.js";
import { Metrics } from "./metrics.js";
import {
  ApiError,
  RateLimiter,
  Router,
  errorResponse,
  jsonResponse,
  type RequestContext,
} from "./http.js";
import type { AppServices } from "./context.js";
import {
  handleChangePassword,
  handleDeleteMe,
  handleExport,
  handleLogin,
  handleLogout,
  handleMe,
  handlePatchMe,
  handleRegister,
} from "./routes/auth.js";
import {
  handleApproveDeviceAuthorization,
  handleCreateDeviceAuthorization,
  handleDeviceAuthorizationToken,
  handleLookupDeviceAuthorization,
} from "./routes/device-authorizations.js";
import { handleRefreshDeviceCredentials } from "./routes/devices.js";
import {
  handleDeviceHeartbeat,
  handleDeviceLogout,
  handleUsageBatch,
} from "./routes/ingest.js";
import {
  handleAbortCalibration,
  handleCompleteCalibration,
  handleDeleteDeviceData,
  handleListDevices,
  handlePatchDevice,
  handleRevokeDevice,
  handleStartCalibration,
} from "./routes/devices.js";
import {
  handleUsageBreakdown,
  handleUsageFacets,
  handleUsageStream,
  handleUsageSummary,
  handleUsageTrend,
} from "./routes/query.js";

export interface CloudApp {
  fetch(request: Request): Promise<Response>;
  close(): Promise<void>;
  readonly config: CloudConfig;
  readonly db: Db;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function securityHeaders(config: CloudConfig): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
      "script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; " +
      "frame-ancestors 'none'",
  };
  if (config.publicOrigin.startsWith("https://")) {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  return headers;
}

function withHeaders(response: Response, headers: Record<string, string>): Response {
  const merged = new Headers(response.headers);
  for (const [name, value] of Object.entries(headers)) merged.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: merged,
  });
}

function buildRouter(): Router {
  const router = new Router();
  router.get("/health/live", async () => jsonResponse({ status: "ok" }));
  router.post("/v1/auth/register", handleRegister);
  router.post("/v1/auth/login", handleLogin);
  router.post("/v1/auth/logout", handleLogout);
  router.post("/v1/auth/password", handleChangePassword);
  router.get("/v1/me", handleMe);
  router.patch("/v1/me", handlePatchMe);
  router.delete("/v1/me", handleDeleteMe);
  router.get("/v1/me/export", handleExport);
  router.post("/v1/device-authorizations", handleCreateDeviceAuthorization);
  router.post("/v1/device-authorizations/token", handleDeviceAuthorizationToken);
  router.get("/v1/device-authorizations/lookup", handleLookupDeviceAuthorization);
  router.post("/v1/device-authorizations/approve", handleApproveDeviceAuthorization);
  router.post("/v1/device-credentials/refresh", handleRefreshDeviceCredentials);
  router.post("/v1/devices/heartbeat", handleDeviceHeartbeat);
  router.post("/v1/devices/self/logout", handleDeviceLogout);
  router.post("/v1/devices/self/calibration", handleStartCalibration);
  router.post("/v1/devices/self/calibration/complete", handleCompleteCalibration);
  router.post("/v1/devices/self/calibration/abort", handleAbortCalibration);
  router.get("/v1/devices", handleListDevices);
  router.patch("/v1/devices/:id", handlePatchDevice);
  router.delete("/v1/devices/:id", handleRevokeDevice);
  router.delete("/v1/devices/:id/data", handleDeleteDeviceData);
  router.post("/v1/usage/batches", handleUsageBatch);
  router.get("/v1/usage/summary", handleUsageSummary);
  router.get("/v1/usage/trend", handleUsageTrend);
  router.get("/v1/usage/breakdown", handleUsageBreakdown);
  router.get("/v1/usage/facets", handleUsageFacets);
  router.get("/v1/usage/stream", handleUsageStream);
  return router;
}

async function serveStatic(
  pathname: string,
  publicDir: string,
): Promise<Response | null> {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (relative.includes("..") || relative.includes("\0")) return null;
  const filePath = path.resolve(publicDir, relative);
  if (!filePath.startsWith(path.resolve(publicDir))) return null;
  let body: Buffer;
  try {
    body = await readFile(filePath);
  } catch {
    if (path.extname(relative) === "") {
      try {
        body = await readFile(path.join(publicDir, "index.html"));
        return new Response(body as unknown as BodyInit, {
          headers: { "Content-Type": CONTENT_TYPES[".html"], "Cache-Control": "no-cache" },
        });
      } catch {
        return null;
      }
    }
    return null;
  }
  const type = CONTENT_TYPES[path.extname(filePath)] ?? "application/octet-stream";
  return new Response(body as unknown as BodyInit, {
    headers: {
      "Content-Type": type,
      // 静态资源很小；禁用强缓存，避免服务升级后浏览器继续执行旧脚本。
      "Cache-Control": "no-cache",
    },
  });
}

export interface CreateCloudAppOptions {
  config?: Partial<CloudConfig>;
  databaseUrl?: string;
  now?: () => number;
}

export async function createCloudApp(options: CreateCloudAppOptions = {}): Promise<CloudApp> {
  const config = loadConfig(options.config);
  assertTransportSafety(config);
  const log = createLogger(config);
  const db = await openDb(options.databaseUrl ?? config.databaseUrl);
  await applySchema(db);
  const hub = await createChangeHub(db, log);
  const metrics = new Metrics();
  const services: AppServices = {
    config,
    db,
    hub,
    log,
    metrics,
    now: options.now ?? (() => Date.now()),
    limiters: {
      auth: new RateLimiter(30, 60_000),
      deviceAuth: new RateLimiter(30, 60_000),
      deviceToken: new RateLimiter(180, 60_000),
      ingest: new RateLimiter(240, 60_000),
      query: new RateLimiter(240, 60_000),
    },
  };
  const router = buildRouter();
  const publicDir = process.env.CLOUD_PUBLIC_DIR
    ? path.resolve(process.env.CLOUD_PUBLIC_DIR)
    : path.resolve(process.cwd(), "cloud", "src", "public");

  async function handle(request: Request, clientIp: string): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();
    const security = securityHeaders(config);

    if (pathname === "/health/ready") {
      try {
        await db.query("SELECT 1");
        const version = await db.query<{ version: number }>(
          "SELECT COALESCE(max(version), 0)::int AS version FROM cloud_schema_migrations",
        );
        const current = version.rows[0]?.version ?? 0;
        if (current !== CLOUD_SCHEMA_VERSION) {
          return withHeaders(
            jsonResponse({ status: "migration_pending", version: current }, { status: 503 }),
            security,
          );
        }
        return withHeaders(jsonResponse({ status: "ready", version: current }), security);
      } catch (error) {
        return withHeaders(
          jsonResponse({ status: "unavailable", error: String(error) }, { status: 503 }),
          security,
        );
      }
    }
    if (pathname === "/metrics") {
      return withHeaders(jsonResponse(metrics.snapshot()), security);
    }
    if (pathname.startsWith("/v1/")) {
      try {
        const matched = router.match(method, pathname);
        if (!matched) throw new ApiError(404, "not_found", "接口不存在");
        const context: RequestContext = {
          request,
          url,
          params: matched.params,
          clientIp,
          app: services,
        };
        const response = await matched.handler(context);
        metrics.inc(`http_${method}_${pathname.replace(/\/[^/]*$/, "")}_${response.status}`);
        return withHeaders(response, security);
      } catch (error) {
        if (error instanceof ApiError) {
          metrics.inc(`api_error_${error.code}`);
          return withHeaders(errorResponse(error), security);
        }
        log.error("unhandled API error", {
          path: pathname,
          error: error instanceof Error ? error.stack ?? error.message : String(error),
        });
        metrics.inc("api_error_internal");
        return withHeaders(
          jsonResponse({ error: "internal_error", message: "服务端处理失败" }, { status: 500 }),
          security,
        );
      }
    }
    if (method === "GET" || method === "HEAD") {
      const staticResponse = await serveStatic(pathname, publicDir);
      if (staticResponse) return withHeaders(staticResponse, security);
    }
    return withHeaders(jsonResponse({ error: "not_found", message: "资源不存在" }, { status: 404 }), security);
  }

  return {
    config,
    db,
    async fetch(request: Request): Promise<Response> {
      const forwarded = request.headers.get("x-forwarded-for");
      const clientIp =
        (config.trustProxy && forwarded ? forwarded.split(",")[0]?.trim() : null) ??
        request.headers.get("x-real-ip") ??
        "unknown";
      return handle(request, clientIp);
    },
    async close() {
      await hub.close();
      await db.close();
    },
  };
}
