import "server-only";
import { HttpCloudApi } from "@/lib/cloud/api-client";
import { tryCredentialStore } from "@/lib/cloud/identity";
import { CloudSyncService } from "@/lib/cloud/service";
import { CloudUploader } from "@/lib/cloud/uploader";
import type { CloudCredentialStore } from "@/lib/cloud/types";
import { getUsageStore } from "@/lib/usage-store";

const APP_VERSION = process.env.CLOUD_APP_VERSION ?? "0.1.0";

export interface CloudRuntime {
  uploader: CloudUploader;
  service: CloudSyncService;
}

const RUNTIME_KEY = Symbol.for("y-token-panel.cloud-runtime");
const globalRuntime = globalThis as typeof globalThis & {
  [RUNTIME_KEY]?: CloudRuntime;
};

/** 身份文件损坏时的占位实现：本地页面和本地统计仍然可用。 */
function unavailableCredentialStore(): CloudCredentialStore {
  return {
    installationId: "",
    deviceName: "",
    platform: process.platform,
    storageMode: "file-degraded",
    get: () => null,
    save: () => undefined,
    remove: () => undefined,
    deviceSecret: () => {
      throw new Error("本地云同步身份文件不可用");
    },
  };
}

export function getCloudRuntime(): CloudRuntime {
  const existing = globalRuntime[RUNTIME_KEY];
  if (existing) return existing;

  const store = getUsageStore();
  const credentials = tryCredentialStore();
  const api = new HttpCloudApi();
  const uploader = new CloudUploader({
    store,
    credentials: credentials ?? unavailableCredentialStore(),
    api,
    appVersion: APP_VERSION,
  });
  const service = new CloudSyncService({
    store,
    credentials,
    api,
    uploader,
  });
  const runtime: CloudRuntime = { uploader, service };
  globalRuntime[RUNTIME_KEY] = runtime;
  return runtime;
}

/** Next 启动时调用一次；扫描 worker 只写本地库，网络上报全部留在主进程。 */
export function startCloudRuntime(): void {
  if (process.env.CLOUD_SYNC_ENABLED === "false") return;
  try {
    getCloudRuntime().uploader.start();
  } catch (error) {
    console.error("[cloud] 启动云同步上报器失败", error);
  }
}
