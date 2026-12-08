import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CloudCredentialStore,
  CloudIdentityFile,
  StoredCloudCredential,
} from "@/lib/cloud/types";

const IDENTITY_VERSION = 1;

export function getCloudIdentityPath(): string {
  return process.env.CLOUD_IDENTITY_PATH
    ? path.resolve(process.env.CLOUD_IDENTITY_PATH)
    : path.resolve(process.cwd(), ".data", "cloud", "identity.json");
}

function hardenWindowsAcl(target: string): boolean {
  if (process.platform !== "win32") return false;
  const user = process.env.USERNAME;
  if (!user) return false;
  try {
    execFileSync("icacls", [target, "/inheritance:r", "/grant:r", `${user}:F`], {
      stdio: "ignore",
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

function restrictPermissions(target: string): void {
  if (process.platform === "win32") {
    hardenWindowsAcl(target);
    return;
  }
  try {
    chmodSync(target, target.endsWith(".json") ? 0o600 : 0o700);
  } catch {
    // 只读文件系统等场景下保持默认权限；状态里会标记为降级存储。
  }
}

function writeIdentity(filePath: string, identity: CloudIdentityFile): void {
  const directory = path.dirname(filePath);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  restrictPermissions(directory);
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, filePath);
  restrictPermissions(filePath);
}

function isIdentity(value: unknown): value is CloudIdentityFile {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<CloudIdentityFile>;
  return (
    candidate.version === IDENTITY_VERSION &&
    typeof candidate.installationId === "string" &&
    candidate.installationId.length > 0 &&
    typeof candidate.deviceSecret === "string" &&
    candidate.deviceSecret.length > 0 &&
    typeof candidate.deviceName === "string" &&
    typeof candidate.platform === "string" &&
    typeof candidate.credentials === "object" &&
    candidate.credentials !== null
  );
}

export function readCloudIdentity(): CloudIdentityFile | null {
  const filePath = getCloudIdentityPath();
  if (!existsSync(filePath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new Error(
      `无法解析本地云同步身份文件 ${filePath}：${error instanceof Error ? error.message : String(error)}；` +
        "请先备份后移走该文件再重新登录，避免生成重复设备",
    );
  }
  if (!isIdentity(parsed)) {
    throw new Error(`本地云同步身份文件 ${filePath} 格式不受支持；请先备份后移走该文件再重新登录`);
  }
  return parsed;
}

export function ensureCloudIdentity(): CloudIdentityFile {
  const existing = readCloudIdentity();
  if (existing) return existing;
  const filePath = getCloudIdentityPath();
  const identity: CloudIdentityFile = {
    version: IDENTITY_VERSION,
    installationId: randomUUID(),
    deviceSecret: randomBytes(32).toString("base64url"),
    deviceName: os.hostname() || "本机设备",
    platform: process.platform,
    createdAt: Date.now(),
    aclHardened: false,
    credentials: {},
  };
  writeIdentity(filePath, identity);
  identity.aclHardened = process.platform === "win32" && hardenWindowsAcl(filePath);
  if (identity.aclHardened) writeIdentity(filePath, identity);
  return identity;
}

/** 扫描 worker 读不到身份文件时只跳过云同步，不影响本地用量写入。 */
export function getCloudDeviceSecret(): string | null {
  try {
    return readCloudIdentity()?.deviceSecret ?? null;
  } catch {
    return null;
  }
}

export function createFileCredentialStore(): CloudCredentialStore {
  const identity = ensureCloudIdentity();
  const storageMode =
    process.platform === "win32"
      ? identity.aclHardened
        ? ("file-acl" as const)
        : ("file-degraded" as const)
      : ("file" as const);

  const update = (mutate: (file: CloudIdentityFile) => void): void => {
    const file = readCloudIdentity() ?? identity;
    mutate(file);
    writeIdentity(getCloudIdentityPath(), file);
  };

  return {
    installationId: identity.installationId,
    deviceName: identity.deviceName,
    platform: identity.platform,
    storageMode,
    get(accountId) {
      return readCloudIdentity()?.credentials[accountId] ?? null;
    },
    save(credential: StoredCloudCredential) {
      update((file) => {
        file.credentials[credential.accountId] = credential;
      });
    },
    remove(accountId) {
      update((file) => {
        delete file.credentials[accountId];
      });
    },
    deviceSecret() {
      const file = readCloudIdentity();
      if (!file) throw new Error("云同步身份文件不存在，请重新登录");
      return file.deviceSecret;
    },
  };
}

export function tryCredentialStore(): CloudCredentialStore | null {
  try {
    return createFileCredentialStore();
  } catch {
    return null;
  }
}
