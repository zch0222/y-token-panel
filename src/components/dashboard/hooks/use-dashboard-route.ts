"use client";

import { useCallback, useEffect, useState } from "react";
import { DEFAULT_ROUTE, normalizeDashboardRoute, parseDashboardRoute, serializeDashboardRoute, type DashboardRoute } from "@/lib/dashboard-url";

export function useDashboardRoute() {
  const [route, setRoute] = useState<DashboardRoute>(DEFAULT_ROUTE);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const apply = () => setRoute(parseDashboardRoute(window.location.search));
    const timer = window.setTimeout(() => {
      apply();
      setReady(true);
    }, 0);
    window.addEventListener("popstate", apply);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("popstate", apply);
    };
  }, []);

  const navigate = useCallback((next: DashboardRoute) => {
    const normalized = normalizeDashboardRoute(next);
    window.history.pushState(null, "", serializeDashboardRoute(normalized));
    setRoute(normalized);
    window.scrollTo(0, 0);
  }, []);

  const update = useCallback((next: DashboardRoute) => {
    const normalized = normalizeDashboardRoute(next);
    window.history.replaceState(null, "", serializeDashboardRoute(normalized));
    setRoute(normalized);
  }, []);

  return { route, ready, navigate, update };
}
