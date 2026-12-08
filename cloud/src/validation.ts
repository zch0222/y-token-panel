import { ApiError } from "./http.js";

export function requireString(
  value: unknown,
  field: string,
  options: { min?: number; max?: number; pattern?: RegExp } = {},
): string {
  if (typeof value !== "string") {
    throw new ApiError(400, "invalid_field", `${field} 必须是字符串`);
  }
  const trimmed = value.trim();
  const min = options.min ?? 1;
  const max = options.max ?? 200;
  if (trimmed.length < min || trimmed.length > max) {
    throw new ApiError(400, "invalid_field", `${field} 长度必须在 ${min}–${max} 之间`);
  }
  if (options.pattern && !options.pattern.test(trimmed)) {
    throw new ApiError(400, "invalid_field", `${field} 格式不合法`);
  }
  return trimmed;
}

export function optionalString(
  value: unknown,
  field: string,
  options: { max?: number } = {},
): string | null {
  if (value === undefined || value === null || value === "") return null;
  return requireString(value, field, { max: options.max ?? 200 });
}

export function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new ApiError(400, "invalid_field", `${field} 必须是布尔值`);
  }
  return value;
}

export function requireInteger(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {},
): number {
  if (!Number.isSafeInteger(value)) {
    throw new ApiError(400, "invalid_field", `${field} 必须是安全整数`);
  }
  const number = value as number;
  if (options.min !== undefined && number < options.min) {
    throw new ApiError(400, "invalid_field", `${field} 不能小于 ${options.min}`);
  }
  if (options.max !== undefined && number > options.max) {
    throw new ApiError(400, "invalid_field", `${field} 不能大于 ${options.max}`);
  }
  return number;
}

export function requireNumber(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {},
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ApiError(400, "invalid_field", `${field} 必须是有限数字`);
  }
  if (options.min !== undefined && value < options.min) {
    throw new ApiError(400, "invalid_field", `${field} 不能小于 ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new ApiError(400, "invalid_field", `${field} 不能大于 ${options.max}`);
  }
  return value;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value: unknown): string {
  const email = requireString(value, "email", { max: 320 }).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) {
    throw new ApiError(400, "invalid_email", "邮箱格式不合法");
  }
  return email;
}

export function requirePassword(value: unknown): string {
  if (typeof value !== "string") {
    throw new ApiError(400, "invalid_password", "密码必须是字符串");
  }
  if (value.length < 8 || value.length > 200) {
    throw new ApiError(400, "invalid_password", "密码长度必须在 8–200 之间");
  }
  return value;
}

export function normalizeTimezone(value: unknown): string {
  const timezone = requireString(value, "timezone", { max: 100 });
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new ApiError(400, "invalid_timezone", "时区必须是合法的 IANA 时区名");
  }
  return timezone;
}

export function parseBearerToken(request: Request): string {
  const header = request.headers.get("authorization");
  if (!header || !header.toLowerCase().startsWith("bearer ")) {
    throw new ApiError(401, "unauthorized", "缺少设备访问凭据");
  }
  const token = header.slice(7).trim();
  if (token === "") throw new ApiError(401, "unauthorized", "缺少设备访问凭据");
  return token;
}
