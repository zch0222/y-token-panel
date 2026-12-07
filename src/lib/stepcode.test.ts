import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  discoverStepCodeFiles,
  readStepCodeUsage,
  stepCodeAgentDir,
  stepCodeSessionRoot,
} from "@/lib/stepcode";

const SESSION_ID = "01a251fb-0233-7e81-b81e-6ba4b144ec8f";
const ISO = "2026-12-07T19:30:26.607Z";

function jsonl(...entries: unknown[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

function sessionFile(sessionId = SESSION_ID, cwd = "/home/yxlm/code/demo"): string {
  return jsonl(
    {
      type: "session",
      version: 3,
      id: sessionId,
      timestamp: ISO,
      cwd,
    },
    {
      type: "message",
      id: "a1b2c3d4",
      parentId: null,
      timestamp: ISO,
      message: {
        role: "assistant",
        provider: "step",
        model: "step-5",
        usage: { input: 10, output: 5, cacheRead: 20, cacheWrite: 0 },
        stopReason: "stop",
        timestamp: Date.parse(ISO),
      },
    },
  );
}

describe("StepCode 路径", () => {
  it("默认 ~/.stepcode/agent/sessions，并跟随 STEPCODE_CONFIG_DIR", () => {
    expect(stepCodeSessionRoot({ env: {}, homeDir: "/home/tester" })).toBe(
      path.join("/home/tester", ".stepcode", "agent", "sessions"),
    );
    expect(stepCodeAgentDir({ env: { STEPCODE_CONFIG_DIR: ".stepcode-dev" }, homeDir: "/home/tester" })).toBe(
      path.join("/home/tester", ".stepcode-dev", "agent"),
    );
  });

  it("STEP_CODING_AGENT_DIR 支持空白、波浪号和相对路径", () => {
    expect(stepCodeAgentDir({ env: { STEP_CODING_AGENT_DIR: "   " }, homeDir: "/home/tester" })).toBe(
      path.join("/home/tester", ".stepcode", "agent"),
    );
    expect(
      stepCodeAgentDir({
        env: { STEP_CODING_AGENT_DIR: "~/stepcode-custom" },
        homeDir: "/home/tester",
      }),
    ).toBe(path.join("/home/tester", "stepcode-custom"));
    expect(
      stepCodeAgentDir({
        env: { STEP_CODING_AGENT_DIR: "relative-agent" },
        homeDir: "/home/tester",
        cwd: "/work",
      }),
    ).toBe(path.join("/work", "relative-agent"));
    expect(
      stepCodeAgentDir({
        env: { STEP_CODING_AGENT_DIR: pathToFileURL("/data/stepcode-agent").href },
        homeDir: "/home/tester",
      }),
    ).toBe(path.resolve("/data/stepcode-agent"));
  });

  it("STEP_CODING_AGENT_SESSION_DIR 直接覆盖 sessions 根，空白回退", () => {
    expect(
      stepCodeSessionRoot({
        env: { STEP_CODING_AGENT_SESSION_DIR: "  /data/step-sessions  " },
        homeDir: "/home/tester",
      }),
    ).toBe(path.resolve("/data/step-sessions"));
    expect(
      stepCodeSessionRoot({
        env: { STEP_CODING_AGENT_SESSION_DIR: "   ", STEP_CODING_AGENT_DIR: "/data/agent" },
        homeDir: "/home/tester",
      }),
    ).toBe(path.join("/data/agent", "sessions"));
  });
});

describe("readStepCodeUsage", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "stepcode-usage-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("目录缺失时来源不可用；空目录存在时来源可用", async () => {
    const missing = await readStepCodeUsage({
      env: { STEP_CODING_AGENT_SESSION_DIR: path.join(root, "missing") },
      homeDir: root,
    });
    expect(missing).toMatchObject({
      harness: "stepcode",
      records: [],
      scannedFiles: 0,
      sourceAvailable: false,
    });

    await mkdir(path.join(root, "empty"));
    const empty = await readStepCodeUsage({
      env: { STEP_CODING_AGENT_SESSION_DIR: path.join(root, "empty") },
      homeDir: root,
    });
    expect(empty).toMatchObject({ records: [], scannedFiles: 0, sourceAvailable: true });
  });

  it("递归读取项目目录，按 originSessionId|entryId 跨文件去重", async () => {
    const sessions = path.join(root, "sessions");
    const project = path.join(sessions, "--home-yxlm-code-demo--");
    await mkdir(project, { recursive: true });
    await writeFile(path.join(project, "a.jsonl"), sessionFile());

    const childId = "01a251fc-0233-7e81-b81e-6ba4b144ec8f";
    const child = jsonl(
      {
        type: "session",
        version: 3,
        id: childId,
        timestamp: ISO,
        cwd: "/home/yxlm/code/forked",
      },
      {
        type: "message",
        id: "a1b2c3d4",
        parentId: null,
        timestamp: ISO,
        message: {
          role: "assistant",
          provider: "step",
          model: "step-5",
          usage: { input: 10, output: 5, cacheRead: 20, cacheWrite: 0 },
          stopReason: "stop",
          timestamp: Date.parse(ISO),
        },
      },
      {
        type: "custom",
        id: "lineage1",
        parentId: "a1b2c3d4",
        timestamp: ISO,
        customType: "step.usage_lineage",
        data: {
          version: 1,
          sessionId: childId,
          origins: {
            a1b2c3d4: { sessionId: SESSION_ID, cwd: "/home/yxlm/code/demo", role: "user" },
          },
        },
      },
    );
    await writeFile(path.join(project, "b.jsonl"), child);

    const discovery = await discoverStepCodeFiles({
      env: { STEP_CODING_AGENT_SESSION_DIR: sessions },
      homeDir: root,
    });
    expect(discovery.scannedFiles).toBe(2);

    const usage = await readStepCodeUsage({
      env: { STEP_CODING_AGENT_SESSION_DIR: sessions },
      homeDir: root,
    });
    expect(usage.sourceAvailable).toBe(true);
    expect(usage.scannedFiles).toBe(2);
    expect(usage.records).toHaveLength(1);
    expect(usage.records[0]).toMatchObject({
      id: `stepcode:${SESSION_ID}:a1b2c3d4`,
      sessionId: SESSION_ID,
      project: "demo",
      totalTokens: 35,
    });
  });
});
