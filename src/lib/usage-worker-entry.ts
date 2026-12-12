import { scanUsageDeltasForStorage } from "@/lib/usage-scanner";
import { UsageStore, type UsageCommitResult } from "@/lib/usage-store";
import { HARNESS_OPTIONS, type HarnessId } from "@/lib/usage";

function parseHarnessScope(value: unknown): HarnessId | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && HARNESS_OPTIONS.some((option) => option.id === value)) {
    return value as HarnessId;
  }
  throw new Error(`非法用量同步范围: ${String(value)}`);
}

export interface UsageWorkerRunOutcome {
  result: UsageCommitResult;
  /** 本轮是否包含非空 replace_source 大重建，供宿主决定本轮结束后主动轮换 worker 释放堆内存。 */
  hadRebuild: boolean;
}

export interface UsageWorkerRunner {
  run(harnessScope?: unknown): Promise<UsageWorkerRunOutcome>;
  close(): void;
}

/**
 * 常驻 worker 的业务执行器：跨轮复用同一个 UsageStore，消除每次同步重新
 * 打开 SQLite、seed 价目与重建连接的开销。主线程通过 /api/pricing 修改的
 * 价目由 commitDeltas 每轮按需读取，常驻 store 自动感知最新价格。
 */
export function createUsageWorkerRunner(databasePath: string): UsageWorkerRunner {
  let store: UsageStore | undefined;
  const ensureStore = (): UsageStore => {
    store ??= new UsageStore(databasePath, { recoverInterruptedSync: false });
    return store;
  };

  return {
    async run(harnessScope?: unknown): Promise<UsageWorkerRunOutcome> {
      // 先校验范围：非法范围不打开库、不把 sync_state 置为 syncing。
      const harness = parseHarnessScope(harnessScope);
      const current = ensureStore();
      let syncStarted = false;
      try {
        current.markSyncStarted();
        syncStarted = true;
        const { deltas, syncedAt } = await scanUsageDeltasForStorage(current, harness);
        const result = current.commitDeltas(deltas, Date.now(), syncedAt);
        return {
          result,
          hadRebuild: deltas.some(
            (delta) => delta.mode === "replace_source" && delta.records.length > 0,
          ),
        };
      } catch (error) {
        if (syncStarted) {
          try {
            current.markSyncFailed(error);
          } catch (statusError) {
            console.error("Failed to persist usage sync error", statusError);
          }
        }
        throw error;
      }
    },
    close(): void {
      const current = store;
      store = undefined;
      if (current === undefined) return;
      try {
        current.close();
      } catch {
        // 已关闭或连接异常中止时忽略。
      }
    },
  };
}

/** 一次性调用兼容入口：创建 runner、执行一轮后关闭。 */
export async function runUsageScanInWorker(
  databasePath: string,
  harnessScope?: unknown,
): Promise<UsageCommitResult> {
  const runner = createUsageWorkerRunner(databasePath);
  try {
    const outcome = await runner.run(harnessScope);
    return outcome.result;
  } finally {
    runner.close();
  }
}
