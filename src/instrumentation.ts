export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startCloudRuntime } = await import("@/lib/cloud/runtime");
  startCloudRuntime();
}
