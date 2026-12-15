"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchUsageRecordsPage, fetchUsageStats, fetchUsageView, syncUsageResult, downloadUsageCsv } from "@/lib/usage-api";
import type { DashboardRoute } from "@/lib/dashboard-url";
import { UsageDashboardController, type UsageDashboardState } from "@/lib/usage-dashboard-controller";

export function useUsageData(route: DashboardRoute, autoRefresh: number, setRoutePage: (page: number) => void, enabled = true) {
  const [state, setState] = useState<UsageDashboardState | null>(null);
  const [search, setSearchState] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [searchPending, setSearchPending] = useState(false);
  const [exporting, setExporting] = useState(false);
  const debounce = useRef<number | null>(null);

  const controller = useMemo(() => new UsageDashboardController({
    fetchView: fetchUsageView,
    fetchRecords: fetchUsageRecordsPage,
    fetchStats: fetchUsageStats,
    syncUsage: syncUsageResult,
  }), []);

  useEffect(() => controller.subscribe(setState), [controller]);
  useEffect(() => controller.setAutoRefresh(autoRefresh), [controller, autoRefresh]);

  useEffect(() => {
    if (!enabled) return;
    controller.setFilters(route.filters, { status: route.logs.status, search: debouncedSearch.trim() || undefined });
    controller.setSort(route.logs.sort, route.logs.order);
    controller.setPageSize(route.logs.pageSize);
    controller.setPage(route.logs.page);
    controller.setStatsEnabled(route.view === "tokens" && route.tokensTab === "calendar");
  }, [controller, route, debouncedSearch, enabled]);

  useEffect(() => {
    if (!enabled) return;
    controller.start();
    return () => controller.stop();
  }, [controller, enabled]);

  const records = state?.records.data;
  useEffect(() => {
    const currentRecords = controller.getState().records;
    if (!enabled || !records || currentRecords.loading || currentRecords.updating) return;
    const maxPage = Math.max(0, Math.ceil(records.total / controller.getPageSize()) - 1);
    if (records.page > maxPage || records.page !== controller.getPage()) setRoutePage(records.page);
  }, [records, controller, setRoutePage, enabled]);

  const setSearch = (value: string) => {
    setSearchState(value);
    setSearchPending(true);
    if (debounce.current !== null) window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(() => {
      debounce.current = null;
      setDebouncedSearch(value);
      setSearchPending(false);
    }, 250);
  };

  const exportCsv = async (includeLogFilters: boolean): Promise<boolean> => {
    if (exporting) return false;
    setExporting(true);
    try {
      const logFilters = includeLogFilters ? { status: route.logs.status, search: search.trim() || undefined } : {};
      await downloadUsageCsv({ ...route.filters, ...logFilters }, route.logs.sort, route.logs.order);
      return true;
    } catch {
      return false;
    } finally {
      setExporting(false);
    }
  };

  return {
    controller,
    state: state ?? {
      view: { data: null, loading: true, updating: false, error: null },
      records: { data: null, loading: true, updating: false, error: null },
      stats: { data: null, loading: false, updating: false, error: null },
      syncing: false,
      refreshing: false,
      harnessSyncing: [],
      lastSyncedAt: null,
      syncError: null,
    },
    search,
    setSearch,
    searchPending,
    refresh: () => void controller.refresh(),
    exportCsv,
    exporting,
    updating: Boolean(state && (state.view.updating || state.records.updating || state.stats.updating)),
  };
}
