/** The Tauri window injects this flag before the page loads. */
export function isDesktopApp(): boolean {
  return (
    typeof window !== "undefined" &&
    "__Y_TOKEN_PANEL_DESKTOP__" in window &&
    window.__Y_TOKEN_PANEL_DESKTOP__ === true
  );
}
