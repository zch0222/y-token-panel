import { createServer } from "node:http";
import { createCloudApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createLogger } from "./logger.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config);
  const app = await createCloudApp({ config });
  log.info("cloud service starting", {
    origin: config.publicOrigin,
    database: config.databaseUrl.startsWith("pglite://") ? "pglite" : "postgres",
  });

  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const host = req.headers.host ?? `${config.host}:${config.port}`;
      const protocol = config.trustProxy
        ? (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim() ?? "http"
        : "http";
      const url = new URL(req.url ?? "/", `${protocol}://${host}`);
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      if (!headers.has("x-real-ip") && req.socket.remoteAddress) {
        headers.set("x-real-ip", req.socket.remoteAddress);
      }
      const controller = new AbortController();
      res.on("close", () => controller.abort());
      const request = new Request(url, {
        method: req.method,
        headers,
        body: body === undefined || req.method === "GET" || req.method === "HEAD" ? undefined : body,
        signal: controller.signal,
      });
      const response = await app.fetch(request);
      res.statusCode = response.status;
      response.headers.forEach((value, name) => {
        res.setHeader(name, value);
      });
      if (response.headers.get("content-type")?.includes("text/event-stream")) {
        res.setHeader("Connection", "keep-alive");
        res.socket?.setNoDelay(true);
      }
      res.flushHeaders();
      if (req.method === "HEAD" || response.body === null) {
        res.end();
        return;
      }
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        if (res.writableEnded) break;
        res.write(chunk);
      }
      res.end();
    } catch (error) {
      log.error("request failed", {
        error: error instanceof Error ? error.stack ?? error.message : String(error),
      });
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
      }
      if (!res.writableEnded) {
        res.end(JSON.stringify({ error: "internal_error", message: "服务端处理失败" }));
      }
    }
  });

  server.listen(config.port, config.host, () => {
    log.info(`cloud service listening on ${config.host}:${config.port}`);
  });

  const shutdown = (signal: string) => {
    log.info("cloud service shutting down", { signal });
    server.close(() => {
      void app.close().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
