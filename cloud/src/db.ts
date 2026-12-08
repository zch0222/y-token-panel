import { mkdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { Client, Pool, types as pgTypes } from "pg";

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}

export interface Db {
  readonly dialect: "postgres" | "pglite";
  query<T = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
  transaction<T>(run: (tx: Db) => Promise<T>): Promise<T>;
  notify(channel: string, payload: string): Promise<void>;
  listen(channel: string, callback: (payload: string) => void): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

// pg 默认把 int8/numeric 解析成字符串；本项目所有 BIGINT 都是毫秒时间戳或计数，
// 全部落在 Number 安全范围内，统一转成 number 才能和 PGlite 行为一致。
pgTypes.setTypeParser(20, (value) => Number(value));
pgTypes.setTypeParser(1700, (value) => Number(value));

function wrapPgPool(pool: Pool): Db {
  return {
    dialect: "postgres",
    async query<T>(text: string, params: readonly unknown[] = []) {
      const result = await pool.query(text, params as unknown[]);
      return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    async transaction<T>(run: (tx: Db) => Promise<T>) {
      const client = await pool.connect();
      const tx: Db = {
        dialect: "postgres",
        async query<U>(text: string, params: readonly unknown[] = []) {
          const result = await client.query(text, params as unknown[]);
          return { rows: result.rows as U[], rowCount: result.rowCount ?? 0 };
        },
        async exec(sql: string) {
          await client.query(sql);
        },
        transaction: async () => {
          throw new Error("不支持嵌套事务");
        },
        async notify(channel: string, payload: string) {
          await client.query("SELECT pg_notify($1, $2)", [channel, payload]);
        },
        listen: async () => {
          throw new Error("事务内不支持 LISTEN");
        },
        close: async () => undefined,
      };
      try {
        await client.query("BEGIN");
        const result = await run(tx);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // 连接已断开时回滚也会失败；保留原始错误。
        }
        throw error;
      } finally {
        client.release();
      }
    },
    async notify(channel: string, payload: string) {
      await pool.query("SELECT pg_notify($1, $2)", [channel, payload]);
    },
    async listen(channel: string, callback: (payload: string) => void) {
      const client = new Client({
        connectionString: pool.options.connectionString,
        ssl: pool.options.ssl,
        application_name: "ytp-cloud-listener",
      });
      await client.connect();
      await client.query(`LISTEN "${channel.replaceAll('"', '""')}"`);
      const onNotification = (message: { channel: string; payload?: string }) => {
        if (message.channel === channel) callback(message.payload ?? "");
      };
      client.on("notification", onNotification);
      return async () => {
        client.off("notification", onNotification);
        try {
          await client.query(`UNLISTEN "${channel.replaceAll('"', '""')}"`);
        } finally {
          await client.end();
        }
      };
    },
    async close() {
      await pool.end();
    },
  };
}

function wrapPGlite(instance: PGlite): Db {
  return {
    dialect: "pglite",
    async query<T>(text: string, params: readonly unknown[] = []) {
      const result = await instance.query<T>(text, params as unknown[]);
      return { rows: result.rows, rowCount: result.affectedRows ?? 0 };
    },
    async exec(sql: string) {
      await instance.exec(sql);
    },
    async transaction<T>(run: (tx: Db) => Promise<T>) {
      return instance.transaction(async (transaction) => {
        const txDb: Db = {
          dialect: "pglite",
          async query<U>(text: string, params: readonly unknown[] = []) {
            const result = await transaction.query<U>(text, params as unknown[]);
            return { rows: result.rows, rowCount: result.affectedRows ?? 0 };
          },
          async exec(sql: string) {
            await transaction.exec(sql);
          },
          transaction: async () => {
            throw new Error("不支持嵌套事务");
          },
          async notify(channel: string, payload: string) {
            await transaction.query("SELECT pg_notify($1, $2)", [channel, payload]);
          },
          listen: async () => {
            throw new Error("事务内不支持 LISTEN");
          },
          close: async () => undefined,
        };
        return run(txDb);
      });
    },
    async notify(channel: string, payload: string) {
      await instance.query("SELECT pg_notify($1, $2)", [channel, payload]);
    },
    listen: (channel, callback) => instance.listen(channel, callback),
    async close() {
      await instance.close();
    },
  };
}

/**
 * CLOUD_DATABASE_URL 支持 `postgres://…`（生产）与 `pglite://<dir>`（单机/测试）。
 * PGlite 是编译到 WASM 的 PostgreSQL，用于本地开发与测试，不改变生产 SQL 方言。
 */
export async function openDb(databaseUrl: string): Promise<Db> {
  if (databaseUrl.startsWith("pglite://")) {
    const target = databaseUrl.slice("pglite://".length);
    let instance: PGlite;
    if (target === "" || target === "memory" || target === ":memory:") {
      instance = new PGlite();
    } else {
      const directory = path.resolve(target);
      mkdirSync(directory, { recursive: true });
      instance = new PGlite(directory);
    }
    await instance.waitReady;
    return wrapPGlite(instance);
  }
  if (databaseUrl.startsWith("postgres://") || databaseUrl.startsWith("postgresql://")) {
    const pool = new Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      application_name: "ytp-cloud",
    });
    return wrapPgPool(pool);
  }
  throw new Error("CLOUD_DATABASE_URL 必须是以 postgres:// 或 pglite:// 开头的连接串");
}
