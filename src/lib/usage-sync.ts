import "server-only";
import path from "node:path";
import { SHARE_ENV, Worker } from "node:worker_threads";
import {
  getUsageDatabasePath,
  getUsageStore,
  type UsageCommitResult,
} from "@/lib/usage-store";
import type { HarnessId } from "@/lib/usage";
import type { UsageWorkerRunOutcome } from "@/lib/usage-worker-entry";

interface WorkerCompleteMessage {
  type: "complete";
  id: number;
  result: UsageCommitResult;
  hadRebuild?: boolean;
}

interface WorkerErrorMessage {
  type: "error";
  id: number;
  error: { message: string; stack?: string };
}

interface WorkerShutdownAck {
  type: "shutdown_ack";
}

type WorkerMessage = WorkerCompleteMessage | WorkerErrorMessage | WorkerShutdownAck;

interface ActiveWorkerRequest {
  id: number;
  resolve: (outcome: UsageWorkerRunOutcome) => void;
  reject: (error: unknown) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface ResidentWorkerHandle {
  worker: Worker;
  databasePath: string;
  runs: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  active?: ActiveWorkerRequest;
  closing: boolean;
  exitPromise: Promise<void>;
  /** 幂等回收 Promise；dispose 后再调用（含 force 升级）复用同一 Promise。 */
  disposePromise?: Promise<void>;
}

interface UsageSyncGlobal {
  inFlight?: Promise<UsageCommitResult>;
  /** 在途 worker 的扫描范围；undefined 表示全量（覆盖任意单来源请求）。 */
  inFlightHarness?: HarnessId;
  resident?: ResidentWorkerHandle;
  nextRequestId: number;
  spawnCount: number;
  /** 已触发但尚未退出的 worker 回收 Promise；dispose 登记、退出后移除。 */
  disposing: Set<Promise<void>>;
}

const SYNC_KEY = Symbol.for("y-token-panel.usage-sync");
const DEFAULT_SYNC_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_IDLE_MS = 300_000;
const DEFAULT_MAX_RUNS = 60;
const SHUTDOWN_FALLBACK_MS = 2_000;
const globalSync = globalThis as typeof globalThis & {
  [SYNC_KEY]?: UsageSyncGlobal;
};

function sharedState(): UsageSyncGlobal {
  const existing = globalSync[SYNC_KEY];
  if (existing) {
    // 兼容热重载沿用旧版对象：补齐新增字段，否则 ++nextRequestId 得到 NaN，
    // 响应匹配与超时回调双双因 NaN !== NaN 失效而永久死锁。
    existing.nextRequestId = Number.isFinite(existing.nextRequestId)
      ? existing.nextRequestId
      : 0;
    existing.spawnCount = Number.isFinite(existing.spawnCount)
      ? existing.spawnCount
      : 0;
    existing.disposing ??= new Set();
    return existing;
  }
  const created: UsageSyncGlobal = {
    nextRequestId: 0,
    spawnCount: 0,
    disposing: new Set(),
  };
  globalSync[SYNC_KEY] = created;
  return created;
}

function workerError(message: string, stack?: string): Error {
  const error = new Error(`用量同步 worker 失败: ${message}`);
  if (stack) error.stack = `${error.stack}\n${stack}`;
  return error;
}

function syncTimeoutMs(): number {
  const configured = Number(process.env.USAGE_SYNC_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_SYNC_TIMEOUT_MS;
}

function workerIdleMs(): number {
  const raw = process.env.USAGE_WORKER_IDLE_MS;
  if (raw !== undefined && raw.trim() !== "") {
    const configured = Number(raw);
    if (Number.isFinite(configured)) return Math.max(0, Math.trunc(configured));
  }
  return process.env.NODE_ENV === "development" ? 0 : DEFAULT_IDLE_MS;
}

function workerMaxRuns(): number {
  const configured = Number(process.env.USAGE_WORKER_MAX_RUNS);
  return Number.isSafeInteger(configured) && configured > 0
    ? configured
    : DEFAULT_MAX_RUNS;
}

function spawnResidentWorker(databasePath: string): ResidentWorkerHandle {
  const state = sharedState();
  const workerPath = path.resolve(process.cwd(), "src", "lib", "usage-scan-worker.cjs");
  // 与 new Worker(...) 等价，但不让 Turbopack 把运行时绝对路径入口转换成
  // 自带 loader；worker 内的原生动态 import 必须绕开 Next 打包器。
  const worker = Reflect.construct(Worker, [
    workerPath,
    {
      workerData: {
        rootDir: process.cwd(),
        databasePath,
      },
      // 主线程 process.env 变化（DSH_HOME / CLAUDE_CONFIG_DIR / 测试 stubEnv）
      // 实时可见，无需为环境变化重启 worker。
      env: SHARE_ENV,
      // 不继承 Next 调试参数；Node 22 原生 strip-types 足以执行 worker 入口。
      execArgv: [],
    },
  ]) as Worker;

  let resolveExit: () => void = () => undefined;
  const handle: ResidentWorkerHandle = {
    worker,
    databasePath,
    runs: 0,
    closing: false,
    exitPromise: new Promise<void>((resolve) => {
      resolveExit = resolve;
    }),
  };

  worker.on("message", (message: WorkerMessage) => {
    const active = handle.active;
    if (!active || message.type === "shutdown_ack" || message.id !== active.id) return;
    handle.active = undefined;
    clearTimeout(active.timeout);
    if (message.type === "complete") {
      active.resolve({
        result: message.result,
        hadRebuild: message.hadRebuild === true,
      });
    } else {
      active.reject(workerError(message.error.message, message.error.stack));
    }
  });

  worker.on("error", (error) => {
    handle.closing = true;
    if (state.resident === handle) state.resident = undefined;
    const active = handle.active;
    if (active) {
      handle.active = undefined;
      clearTimeout(active.timeout);
      active.reject(error);
    }
  });

  worker.on("exit", (code) => {
    if (handle.idleTimer) {
      clearTimeout(handle.idleTimer);
      handle.idleTimer = undefined;
    }
    if (state.resident === handle) state.resident = undefined;
    const active = handle.active;
    if (active) {
      handle.active = undefined;
      clearTimeout(active.timeout);
      active.reject(
        new Error(`用量同步 worker 在提交结果前退出（exit code ${code}）`),
      );
    }
    resolveExit();
  });

  worker.unref();
  state.resident = handle;
  state.spawnCount += 1;
  return handle;
}

function disposeResidentWorker(
  handle: ResidentWorkerHandle,
  force = false,
): Promise<void> {
  const state = sharedState();
  if (handle.idleTimer) {
    clearTimeout(handle.idleTimer);
    handle.idleTimer = undefined;
  }
  if (state.resident === handle) state.resident = undefined;
  handle.closing = true;
  if (handle.disposePromise) {
    // 优雅关闭进行中又收到强制回收：补发 terminate，复用同一个回收 Promise。
    if (force) void handle.worker.terminate().catch(() => undefined);
    return handle.disposePromise;
  }

  const promise = (async () => {
    if (force) {
      void handle.worker.terminate().catch(() => undefined);
      await handle.exitPromise;
      return;
    }

    try {
      handle.worker.postMessage({ type: "shutdown" });
    } catch {
      void handle.worker.terminate().catch(() => undefined);
    }
    // 兜底：worker 未在 2s 内退出则强制终止（不阻止进程退出）。
    const fallback = setTimeout(() => {
      void handle.worker.terminate().catch(() => undefined);
    }, SHUTDOWN_FALLBACK_MS);
    fallback.unref();
    await handle.exitPromise;
    clearTimeout(fallback);
  })();
  handle.disposePromise = promise;
  state.disposing.add(promise);
  const forget = () => {
    state.disposing.delete(promise);
  };
  void promise.then(forget, forget);
  return promise;
}

function runWorker(harness?: HarnessId): Promise<UsageCommitResult> {
  const state = sharedState();
  const databasePath = getUsageDatabasePath();

  return (async () => {
    if (
      state.resident &&
      (state.resident.closing || state.resident.databasePath !== databasePath)
    ) {
      // 切换 USAGE_DB_PATH 前先释放旧 SQLite 句柄，避免 Windows 文件锁冲突。
      await disposeResidentWorker(state.resident);
    }
    // 等上一轮回收中的 worker 完全退出后再拉起，避免并发双 worker（Windows
    // 上同时持有 SQLite 句柄会报 EBUSY，且两个 worker 可能并发写库）。
    while (state.disposing.size > 0) {
      await Promise.allSettled([...state.disposing]);
    }
    const handle = state.resident ?? spawnResidentWorker(databasePath);
    if (handle.idleTimer) {
      clearTimeout(handle.idleTimer);
      handle.idleTimer = undefined;
    }

    const id = ++state.nextRequestId;
    const outcome = await new Promise<UsageWorkerRunOutcome>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (handle.active?.id !== id) return;
        const active = handle.active;
        handle.active = undefined;
        active.reject(
          new Error(
            `用量同步超过 ${syncTimeoutMs()}ms，已终止 worker；旧快照保持不变`,
          ),
        );
        void disposeResidentWorker(handle, true);
      }, syncTimeoutMs());
      timeout.unref();
      handle.active = { id, resolve, reject, timeout };
      try {
        handle.worker.postMessage({ type: "run", id, harness });
      } catch (error) {
        handle.active = undefined;
        clearTimeout(timeout);
        reject(error);
      }
    }).then(
      (completed) => {
        handle.runs += 1;
        const idleMs = workerIdleMs();
        if (idleMs <= 0 || handle.runs >= workerMaxRuns() || completed.hadRebuild) {
          // 大重建后主动轮换，释放 worker 内累积的堆；不阻塞本轮返回。
          void disposeResidentWorker(handle, false);
        } else {
          handle.idleTimer = setTimeout(
            () => void disposeResidentWorker(handle, false),
            idleMs,
          );
          handle.idleTimer.unref();
        }
        return completed.result;
      },
      (error) => {
        void disposeResidentWorker(handle, true);
        throw error;
      },
    );
    return outcome;
  })();
}

/**
 * 同一 Next 进程中的所有手动、自动和可见性同步共享同一个常驻 worker。
 * 带 harness 参数时只扫描该来源：在途全量同步已覆盖任意单来源请求，
 * 同范围请求直接搭车；范围不同的请求等在途 worker 结束后重新入队，
 * 保证任意时刻只有一个 worker 写库。
 */
export function requestUsageSync(harness?: HarnessId): Promise<UsageCommitResult> {
  const state = sharedState();
  if (state.inFlight) {
    if (state.inFlightHarness === undefined || state.inFlightHarness === harness) {
      return state.inFlight;
    }
    return state.inFlight.then(
      () => requestUsageSync(harness),
      () => requestUsageSync(harness),
    );
  }

  const promise = runWorker(harness);
  state.inFlight = promise;
  state.inFlightHarness = harness;
  const clear = () => {
    if (state.inFlight === promise) {
      state.inFlight = undefined;
      state.inFlightHarness = undefined;
    }
  };
  void promise.then(clear, clear);

  // worker 自身会记录普通扫描/写库失败；这里兜底记录启动失败和异常退出。
  promise.catch((error) => {
    try {
      getUsageStore().markSyncFailed(error);
    } catch (statusError) {
      console.error("Failed to record worker failure", statusError);
    }
  });
  return promise;
}

/** 测试/进程退出前优雅关闭常驻 worker，确保 SQLite 句柄释放。 */
export async function shutdownUsageSyncWorker(): Promise<void> {
  const state = sharedState();
  // 在途同步完成后可能链式排队新同步或触发回收；循环等它们全部落地。
  while (state.inFlight || state.disposing.size > 0) {
    try {
      await state.inFlight;
    } catch {
      // 在途失败由调用方处理；这里只等待其结束。
    }
    await Promise.allSettled([...state.disposing]);
  }
  if (state.resident) await disposeResidentWorker(state.resident);
  // disposeResidentWorker 自身也登记在 disposing；收尾再确认清空。
  await Promise.allSettled([...state.disposing]);
}

/** 只读观测常驻 worker 状态与累计 spawn 次数（测试/运维用）。 */
export function getUsageSyncWorkerStats(): {
  active: boolean;
  spawnCount: number;
  currentRuns: number;
  databasePath: string | null;
} {
  const state = sharedState();
  return {
    active: state.resident !== undefined && !state.resident.closing,
    spawnCount: state.spawnCount,
    currentRuns: state.resident?.runs ?? 0,
    databasePath: state.resident?.databasePath ?? null,
  };
}
