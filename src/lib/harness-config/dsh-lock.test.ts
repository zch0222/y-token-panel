import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withDshFileLock } from "@/lib/harness-config/dsh-lock";

/**
 * DSH 兼容跨进程写锁的单元测试：锁文件为 <file>.lock，内容为 PID + 换行。
 * 不依赖真实 DSH 进程，只验证协议层面的互斥、释放与死锁持有者接管。
 */

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "dsh-lock-test-"));
  file = path.join(dir, "target.yml");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("withDshFileLock（兼容 DSH withFileLock 协议）", () => {
  it("持锁期间写入 <file>.lock，操作结束（含抛错）后移除", async () => {
    const result = await withDshFileLock(file, async () => {
      expect(await readFile(`${file}.lock`, "utf8")).toBe(`${process.pid}\n`);
      return 42;
    });
    expect(result).toBe(42);
    await expect(stat(`${file}.lock`)).rejects.toMatchObject({ code: "ENOENT" });

    await expect(
      withDshFileLock(file, async () => {
        throw new Error("operation failed");
      }),
    ).rejects.toThrow("operation failed");
    await expect(stat(`${file}.lock`)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("并发写者串行执行，不会同时进入临界区", async () => {
    let active = 0;
    let maxActive = 0;
    const seen: number[] = [];
    await Promise.all(
      [1, 2, 3].map((n) =>
        withDshFileLock(file, async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          seen.push(n);
          await new Promise((resolve) => setTimeout(resolve, 15));
          active -= 1;
        }),
      ),
    );
    expect(maxActive).toBe(1);
    expect(seen.sort()).toEqual([1, 2, 3]);
  });

  it("存活持有者的锁被等待并超时返回 503；超时不会删除别人的锁", async () => {
    await writeFile(`${file}.lock`, `${process.pid}\n`, "utf8");
    let ran = false;
    await expect(
      withDshFileLock(
        file,
        async () => {
          ran = true;
        },
        80,
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(ran).toBe(false);
    expect(await readFile(`${file}.lock`, "utf8")).toBe(`${process.pid}\n`);
  });

  it("持有进程已退出的陈旧锁会被接管", async () => {
    const deadPid = 0x7ffffffe;
    await writeFile(`${file}.lock`, `${deadPid}\n`, "utf8");
    const result = await withDshFileLock(file, async () => {
      expect(await readFile(`${file}.lock`, "utf8")).toBe(`${process.pid}\n`);
      return "recovered";
    }, 500);
    expect(result).toBe("recovered");
    await expect(stat(`${file}.lock`)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
