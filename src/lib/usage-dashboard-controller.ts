import {
  UsageRefreshController,
  type UsageRefreshEnvironment,
} from "@/lib/usage-refresh-controller";
import {
  DEFAULT_USAGE_FILTERS,
  type HarnessId,
  type LogFilters,
  type RecordSortKey,
  type SessionListQuery,
  type SortOrder,
  type UsageQueryFilters,
  type UsageRecordFilters,
  type UsageRecordsPage,
  type UsageSessionDetail,
  type UsageSessionsView,
  type UsageStatsView,
  type UsageSyncResult,
  type UsageView,
} from "@/lib/usage";

export interface UsageQuerySection<T> {
  data: T | null;
  /** 首次查询（尚无任何数据）时展示全页骨架。 */
  loading: boolean;
  /** 保留旧数据的后台重查；切换筛选、翻页或 revision 变化时为 true。 */
  updating: boolean;
  error: string | null;
}

export interface UsageDashboardState {
  view: UsageQuerySection<UsageView>;
  records: UsageQuerySection<UsageRecordsPage>;
  /** 统计面板聚合（/api/usage/stats）；仅在统计视图启用后拉取。 */
  stats: UsageQuerySection<UsageStatsView>;
  /** 会话列表（/api/usage/sessions）；仅在会话视图启用后拉取。 */
  sessions: UsageQuerySection<UsageSessionsView>;
  /** 打开的会话详情（/api/usage/sessions/detail）。 */
  session: UsageQuerySection<UsageSessionDetail>;
  /** 手动同步进行中。 */
  syncing: boolean;
  /** 自动 / 回前台触发的后台同步进行中。 */
  refreshing: boolean;
  /** 正在进行单来源同步的 Harness 列表（手动按 Harness 刷新）。 */
  harnessSyncing: HarnessId[];
  lastSyncedAt: number | null;
  syncError: string | null;
}

export interface UsageDashboardEnvironment extends UsageRefreshEnvironment {
  now: () => number;
}

export interface UsageDashboardDeps {
  /** 服务端聚合视图查询（/api/usage/query）。 */
  fetchView: (filters: UsageQueryFilters) => Promise<UsageView>;
  /** 请求日志分页查询（/api/usage/records）。 */
  fetchRecords: (
    filters: UsageRecordFilters,
    page: number,
    pageSize: number,
    sort: RecordSortKey,
    order: SortOrder,
  ) => Promise<UsageRecordsPage>;
  /** 统计面板聚合查询（/api/usage/stats）；缺省时统计段保持空。 */
  fetchStats?: (filters: UsageQueryFilters) => Promise<UsageStatsView>;
  /** 会话列表查询（/api/usage/sessions）；缺省时会话段保持空。 */
  fetchSessions?: (
    filters: UsageQueryFilters,
    query: SessionListQuery,
  ) => Promise<UsageSessionsView>;
  /** 会话详情查询（/api/usage/sessions/detail）。 */
  fetchSessionDetail?: (
    harness: HarnessId,
    sessionId: string,
  ) => Promise<UsageSessionDetail>;
  /** 触发一次本地同步；返回小结果（revision 等），不携带全部记录。带 harness 时只同步该来源。 */
  syncUsage: (harness?: HarnessId) => Promise<UsageSyncResult>;
  pageSize?: number;
  /** 滚动范围的分钟级失效间隔。 */
  minuteInvalidationMs?: number;
  environment?: UsageDashboardEnvironment;
}

const browserDashboardEnvironment: UsageDashboardEnvironment = {
  setInterval: (callback, milliseconds) => window.setInterval(callback, milliseconds),
  clearInterval: (timer) => window.clearInterval(timer as number),
  isDocumentHidden: () => document.hidden,
  subscribeVisibility: (callback) => {
    document.addEventListener("visibilitychange", callback);
    return () => document.removeEventListener("visibilitychange", callback);
  },
  now: () => Date.now(),
};

function sameFilters(a: UsageQueryFilters, b: UsageQueryFilters): boolean {
  return (
    a.range === b.range &&
    a.start === b.start &&
    a.end === b.end &&
    a.harness === b.harness &&
    a.project === b.project &&
    a.provider === b.provider &&
    a.model === b.model &&
    a.billing === b.billing
  );
}

function queryError(error: unknown): string {
  if (error instanceof TypeError) return "连不上本地服务，请确认 Y Token 仍在运行";
  return error instanceof Error ? error.message : "查询用量数据失败";
}

/**
 * M6 面板数据控制器：聚合视图与日志分页按筛选查询，自动刷新只在 revision
 * 变化或滚动范围（今天等）按分钟失效时重查；切换筛选保留上一份数据。
 * 同步循环（single-flight、自动 tick 跳过、可见性暂停）复用 UsageRefreshController。
 */
export class UsageDashboardController {
  private readonly deps: UsageDashboardDeps;
  private readonly environment: UsageDashboardEnvironment;
  private pageSize: number;
  private readonly minuteInvalidationMs: number;
  private readonly syncLoop: UsageRefreshController<UsageSyncResult>;

  private state: UsageDashboardState = {
    view: { data: null, loading: true, updating: false, error: null },
    records: { data: null, loading: true, updating: false, error: null },
    stats: { data: null, loading: false, updating: false, error: null },
    sessions: { data: null, loading: false, updating: false, error: null },
    session: { data: null, loading: false, updating: false, error: null },
    syncing: false,
    refreshing: false,
    harnessSyncing: [],
    lastSyncedAt: null,
    syncError: null,
  };
  private readonly listeners = new Set<(state: UsageDashboardState) => void>();

  private filters: UsageQueryFilters = DEFAULT_USAGE_FILTERS;
  private logFilters: LogFilters = {};
  private page = 0;
  private sort: RecordSortKey = "timestamp";
  private order: SortOrder = "desc";
  private viewGeneration = 0;
  private recordsGeneration = 0;
  private statsGeneration = 0;
  private sessionsGeneration = 0;
  private sessionGeneration = 0;
  /** 统计视图可见时才拉取 stats 段（setStatsEnabled）。 */
  private statsEnabled = false;
  /** 会话列表的当前查询；null 表示未启用（保留已取数据，不再拉取）。 */
  private sessionsQuery: SessionListQuery | null = null;
  /** 当前打开的会话详情目标；null 表示列表态。 */
  private sessionTarget: { harness: HarnessId; id: string } | null = null;
  /** 已见过的最高 revision；视图与同步结果共同推进。 */
  private seenRevision: number | null = null;
  private lastSyncData: UsageSyncResult | null = null;
  /** 进行中的单来源同步；同一 Harness 重复触发时复用在途请求。 */
  private readonly harnessSyncs = new Map<HarnessId, Promise<void>>();
  private lastViewFetchAt = 0;
  private active = false;
  private minuteTimer: unknown = null;
  private unsubscribeVisibility: (() => void) | null = null;

  constructor(deps: UsageDashboardDeps) {
    this.deps = deps;
    this.environment = deps.environment ?? browserDashboardEnvironment;
    this.pageSize = deps.pageSize ?? 20;
    this.minuteInvalidationMs = deps.minuteInvalidationMs ?? 60_000;
    this.syncLoop = new UsageRefreshController(deps.syncUsage, this.environment);
  }

  getState = (): UsageDashboardState => this.state;

  getFilters = (): UsageQueryFilters => this.filters;

  getLogFilters = (): LogFilters => this.logFilters;

  getPage = (): number => this.page;

  getPageSize = (): number => this.pageSize;

  getSort = (): { sort: RecordSortKey; order: SortOrder } => ({
    sort: this.sort,
    order: this.order,
  });

  subscribe = (listener: (state: UsageDashboardState) => void): (() => void) => {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  };

  start = (): void => {
    if (this.active) return;
    this.active = true;
    this.lastViewFetchAt = this.environment.now();
    this.unsubscribeVisibility = this.environment.subscribeVisibility(this.onVisibilityChange);
    this.minuteTimer = this.environment.setInterval(
      this.onMinuteTick,
      this.minuteInvalidationMs,
    );
    this.syncLoop.subscribe(this.onSyncState);
    void this.syncLoop.start();
    this.fetchView();
    this.fetchRecords();
    this.fetchStats();
  };

  stop = (): void => {
    this.active = false;
    this.syncLoop.stop();
    if (this.minuteTimer !== null) {
      this.environment.clearInterval(this.minuteTimer);
      this.minuteTimer = null;
    }
    this.unsubscribeVisibility?.();
    this.unsubscribeVisibility = null;
  };

  setAutoRefresh = (milliseconds: number): void => {
    this.syncLoop.setAutoRefresh(milliseconds);
  };

  /** 手动同步；重查逻辑与自动刷新一致（只在 revision 变化或存在查询错误时）。 */
  refresh = (): Promise<void> => this.syncLoop.refresh();

  /** 本地价格绑定只改成本、不改用量 revision，保存后需要显式重查。 */
  reload = (): void => this.refetchQueries();

  /**
   * 手动只同步一个 Harness：绕开全量同步循环（自动 tick 不受影响），
   * 同一 Harness 重复点击复用在途请求；完成后按 revision 变化重查，与
   * 全量同步的收尾逻辑一致。
   */
  refreshHarness = (harness: HarnessId): Promise<void> => {
    const existing = this.harnessSyncs.get(harness);
    if (existing) return existing;

    const promise = (async () => {
      this.patchState({ harnessSyncing: [...this.state.harnessSyncing, harness] });
      try {
        const result = await this.deps.syncUsage(harness);
        this.applySyncResult(result);
      } catch (error) {
        this.patchState({ syncError: queryError(error) });
      } finally {
        this.harnessSyncs.delete(harness);
        this.patchState({
          harnessSyncing: this.state.harnessSyncing.filter((candidate) => candidate !== harness),
        });
      }
    })();
    this.harnessSyncs.set(harness, promise);
    return promise;
  };

  setFilters = (filters: UsageQueryFilters, logFilters: LogFilters = {}): void => {
    const changed = !sameFilters(filters, this.filters);
    if (!changed && logFilters.status === this.logFilters.status && logFilters.search === this.logFilters.search) return;
    this.filters = filters;
    this.logFilters = logFilters;
    this.page = 0;
    if (changed) this.fetchView();
    this.fetchRecords();
    if (changed) this.fetchStats();
    if (changed) this.fetchSessions();
  };

  /** 统计视图开关；启用时立即拉取（数据保留，切走后后台重查停止）。 */
  setStatsEnabled = (enabled: boolean): void => {
    if (enabled === this.statsEnabled) return;
    this.statsEnabled = enabled;
    if (enabled && this.active) this.fetchStats();
  };

  /** 会话列表查询；null 表示停用（保留数据），非空变化触发拉取。 */
  setSessionsQuery = (query: SessionListQuery | null): void => {
    const prev = this.sessionsQuery;
    const unchanged =
      query === null
        ? prev === null
        : prev !== null &&
          prev.page === query.page &&
          prev.pageSize === query.pageSize &&
          prev.sort === query.sort &&
          prev.order === query.order &&
          prev.search === query.search;
    if (unchanged) return;
    this.sessionsQuery = query;
    if (query !== null) this.fetchSessions();
  };

  /** 会话详情目标；切换到不同会话先清空旧数据再拉取，同一目标为 no-op。 */
  setSessionDetail = (target: { harness: HarnessId; id: string } | null): void => {
    const prev = this.sessionTarget;
    const same =
      (target === null && prev === null) ||
      (target !== null && prev !== null && prev.harness === target.harness && prev.id === target.id);
    if (same) return;
    this.sessionTarget = target;
    // 目标变化（包括关闭）都作废在途响应，避免旧会话的返回覆盖已关闭的详情。
    this.sessionGeneration += 1;
    this.patchState({
      session: { data: null, loading: target !== null, updating: false, error: null },
    });
    if (target !== null) this.fetchSessionDetail();
  };

  setPage = (page: number): void => {
    const next = Math.max(0, Math.floor(page));
    if (next === this.page) return;
    this.page = next;
    this.fetchRecords();
  };

  setPageSize = (pageSize: number): void => {
    const next = Math.max(1, Math.floor(pageSize));
    if (next === this.pageSize) return;
    this.pageSize = next;
    this.page = 0;
    this.fetchRecords();
  };

  setSort = (sort: RecordSortKey, order: SortOrder): void => {
    if (sort === this.sort && order === this.order) return;
    this.sort = sort;
    this.order = order;
    this.page = 0;
    this.fetchRecords();
  };

  /** 同步或分钟失效后的重查；保留旧数据。 */
  private refetchQueries(): void {
    this.fetchView();
    this.fetchRecords();
    this.fetchStats();
    this.fetchSessions();
    this.fetchSessionDetail();
  }

  private fetchView(): void {
    const generation = ++this.viewGeneration;
    const filters = this.filters;
    const hasData = this.state.view.data !== null;
    this.lastViewFetchAt = this.environment.now();
    this.patchState({
      view: {
        data: this.state.view.data,
        loading: !hasData,
        updating: hasData,
        error: null,
      },
    });

    void this.deps.fetchView(filters).then(
      (view) => {
        if (generation !== this.viewGeneration) return;
        // 视图可能落后于同步结果见过的 revision（查询与提交交错）；立即重查追平。
        const stale = this.seenRevision !== null && view.revision < this.seenRevision;
        if (!stale) this.seenRevision = view.revision;
        this.patchState({
          view: { data: view, loading: false, updating: false, error: null },
        });
        if (stale) this.fetchView();
      },
      (error) => {
        if (generation !== this.viewGeneration) return;
        this.patchState({
          view: {
            data: this.state.view.data,
            loading: false,
            updating: false,
            error: queryError(error),
          },
        });
      },
    );
  }

  /** 统计段拉取；仅在启用且提供 fetchStats 依赖时发请求，revision 落后于视图时追平。 */
  private fetchStats(): void {
    const fetchStats = this.deps.fetchStats;
    if (fetchStats === undefined || !this.statsEnabled) return;
    const generation = ++this.statsGeneration;
    const filters = this.filters;
    const hasData = this.state.stats.data !== null;
    this.patchState({
      stats: {
        data: this.state.stats.data,
        loading: !hasData,
        updating: hasData,
        error: null,
      },
    });

    void fetchStats(filters).then(
      (stats) => {
        if (generation !== this.statsGeneration) return;
        // 与视图同款追平：统计可能落后于同步结果见过的 revision。
        const stale = this.seenRevision !== null && stats.revision < this.seenRevision;
        if (!stale) this.seenRevision = stats.revision;
        this.patchState({
          stats: { data: stats, loading: false, updating: false, error: null },
        });
        if (stale) this.fetchStats();
      },
      (error) => {
        if (generation !== this.statsGeneration) return;
        this.patchState({
          stats: {
            data: this.state.stats.data,
            loading: false,
            updating: false,
            error: queryError(error),
          },
        });
      },
    );
  }

  /** 会话列表段拉取；仅在启用（sessionsQuery 非空）且提供依赖时发请求。 */
  private fetchSessions(): void {
    const fetchSessions = this.deps.fetchSessions;
    const query = this.sessionsQuery;
    if (fetchSessions === undefined || query === null) return;
    const generation = ++this.sessionsGeneration;
    const filters = this.filters;
    const hasData = this.state.sessions.data !== null;
    this.patchState({
      sessions: {
        data: this.state.sessions.data,
        loading: !hasData,
        updating: hasData,
        error: null,
      },
    });

    void fetchSessions(filters, query).then(
      (sessions) => {
        if (generation !== this.sessionsGeneration) return;
        const stale = this.seenRevision !== null && sessions.revision < this.seenRevision;
        if (!stale) this.seenRevision = sessions.revision;
        this.patchState({
          sessions: { data: sessions, loading: false, updating: false, error: null },
        });
        if (stale) this.fetchSessions();
      },
      (error) => {
        if (generation !== this.sessionsGeneration) return;
        this.patchState({
          sessions: {
            data: this.state.sessions.data,
            loading: false,
            updating: false,
            error: queryError(error),
          },
        });
      },
    );
  }

  /** 会话详情段拉取；仅在目标打开且提供依赖时发请求。 */
  private fetchSessionDetail(): void {
    const fetchSessionDetail = this.deps.fetchSessionDetail;
    const target = this.sessionTarget;
    if (fetchSessionDetail === undefined || target === null) return;
    const generation = ++this.sessionGeneration;
    const hasData = this.state.session.data !== null;
    this.patchState({
      session: {
        data: this.state.session.data,
        loading: !hasData,
        updating: hasData,
        error: null,
      },
    });

    void fetchSessionDetail(target.harness, target.id).then(
      (detail) => {
        if (generation !== this.sessionGeneration) return;
        const stale = this.seenRevision !== null && detail.revision < this.seenRevision;
        if (!stale) this.seenRevision = detail.revision;
        this.patchState({
          session: { data: detail, loading: false, updating: false, error: null },
        });
        if (stale) this.fetchSessionDetail();
      },
      (error) => {
        if (generation !== this.sessionGeneration) return;
        this.patchState({
          session: {
            data: this.state.session.data,
            loading: false,
            updating: false,
            error: queryError(error),
          },
        });
      },
    );
  }

  private fetchRecords(): void {
    const generation = ++this.recordsGeneration;
    const filters = { ...this.filters, ...this.logFilters };
    const page = this.page;
    const sort = this.sort;
    const order = this.order;
    const hasData = this.state.records.data !== null;
    this.patchState({
      records: {
        data: this.state.records.data,
        loading: !hasData,
        updating: hasData,
        error: null,
      },
    });

    void this.deps.fetchRecords(filters, page, this.pageSize, sort, order).then(
      (records) => {
        if (generation !== this.recordsGeneration) return;
        // 筛选已再次变化时丢弃；服务端页码钳制回填到当前页。
        if (sameFilters(filters, this.filters) && records.page !== this.page) {
          this.page = records.page;
        }
        this.patchState({
          records: { data: records, loading: false, updating: false, error: null },
        });
      },
      (error) => {
        if (generation !== this.recordsGeneration) return;
        this.patchState({
          records: {
            data: this.state.records.data,
            loading: false,
            updating: false,
            error: queryError(error),
          },
        });
      },
    );
  }

  private onSyncState = (syncState: {
    data: UsageSyncResult | null;
    syncing: boolean;
    refreshing: boolean;
    error: string | null;
  }): void => {
    this.patchState({
      syncing: syncState.syncing,
      refreshing: syncState.refreshing,
      syncError: syncState.error,
    });

    const result = syncState.data;
    if (result === null || result === this.lastSyncData) return;
    this.applySyncResult(result);
  };

  /** 同步完成后的统一收尾：登记 revision/时间，有变化或查询出错时重查聚合。 */
  private applySyncResult(result: UsageSyncResult): void {
    this.lastSyncData = result;
    this.patchState({ lastSyncedAt: result.syncedAt });

    const hasQueryError =
      this.state.view.error !== null ||
      this.state.records.error !== null ||
      this.state.stats.error !== null ||
      this.state.sessions.error !== null ||
      this.state.session.error !== null;
    if (this.seenRevision === null) {
      // 首轮同步可能先于视图返回：只登记 revision，由在途视图带出数据，
      // 避免启动阶段重复查询；若视图查询已失败，借这次同步立即重试。
      this.seenRevision = result.revision;
      if (hasQueryError) this.refetchQueries();
      return;
    }
    if (result.revision !== this.seenRevision || hasQueryError) {
      this.seenRevision = result.revision;
      this.refetchQueries();
    }
  }

  /** 滚动范围（今天/昨天/近 N 天）按分钟失效：跨午夜后无需新数据也能纠正边界。 */
  private onMinuteTick = (): void => {
    if (!this.active || this.environment.isDocumentHidden()) return;
    if (this.filters.range === "all" || this.filters.range === "custom") return;
    if (this.environment.now() - this.lastViewFetchAt < this.minuteInvalidationMs) return;
    this.refetchQueries();
  };

  private onVisibilityChange = (): void => {
    if (!this.active) return;
    if (this.environment.isDocumentHidden()) return;
    // 同步循环回前台会补一轮同步；这里只补滚动范围的分钟失效。
    if (
      this.filters.range !== "all" &&
      this.filters.range !== "custom" &&
      this.environment.now() - this.lastViewFetchAt >= this.minuteInvalidationMs
    ) {
      this.refetchQueries();
    }
  };

  private patchState(patch: Partial<UsageDashboardState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }
}
