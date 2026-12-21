import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

const root = join(import.meta.dirname, "..");
const resources = join(root, "src-tauri", "resources");
const node = join(resources, "server", process.platform === "win32" ? "node.exe" : "node");
const host = "127.0.0.1";
const socket = createServer().listen(0, host);
await once(socket, "listening");
const { port } = socket.address();
await new Promise((resolve) => socket.close(resolve));
const origin = `http://${host}:${port}`;

async function smokeTest(data) {
  const env = {
    ...process.env,
    HOSTNAME: host,
    PORT: String(port),
    PANEL_APP_DATA: data,
    Y_TOKEN_PANEL_DATA_DIR: data,
    CODEBUDDY_DATA_DIR: join(data, "projects"),
    CLOUD_SYNC_ENABLED: "false",
  };
  delete env.USAGE_DB_PATH;
  delete env.CLOUD_IDENTITY_PATH;
  mkdirSync(env.CODEBUDDY_DATA_DIR);

  const child = spawn(node, [join(resources, "start.mjs")], {
    cwd: data,
    env,
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  await once(child, "spawn");
  const closed = once(child, "close");
  try {
    const lines = createInterface({ input: child.stdout });
    let ready = false;
    for await (const line of lines) {
      if (line === "PANEL_READY") {
        ready = true;
        break;
      }
    }
    assert.ok(ready, "Server exited before PANEL_READY");
    const signal = AbortSignal.timeout(20_000);
    const home = await fetch(origin, { signal });
    assert.equal(home.status, 200);
    const script = (await home.text()).match(/src="(\/_next\/static\/[^"]+\.js[^"]*)"/);
    assert.ok(script, "Missing Next.js script");
    const asset = await fetch(origin + script[1], { signal });
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("content-type"), /javascript/);
    assert.ok((await asset.text()).length > 0);

    const response = await fetch(origin + "/api/usage/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ harness: "codebuddy" }),
      signal,
    });
    const result = await response.json();
    assert.equal(response.status, 200, result.detail);
    assert.ok(result.revision > 0);
    assert.ok(statSync(join(data, "usage.sqlite")).size > 0);
    child.stdin.end();
    assert.deepEqual(await closed, [0, null]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  }
}

const results = join(root, "test-results");
mkdirSync(results, { recursive: true });
const data = mkdtempSync(join(results, "desktop-"));
try {
  await smokeTest(data);
  console.log("Desktop server smoke test passed.");
} finally {
  rmSync(data, { recursive: true, force: true, maxRetries: 3 });
}
