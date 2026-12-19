import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { DshConfigError } from "@/lib/harness-config/dsh-schema";

/**
 * 与 DSH `@deepseek-ai/dsh-atomic-write` 的 `withFileLock` 兼容的跨进程写锁。
 *
 * DSH 自己写 `cordis.patch.yml` 和 `.credentials.yaml` 时都会持有
 * `<file>.lock`（`wx` 创建，内容为持有者 PID + 换行）。面板用同一协议做读改写，
 * 避免 DSH Desktop 正在写 OAuth record / 设置时被面板的旧快照覆盖；只读不取锁
 * （rename 提交保证读到完整旧值或新值）。持有者进程不存在的锁会被安全接管。
 *
 * 锁等待 15 秒（凭据刷新可能持有锁做网络往返），超时返回 503 让用户重试。
 */

const LOCK_RETRY_INITIAL_MS = 20;
const LOCK_RETRY_MAX_MS = 200;
const DEFAULT_WAIT_MS = 15_000;

async function readLockRecord(lockPath: string): Promise<string | undefined> {
  try {
    return await readFile(lockPath, "utf8");
  } catch {
    return undefined;
  }
}

function holderExited(record: string): boolean {
  if (!/^\d+\n$/.test(record)) return false;
  const pid = Number(record.trim());
  if (pid === 0 || pid > 0x7fffffff || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function takeOverExitedLock(lockPath: string): Promise<boolean> {
  const record = await readLockRecord(lockPath);
  if (record === undefined || !holderExited(record)) return false;
  const claim = `${lockPath}.takeover-${createHash("sha256").update(record).digest("hex").slice(0, 16)}`;
  try {
    await writeFile(claim, `${process.pid}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || code === "EPERM") return false;
    throw error;
  }
  try {
    if ((await readLockRecord(lockPath)) !== record || !holderExited(record)) {
      return false;
    }
    try {
      await rm(lockPath, { force: true });
    } catch {
      return false;
    }
    return true;
  } finally {
    await rm(claim, { force: true }).catch(() => undefined);
  }
}

async function isLockContention(
  error: unknown,
  lockPath: string,
): Promise<boolean> {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "EEXIST") return true;
  if (code !== "EPERM") return false;
  try {
    await lstat(lockPath);
    return true;
  } catch {
    return false;
  }
}

export async function withDshFileLock<T>(
  filename: string,
  operation: () => Promise<T>,
  waitMs = DEFAULT_WAIT_MS,
): Promise<T> {
  await mkdir(path.dirname(filename), { recursive: true });
  const lockPath = `${filename}.lock`;
  const deadline = Date.now() + waitMs;
  let delay = LOCK_RETRY_INITIAL_MS;
  let retriedUnconfirmedPermissionError = false;
  for (;;) {
    try {
      await writeFile(lockPath, `${process.pid}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      break;
    } catch (error) {
      if (!(await isLockContention(error, lockPath))) {
        if (
          process.platform !== "win32" ||
          (error as NodeJS.ErrnoException | null)?.code !== "EPERM" ||
          retriedUnconfirmedPermissionError
        ) {
          throw error;
        }
        retriedUnconfirmedPermissionError = true;
      } else if (await takeOverExitedLock(lockPath)) {
        continue;
      }
    }
    if (Date.now() >= deadline) {
      throw new DshConfigError(
        503,
        `等待 DSH 文件写入锁超时（${path.basename(filename)}），可能正有另一个写入进行中，请稍后重试`,
      );
    }
    await wait(delay);
    delay = Math.min(delay * 2, LOCK_RETRY_MAX_MS);
  }
  try {
    return await operation();
  } finally {
    await rm(lockPath, { force: true }).catch(() => undefined);
  }
}
