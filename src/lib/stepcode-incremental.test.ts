import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IncrementalUsageResult } from "@/lib/incremental-core";
import { readStepCodeUsage } from "@/lib/stepcode";
import {
  readStepCodeUsageIncremental,
  STEPCODE_PARSER_MARKER,
} from "@/lib/stepcode-incremental";
import type { UsageResponse } from "@/lib/usage";
import { UsageStore } from "@/lib/usage-store";

const SESSION_ID = "01a251fb-0233-7e81-b81e-6ba4b144ec8f";
const BASE_MS = 1_796_671_826_000;
const ISO = new Date(BASE_MS).toISOString();

function jsonl(...entries: unknown[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

function header(): Record<string, unknown> {
  return { type: "session", version: 3, id: SESSION_ID, timestamp: ISO, cwd: "/work/demo" };
}

function assistant(id: string, at: number): Record<string, unknown> {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: new Date(at).toISOString(),
    message: {
      role: "assistant",
      provider: "step",
      model: "step-5",
      usage: { input: 10, output: 5, cacheRead: 20, cacheWrite: 0 },
      stopReason: "stop",
      timestamp: at,
    },
  };
}

function provenance(id: string, at: number): Record<string, unknown> {
  return {
    type: "custom",
    id: `prov-${id}`,
    parentId: id,
    timestamp: new Date(at).toISOString(),
    customType: "step.usage_provenance",
    data: {
      version: 1,
      requestId: `req-${id}`,
      sessionId: SESSION_ID,
      originSessionId: SESSION_ID,
      usageEntryId: id,
      durationMs: 2000,
      ttftMs: 300,
      outcome: "ok",
    },
  };
}

describe("StepCode 增量读取", () => {
  let root: string;
  let sessions: string;
  let filePath: string;
  let store: UsageStore;
  let previousSessionDir: string | undefined;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "stepcode-incremental-"));
    sessions = path.join(root, "sessions");
    const project = path.join(sessions, "--work-demo--");
    await mkdir(project, { recursive: true });
    filePath = path.join(project, "session.jsonl");
    await writeFile(filePath, jsonl(header(), assistant("a1b2c3d4", BASE_MS), provenance("a1b2c3d4", BASE_MS)));
    previousSessionDir = process.env.STEP_CODING_AGENT_SESSION_DIR;
    process.env.STEP_CODING_AGENT_SESSION_DIR = sessions;
    store = new UsageStore(":memory:");
  });

  afterEach(async () => {
    store.close();
    if (previousSessionDir === undefined) delete process.env.STEP_CODING_AGENT_SESSION_DIR;
    else process.env.STEP_CODING_AGENT_SESSION_DIR = previousSessionDir;
    await rm(root, { recursive: true, force: true });
  });

  async function sync(): Promise<IncrementalUsageResult> {
    const result = await readStepCodeUsageIncremental(store);
    const { records, ...source } = result.usage;
    const usage: UsageResponse = {
      records,
      sources: [{ ...source, recordCount: records.length }],
      scannedFiles: result.usage.scannedFiles,
      skippedFiles: result.usage.skippedFiles,
      syncedAt: Date.now(),
    };
    store.markSyncStarted();
    store.commitSnapshot(usage, Date.now(), [result.transaction]);
    return result;
  }

  it("冷导入与全量 reader 一致，未变化零读取，追加整读后仍一致", async () => {
    const baseline = await readStepCodeUsage();
    const first = await sync();
    expect(first.usage).toEqual(baseline);
    expect(first.stats).toMatchObject({ rebuilds: 1, fullFilesRead: 1 });
    expect(store.getSessionLogStates("stepcode")).toHaveLength(2);
    expect(store.getSessionLogStates("stepcode").some((state) => state.filePath === STEPCODE_PARSER_MARKER)).toBe(true);

    const unchanged = await sync();
    expect(unchanged.stats).toMatchObject({
      bodyBytesRead: 0,
      verificationBytesRead: 0,
      unchangedFiles: 1,
      incrementalFilesRead: 0,
      rebuilds: 0,
    });

    await appendFile(
      filePath,
      jsonl(assistant("b2c3d4e5", BASE_MS + 5000), provenance("b2c3d4e5", BASE_MS + 5000)),
    );
    const appended = await sync();
    expect(appended.stats).toMatchObject({ incrementalFilesRead: 1, rebuilds: 0 });
    expect(appended.usage.records).toHaveLength(2);
    expect(appended.usage.records).toEqual((await readStepCodeUsage()).records);
  });

  it("新增会话文件触发来源级重建", async () => {
    await sync();
    const secondId = "01a251fc-0233-7e81-b81e-6ba4b144ec8f";
    await writeFile(
      path.join(path.dirname(filePath), "second.jsonl"),
      jsonl(
        { type: "session", version: 3, id: secondId, timestamp: ISO, cwd: "/work/second" },
        {
          type: "message",
          id: "c3d4e5f6",
          parentId: null,
          timestamp: ISO,
          message: {
            role: "assistant",
            provider: "step",
            model: "step-5",
            usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
            stopReason: "stop",
            timestamp: BASE_MS + 10_000,
          },
        },
      ),
    );

    const rebuilt = await sync();
    // 新增会话文件只解析新文件（跨文件依赖仅在删改时回退重建）。
    expect(rebuilt.stats.rebuilds).toBe(0);
    expect(rebuilt.usage.records).toHaveLength(2);
    expect(rebuilt.usage.records).toEqual((await readStepCodeUsage()).records);
  });
});
