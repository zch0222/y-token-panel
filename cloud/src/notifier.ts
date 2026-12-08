import type { ChangeHub, Logger } from "./context.js";
import type { Db } from "./db.js";

export const CHANGE_CHANNEL = "ytp_usage_changed";

interface ChangePayload {
  account_id: string;
  revision: number;
}

/**
 * 账号 revision 变更总线：同一进程内直接扇出，跨实例由 PostgreSQL LISTEN/NOTIFY
 * 补齐。SSE 端点另外带 5 秒 revision 轮询兜底，通知丢失不会造成永久停更。
 */
export async function createChangeHub(db: Db, log: Logger): Promise<ChangeHub & { close(): Promise<void> }> {
  const listeners = new Map<string, Set<(revision: number) => void>>();

  const publish = (accountId: string, revision: number) => {
    const target = listeners.get(accountId);
    if (!target) return;
    for (const listener of target) {
      try {
        listener(revision);
      } catch (error) {
        log.warn("change listener failed", { account_id: accountId, error: String(error) });
      }
    }
  };

  let unsubscribeDb: (() => Promise<void>) | null = null;
  try {
    unsubscribeDb = await db.listen(CHANGE_CHANNEL, (payload) => {
      try {
        const parsed = JSON.parse(payload) as ChangePayload;
        if (typeof parsed.account_id === "string" && Number.isSafeInteger(parsed.revision)) {
          publish(parsed.account_id, parsed.revision);
        }
      } catch {
        // 忽略无法解析的通知；轮询兜底仍然生效。
      }
    });
  } catch (error) {
    log.warn("LISTEN 失败，SSE 将只依赖 revision 轮询兜底", { error: String(error) });
  }

  return {
    publish,
    subscribe(accountId, listener) {
      let target = listeners.get(accountId);
      if (!target) {
        target = new Set();
        listeners.set(accountId, target);
      }
      target.add(listener);
      return () => {
        target?.delete(listener);
        if (target && target.size === 0) listeners.delete(accountId);
      };
    },
    async close() {
      listeners.clear();
      if (unsubscribeDb) await unsubscribeDb();
    },
  };
}

export async function notifyRevision(
  db: Db,
  accountId: string,
  revision: number,
): Promise<void> {
  await db.notify(CHANGE_CHANNEL, JSON.stringify({ account_id: accountId, revision }));
}
