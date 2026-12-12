/* eslint-disable @typescript-eslint/no-require-imports -- 独立 Node worker 以 CJS 启动，再动态加载原生 TypeScript。 */
const { existsSync, statSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { registerHooks } = require("node:module");
const { parentPort, workerData } = require("node:worker_threads");

function resolveFile(base) {
  const candidates = [base, `${base}.ts`, `${base}.js`, path.join(base, "index.ts")];
  return candidates.find(
    (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
  );
}

// Next 在编译时提供这两个解析行为。独立 Node worker 需要显式复刻，且只影响
// 本 worker；不会修改 Next 主线程或项目的模块解析配置。
registerHooks({
  resolve(specifier, context, nextResolve) {
    let base;
    if (specifier.startsWith("@/")) {
      base = path.join(workerData.rootDir, "src", specifier.slice(2));
    } else if (specifier === "server-only") {
      return { url: "data:text/javascript,export%20%7B%7D", shortCircuit: true };
    }

    if (base) {
      const file = resolveFile(base);
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

function errorPayload(error) {
  return {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  };
}

function postError(id, error) {
  if (parentPort === null) return;
  parentPort.postMessage({ type: "error", id, error: errorPayload(error) });
}

let runner;
let loadError;
const ready = (async () => {
  try {
    const entryUrl = pathToFileURL(
      path.join(workerData.rootDir, "src", "lib", "usage-worker-entry.ts"),
    ).href;
    const entry = await import(entryUrl);
    runner = entry.createUsageWorkerRunner(workerData.databasePath);
  } catch (error) {
    loadError = error;
    process.exitCode = 1;
  }
})();

async function handle(message) {
  await ready;
  if (message?.type === "shutdown") {
    try {
      runner?.close();
    } catch {
      // 已关闭或异常中止时忽略。
    }
    try {
      parentPort?.postMessage({ type: "shutdown_ack" });
    } catch {
      // 父线程已断开时忽略。
    }
    parentPort?.close();
    return;
  }
  if (message?.type !== "run") return;
  if (loadError || runner === undefined) {
    postError(message.id, loadError ?? new Error("用量同步 worker 入口未就绪"));
    process.exitCode = 1;
    return;
  }
  try {
    const outcome = await runner.run(message.harness);
    parentPort?.postMessage({
      type: "complete",
      id: message.id,
      result: outcome.result,
      hadRebuild: outcome.hadRebuild,
    });
  } catch (error) {
    postError(message.id, error);
  }
}

// 所有请求串行处理：同一 worker 任意时刻只执行一轮扫描/提交。
let chain = Promise.resolve();
parentPort?.on("message", (message) => {
  chain = chain.then(() => handle(message)).catch(() => undefined);
});
