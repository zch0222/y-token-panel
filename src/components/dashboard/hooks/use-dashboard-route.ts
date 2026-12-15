"use client";

import { useCallback, useEffect, useState } from "react";
import { DEFAULT_ROUTE, parseDashboardRoute, serializeDashboardRoute, type DashboardRoute } from "@/lib/dashboard-url";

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
    window.history.pushState(null, "", serializeDashboardRoute(next));
    setRoute(next);
    window.scrollTo(0, 0);
  }, []);

  const update = useCallback((next: DashboardRoute) => {
    window.history.replaceState(null, "", serializeDashboardRoute(next));
    setRoute(next);
  }, []);

  return { route, ready, navigate, update };
}
