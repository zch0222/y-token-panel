import { describe, expect, it } from "vitest";
import {
  calculateUsageCost,
  createModelPricingResolver,
  findModelPricing,
  formatUsdCost,
  modelPricingCandidates,
  normalizeModelIdForPricing,
  parseModelPricing,
  validatePricingEntry,
} from "@/lib/model-pricing";

function pricing(patch: Record<string, string> = {}) {
  return {
    modelId: "claude-sonnet-4-5",
    displayName: "Claude Sonnet 4.5",
    inputCostPerMillion: "3",
    outputCostPerMillion: "15",
    cacheReadCostPerMillion: "0.30",
    cacheCreationCostPerMillion: "3.75",
    ...patch,
  };
}

describe("model pricing", () => {
  it("按 cc-switch 口径计算 fresh 输入、缓存读与缓存写成本", () => {
    const parsed = parseModelPricing(pricing())!;
    const cost = calculateUsageCost({
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 2000,
      cacheCreationTokens: 1000,
      inputTokenSemantics: "fresh",
    }, parsed);
    expect(cost.inputCostUsd).toBeCloseTo(0.003, 12);
    expect(cost.outputCostUsd).toBeCloseTo(0.0075, 12);
    expect(cost.cacheReadCostUsd).toBeCloseTo(0.0006, 12);
    expect(cost.cacheCreationCostUsd).toBeCloseTo(0.00375, 12);
    expect(cost.totalCostUsd).toBeCloseTo(0.01485, 12);
  });

  it("total 输入语义先扣除缓存读写再按输入价计费", () => {
    const parsed = parseModelPricing(pricing())!;
    const cost = calculateUsageCost({
      inputTokens: 5000,
      outputTokens: 0,
      cacheReadTokens: 2000,
      cacheCreationTokens: 1000,
      inputTokenSemantics: "total",
    }, parsed);
    expect(cost.inputCostUsd).toBeCloseTo(0.006, 12);
  });

  it("1 小时缓存写入按 5 分钟写入价的 1.6 倍计费", () => {
    const parsed = parseModelPricing(pricing())!;
    const cost = calculateUsageCost({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 1000,
      cacheCreation1hTokens: 500,
      inputTokenSemantics: "fresh",
    }, parsed);
    expect(cost.cacheCreationCostUsd).toBeCloseTo(0.004875, 12);
  });

  it("模型名归一化与日期/命名空间/推理强度候选符合 cc-switch", () => {
    expect(normalizeModelIdForPricing("OpenAI/GPT-5@Latest:free[1m]")).toBe("gpt-5-latest");
    expect(modelPricingCandidates("anthropic/claude-sonnet-4-5-20250929")).toContain("claude-sonnet-4-5");
    expect(modelPricingCandidates("openai.gpt-5-mini-20250807")).toContain("gpt-5-mini");
    expect(modelPricingCandidates("claude-gpt-5-high")).toContain("gpt-5");
  });

  it("价格查找先精确候选再受控前缀匹配", () => {
    const rows = [pricing({ modelId: "claude-sonnet-4-5" })];
    expect(findModelPricing(rows, "anthropic/claude-sonnet-4-5-20250929")?.matchedModelId).toBe("claude-sonnet-4-5");
    expect(findModelPricing(rows, "unknown")).toBeNull();
  });

  it("价格输入只接受非负普通十进制", () => {
    expect(validatePricingEntry(pricing())).toBeNull();
    expect(validatePricingEntry(pricing({ inputCostPerMillion: "-1" }))).toMatch(/非负/);
    expect(validatePricingEntry(pricing({ outputCostPerMillion: "1e2" }))).toMatch(/十进制/);
  });

  it("美元成本紧凑格式化", () => {
    expect(formatUsdCost(0)).toBe("$0");
    expect(formatUsdCost(1.2)).toBe("$1.2");
    expect(formatUsdCost(0.0123456)).toBe("$0.0123");
    expect(formatUsdCost(undefined, false)).toBe("—");
  });
});

describe("ModelPricingResolver", () => {
  const sonnet = pricing({ modelId: "claude-sonnet-4-5" });
  const opus = pricing({ modelId: "claude-opus-5-5", inputCostPerMillion: "15" });
  const codex = pricing({ modelId: "gpt-5.2-codex", inputCostPerMillion: "1.25" });
  const glm = pricing({ modelId: "GLM-5", inputCostPerMillion: "0.6" });
  const gemini = pricing({ modelId: "gemini-3-pro", inputCostPerMillion: "2" });
  // 共享前缀的两个候选：验证受控前缀匹配取最短 modelId。
  const codexPreviewLong = pricing({
    modelId: "gpt-5.2-codex-preview-long",
    inputCostPerMillion: "1.1",
  });
  const codexPreviewMini = pricing({
    modelId: "gpt-5.2-codex-preview-mini-extra",
    inputCostPerMillion: "1.05",
  });
  const rows = [sonnet, opus, codex, glm, gemini, codexPreviewLong, codexPreviewMini];

  // 写死每条输入应命中的价目行，避免用 findModelPricing（同一 resolver）作基准的自比对。
  const golden: Array<{ input: string; expected: ReturnType<typeof pricing> | null }> = [
    { input: "claude-sonnet-4-5", expected: sonnet },
    { input: "Claude-Sonnet-4-5", expected: sonnet },
    { input: "anthropic/claude-sonnet-4-5-20250929", expected: sonnet },
    { input: "claude-sonnet-4-5-20250929", expected: sonnet },
    { input: "claude-sonnet-4-5-high", expected: sonnet },
    { input: "claude-opus-5-5-xhigh", expected: opus },
    { input: "gpt-5.2-codex-high", expected: codex },
    { input: "gpt-5.2-codex-2025-11-18", expected: codex },
    { input: "glm-5", expected: glm },
    { input: "GLM-5", expected: glm },
    { input: "gemini-3-pro-2025-11-18", expected: gemini },
    { input: "gpt-5.2-codex-preview-2025-11-18", expected: codexPreviewLong },
    { input: "unknown", expected: null },
    { input: "", expected: null },
    { input: "o3-mini", expected: null },
  ];

  it("按写死的 golden 期望表命中精确、大小写、命名空间/日期/思考后缀与受控前缀", () => {
    const resolver = createModelPricingResolver(rows);
    for (const { input, expected } of golden) {
      const actual = resolver.resolve(input);
      if (expected === null) {
        expect(actual, input).toBeNull();
      } else {
        expect(actual?.matchedModelId, input).toBe(expected.modelId);
        expect(actual?.pricing, input).toBe(expected);
        expect(actual?.parsed, input).toEqual(parseModelPricing(expected));
      }
    }
  });

  it("手动绑定按归一化来源命中目标价格，自动匹配仍保留原行为", () => {
    const binding = { modelId: "Vendor/Custom-Proxy", targetModelId: "claude-opus-5-5" };
    const resolver = createModelPricingResolver(rows, [binding]);
    const resolved = resolver.resolve("custom-proxy:free");
    expect(resolved?.pricing).toBe(opus);
    expect(resolved?.matchedModelId).toBe("claude-opus-5-5");
    expect(resolved?.binding).toEqual(binding);
    expect(resolver.resolve("claude-sonnet-4-5")?.pricing).toBe(sonnet);
    expect(resolver.resolve("claude-sonnet-4-5")?.binding).toBeNull();
  });

  it("命中的价目行解析为对应的纳美元单价", () => {
    const resolver = createModelPricingResolver(rows);
    expect(resolver.resolve("gpt-5.2-codex-high")?.parsed).toEqual({
      inputNanoPerMillion: BigInt("1250000000"),
      outputNanoPerMillion: BigInt("15000000000"),
      cacheReadNanoPerMillion: BigInt("300000000"),
      cacheCreationNanoPerMillion: BigInt("3750000000"),
    });
  });

  it("findModelPricing 与 resolver.resolve 返回等价", () => {
    const resolver = createModelPricingResolver(rows);
    for (const input of [
      "claude-sonnet-4-5",
      "gpt-5.2-codex-preview-2025-11-18",
      "unknown",
    ]) {
      const resolved = resolver.resolve(input);
      const found = findModelPricing(rows, input);
      if (resolved === null) {
        expect(found, input).toBeNull();
      } else {
        expect(found, input).toEqual({
          pricing: resolved.pricing,
          matchedModelId: resolved.matchedModelId,
        });
      }
    }
  });

  it("记忆化未命中（含负缓存）后重复解析结果稳定", () => {
    const resolver = createModelPricingResolver(rows);
    expect(resolver.resolve("unknown-model")).toBeNull();
    expect(resolver.resolve("unknown-model")).toBeNull();
    expect(resolver.resolve("claude-sonnet-4-5")?.matchedModelId).toBe("claude-sonnet-4-5");
    expect(resolver.resolve("claude-sonnet-4-5")).toBe(
      resolver.resolve("claude-sonnet-4-5"),
    );
  });
});
