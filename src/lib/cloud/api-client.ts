import type {
  CalibrationCompleteResponse,
  CalibrationStartResponse,
  CloudBatchAck,
  HeartbeatResponse,
} from "@/lib/cloud/types";

export class CloudHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly retryAfterMs: number | null;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { details?: unknown; retryAfterMs?: number | null } = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}

export interface DeviceAuthorizationCreated {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

export interface DeviceCredentials {
  access_token: string;
  access_expires_at: number;
  refresh_token: string;
  refresh_expires_at: number;
}

export interface CloudApi {
  createDeviceAuthorization(input: {
    installation_id: string;
    display_name: string;
    platform: string;
    app_version?: string;
  }): Promise<DeviceAuthorizationCreated>;
  pollDeviceAuthorization(deviceCode: string): Promise<unknown>;
  refresh(refreshToken: string): Promise<DeviceCredentials>;
  heartbeat(
    accessToken: string,
    body: {
      app_version?: string;
      pending_count?: number;
      last_local_commit_at?: number | null;
      initial_sync?: boolean;
    },
  ): Promise<HeartbeatResponse>;
  postBatch(accessToken: string, body: unknown): Promise<CloudBatchAck>;
  startCalibration(accessToken: string, reason: string): Promise<CalibrationStartResponse>;
  completeCalibration(
    accessToken: string,
    calibrationId: string,
  ): Promise<CalibrationCompleteResponse>;
  abortCalibration(accessToken: string, calibrationId: string): Promise<void>;
  logoutDevice(accessToken: string): Promise<void>;
}

export function resolveCloudBaseUrl(): string {
  const raw = process.env.CLOUD_BASE_URL?.trim() || "http://127.0.0.1:4100";
  const url = new URL(raw);
  const loopback = ["127.0.0.1", "::1", "localhost"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) {
    throw new Error(`CLOUD_BASE_URL 必须使用 HTTPS（当前 ${raw}）；本机回环开发除外`);
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

function retryAfterMs(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (!header) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

export class HttpCloudApi implements CloudApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: { baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {}) {
    this.baseUrl = options.baseUrl ?? resolveCloudBaseUrl();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  private async request<T>(
    path: string,
    options: { method?: string; body?: unknown; token?: string } = {},
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers: {
          "content-type": "application/json",
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new CloudHttpError(
        0,
        "network_error",
        `无法连接云端服务：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const text = await response.text();
    let payload: unknown = {};
    try {
      payload = text === "" ? {} : JSON.parse(text);
    } catch {
      payload = {};
    }
    if (!response.ok) {
      const body = payload as { error?: unknown; message?: unknown; details?: unknown };
      throw new CloudHttpError(
        response.status,
        typeof body.error === "string" ? body.error : `http_${response.status}`,
        typeof body.message === "string" ? body.message : `云端请求失败（${response.status}）`,
        { details: body.details, retryAfterMs: retryAfterMs(response) },
      );
    }
    return payload as T;
  }

  createDeviceAuthorization(input: {
    installation_id: string;
    display_name: string;
    platform: string;
    app_version?: string;
  }): Promise<DeviceAuthorizationCreated> {
    return this.request("/v1/device-authorizations", { method: "POST", body: input });
  }

  pollDeviceAuthorization(deviceCode: string): Promise<unknown> {
    return this.request("/v1/device-authorizations/token", {
      method: "POST",
      body: { device_code: deviceCode },
    });
  }

  refresh(refreshToken: string): Promise<DeviceCredentials> {
    return this.request("/v1/device-credentials/refresh", {
      method: "POST",
      body: { refresh_token: refreshToken },
    });
  }

  heartbeat(
    accessToken: string,
    body: {
      app_version?: string;
      pending_count?: number;
      last_local_commit_at?: number | null;
      initial_sync?: boolean;
    },
  ): Promise<HeartbeatResponse> {
    return this.request("/v1/devices/heartbeat", {
      method: "POST",
      token: accessToken,
      body,
    });
  }

  postBatch(accessToken: string, body: unknown): Promise<CloudBatchAck> {
    return this.request("/v1/usage/batches", {
      method: "POST",
      token: accessToken,
      body,
    });
  }

  startCalibration(accessToken: string, reason: string): Promise<CalibrationStartResponse> {
    return this.request("/v1/devices/self/calibration", {
      method: "POST",
      token: accessToken,
      body: { reason },
    });
  }

  completeCalibration(
    accessToken: string,
    calibrationId: string,
  ): Promise<CalibrationCompleteResponse> {
    return this.request("/v1/devices/self/calibration/complete", {
      method: "POST",
      token: accessToken,
      body: { calibration_id: calibrationId },
    });
  }

  async abortCalibration(accessToken: string, calibrationId: string): Promise<void> {
    await this.request("/v1/devices/self/calibration/abort", {
      method: "POST",
      token: accessToken,
      body: { calibration_id: calibrationId },
    });
  }

  async logoutDevice(accessToken: string): Promise<void> {
    await this.request("/v1/devices/self/logout", { method: "POST", token: accessToken, body: {} });
  }
}
