import type { CloudConfig } from "./config.js";
import type { Db } from "./db.js";
import type { Metrics } from "./metrics.js";

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface ChangeHub {
  publish(accountId: string, revision: number): void;
  subscribe(accountId: string, listener: (revision: number) => void): () => void;
}

export interface Limiter {
  take(key: string, now?: number): number;
}

export interface AppServices {
  config: CloudConfig;
  db: Db;
  hub: ChangeHub;
  log: Logger;
  metrics: Metrics;
  now(): number;
  limiters: {
    auth: Limiter;
    deviceAuth: Limiter;
    deviceToken: Limiter;
    ingest: Limiter;
    query: Limiter;
  };
}
