import { randomUUID } from "node:crypto";
import type { AppServices } from "./context.js";
import type { Db } from "./db.js";

export interface JsonResponseOptions {
  status?: number;
  headers?: Record<string, string>;
}

export function jsonResponse(body: unknown, options: JsonResponseOptions = {}): Response {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...options.headers,
    },
  });
}

export interface ApiErrorBody {
  error: string;
  message: string;
  details?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly headers?: Record<string, string>;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { details?: unknown; headers?: Record<string, string> } = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.headers = options.headers;
  }
}

export function errorResponse(error: ApiError): Response {
  return jsonResponse(
    { error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) },
    { status: error.status, headers: error.headers },
  );
}

export async function readJson<T>(request: Request, maxBytes = 64 * 1024): Promise<T> {
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new ApiError(413, "payload_too_large", `请求体超过 ${maxBytes} 字节`);
  }
  if (text.trim() === "") throw new ApiError(400, "invalid_json", "请求体不能为空");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(400, "invalid_json", "请求体不是合法 JSON");
  }
}

export function parseCookies(header: string | null): Record<string, string> {
  if (!header) return {};
  const cookies: Record<string, string> = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name !== "") cookies[name] = decodeURIComponent(value);
  }
  return cookies;
}

export interface CookieOptions {
  maxAgeSeconds?: number;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "Lax" | "Strict" | "None";
  path?: string;
}

export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path ?? "/"}`);
  if (options.maxAgeSeconds !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAgeSeconds)}`);
  if (options.httpOnly !== false) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  parts.push(`SameSite=${options.sameSite ?? "Lax"}`);
  return parts.join("; ");
}

export function clearCookie(name: string, secure: boolean): string {
  return serializeCookie(name, "", { maxAgeSeconds: 0, secure });
}

export type Handler = (context: RequestContext) => Promise<Response>;

export interface RequestContext {
  request: Request;
  url: URL;
  params: Record<string, string>;
  clientIp: string;
  app: AppServices;
}

export interface RouteDefinition {
  method: string;
  pattern: string;
  handler: Handler;
}

interface CompiledRoute extends RouteDefinition {
  segments: string[];
}

export class Router {
  private readonly routes: CompiledRoute[] = [];

  add(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method, pattern, handler, segments: pattern.split("/").filter(Boolean) });
    return this;
  }

  get(pattern: string, handler: Handler): this {
    return this.add("GET", pattern, handler);
  }

  post(pattern: string, handler: Handler): this {
    return this.add("POST", pattern, handler);
  }

  patch(pattern: string, handler: Handler): this {
    return this.add("PATCH", pattern, handler);
  }

  delete(pattern: string, handler: Handler): this {
    return this.add("DELETE", pattern, handler);
  }

  match(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
    const pathSegments = pathname.split("/").filter(Boolean);
    let methodMismatch = false;
    for (const route of this.routes) {
      if (route.segments.length !== pathSegments.length) continue;
      const params: Record<string, string> = {};
      let matched = true;
      for (let index = 0; index < route.segments.length; index += 1) {
        const segment = route.segments[index];
        const value = pathSegments[index];
        if (segment.startsWith(":")) {
          params[segment.slice(1)] = decodeURIComponent(value);
        } else if (segment !== value) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      if (route.method !== method) {
        methodMismatch = true;
        continue;
      }
      return { handler: route.handler, params };
    }
    if (methodMismatch) {
      throw new ApiError(405, "method_not_allowed", "该路径不支持此请求方法");
    }
    return null;
  }
}

interface Bucket {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** 返回 0 表示放行，否则返回建议的 Retry-After 秒数。 */
  take(key: string, now = Date.now()): number {
    const bucket = this.buckets.get(key);
    if (bucket === undefined || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.buckets.size > 10_000) this.prune(now);
      return 0;
    }
    if (bucket.count >= this.limit) {
      return Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    }
    bucket.count += 1;
    return 0;
  }

  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}

export function enforceRateLimit(
  context: RequestContext,
  limiter: keyof AppServices["limiters"],
  key: string,
): void {
  const retryAfter = context.app.limiters[limiter].take(key);
  if (retryAfter > 0) {
    throw new ApiError(429, "rate_limited", "请求过于频繁", {
      headers: { "Retry-After": String(retryAfter) },
    });
  }
}

export async function recordAudit(  db: Db,
  event: {
    accountId: string | null;
    actorType: "account" | "device" | "system";
    action: string;
    targetType?: string;
    targetId?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO audit_events (
       id, account_id, actor_type, action, target_type, target_id, metadata_json, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      randomUUID(),
      event.accountId,
      event.actorType,
      event.action,
      event.targetType ?? null,
      event.targetId ?? null,
      event.metadata === undefined ? null : JSON.stringify(event.metadata),
      Date.now(),
    ],
  );
}
