"use client";

import { useEffect, useState } from "react";

export function useDisplayPreferences() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [collapsed, setCollapsed] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(60_000);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const storedTheme = localStorage.getItem("y-token-theme");
        const initialTheme = storedTheme === "dark" || storedTheme === "light"
          ? storedTheme
          : document.documentElement.classList.contains("dark") ? "dark" : "light";
        setTheme(initialTheme);
        document.documentElement.classList.toggle("dark", initialTheme === "dark");
        document.documentElement.style.colorScheme = initialTheme;
        setCollapsed(localStorage.getItem("y-token-sidebar-collapsed") === "true");
        const refresh = Number(localStorage.getItem("y-token-auto-refresh") ?? "60000");
        if ([0, 30_000, 60_000, 300_000].includes(refresh)) setAutoRefresh(refresh);
      } catch { /* 使用默认偏好。 */ }
      setLoaded(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
    try { localStorage.setItem("y-token-theme", theme); } catch { /* 忽略本地存储失败。 */ }
  }, [theme, loaded]);

  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem("y-token-sidebar-collapsed", String(collapsed)); } catch { /* 忽略本地存储失败。 */ }
  }, [collapsed, loaded]);

  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem("y-token-auto-refresh", String(autoRefresh)); } catch { /* 忽略本地存储失败。 */ }
  }, [autoRefresh, loaded]);

  return { theme, setTheme, collapsed, setCollapsed, autoRefresh, setAutoRefresh };
}
