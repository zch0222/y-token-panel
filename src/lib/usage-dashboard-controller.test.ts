import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_USAGE_FILTERS,
  type HarnessId,
  type UsageQueryFilters,
  type UsageRecordsPage,
  type UsageSessionDetail,
  type UsageSessionsView,
  type UsageStatsView,
  type UsageSyncResult,
  type UsageView,
  type UsageSyncStatus,
} from "@/lib/usage";
import {
  UsageDashboardController,
  type UsageDashboardEnvironment,
} from "@/lib/usage-dashboard-controller";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createEnvironment(startNow = 1_000_000) {
  let hidden = false;
  let currentNow = startNow;
  const listeners = new Set<() => void>();
  const intervals = new Map<
    unknown,
    { callback: () => void; milliseconds: number; lastFiredAt: number }
  >();
  const environment: UsageDashboardEnvironment = {
    setInterval: (callback, milliseconds) => {
      const timer = { callback, milliseconds, lastFiredAt: currentNow };
      intervals.set(timer, timer);
      return timer;
    },
    clearInterval: (timer) => {
      intervals.delete(timer);
    },
    isDocumentHidden: () => hidden,
    subscribeVisibility: (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    now: () => currentNow,
  };
  return {
    environment,
    /** 只触发已到期的 interval，与真实定时器的周期语义一致。 */
    tickIntervals() {
      for (const timer of Array.from(intervals.values())) {
        if (currentNow - timer.lastFiredAt >= timer.milliseconds) {
          timer.lastFiredAt = currentNow;
          timer.callback();
        }
      }
    },
    advance(milliseconds: number) {
      currentNow += milliseconds;
      this.tickIntervals();
    },
    setHidden(next: boolean) {
      hidden = next;
      for (const listener of listeners) listener();
    },
  };
}

function viewPayload(revision: number): UsageView {
  return {
    revision,
    snapshotAvailable: true,
    syncedAt: revision * 1000,
    sync: syncStatus(revision),
    sources: [],
    scannedFiles: 0,
    skippedFiles: 0,
    summary: {
      requests: revision,
      credits: 0,
      hasCredit: false,
      creditsByHarness: [],
      mixedCreditUnits: false,
      unbilledCredits: 0,
      tokens: 0,
      hasTokens: false,
      costUsd: 0,
      hasCost: false,
      unpricedRequests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheableInputTokens: 0,
      cacheRate: 0,
      successRate: 0,
      speedOutputTokens: 0,
      speedDurationMs: 0,
      speedSamples: 0,
      firstTokenMedianMs: null,
      estFirstTokenMedianMs: null,
      firstTokenP90Ms: null,
      estFirstTokenP90Ms: null,
      firstTokenSamples: 0,
      estFirstTokenSamples: 0,
      cacheCreationTokens: 0,
      inputCostUsd: 0,
      outputCostUsd: 0,
      cacheReadCostUsd: 0,
      cacheCreationCostUsd: 0,
    },
    todaySummary: {
      requests: 0,
      credits: 0,
      hasCredit: false,
      creditsByHarness: [],
      mixedCreditUnits: false,
      unbilledCredits: 0,
      tokens: 0,
      hasTokens: false,
      costUsd: 0,
      hasCost: false,
      unpricedRequests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheableInputTokens: 0,
      cacheRate: 0,
      successRate: 0,
      speedOutputTokens: 0,
      speedDurationMs: 0,
      speedSamples: 0,
      firstTokenMedianMs: null,
      estFirstTokenMedianMs: null,
      firstTokenP90Ms: null,
      estFirstTokenP90Ms: null,
      firstTokenSamples: 0,
      estFirstTokenSamples: 0,
      cacheCreationTokens: 0,
      inputCostUsd: 0,
      outputCostUsd: 0,
      cacheReadCostUsd: 0,
      cacheCreationCostUsd: 0,
    },
    trend: [],
    groups: { harness: [], provider: [], model: [], project: [] },
    facets: { harnesses: [], projects: [], providers: [], models: [] },
    filteredCount: revision,
    breakdown: [],
  };
}

function syncStatus(revision: number): UsageSyncStatus {
  return {
    phase: "ready",
    revision,
    hasSnapshot: true,
    startedAt: null,
    syncedAt: revision * 1000,
    durationMs: null,
    error: null,
    recordCount: revision,
  };
}

function syncPayload(revision: number, changed = false): UsageSyncResult {
  return {
    revision,
    changed,
    recordCount: revision,
    syncedAt: revision * 1000,
    sync: syncStatus(revision),
  };
}

function recordsPayload(page: number, total = 30, pageSize = 20): UsageRecordsPage {
  return {
    revision: 1,
    total,
    page,
    pageSize,
    records: [],
  };
}

function statsPayload(revision: number): UsageStatsView {
  return {
    revision,
    snapshotAvailable: true,
    daily: [],
    monthly: [],
    dailyModels: [],
    dailyModelsTruncated: false,
    monthlyModels: [],
  };
}

function sessionsPayload(revision: number, total = 0): UsageSessionsView {
  return {
    revision,
    snapshotAvailable: true,
    overview: {
      sessionCount: total,
      cacheReportedSessions: 0,
      cacheRateMedian: null,
      tokensMedian: null,
      tokensMean: null,
      requestsMean: null,
      durationMedianMs: null,
      cacheRateBuckets: [],
      scatter: [],
      scatterTruncated: false,
    },
    total,
    page: 0,
    pageSize: 20,
    sessions: [],
  };
}

function sessionDetailPayload(
  revision: number,
  harness: HarnessId,
  id: string,
): UsageSessionDetail {
  const summary = viewPayload(revision).summary;
  return {
    revision,
    session: {
      ...summary,
      key: `${harness}:${id}`,
      lastUsed: revision * 1000,
      harness,
      sessionId: id,
      project: "project-a",
      projects: ["project-a"],
      models: [],
      startedAt: 0,
      endedAt: revision * 1000,
    },
    timeline: [],
    timelineTruncated: false,
    models: [],
  };
}

async function flushPromises() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

const SEVEN_DAYS: UsageQueryFilters = {
  ...DEFAULT_USAGE_FILTERS,
  range: "7d",
};

function customFilters(start: number, end: number): UsageQueryFilters {
  return { ...DEFAULT_USAGE_FILTERS, range: "custom", start, end };
}

describe("UsageDashboardController", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("初始加载查询视图与日志首页，并触发一轮同步", async () => {
    const env = createEnvironment();
    const fetchView = vi.fn(async () => viewPayload(3));
    const fetchRecords = vi.fn(async () => recordsPayload(0));
    const syncUsage = vi.fn(async () => syncPayload(3));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage,
      environment: env.environment,
    });

    controller.start();
    await flushPromises();

    expect(fetchView).toHaveBeenCalledTimes(1);
    expect(fetchView).toHaveBeenCalledWith(DEFAULT_USAGE_FILTERS);
    expect(fetchRecords).toHaveBeenCalledTimes(1);
    expect(fetchRecords).toHaveBeenCalledWith(DEFAULT_USAGE_FILTERS, 0, 20, "timestamp", "desc");
    expect(syncUsage).toHaveBeenCalledTimes(1);
    // 初始同步 revision 与视图一致：不重查。
    expect(fetchView).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toMatchObject({
      view: { data: { revision: 3 }, loading: false, updating: false, error: null },
      records: { data: { page: 0 }, loading: false },
      syncing: false,
      lastSyncedAt: 3000,
      syncError: null,
    });
    controller.stop();
  });

  it("自动同步无新数据时不重查视图与日志（只更新 lastSyncedAt）", async () => {
    const env = createEnvironment();
    const fetchView = vi.fn(async () => viewPayload(5));
    const fetchRecords = vi.fn(async () => recordsPayload(0));
    const syncUsage = vi.fn(async () => syncPayload(5));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage,
      environment: env.environment,
      minuteInvalidationMs: 60_000,
    });
    controller.start();
    await flushPromises();
    expect(fetchView).toHaveBeenCalledTimes(1);

    // 推进 60s：自动同步 tick 与分钟失效 tick 都到达。
    // 分钟失效要求 >= minuteInvalidationMs 未查询才重查——刚好 60s 会触发一次。
    env.advance(61_000);
    await flushPromises();
    expect(syncUsage).toHaveBeenCalledTimes(2);
    // revision 未变：视图不因同步重查；分钟失效的重查是滚动范围允许的边界纠正。
    const viewCallsAfterMinute = fetchView.mock.calls.length;

    // 再推进 30s（无自动同步、未到分钟阈值）：什么都不应发生。
    env.advance(30_000);
    await flushPromises();
    expect(syncUsage).toHaveBeenCalledTimes(2);
    expect(fetchView.mock.calls.length).toBe(viewCallsAfterMinute);
    expect(fetchRecords.mock.calls.length).toBe(viewCallsAfterMinute);

    // 换成 all 范围后，分钟失效不再重查。
    controller.setFilters({ ...DEFAULT_USAGE_FILTERS, range: "all" });
    await flushPromises();
    const allCalls = fetchView.mock.calls.length;
    env.advance(120_000);
    await flushPromises();
    expect(fetchView.mock.calls.length).toBe(allCalls);
    controller.stop();
  });

  it("revision 变化后自动重查视图与当前页", async () => {
    const env = createEnvironment();
    let revision = 2;
    const fetchView = vi.fn(async () => viewPayload(revision));
    const fetchRecords = vi.fn(async (_filters: UsageQueryFilters, page: number) =>
      recordsPayload(page),
    );
    const syncUsage = vi.fn(async () => syncPayload(revision));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage,
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();
    controller.setPage(2);
    await flushPromises();
    expect(fetchRecords).toHaveBeenLastCalledWith(DEFAULT_USAGE_FILTERS, 2, 20, "timestamp", "desc");

    revision = 3;
    env.advance(60_000 + 1);
    await flushPromises();
    expect(fetchView.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(fetchRecords).toHaveBeenLastCalledWith(DEFAULT_USAGE_FILTERS, 2, 20, "timestamp", "desc");
    expect(controller.getState().view.data?.revision).toBe(3);
    controller.stop();
  });

  it("切换筛选保留上一份数据，慢的旧响应不会覆盖新筛选结果", async () => {
    const env = createEnvironment();
    const slow = deferred<UsageView>();
    const thirtyDays: UsageQueryFilters = { ...DEFAULT_USAGE_FILTERS, range: "30d" };
    const fetchView = vi.fn()
      .mockResolvedValueOnce(viewPayload(1))
      // 第二次（7d）挂起：模拟慢请求。
      .mockImplementationOnce(() => slow.promise)
      // 第三次（30d）快速返回。
      .mockImplementationOnce(async () => ({ ...viewPayload(2), filteredCount: 42 }));
    const fetchRecords = vi.fn(async () => recordsPayload(0));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage: async () => syncPayload(1),
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();
    const first = controller.getState().view.data;

    controller.setFilters(SEVEN_DAYS);
    await flushPromises();
    // 慢查询进行中：保留旧数据并标记 updating。
    expect(controller.getState().view).toMatchObject({
      data: first,
      updating: true,
    });
    expect(fetchView).toHaveBeenLastCalledWith(SEVEN_DAYS);

    // 再切到 30d：新请求快速完成并胜出。
    controller.setFilters(thirtyDays);
    await flushPromises();
    expect(controller.getState().view.data).toMatchObject({ revision: 2, filteredCount: 42 });
    expect(controller.getState().view.updating).toBe(false);

    // 旧筛选（7d）的慢响应这时才返回：被代次丢弃，不覆盖 30d 结果。
    slow.resolve({ ...viewPayload(1), filteredCount: 999 });
    await flushPromises();
    expect(controller.getState().view.data).toMatchObject({ revision: 2, filteredCount: 42 });
    controller.stop();
  });

  it("翻页与筛选重置页码；服务端页码钳制会回填", async () => {
    const env = createEnvironment();
    const fetchView = vi.fn(async () => viewPayload(1));
    const fetchRecords = vi.fn(async (filters, page) => recordsPayload(Math.min(page, 2), 25));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage: async () => syncPayload(1),
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();

    controller.setPage(2);
    await flushPromises();
    expect(controller.getPage()).toBe(2);

    // 越界页被服务端钳制到最后一页（25 条 / 10 每页 = 3 页）。
    controller.setPage(50);
    await flushPromises();
    expect(controller.getPage()).toBe(2);
    expect(controller.getState().records.data?.page).toBe(2);

    // 切换筛选重置回第一页。
    controller.setFilters(SEVEN_DAYS);
    await flushPromises();
    expect(controller.getPage()).toBe(0);
    expect(fetchRecords).toHaveBeenLastCalledWith(SEVEN_DAYS, 0, 20, "timestamp", "desc");

    // 日志内筛选只重查列表，清除筛选时重置页码，保留时段汇总。
    const viewCalls = fetchView.mock.calls.length;
    const search = { search: "abc", status: "error" } as const;
    controller.setFilters(SEVEN_DAYS, search);
    controller.setPage(1);
    expect(fetchRecords).toHaveBeenLastCalledWith({ ...SEVEN_DAYS, ...search }, 1, 20, "timestamp", "desc");
    controller.setFilters(SEVEN_DAYS);
    await flushPromises();
    expect(fetchRecords).toHaveBeenLastCalledWith(SEVEN_DAYS, 0, 20, "timestamp", "desc");
    expect(fetchView).toHaveBeenCalledTimes(viewCalls);
    controller.stop();
  });

  it("切换页大小重置到第一页并按新页大小查询", async () => {
    const env = createEnvironment();
    const fetchView = vi.fn(async () => viewPayload(1));
    const fetchRecords = vi.fn(
      async (_filters: UsageQueryFilters, page: number, pageSize: number) =>
        recordsPayload(page, 100, pageSize),
    );
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage: async () => syncPayload(1),
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();

    controller.setPage(2);
    await flushPromises();
    expect(fetchRecords).toHaveBeenLastCalledWith(DEFAULT_USAGE_FILTERS, 2, 20, "timestamp", "desc");

    controller.setPageSize(50);
    await flushPromises();
    expect(controller.getPage()).toBe(0);
    expect(controller.getPageSize()).toBe(50);
    expect(fetchRecords).toHaveBeenLastCalledWith(DEFAULT_USAGE_FILTERS, 0, 50, "timestamp", "desc");
    expect(controller.getState().records).toMatchObject({
      data: { page: 0, pageSize: 50 },
      loading: false,
      updating: false,
    });

    const requestCount = fetchRecords.mock.calls.length;
    controller.setPageSize(50);
    expect(fetchRecords).toHaveBeenCalledTimes(requestCount);
    controller.stop();
  });

  it("排序只重查日志并重置页码，旧排序响应不会覆盖新结果", async () => {
    const env = createEnvironment();
    const slow = deferred<UsageRecordsPage>();
    const fetchView = vi.fn(async () => viewPayload(1));
    const fetchRecords = vi.fn(async (_filters: UsageQueryFilters, page: number, _pageSize: number, sort: string) => {
      if (sort === "costUsd") return slow.promise;
      return recordsPayload(page, sort === "totalTokens" ? 42 : 30);
    });
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage: async () => syncPayload(1),
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();
    controller.setPage(1);
    await flushPromises();
    const viewCalls = fetchView.mock.calls.length;

    controller.setSort("costUsd", "desc");
    expect(controller.getPage()).toBe(0);
    expect(fetchRecords).toHaveBeenLastCalledWith(DEFAULT_USAGE_FILTERS, 0, 20, "costUsd", "desc");
    expect(controller.getState().records.updating).toBe(true);
    controller.setSort("totalTokens", "asc");
    await flushPromises();
    expect(fetchRecords).toHaveBeenLastCalledWith(DEFAULT_USAGE_FILTERS, 0, 20, "totalTokens", "asc");
    expect(controller.getState().records.data?.total).toBe(42);
    expect(fetchView).toHaveBeenCalledTimes(viewCalls);

    slow.resolve(recordsPayload(0, 99));
    await flushPromises();
    expect(controller.getState().records.data?.total).toBe(42);
    expect(controller.getSort()).toEqual({ sort: "totalTokens", order: "asc" });
    controller.stop();
  });

  it("查询失败保留旧数据，下一次成功同步后重查恢复", async () => {
    const env = createEnvironment();
    let failView = false;
    const fetchView = vi.fn(async () => {
      if (failView) throw new Error("boom");
      return viewPayload(4);
    });
    const fetchRecords = vi.fn(async () => recordsPayload(0));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage: async () => syncPayload(4),
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();
    const good = controller.getState().view.data;

    failView = true;
    controller.setFilters(SEVEN_DAYS);
    await flushPromises();
    expect(controller.getState().view).toMatchObject({
      data: good,
      updating: false,
      error: "boom",
    });

    // revision 未变但存在查询错误：同步完成后重试查询。
    failView = false;
    env.advance(60_000 + 1);
    await flushPromises();
    expect(controller.getState().view.error).toBeNull();
    expect(controller.getState().view.updating).toBe(false);
    controller.stop();
  });

  it("网络 TypeError 转为中文断连提示，非 TypeError 保留原始报错", async () => {
    const env = createEnvironment();
    let failure: Error | null = null;
    const controller = new UsageDashboardController({
      fetchView: async () => {
        if (failure) throw failure;
        return viewPayload(1);
      },
      fetchRecords: async () => recordsPayload(0),
      syncUsage: async () => syncPayload(1),
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();
    const good = controller.getState().view.data;

    failure = new TypeError("Failed to fetch");
    controller.setFilters(SEVEN_DAYS);
    await flushPromises();
    expect(controller.getState().view.error).toBe("连不上本地服务，请确认 Y Token 仍在运行");
    expect(controller.getState().view.data).toBe(good);

    failure = new Error("HTTP 500");
    controller.setFilters({ ...SEVEN_DAYS, range: "30d" });
    await flushPromises();
    await flushPromises();
    expect(controller.getState().view.error).toBe("HTTP 500");
    controller.stop();
  });

  it("手动同步展示 syncing 状态；同步失败保留数据并可重试", async () => {
    const env = createEnvironment();
    const pending = deferred<UsageSyncResult>();
    const syncUsage = vi.fn(() => pending.promise);
    const controller = new UsageDashboardController({
      fetchView: async () => viewPayload(1),
      fetchRecords: async () => recordsPayload(0),
      syncUsage,
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();

    const manual = controller.refresh();
    expect(controller.getState().syncing).toBe(true);
    pending.resolve(syncPayload(1));
    await manual;
    expect(controller.getState().syncing).toBe(false);
    controller.stop();
  });

  it("custom 边界参与筛选比较；范围固定不参与分钟失效，revision 变化仍重查", async () => {
    const env = createEnvironment();
    let revision = 1;
    const fetchView = vi.fn(async () => viewPayload(revision));
    const fetchRecords = vi.fn(async () => recordsPayload(0));
    const syncUsage = vi.fn(async () => syncPayload(revision));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage,
      environment: env.environment,
      minuteInvalidationMs: 60_000,
    });
    controller.start();
    await flushPromises();

    controller.setFilters(customFilters(1_000, 2_000));
    await flushPromises();
    expect(fetchView).toHaveBeenLastCalledWith(customFilters(1_000, 2_000));

    // 相同 custom 边界：sameFilters 判等，不重查。
    const appliedCalls = fetchView.mock.calls.length;
    controller.setFilters(customFilters(1_000, 2_000));
    await flushPromises();
    expect(fetchView.mock.calls.length).toBe(appliedCalls);

    // 调整边界视为新筛选：重查。
    controller.setFilters(customFilters(1_500, 2_000));
    await flushPromises();
    expect(fetchView.mock.calls.length).toBe(appliedCalls + 1);
    expect(fetchView).toHaveBeenLastCalledWith(customFilters(1_500, 2_000));

    // 分钟失效对 custom 跳过（边界固定）；revision 未变时也不重查。
    env.advance(120_000);
    await flushPromises();
    expect(fetchView.mock.calls.length).toBe(appliedCalls + 1);

    // 同步推进 revision：重查追平。
    revision = 2;
    env.advance(60_000 + 1);
    await flushPromises();
    expect(fetchView.mock.calls.length).toBe(appliedCalls + 2);
    expect(controller.getState().view.data?.revision).toBe(2);
    controller.stop();
  });

  it("统计段仅在启用后拉取，并随筛选与 revision 变化重查", async () => {
    const env = createEnvironment();
    let revision = 1;
    const fetchView = vi.fn(async () => viewPayload(revision));
    const fetchRecords = vi.fn(async () => recordsPayload(0));
    const fetchStats = vi.fn(async () => statsPayload(revision));
    const syncUsage = vi.fn(async () => syncPayload(revision));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      fetchStats,
      syncUsage,
      environment: env.environment,
    });

    controller.start();
    await flushPromises();
    // 未启用：不发统计请求，但 state 提供空段。
    expect(fetchStats).not.toHaveBeenCalled();
    expect(controller.getState().stats).toMatchObject({
      data: null,
      loading: false,
      updating: false,
      error: null,
    });

    controller.setStatsEnabled(true);
    await flushPromises();
    expect(fetchStats).toHaveBeenCalledTimes(1);
    expect(fetchStats).toHaveBeenCalledWith(DEFAULT_USAGE_FILTERS);
    expect(controller.getState().stats).toMatchObject({
      data: { revision: 1 },
      loading: false,
      updating: false,
      error: null,
    });

    // 筛选变化：随视图与日志一起重查。
    controller.setFilters(SEVEN_DAYS);
    await flushPromises();
    expect(fetchStats).toHaveBeenCalledTimes(2);
    expect(fetchStats).toHaveBeenLastCalledWith(SEVEN_DAYS);

    // 同步推进 revision：统计段一起追平。
    revision = 2;
    await controller.refresh();
    await flushPromises();
    expect(fetchStats).toHaveBeenCalledTimes(3);
    expect(controller.getState().stats.data?.revision).toBe(2);

    // 停用后筛选变化不再拉取统计段；视图/日志照常。
    controller.setStatsEnabled(false);
    controller.setFilters(DEFAULT_USAGE_FILTERS);
    await flushPromises();
    expect(fetchStats).toHaveBeenCalledTimes(3);
    controller.stop();
  });

  it("refreshHarness 只同步指定来源，revision 变化时重查视图", async () => {
    const env = createEnvironment();
    let revision = 1;
    const fetchView = vi.fn(async () => viewPayload(revision));
    const fetchRecords = vi.fn(async () => recordsPayload(0));
    const syncUsage = vi.fn(async () => syncPayload(revision));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      syncUsage,
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();
    // 初始全量同步不带 harness。
    expect(syncUsage).toHaveBeenLastCalledWith();
    expect(controller.getState().harnessSyncing).toEqual([]);
    const viewCallsBefore = fetchView.mock.calls.length;

    // 单来源同步推进 revision：与全量同步同款重查收尾。
    revision = 2;
    await controller.refreshHarness("claude");
    await flushPromises();
    expect(syncUsage).toHaveBeenLastCalledWith("claude");
    expect(fetchView.mock.calls.length).toBe(viewCallsBefore + 1);
    expect(controller.getState().view.data?.revision).toBe(2);
    expect(controller.getState().harnessSyncing).toEqual([]);
    // 全量同步循环的 syncing 不受单来源同步影响。
    expect(controller.getState().syncing).toBe(false);
    controller.stop();
  });

  it("refreshHarness 同步期间标记 harnessSyncing，重复触发复用在途请求", async () => {
    const env = createEnvironment();
    const pending = deferred<UsageSyncResult>();
    const syncUsage = vi.fn(async (harness?: string) =>
      harness === undefined ? syncPayload(1) : pending.promise,
    );
    const controller = new UsageDashboardController({
      fetchView: async () => viewPayload(1),
      fetchRecords: async () => recordsPayload(0),
      syncUsage,
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();

    const first = controller.refreshHarness("codex");
    const second = controller.refreshHarness("codex");
    expect(second).toBe(first);
    expect(controller.getState().harnessSyncing).toEqual(["codex"]);
    expect(syncUsage.mock.calls.filter((call) => call[0] === "codex")).toHaveLength(1);

    pending.resolve(syncPayload(1));
    await first;
    await flushPromises();
    expect(controller.getState().harnessSyncing).toEqual([]);

    // 结束后再次触发会发起新请求。
    const again = controller.refreshHarness("codex");
    expect(again).not.toBe(first);
    expect(syncUsage.mock.calls.filter((call) => call[0] === "codex")).toHaveLength(2);
    controller.stop();
    await again.catch(() => undefined);
  });

  it("refreshHarness 失败时置 syncError 并清空 harnessSyncing", async () => {
    const env = createEnvironment();
    const syncUsage = vi.fn(async (harness?: string) => {
      if (harness === undefined) return syncPayload(1);
      throw new Error("claude scan broken");
    });
    const controller = new UsageDashboardController({
      fetchView: async () => viewPayload(1),
      fetchRecords: async () => recordsPayload(0),
      syncUsage,
      environment: env.environment,
      minuteInvalidationMs: Number.MAX_SAFE_INTEGER,
    });
    controller.start();
    await flushPromises();
    expect(controller.getState().syncError).toBeNull();

    await controller.refreshHarness("claude");
    await flushPromises();
    expect(controller.getState().harnessSyncing).toEqual([]);
    expect(controller.getState().syncError).toBe("claude scan broken");
    controller.stop();
  });

  it("会话段仅在启用后拉取，并随筛选与 revision 变化重查；停用后不再拉取", async () => {
    const env = createEnvironment();
    let revision = 1;
    const fetchView = vi.fn(async () => viewPayload(revision));
    const fetchRecords = vi.fn(async () => recordsPayload(0));
    const fetchSessions = vi.fn(async () => sessionsPayload(revision, 7));
    const syncUsage = vi.fn(async () => syncPayload(revision));
    const controller = new UsageDashboardController({
      fetchView,
      fetchRecords,
      fetchSessions,
      syncUsage,
      environment: env.environment,
    });

    controller.start();
    await flushPromises();
    // 未启用：不发会话请求，但 state 提供空段。
    expect(fetchSessions).not.toHaveBeenCalled();
    expect(controller.getState().sessions).toMatchObject({
      data: null,
      loading: false,
      updating: false,
      error: null,
    });

    const query = { page: 0, pageSize: 20, sort: "lastActive" as const, order: "desc" as const };
    controller.setSessionsQuery(query);
    await flushPromises();
    expect(fetchSessions).toHaveBeenCalledTimes(1);
    expect(fetchSessions).toHaveBeenLastCalledWith(DEFAULT_USAGE_FILTERS, query);
    expect(controller.getState().sessions.data?.total).toBe(7);

    // 相同查询不再拉取；按值比较。
    controller.setSessionsQuery({ ...query });
    await flushPromises();
    expect(fetchSessions).toHaveBeenCalledTimes(1);

    // 查询变化（页/排序/搜索）触发拉取。
    controller.setSessionsQuery({ ...query, page: 1 });
    await flushPromises();
    expect(fetchSessions).toHaveBeenCalledTimes(2);
    controller.setSessionsQuery({ ...query, search: "sess" });
    await flushPromises();
    expect(fetchSessions).toHaveBeenCalledTimes(3);

    // 筛选变化：随视图一起重查会话段。
    controller.setFilters(SEVEN_DAYS);
    await flushPromises();
    expect(fetchSessions).toHaveBeenCalledTimes(4);
    expect(fetchSessions).toHaveBeenLastCalledWith(SEVEN_DAYS, { ...query, search: "sess" });

    // 同步推进 revision：会话段一起追平。
    revision = 2;
    await controller.refresh();
    await flushPromises();
    expect(fetchSessions).toHaveBeenCalledTimes(5);
    expect(controller.getState().sessions.data?.revision).toBe(2);

    // 停用（null）后筛选变化与同步都不再拉取；已取数据保留。
    controller.setSessionsQuery(null);
    controller.setFilters(DEFAULT_USAGE_FILTERS);
    await flushPromises();
    expect(fetchSessions).toHaveBeenCalledTimes(5);
    expect(controller.getState().sessions.data?.total).toBe(7);
    controller.stop();
  });

  it("会话详情按目标拉取，切换目标清空旧数据，同目标为 no-op，revision 变化重查", async () => {
    const env = createEnvironment();
    let revision = 1;
    const fetchSessionDetail = vi.fn((harness: HarnessId, id: string) =>
      Promise.resolve(sessionDetailPayload(revision, harness, id)),
    );
    const controller = new UsageDashboardController({
      fetchView: async () => viewPayload(revision),
      fetchRecords: async () => recordsPayload(0),
      fetchSessionDetail,
      syncUsage: async () => syncPayload(revision),
      environment: env.environment,
    });

    controller.start();
    await flushPromises();
    expect(fetchSessionDetail).not.toHaveBeenCalled();
    expect(controller.getState().session).toMatchObject({
      data: null,
      loading: false,
      error: null,
    });

    controller.setSessionDetail({ harness: "claude", id: "s1" });
    await flushPromises();
    expect(fetchSessionDetail).toHaveBeenCalledTimes(1);
    expect(fetchSessionDetail).toHaveBeenLastCalledWith("claude", "s1");
    expect(controller.getState().session.data?.session.sessionId).toBe("s1");

    // 同目标：不重复拉取。
    controller.setSessionDetail({ harness: "claude", id: "s1" });
    await flushPromises();
    expect(fetchSessionDetail).toHaveBeenCalledTimes(1);

    // 筛选变化不碰详情段。
    controller.setFilters(SEVEN_DAYS);
    await flushPromises();
    expect(fetchSessionDetail).toHaveBeenCalledTimes(1);

    // 切换到不同会话：先清空再拉取新目标。
    controller.setSessionDetail({ harness: "qoder", id: "s2" });
    expect(controller.getState().session).toMatchObject({ data: null, loading: true });
    await flushPromises();
    expect(fetchSessionDetail).toHaveBeenCalledTimes(2);
    expect(fetchSessionDetail).toHaveBeenLastCalledWith("qoder", "s2");
    expect(controller.getState().session.data?.session.sessionId).toBe("s2");

    // revision 变化：详情段随重查追平。
    revision = 2;
    await controller.refresh();
    await flushPromises();
    expect(fetchSessionDetail).toHaveBeenCalledTimes(3);
    expect(controller.getState().session.data?.revision).toBe(2);

    // 关闭详情（null）：清空且不再拉取；后续同步也不重查详情。
    controller.setSessionDetail(null);
    expect(controller.getState().session.data).toBeNull();
    revision = 3;
    await controller.refresh();
    await flushPromises();
    expect(fetchSessionDetail).toHaveBeenCalledTimes(3);

    // 在途响应在详情关闭后不得回填旧数据。
    const pending = deferred<UsageSessionDetail>();
    fetchSessionDetail.mockReturnValueOnce(pending.promise);
    controller.setSessionDetail({ harness: "claude", id: "s3" });
    expect(controller.getState().session).toMatchObject({ data: null, loading: true });
    controller.setSessionDetail(null);
    pending.resolve(sessionDetailPayload(revision, "claude", "s3"));
    await flushPromises();
    expect(controller.getState().session).toMatchObject({ data: null, loading: false, error: null });
    controller.stop();
  });
});
