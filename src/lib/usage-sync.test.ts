import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createUsageSnapshotResponse } from "@/lib/usage-http";
import { getUsageStore } from "@/lib/usage-store";
import {
  getUsageSyncWorkerStats,
  requestUsageSync,
  shutdownUsageSyncWorker,
} from "@/lib/usage-sync";

const workerConcurrency = vi.hoisted(() => ({ live: 0, max: 0 }));

vi.mock("node:worker_threads", async (importOriginal) => {
  const mod = await importOriginal<typeof import("node:worker_threads")>();
  class CountingWorker extends mod.Worker {
    constructor(...args: ConstructorParameters<typeof mod.Worker>) {
      super(...args);
      workerConcurrency.live += 1;
      workerConcurrency.max = Math.max(workerConcurrency.max, workerConcurrency.live);
      this.on("exit", () => {
        workerConcurrency.live -= 1;
      });
    }
  }
  return { ...mod, Worker: CountingWorker };
});

const root = mkdtempSync(path.join(tmpdir(), "y-token-usage-worker-"));
const databasePath = path.join(root, "usage.sqlite");

function stubDataDirectories(): void {
  const variables = [
    "CODEBUDDY_DATA_DIR",
    "CODEBUDDY_CONFIG_DIR",
    "WORKBUDDY_DATA_DIR",
    "WORKBUDDY_CONFIG_DIR",
    "QODER_DATA_DIR",
    "QODERCN_CONFIG_DIR",
    "QODERCN_CLI_HOME",
    "ZCODE_DATA_DIR",
    "ZCODE_SESSION_DB_PATH",
    "ZCODE_SESSION_DB",
    "OPENCODE_DATA_DIR",
    "OPENCODE_DB",
    "XDG_DATA_HOME",
    "KIMI_CODE_HOME",
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "DSH_HOME",
    "ANTIGRAVITY_DATA_DIR",
    "PI_DESKTOP_DATA_DIR",
    "DEVIN_DATA_DIR",
    "DEVIN_SESSIONS_DIR",
    "DEVIN_CONFIG_HOME",
    "STEPCODE_CONFIG_DIR",
    "STEP_CODING_AGENT_DIR",
    "STEP_CODING_AGENT_SESSION_DIR",
  ];
  for (const variable of variables) {
    vi.stubEnv(variable, path.join(root, "missing", variable));
  }
  vi.stubEnv("QODERCN_CONFIG_DIR_NAME", "");
}

stubDataDirectories();
vi.stubEnv("USAGE_DB_PATH", databasePath);
vi.stubEnv("USAGE_SYNC_TIMEOUT_MS", "30000");

afterAll(async () => {
  // 先释放常驻 worker 持有的 SQLite 句柄，避免 Windows rmSync EBUSY。
  await shutdownUsageSyncWorker();
  getUsageStore().close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("独立用量 worker", () => {
  it("20 个并发同步共享一个 Promise，查询只读持久化快照", async () => {
    const emptyResponse = createUsageSnapshotResponse();
    expect(await emptyResponse.json()).toMatchObject({
      revision: 0,
      snapshotAvailable: false,
      sync: { phase: "empty" },
    });

    const requests = Array.from({ length: 20 }, () => requestUsageSync());
    expect(new Set(requests).size).toBe(1);
    const results = await Promise.all(requests);
    expect(results.every((result) => result === results[0])).toBe(true);
    expect(results[0]).toMatchObject({ revision: 1, changed: true, recordCount: 0 });

    const snapshotResponse = createUsageSnapshotResponse();
    expect(snapshotResponse.headers.get("X-Usage-Revision")).toBe("1");
    const snapshot = (await snapshotResponse.json()) as {
      revision: number;
      snapshotAvailable: boolean;
      records: unknown[];
      sync: { phase: string };
    };
    expect(snapshot).toMatchObject({
      revision: 1,
      snapshotAvailable: true,
      records: [],
      sync: { phase: "ready" },
    });

    const unchanged = await requestUsageSync();
    expect(unchanged).toMatchObject({ revision: 1, changed: false, recordCount: 0 });
    expect(getUsageStore().getStatus()).toMatchObject({ phase: "ready", revision: 1 });
  }, 60_000);

  it("worker 启动失败保留最后成功快照，失败后下一轮可重新执行", async () => {
    await requestUsageSync();
    const lastSuccess = getUsageStore().getSnapshotJson();
    expect(lastSuccess).not.toBeNull();

    // SQLite 不能以目录作为数据库文件，模拟 worker 在扫描前初始化失败。
    vi.stubEnv("USAGE_DB_PATH", root);
    await expect(requestUsageSync()).rejects.toThrow(/worker 失败/);
    vi.stubEnv("USAGE_DB_PATH", databasePath);

    expect(getUsageStore().getSnapshotJson()).toBe(lastSuccess);
    expect(getUsageStore().getStatus()).toMatchObject({
      phase: "error",
      hasSnapshot: true,
      revision: 1,
    });

    await expect(requestUsageSync()).resolves.toMatchObject({ revision: 1, changed: false });
    expect(getUsageStore().getSnapshotJson()).not.toBe(lastSuccess); // lastSync 更新，revision 不变。
    expect(getUsageStore().getStatus()).toMatchObject({ phase: "ready", revision: 1 });
  }, 60_000);

  it("同范围单来源同步共享一个 Promise，全量在途覆盖单来源请求", async () => {
    // 同范围搭车：同一个 worker，同一个 Promise。
    const first = requestUsageSync("claude");
    const second = requestUsageSync("claude");
    expect(second).toBe(first);
    await first;

    // 全量在途覆盖任意单来源请求：直接复用全量 Promise。
    const full = requestUsageSync();
    const joiner = requestUsageSync("codex");
    expect(joiner).toBe(full);
    await full;

    // 反向不成立：单来源在途时全量请求必须排队独立执行。
    const scoped = requestUsageSync("dsh");
    const independentFull = requestUsageSync();
    expect(independentFull).not.toBe(scoped);
    await Promise.all([scoped, independentFull]);
    expect(getUsageStore().getStatus()).toMatchObject({ phase: "ready" });
  }, 60_000);

  it("不同范围的单来源同步串行执行，均能完成", async () => {
    const [claudeResult, codexResult] = await Promise.all([
      requestUsageSync("claude"),
      requestUsageSync("codex"),
    ]);
    expect(claudeResult).toMatchObject({ recordCount: 0 });
    expect(codexResult).toMatchObject({ recordCount: 0 });
    expect(getUsageStore().getStatus()).toMatchObject({ phase: "ready" });
  }, 60_000);

  async function freshWorker(): Promise<void> {
    await shutdownUsageSyncWorker();
    vi.stubEnv("USAGE_WORKER_IDLE_MS", "300000");
    vi.stubEnv("USAGE_WORKER_MAX_RUNS", "60");
    vi.stubEnv("USAGE_SYNC_TIMEOUT_MS", "30000");
  }

  it("连续同步复用同一常驻 worker", async () => {
    await freshWorker();
    await requestUsageSync();
    const first = getUsageSyncWorkerStats();
    expect(first.active).toBe(true);
    const runs = first.currentRuns;
    await requestUsageSync();
    await requestUsageSync();
    const after = getUsageSyncWorkerStats();
    expect(after.active).toBe(true);
    expect(after.spawnCount).toBe(first.spawnCount);
    expect(after.currentRuns).toBe(runs + 2);
  }, 60_000);

  it("空闲 TTL 后自动回收，下次同步重新拉起", async () => {
    await freshWorker();
    vi.stubEnv("USAGE_WORKER_IDLE_MS", "50");
    await requestUsageSync();
    const spawn = getUsageSyncWorkerStats().spawnCount;
    expect(getUsageSyncWorkerStats().active).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getUsageSyncWorkerStats().active).toBe(false);
    await requestUsageSync();
    expect(getUsageSyncWorkerStats().spawnCount).toBe(spawn + 1);
    vi.stubEnv("USAGE_WORKER_IDLE_MS", "300000");
  }, 60_000);

  it("达到轮次上限后轮换 worker", async () => {
    await freshWorker();
    vi.stubEnv("USAGE_WORKER_MAX_RUNS", "2");
    await requestUsageSync();
    const spawn = getUsageSyncWorkerStats().spawnCount;
    await requestUsageSync();
    expect(getUsageSyncWorkerStats().active).toBe(false);
    await requestUsageSync();
    expect(getUsageSyncWorkerStats().spawnCount).toBe(spawn + 1);
    vi.stubEnv("USAGE_WORKER_MAX_RUNS", "60");
  }, 60_000);

  it("大重建后主动回收 worker，下轮重新拉起", async () => {
    await freshWorker();
    const dataDir = path.join(root, "codebuddy-rebuild");
    const projectDir = path.join(dataDir, "p--demo");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      path.join(projectDir, "a.jsonl"),
      `${JSON.stringify({
        id: "assistant-1",
        parentId: "user-1",
        timestamp: 1_794_000_000_000,
        type: "message",
        role: "assistant",
        status: "completed",
        sessionId: "session-a",
        providerData: {
          conversationRequestId: "req-1",
          messageId: "assistant-1",
          model: "kimi-k3.1-pro",
          rawUsage: {
            prompt_tokens: 1000,
            completion_tokens: 300,
            total_tokens: 1300,
            prompt_cache_hit_tokens: 800,
            credit: 1.5,
          },
          usage: { inputTokens: 1000, outputTokens: 300, totalTokens: 1300 },
        },
        message: {
          usage: {
            input_tokens: 1000,
            output_tokens: 300,
            total_tokens: 1300,
            cache_read_input_tokens: 800,
          },
        },
      })}\n`,
    );
    vi.stubEnv("CODEBUDDY_DATA_DIR", dataDir);
    const spawn = getUsageSyncWorkerStats().spawnCount;
    const rebuilt = await requestUsageSync("codebuddy");
    expect(rebuilt.recordCount).toBe(1);
    expect(getUsageSyncWorkerStats().active).toBe(false);
    await requestUsageSync("codebuddy");
    // 第一次同步本身拉起一个 worker，重建后回收；第二次同步再拉起一个。
    expect(getUsageSyncWorkerStats().spawnCount).toBe(spawn + 2);
    vi.stubEnv("CODEBUDDY_DATA_DIR", path.join(root, "missing", "CODEBUDDY_DATA_DIR"));
  }, 60_000);

  it("超时强杀后下一轮恢复正常", async () => {
    await freshWorker();
    vi.stubEnv("USAGE_SYNC_TIMEOUT_MS", "1");
    await expect(requestUsageSync()).rejects.toThrow(/超过/);
    vi.stubEnv("USAGE_SYNC_TIMEOUT_MS", "30000");
    await expect(requestUsageSync()).resolves.toBeDefined();
  }, 60_000);

  it("USAGE_WORKER_IDLE_MS=0 时 shutdown 等 worker 退出后才返回，库文件可删除", async () => {
    await freshWorker();
    vi.stubEnv("USAGE_WORKER_IDLE_MS", "0");
    const released = path.join(root, "released-db");
    mkdirSync(released, { recursive: true });
    const releasedDb = path.join(released, "usage.sqlite");
    vi.stubEnv("USAGE_DB_PATH", releasedDb);
    try {
      await requestUsageSync();
      await shutdownUsageSyncWorker();
      // 修复前 shutdown 提前返回，worker 仍持有 SQLite 句柄，Windows rmSync 报 EBUSY。
      expect(() => rmSync(released, { recursive: true, force: true })).not.toThrow();
    } finally {
      vi.stubEnv("USAGE_DB_PATH", databasePath);
      vi.stubEnv("USAGE_WORKER_IDLE_MS", "300000");
    }
  }, 60_000);

  it("超时强杀后等待旧 worker 退出才拉起新 worker，不产生并发", async () => {
    await freshWorker();
    const baseline = workerConcurrency.live;
    workerConcurrency.max = baseline;
    vi.stubEnv("USAGE_SYNC_TIMEOUT_MS", "1");
    await expect(requestUsageSync()).rejects.toThrow(/超过/);
    vi.stubEnv("USAGE_SYNC_TIMEOUT_MS", "30000");
    // 旧 worker 还在 terminate 流程中就发起下一轮；修复前会并发拉起双 worker。
    await expect(requestUsageSync()).resolves.toBeDefined();
    expect(workerConcurrency.max).toBeLessThanOrEqual(baseline + 1);
  }, 60_000);

  it("轮次上限轮换时等旧 worker 退出后才拉起新 worker，不产生并发", async () => {
    await freshWorker();
    vi.stubEnv("USAGE_WORKER_MAX_RUNS", "1");
    const baseline = workerConcurrency.live;
    workerConcurrency.max = baseline;
    // 第 1 轮完成后触发 graceful 回收（fire-and-forget）；下一轮必须等其退出再拉起。
    await requestUsageSync();
    await requestUsageSync();
    expect(workerConcurrency.max).toBeLessThanOrEqual(baseline + 1);
    vi.stubEnv("USAGE_WORKER_MAX_RUNS", "60");
  }, 60_000);

  it("热重载沿用旧版 globalSync 对象时补齐字段，不死锁", async () => {
    await freshWorker();
    const key = Symbol.for("y-token-panel.usage-sync");
    const globalState = globalThis as unknown as Record<symbol, unknown>;
    // 旧版对象缺 nextRequestId/spawnCount/disposing；修复前 ++NaN === NaN 致永久死锁。
    globalState[key] = {};
    await expect(requestUsageSync()).resolves.toBeDefined();
    const migrated = globalState[key] as { nextRequestId: number; spawnCount: number };
    expect(migrated.nextRequestId).toBe(1);
    expect(getUsageSyncWorkerStats().spawnCount).toBe(1);
  }, 60_000);

  it("非法 harness 范围worker 失败但不破坏已有快照", async () => {
    await requestUsageSync();
    const lastSuccess = getUsageStore().getSnapshotJson();
    // 绕过类型系统直接传入非法范围：worker 入口校验拒绝。
    await expect(
      (requestUsageSync as (harness?: string) => Promise<unknown>)("not-a-harness"),
    ).rejects.toThrow();
    expect(getUsageStore().getSnapshotJson()).toBe(lastSuccess);
    // 失败后正常同步仍可恢复。
    await expect(requestUsageSync()).resolves.toMatchObject({ changed: false });
  }, 60_000);
});
