import type { CloudConfig } from "./config.js";
import type { Logger } from "./context.js";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;

export function createLogger(config: CloudConfig): Logger {
  const threshold = LEVELS[config.logLevel];
  const write = (level: keyof typeof LEVELS, message: string, meta?: Record<string, unknown>) => {
    if (LEVELS[level] < threshold) return;
    const line = JSON.stringify({
      time: new Date().toISOString(),
      level,
      message,
      ...(meta ?? {}),
    });
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  };
  return {
    debug: (message, meta) => write("debug", message, meta),
    info: (message, meta) => write("info", message, meta),
    warn: (message, meta) => write("warn", message, meta),
    error: (message, meta) => write("error", message, meta),
  };
}
