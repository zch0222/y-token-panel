import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { DELETE, POST } from "@/app/api/pricing/bindings/route";
import { GET } from "@/app/api/pricing/route";
import { readModelPricingFile } from "@/lib/model-pricing-file";
import { getUsageStore } from "@/lib/usage-store";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal()),
  connection: async () => undefined,
}));

const root = mkdtempSync(path.join(tmpdir(), "y-token-pricing-bindings-route-"));
vi.stubEnv("USAGE_DB_PATH", path.join(root, "usage.sqlite"));
vi.stubEnv("Y_TOKEN_PANEL_DATA_DIR", root);

afterAll(() => {
  getUsageStore().close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("模型价格绑定 API", () => {
  it("绑定已有价格、回填历史请求并持久化，随后可解绑", async () => {
    const store = getUsageStore();
    store.updateModelPricing({
      modelId: "route-binding-target",
      displayName: "Route Binding Target",
      inputCostPerMillion: "1",
      outputCostPerMillion: "0",
      cacheReadCostPerMillion: "0",
      cacheCreationCostPerMillion: "0",
    });
    store.markSyncStarted(100);
    store.commitSnapshot({
      records: [{
        id: "claude:route-unpriced",
        requestId: "route-unpriced",
        sessionId: "route-session",
        harness: "claude",
        project: "project-a",
        model: "vendor/route-unpriced",
        provider: "Route",
        timestamp: 1_700_000_000_000,
        inputTokens: 1000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        totalTokens: 1000,
        inputTokenSemantics: "fresh",
        hasTokenUsage: true,
        credits: 0,
        hasCredit: false,
        status: "success",
      }],
      sources: [{
        harness: "claude",
        recordCount: 1,
        scannedFiles: 1,
        skippedFiles: 0,
        source: "/tmp/route",
        sourceAvailable: true,
      }],
      scannedFiles: 1,
      skippedFiles: 0,
      syncedAt: 1_700_000_100_000,
    }, 150);

    const response = await POST(new Request("http://localhost/api/pricing/bindings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ modelId: "vendor/route-unpriced", targetModelId: "route-binding-target" }),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      binding: { modelId: "vendor/route-unpriced", targetModelId: "route-binding-target" },
      recalculated: 1,
    });
    expect(store.getSnapshot()?.records[0]).toMatchObject({
      pricingModel: "route-binding-target",
      inputCostUsd: 0.001,
      totalCostUsd: 0.001,
      hasCost: true,
    });

    const catalog = await GET();
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toMatchObject({
      modelBindings: [{ modelId: "vendor/route-unpriced", targetModelId: "route-binding-target" }],
    });

    const removed = await DELETE(new Request(
      "http://localhost/api/pricing/bindings?modelId=vendor%2Froute-unpriced",
      { method: "DELETE" },
    ));
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ deleted: true });
    expect(readModelPricingFile().modelBindings).toEqual([]);
  });

  it("拒绝绑定价格目录中不存在的目标", async () => {
    const response = await POST(new Request("http://localhost/api/pricing/bindings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ modelId: "another-unpriced", targetModelId: "missing-target" }),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "目标模型不在价格目录中" });
  });
});
