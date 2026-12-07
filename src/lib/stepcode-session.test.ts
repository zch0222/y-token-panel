import { describe, expect, it } from "vitest";
import {
  normalizeStepCodeUsage,
  parseStepCodeSession,
  stepCodeProjectLabel,
} from "@/lib/stepcode-session";

const SESSION_ID = "01a251fb-0233-7e81-b81e-6ba4b144ec8f";
const BASE_MS = 1_796_671_826_000;
const ISO = new Date(BASE_MS).toISOString();

function jsonl(...entries: unknown[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

function header(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "session",
    version: 3,
    id: SESSION_ID,
    timestamp: ISO,
    cwd: "/home/yxlm/code/y-token-panel",
    ...overrides,
  };
}

function capabilities(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "custom",
    id: "cap00001",
    parentId: null,
    timestamp: ISO,
    customType: "step.activity_capabilities",
    data: {
      version: 1,
      sessionId: SESSION_ID,
      sessionRole: "user",
      skillDiscovery: true,
      skillActivation: true,
      pluginInvocation: true,
      ...overrides,
    },
  };
}

function usage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    input: 100,
    output: 20,
    cacheRead: 300,
    cacheWrite: 40,
    totalTokens: 999_999,
    reasoning: 5,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    ...overrides,
  };
}

function assistant(
  id = "a1b2c3d4",
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "message",
    id,
    parentId: "cap00001",
    timestamp: ISO,
    message: {
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
      api: "openai-completions",
      provider: "step",
      model: "step-5",
      usage: usage(),
      stopReason: "stop",
      timestamp: BASE_MS,
      ...overrides,
    },
  };
}

function provenance(
  usageEntryId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "custom",
    id: `prov-${usageEntryId}`,
    parentId: usageEntryId,
    timestamp: ISO,
    customType: "step.usage_provenance",
    data: {
      version: 1,
      requestId: `req-${usageEntryId}`,
      sessionId: SESSION_ID,
      originSessionId: SESSION_ID,
      usageEntryId,
      requestedProvider: "step",
      requestedModel: "step-5",
      durationMs: 2500,
      ttftMs: 400,
      outcome: "ok",
      ...overrides,
    },
  };
}

describe("StepCode session parser", () => {
  it("按官方四项口径归一化用量，并使用 provenance 的请求与原生计时", () => {
    const records = parseStepCodeSession(
      jsonl(header(), capabilities(), assistant(), provenance("a1b2c3d4")),
    );

    expect(records).toHaveLength(1);
    expect(records[0]).toEqual({
      id: `stepcode:${SESSION_ID}:a1b2c3d4`,
      requestId: "req-a1b2c3d4",
      sessionId: SESSION_ID,
      harness: "stepcode",
      project: "y-token-panel",
      model: "step-5",
      provider: "step",
      timestamp: BASE_MS,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 300,
      cacheCreationTokens: 40,
      totalTokens: 460,
      inputTokenSemantics: "fresh",
      hasTokenUsage: true,
      credits: 0,
      hasCredit: false,
      estimatedDurationMs: 2500,
      firstTokenMs: 400,
      status: "success",
    });
  });

  it("忽略 totalTokens；负数、小数、缺失四项或溢出都不是有效用量", () => {
    expect(normalizeStepCodeUsage(usage())).toEqual({
      input: 100,
      output: 20,
      cacheRead: 300,
      cacheWrite: 40,
      total: 460,
    });
    expect(normalizeStepCodeUsage(usage({ input: -1 }))).toBeNull();
    expect(normalizeStepCodeUsage(usage({ output: 1.5 }))).toBeNull();
    expect(normalizeStepCodeUsage({ input: 1, output: 2, cacheRead: 3 })).toBeNull();
    expect(
      normalizeStepCodeUsage({
        input: Number.MAX_SAFE_INTEGER,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
      }),
    ).toBeNull();
  });

  it("responseModel 优先于请求模型；TTFT 越界时丢弃", () => {
    const [record] = parseStepCodeSession(
      jsonl(
        header(),
        assistant("a1b2c3d4", { responseModel: "step-5-response" }),
        provenance("a1b2c3d4", { ttftMs: 3000 }),
      ),
    );
    expect(record).toMatchObject({ model: "step-5-response" });
    expect(record?.firstTokenMs).toBeUndefined();
  });

  it("覆盖 toolResult、compaction、branch_summary 与增量 AutoCLM，排除累计 AutoCLM", () => {
    const records = parseStepCodeSession(
      jsonl(
        header(),
        {
          type: "message",
          id: "tool0001",
          parentId: "a1b2c3d4",
          timestamp: ISO,
          message: { role: "toolResult", usage: usage({ input: 1 }), isError: true },
        },
        {
          type: "compaction",
          id: "comp0001",
          parentId: "tool0001",
          timestamp: ISO,
          usage: usage({ input: 2 }),
        },
        provenance("comp0001", {
          usageEntryId: undefined,
          summaryEntryId: "comp0001",
          requestId: "req-summary",
        }),
        {
          type: "branch_summary",
          id: "branch01",
          parentId: "comp0001",
          timestamp: ISO,
          usage: usage({ input: 3 }),
        },
        {
          type: "custom",
          id: "clm00001",
          parentId: "branch01",
          timestamp: ISO,
          customType: "step-auto-clm-usage",
          data: {
            version: 1,
            sessionId: SESSION_ID,
            provider: "step",
            model: "step-5-flash",
            usage: usage({ input: 4 }),
          },
        },
        {
          type: "custom",
          id: "clmtotal",
          parentId: "clm00001",
          timestamp: ISO,
          customType: "step-auto-clm",
          data: { version: 1, sessionId: SESSION_ID, usage: usage({ input: 999 }) },
        },
      ),
    );

    expect(records.map((record) => record.requestId)).toEqual([
      "tool0001",
      "req-summary",
      "branch01",
      "clm00001",
    ]);
    expect(records.find((record) => record.requestId === "req-summary")).toMatchObject({
      model: "step-5",
      provider: "step",
      inputTokens: 2,
    });
    expect(records.find((record) => record.requestId === "clm00001")).toMatchObject({
      model: "step-5-flash",
      provider: "step",
      inputTokens: 4,
    });
    expect(records.find((record) => record.requestId === "tool0001")).toMatchObject({
      model: "未知模型",
      provider: "StepCode",
      status: "success",
    });
  });

  it("lineage 将 fork 复制条目归到原始会话，跨文件产生相同记录 ID", () => {
    const parent = parseStepCodeSession(
      jsonl(header(), capabilities(), assistant(), provenance("a1b2c3d4")),
    )[0]!;
    const childId = "01a251fc-0233-7e81-b81e-6ba4b144ec8f";
    const child = parseStepCodeSession(
      jsonl(
        header({ id: childId, cwd: "/home/yxlm/code/forked" }),
        capabilities({ sessionId: childId }),
        assistant(),
        provenance("a1b2c3d4", {
          sessionId: childId,
          originSessionId: SESSION_ID,
        }),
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
              a1b2c3d4: {
                sessionId: SESSION_ID,
                cwd: "/home/yxlm/code/y-token-panel",
                role: "user",
              },
            },
          },
        },
      ),
    )[0];

    expect(child?.id).toBe(parent.id);
    expect(child).toMatchObject({
      sessionId: SESSION_ID,
      project: "y-token-panel",
      requestId: "req-a1b2c3d4",
    });
  });

  it("子 agent 默认归到 parentCwd，错误 outcome 记为失败", () => {
    const childId = "subagent-01a251fc";
    const [record] = parseStepCodeSession(
      jsonl(
        header({ id: childId, cwd: "/tmp/subagent" }),
        capabilities({
          sessionId: childId,
          sessionRole: "subagent",
          parentCwd: "/home/yxlm/code/parent-project",
        }),
        assistant("a1b2c3d4", { stopReason: "error" }),
        provenance("a1b2c3d4", {
          sessionId: childId,
          originSessionId: childId,
          outcome: "transport_error",
        }),
      ),
    );

    expect(record).toMatchObject({
      sessionId: childId,
      project: "parent-project",
      status: "error",
    });
  });

  it("Windows cwd 取目录叶子，非法 header 不产出记录", () => {
    expect(stepCodeProjectLabel("C:\\code\\anynote\\")).toBe("anynote");
    expect(stepCodeProjectLabel("")).toBe("未知项目");
    expect(parseStepCodeSession(jsonl({ type: "message", id: "a1b2c3d4" }))).toEqual([]);
    expect(parseStepCodeSession(jsonl(header({ id: "bad/id" })))).toEqual([]);
  });
});
