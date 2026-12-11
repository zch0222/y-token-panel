import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessId, UsageResponse, UsageRecord } from "@/lib/usage";
import { UsageStore, type UsageIncrementalCommit } from "@/lib/usage-store";
import {
  emptyIncrementalStats,
  type IncrementalDeltaResult,
  type IncrementalUsageResult,
} from "@/lib/incremental-core";
import {
  readAntigravityUsageDelta,
  readAntigravityUsageIncremental,
} from "@/lib/antigravity-incremental";
import { readClaudeUsageDelta, readClaudeUsageIncremental } from "@/lib/claude-incremental";
import { readCodexUsageDelta, readCodexUsageIncremental } from "@/lib/codex-incremental";
import { readDshUsageDelta, readDshUsageIncremental } from "@/lib/dsh-incremental";
import { readQoderUsageDelta, readQoderUsageIncremental } from "@/lib/qoder-incremental";
import {
  readCodeBuddyUsageDelta,
  readCodeBuddyUsageIncremental,
  readKcodeUsageDelta,
  readKcodeUsageIncremental,
  readPiDesktopUsageDelta,
  readPiDesktopUsageIncremental,
  readWorkBuddyUsageDelta,
  readWorkBuddyUsageIncremental,
} from "@/lib/wholefile-incremental";
import { readDevinUsage } from "@/lib/devin";
import { readDevinUsageDelta, readDevinUsageIncremental } from "@/lib/devin-incremental";
import { readOpenCodeUsage } from "@/lib/opencode";
import { readZcodeUsage } from "@/lib/zcode";
import {
  readSqliteSourceDelta,
  readSqliteSourceIncremental,
} from "@/lib/sqlite-incremental";
import { readStepCodeUsage } from "@/lib/stepcode";
import {
  readStepCodeUsageDelta,
  readStepCodeUsageIncremental,
} from "@/lib/stepcode-incremental";
import {
  scanUsageDeltasForStorage,
  scanUsageForStorage,
  type UsageReader,
} from "@/lib/usage-scanner";

vi.mock("@/lib/devin", () => ({ readDevinUsage: vi.fn() }));
vi.mock("@/lib/devin-incremental", () => ({ readDevinUsageIncremental: vi.fn(), readDevinUsageDelta: vi.fn() }));
vi.mock("@/lib/sqlite-incremental", () => ({ readSqliteSourceIncremental: vi.fn(), readSqliteSourceDelta: vi.fn() }));
vi.mock("@/lib/antigravity", () => ({ readAntigravityUsage: vi.fn() }));
vi.mock("@/lib/antigravity-incremental", () => ({ readAntigravityUsageIncremental: vi.fn(), readAntigravityUsageDelta: vi.fn() }));
vi.mock("@/lib/claude", () => ({ readClaudeUsage: vi.fn() }));
vi.mock("@/lib/codebuddy", () => ({ readCodeBuddyUsage: vi.fn() }));
vi.mock("@/lib/codex", () => ({ readCodexUsage: vi.fn() }));
vi.mock("@/lib/dsh", () => ({ readDshUsage: vi.fn() }));
vi.mock("@/lib/kcode", () => ({ readKcodeUsage: vi.fn() }));
vi.mock("@/lib/opencode", () => ({
  readOpenCodeUsage: vi.fn(),
  resolveOpenCodeDatabasePath: vi.fn(() => "/tmp/opencode.db"),
}));
vi.mock("@/lib/pi-desktop", () => ({ readPiDesktopUsage: vi.fn() }));
vi.mock("@/lib/qoder", () => ({ readQoderUsage: vi.fn() }));
vi.mock("@/lib/workbuddy", () => ({ readWorkBuddyUsage: vi.fn() }));
vi.mock("@/lib/zcode", () => ({
  readZcodeUsage: vi.fn(),
  resolveZcodeDatabasePath: vi.fn(async () => "/tmp/zcode.db"),
}));
vi.mock("@/lib/stepcode", () => ({ readStepCodeUsage: vi.fn() }));
vi.mock("@/lib/stepcode-incremental", () => ({ readStepCodeUsageIncremental: vi.fn(), readStepCodeUsageDelta: vi.fn() }));
vi.mock("@/lib/claude-incremental", () => ({ readClaudeUsageIncremental: vi.fn(), readClaudeUsageDelta: vi.fn() }));
vi.mock("@/lib/codex-incremental", () => ({ readCodexUsageIncremental: vi.fn(), readCodexUsageDelta: vi.fn() }));
vi.mock("@/lib/dsh-incremental", () => ({ readDshUsageIncremental: vi.fn(), readDshUsageDelta: vi.fn() }));
vi.mock("@/lib/qoder-incremental", () => ({ readQoderUsageIncremental: vi.fn(), readQoderUsageDelta: vi.fn() }));
vi.mock("@/lib/wholefile-incremental", () => ({
  readCodeBuddyUsageIncremental: vi.fn(),
  readKcodeUsageIncremental: vi.fn(),
  readPiDesktopUsageIncremental: vi.fn(),
  readWorkBuddyUsageIncremental: vi.fn(),
  readCodeBuddyUsageDelta: vi.fn(),
  readKcodeUsageDelta: vi.fn(),
  readPiDesktopUsageDelta: vi.fn(),
  readWorkBuddyUsageDelta: vi.fn(),
}));

describe("scanUsageForStorage 来源错误隔离", () => {
  let store: UsageStore;
  const incrementals = {
    codebuddy: vi.fn(),
    workbuddy: vi.fn(),
    qoder: vi.fn(),
    zcode: vi.fn(),
    opencode: vi.fn(),
    kcode: vi.fn(),
    claude: vi.fn(),
    codex: vi.fn(),
    dsh: vi.fn(),
    antigravity: vi.fn(),
    pidesktop: vi.fn(),
    devin: vi.fn(),
    stepcode: vi.fn(),
  };
  const zcodeReader = vi.fn<UsageReader>();
  const opencodeReader = vi.fn<UsageReader>();
  const devinReader = vi.fn<UsageReader>();
  const stepcodeReader = vi.fn<UsageReader>();

  function record(id: string, harness: HarnessId, timestamp: number): UsageRecord {
    return {
      id,
      requestId: id,
      sessionId: "session-a",
      harness,
      project: "demo",
      model: "gpt-test",
      provider: "OpenAI",
      timestamp,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 15,
      inputTokenSemantics: "fresh",
      hasTokenUsage: true,
      credits: 0,
      hasCredit: false,
      status: "success",
    };
  }

  function incrementalOf(
    harness: HarnessId,
    records: UsageRecord[],
  ): IncrementalUsageResult {
    return {
      usage: {
        harness,
        records,
        scannedFiles: 1,
        skippedFiles: 0,
        source: `/tmp/${harness}`,
        sourceAvailable: true,
      },
      transaction: { harness, resetCursors: false, resetDedup: false, cursors: [] },
      stats: {
        bodyBytesRead: 0,
        verificationBytesRead: 0,
        lookbackBytesRead: 0,
        dependencyFilesRead: 0,
        fullFilesRead: 0,
        incrementalFilesRead: 0,
        unchangedFiles: 0,
        rebuilds: 0,
      },
    };
  }

  async function commitRound(result: {
    usage: UsageResponse;
    incrementals: UsageIncrementalCommit[];
  }): Promise<void> {
    store.markSyncStarted();
    store.commitSnapshot(result.usage, Date.now(), result.incrementals);
  }

  beforeEach(() => {
    store = new UsageStore(":memory:");
    vi.mocked(readClaudeUsageIncremental).mockImplementation(incrementals.claude);
    vi.mocked(readCodexUsageIncremental).mockImplementation(incrementals.codex);
    vi.mocked(readDshUsageIncremental).mockImplementation(incrementals.dsh);
    vi.mocked(readAntigravityUsageIncremental).mockImplementation(incrementals.antigravity);
    vi.mocked(readPiDesktopUsageIncremental).mockImplementation(incrementals.pidesktop);
    vi.mocked(readQoderUsageIncremental).mockImplementation(incrementals.qoder);
    vi.mocked(readCodeBuddyUsageIncremental).mockImplementation(incrementals.codebuddy);
    vi.mocked(readKcodeUsageIncremental).mockImplementation(incrementals.kcode);
    vi.mocked(readWorkBuddyUsageIncremental).mockImplementation(incrementals.workbuddy);
    vi.mocked(readStepCodeUsageIncremental).mockImplementation(incrementals.stepcode);
    vi.mocked(readDevinUsageIncremental).mockImplementation(incrementals.devin);
    vi.mocked(readSqliteSourceIncremental).mockImplementation(
      async (_store, harness) => incrementals[harness](),
    );
    vi.mocked(readZcodeUsage).mockImplementation(zcodeReader);
    vi.mocked(readOpenCodeUsage).mockImplementation(opencodeReader);
    vi.mocked(readDevinUsage).mockImplementation(devinReader);
    vi.mocked(readStepCodeUsage).mockImplementation(stepcodeReader);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    store.close();
    vi.restoreAllMocks();
    for (const mock of Object.values(incrementals)) mock.mockReset();
    zcodeReader.mockReset();
    opencodeReader.mockReset();
    devinReader.mockReset();
    stepcodeReader.mockReset();
  });

  function stubAllSources(): void {
    for (const harness of Object.keys(incrementals) as Array<keyof typeof incrementals>) {
      incrementals[harness].mockImplementation(async () =>
        incrementalOf(harness, [record(`${harness}-1`, harness, 1000)]),
      );
    }
    zcodeReader.mockImplementation(async () =>
      Promise.resolve({
        harness: "zcode",
        records: [record("zcode-1", "zcode", 1000)],
        scannedFiles: 1,
        skippedFiles: 0,
        source: "/tmp/zcode",
        sourceAvailable: true,
      }),
    );
    devinReader.mockImplementation(async () =>
      Promise.resolve({
        harness: "devin",
        records: [record("devin-1", "devin", 1000)],
        scannedFiles: 1,
        skippedFiles: 0,
        source: "/tmp/devin",
        sourceAvailable: true,
      }),
    );
    stepcodeReader.mockImplementation(async () =>
      Promise.resolve({
        harness: "stepcode",
        records: [record("stepcode-1", "stepcode", 1000)],
        scannedFiles: 1,
        skippedFiles: 0,
        source: "/tmp/stepcode",
        sourceAvailable: true,
      }),
    );
    opencodeReader.mockImplementation(async () =>
      Promise.resolve({
        harness: "opencode",
        records: [record("opencode-1", "opencode", 1000)],
        scannedFiles: 1,
        skippedFiles: 0,
        source: "/tmp/opencode",
        sourceAvailable: true,
      }),
    );
  }

  it("单个来源失败时保留其最后成功数据，其余来源正常更新", async () => {
    stubAllSources();
    const first = await scanUsageForStorage(store);
    await commitRound(first);
    expect(store.readNormalizedRecords("claude")).toHaveLength(1);

    // 第二轮：claude 失败，其余来源产生新记录。
    incrementals.claude.mockRejectedValue(new Error("claude source down"));
    incrementals.codex.mockImplementation(async () =>
      incrementalOf("codex", [record("codex-2", "codex", 2000)]),
    );
    const errorSpy = vi.mocked(console.error);

    const second = await scanUsageForStorage(store);
    await commitRound(second);

    // claude 保留第一轮数据；codex 更新为新记录。
    const sources = new Map(second.usage.sources.map((source) => [source.harness, source]));
    expect(sources.get("claude")?.recordCount).toBe(1);
    expect(sources.get("claude")?.source).toBe("/tmp/claude");
    expect(sources.get("codex")?.recordCount).toBe(1);
    const records = store.readNormalizedRecords();
    expect(records.filter((item) => item.harness === "claude").map((item) => item.id)).toEqual([
      "claude-1",
    ]);
    expect(records.filter((item) => item.harness === "codex").map((item) => item.id)).toEqual([
      "codex-2",
    ]);
    // 失败来源不提交增量事务（游标保持）。
    expect(second.incrementals).toHaveLength(12);
    expect(second.incrementals.map((item) => item.harness)).not.toContain("claude");
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("claude"),
      expect.any(Error),
    );
  });

  it("从未成功过的来源失败时直接略过，不影响其余来源", async () => {
    stubAllSources();
    incrementals.dsh.mockRejectedValue(new Error("dsh never worked"));
    const result = await scanUsageForStorage(store);
    const harnesses = result.usage.sources.map((source) => source.harness);
    expect(harnesses).not.toContain("dsh");
    expect(harnesses).toHaveLength(12);
    await commitRound(result);
    expect(store.readNormalizedRecords("dsh")).toHaveLength(0);
  });

  it("全部来源失败时整体失败并抛出首个错误", async () => {
    for (const harness of Object.keys(incrementals) as Array<keyof typeof incrementals>) {
      incrementals[harness].mockRejectedValue(new Error(`${harness} down`));
    }
    zcodeReader.mockRejectedValue(new Error("zcode down"));
    opencodeReader.mockRejectedValue(new Error("opencode down"));
    devinReader.mockRejectedValue(new Error("devin down"));
    await expect(scanUsageForStorage(store)).rejects.toThrow("down");
  });

  describe("单来源扫描（按 Harness 刷新）", () => {
    it("只扫描目标来源，其余来源沿用已提交记录与摘要", async () => {
      stubAllSources();
      await commitRound(await scanUsageForStorage(store));
      expect(store.readNormalizedRecords()).toHaveLength(13);

      // 第二轮只同步 codex：新记录替换，其他来源保持第一轮数据。
      incrementals.codex.mockImplementation(async () =>
        incrementalOf("codex", [record("codex-2", "codex", 2000)]),
      );
      for (const harness of Object.keys(incrementals) as Array<keyof typeof incrementals>) {
        incrementals[harness].mockClear();
      }
      zcodeReader.mockClear();
      opencodeReader.mockClear();
      devinReader.mockClear();
      stepcodeReader.mockClear();

      const result = await scanUsageForStorage(store, "codex");

      // 只有 codex 的增量 reader 被调用。
      expect(incrementals.codex).toHaveBeenCalledTimes(1);
      for (const harness of Object.keys(incrementals) as Array<keyof typeof incrementals>) {
        if (harness === "codex") continue;
        expect(incrementals[harness]).not.toHaveBeenCalled();
      }
      expect(zcodeReader).not.toHaveBeenCalled();
      expect(opencodeReader).not.toHaveBeenCalled();
      expect(devinReader).not.toHaveBeenCalled();
      expect(stepcodeReader).not.toHaveBeenCalled();

      // 合并结果仍覆盖全部来源；其他来源数据与第一轮一致。
      expect(result.usage.sources).toHaveLength(13);
      await commitRound(result);
      const records = store.readNormalizedRecords();
      expect(records.filter((item) => item.harness === "codex").map((item) => item.id)).toEqual([
        "codex-2",
      ]);
      expect(records.filter((item) => item.harness === "claude").map((item) => item.id)).toEqual([
        "claude-1",
      ]);
      expect(result.incrementals).toHaveLength(1);
      expect(result.incrementals[0]?.harness).toBe("codex");
    });

    it("SQLite 来源（zcode）走增量 reader，不再调用全量 reader", async () => {
      stubAllSources();
      await commitRound(await scanUsageForStorage(store));
      zcodeReader.mockClear();
      incrementals.zcode.mockClear();
      incrementals.zcode.mockImplementation(async () =>
        incrementalOf("zcode", [record("zcode-2", "zcode", 3000)]),
      );

      const result = await scanUsageForStorage(store, "zcode");
      expect(incrementals.zcode).toHaveBeenCalledTimes(1);
      expect(zcodeReader).not.toHaveBeenCalled();
      expect(result.incrementals).toHaveLength(1);
      expect(result.incrementals[0]?.harness).toBe("zcode");
      await commitRound(result);
      expect(
        store.readNormalizedRecords("zcode").map((item) => item.id),
      ).toEqual(["zcode-2"]);
    });

    it("目标来源扫描失败即整体抛出，不做 stale 回退", async () => {
      stubAllSources();
      await commitRound(await scanUsageForStorage(store));
      incrementals.claude.mockRejectedValue(new Error("claude scan broken"));
      await expect(scanUsageForStorage(store, "claude")).rejects.toThrow("claude scan broken");
    });

    it("其余来源从未成功过时仅提交目标来源", async () => {
      incrementals.codex.mockImplementation(async () =>
        incrementalOf("codex", [record("codex-1", "codex", 1000)]),
      );
      const result = await scanUsageForStorage(store, "codex");
      expect(result.usage.sources).toHaveLength(1);
      expect(result.usage.sources[0]?.harness).toBe("codex");
      expect(result.usage.records.map((item) => item.id)).toEqual(["codex-1"]);
    });
  });
});

describe("scanUsageDeltasForStorage", () => {
  let store: UsageStore;

  function record(id: string, harness: HarnessId): UsageRecord {
    return {
      id,
      requestId: id,
      sessionId: "session-a",
      harness,
      project: "demo",
      model: "gpt-test",
      provider: "OpenAI",
      timestamp: 1000,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 15,
      inputTokenSemantics: "fresh",
      hasTokenUsage: true,
      credits: 0,
      hasCredit: false,
      status: "success",
    };
  }

  function deltaOf(harness: HarnessId): IncrementalDeltaResult {
    return {
      delta: {
        mode: "unchanged",
        harness,
        sourceSummary: {
          scannedFiles: 1,
          skippedFiles: 0,
          source: `/tmp/${harness}`,
          sourceAvailable: true,
        },
      },
      stats: emptyIncrementalStats(),
    };
  }

  beforeEach(() => {
    store = new UsageStore(":memory:");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    store.close();
    vi.restoreAllMocks();
  });

  it("单来源只运行目标 delta，不触碰其他来源", async () => {
    vi.mocked(readDshUsageDelta).mockResolvedValue(deltaOf("dsh"));
    const result = await scanUsageDeltasForStorage(store, "dsh");
    expect(result.deltas).toHaveLength(1);
    expect(result.deltas[0]?.harness).toBe("dsh");
    expect(readDshUsageDelta).toHaveBeenCalledTimes(1);
    expect(readClaudeUsageDelta).not.toHaveBeenCalled();
    expect(readCodeBuddyUsageDelta).not.toHaveBeenCalled();
    expect(readSqliteSourceDelta).not.toHaveBeenCalled();
  });

  it("全量扫描省略失败来源，提交后其数据与游标保持不动", async () => {
    store.commitDeltas([
      {
        mode: "replace_source",
        harness: "claude",
        records: [{ record: record("claude-1", "claude"), sourceFile: "/tmp/claude" }],
        sourceSummary: { scannedFiles: 1, skippedFiles: 0, source: "/tmp/claude", sourceAvailable: true },
        cursors: [],
        resetDedup: true,
      },
    ], 1);

    const mocks: Array<
      [HarnessId, { mockResolvedValue(value: IncrementalDeltaResult): unknown }]
    > = [
      ["codebuddy", vi.mocked(readCodeBuddyUsageDelta)],
      ["workbuddy", vi.mocked(readWorkBuddyUsageDelta)],
      ["qoder", vi.mocked(readQoderUsageDelta)],
      ["kcode", vi.mocked(readKcodeUsageDelta)],
      ["codex", vi.mocked(readCodexUsageDelta)],
      ["dsh", vi.mocked(readDshUsageDelta)],
      ["antigravity", vi.mocked(readAntigravityUsageDelta)],
      ["pidesktop", vi.mocked(readPiDesktopUsageDelta)],
      ["devin", vi.mocked(readDevinUsageDelta)],
      ["stepcode", vi.mocked(readStepCodeUsageDelta)],
    ];
    for (const [harness, mock] of mocks) {
      mock.mockResolvedValue(deltaOf(harness));
    }
    vi.mocked(readSqliteSourceDelta).mockImplementation(async (_store, harness) =>
      deltaOf(harness),
    );
    vi.mocked(readClaudeUsageDelta).mockRejectedValue(new Error("claude down"));

    const result = await scanUsageDeltasForStorage(store);
    expect(result.deltas).toHaveLength(12);
    expect(result.deltas.map((delta) => delta.harness)).not.toContain("claude");
    expect(vi.mocked(console.error)).toHaveBeenCalledWith(
      expect.stringContaining("claude"),
      expect.any(Error),
    );

    store.commitDeltas(result.deltas, 2);
    expect(store.readNormalizedRecords("claude").map((item) => item.id)).toEqual(["claude-1"]);
  });
});
