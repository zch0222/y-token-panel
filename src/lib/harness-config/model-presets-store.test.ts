import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ModelPresetError,
  createModelPreset,
  deleteModelPreset,
  getModelPresetBindingsFilePath,
  getModelPresetsFilePath,
  importModelPresets,
  readModelPresetBindings,
  readModelPresetLibrary,
  replaceModelPresetBindings,
  updateModelPreset,
} from "@/lib/harness-config/model-presets-store";
import { importModelPresetsFromHarness } from "@/lib/harness-config/model-preset-import";
import { resolveModelPreset } from "@/lib/harness-config/model-presets";

const GOOD = { name: "GLM-5.4", limits: { context: 200_000 } };

const KCODE_CONFIG = `default_model = "stepcode/step-3"

[providers.stepcode]
type = "openai"
base_url = "https://step.example/v1"
api_key = "sk-step-secret"

[providers.backup]
type = "openai"
api_key = "sk-backup-secret"

[models."stepcode/step-3"]
provider = "stepcode"
model = "step-3"
display_name = "Step 3"
max_context_size = 262144
capabilities = [ "tool_use", "thinking" ]
support_efforts = [ "low", "high" ]

[models."backup/step-3"]
provider = "backup"
model = "step-3"
max_context_size = 128000

[models."backup/other"]
provider = "backup"
model = "other"
max_context_size = 1000000
`;

let dataDir: string;
let kcodeHome: string;
let previousDataDir: string | undefined;
let previousKcodeHome: string | undefined;

beforeEach(async () => {
  previousDataDir = process.env.Y_TOKEN_PANEL_DATA_DIR;
  previousKcodeHome = process.env.KIMI_CODE_HOME;
  dataDir = await mkdtemp(path.join(tmpdir(), "model-presets-test-"));
  kcodeHome = await mkdtemp(path.join(tmpdir(), "model-presets-kcode-"));
  process.env.Y_TOKEN_PANEL_DATA_DIR = dataDir;
  process.env.KIMI_CODE_HOME = kcodeHome;
});

afterEach(async () => {
  if (previousDataDir === undefined) delete process.env.Y_TOKEN_PANEL_DATA_DIR;
  else process.env.Y_TOKEN_PANEL_DATA_DIR = previousDataDir;
  if (previousKcodeHome === undefined) delete process.env.KIMI_CODE_HOME;
  else process.env.KIMI_CODE_HOME = previousKcodeHome;
  await rm(dataDir, { recursive: true, force: true });
  await rm(kcodeHome, { recursive: true, force: true });
});

async function writeKcodeConfig(content: string): Promise<void> {
  await writeFile(path.join(kcodeHome, "config.toml"), content, "utf8");
}

describe("model preset store", () => {
  it("库文件不存在时读到空库，且不主动创建文件", async () => {
    expect(await readModelPresetLibrary()).toEqual({
      path: getModelPresetsFilePath(),
      exists: false,
      presets: [],
    });
    await expect(readFile(getModelPresetsFilePath())).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("新建、更新、删除", async () => {
    const created = await createModelPreset(GOOD);
    expect(created.id).not.toBe("");
    expect(created.enabled).toBe(true);
    expect(created.createdAt).toBe(created.updatedAt);
    const updated = await updateModelPreset(created.id, {
      ...GOOD,
      vendor: "Z.ai",
      enabled: false,
    });
    expect(updated).toMatchObject({
      id: created.id,
      createdAt: created.createdAt,
      name: "GLM-5.4",
      vendor: "Z.ai",
      enabled: false,
    });
    expect(updated.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
    expect((await readModelPresetLibrary()).presets).toEqual([updated]);
    expect(await deleteModelPreset(created.id)).toBe(true);
    expect(await deleteModelPreset(created.id)).toBe(false);
    expect((await readModelPresetLibrary()).presets).toEqual([]);
  });

  it("更新是整体替换：去掉的可选字段不会被旧值补回", async () => {
    const created = await createModelPreset({
      ...GOOD,
      vendor: "旧厂商",
      match: ["glm-5.4"],
    });
    const updated = await updateModelPreset(created.id, GOOD);
    expect(updated.vendor).toBeUndefined();
    expect(updated.match).toEqual([]);
  });

  it("不合法的入参报 400 且不落盘", async () => {
    await expect(createModelPreset({ name: "", limits: { context: 1 } })).rejects.toMatchObject({
      status: 400,
      message: "请填写预设名称",
    });
    await expect(createModelPreset({ name: "m", limits: {} })).rejects.toMatchObject({
      status: 400,
      message: "最大上下文必须是正整数",
    });
    await expect(
      updateModelPreset("missing", { name: "m", limits: { context: 1 } }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(readFile(getModelPresetsFilePath())).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("文件损坏时读取带回 readError，写入被拒绝且不覆盖原文件", async () => {
    await writeFile(getModelPresetsFilePath(), "{ not json", "utf8");
    const library = await readModelPresetLibrary();
    expect(library.exists).toBe(true);
    expect(library.presets).toEqual([]);
    expect(library.readError).toBeTruthy();
    await expect(createModelPreset(GOOD)).rejects.toMatchObject({ status: 500 });
    expect(await readFile(getModelPresetsFilePath(), "utf8")).toBe("{ not json");
  });

  it("版本过高的文件同样只读不写", async () => {
    await writeFile(
      getModelPresetsFilePath(),
      JSON.stringify({ version: 99, presets: [] }),
      "utf8",
    );
    expect((await readModelPresetLibrary()).readError).toMatch(/版本 99/);
    await expect(createModelPreset(GOOD)).rejects.toMatchObject({ status: 500 });
  });

  it("并发新建不会互相覆盖", async () => {
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        createModelPreset({ name: `m${index}`, limits: { context: 1 } }),
      ),
    );
    expect((await readModelPresetLibrary()).presets).toHaveLength(10);
  });

  it("导入：已有专属预设的跳过，只有通配规则命中的照常入库，同批重复只入一次", async () => {
    await createModelPreset({ name: "GLM-5.4", match: ["glm-5.4"], limits: { context: 1 } });
    await createModelPreset({ name: "GLM 泛规则", match: ["glm-*"], limits: { context: 1 } });
    const result = await importModelPresets([
      { modelId: "glm-5.4", preset: { name: "重复的", limits: { context: 1 } } },
      { modelId: "glm-5.5", preset: { name: "GLM-5.5", limits: { context: 2 } } },
      { modelId: "glm-5.5", preset: { name: "同批重复", limits: { context: 2 } } },
      { modelId: "kimi-k3", preset: { name: "Kimi K3", limits: { context: 3 } } },
    ]);
    expect(result.created.map((preset) => preset.name)).toEqual(["GLM-5.5", "Kimi K3"]);
    expect(result.skipped).toBe(2);
    expect((await readModelPresetLibrary()).presets.map((preset) => preset.name)).toEqual([
      "GLM-5.4",
      "GLM 泛规则",
      "GLM-5.5",
      "Kimi K3",
    ]);
  });

  it("导入整批校验：有一条不合法则整批不入", async () => {
    await expect(
      importModelPresets([
        { modelId: "a", preset: { name: "好的", limits: { context: 1 } } },
        { modelId: "b", preset: { name: "", limits: { context: 1 } } },
      ]),
    ).rejects.toMatchObject({ status: 400 });
    expect((await readModelPresetLibrary()).presets).toEqual([]);
    expect(await importModelPresets([])).toEqual({ created: [], skipped: 0 });
  });

  it("删除预设会把它在 harness 里的手动绑定一并摘掉", async () => {
    const preset = await createModelPreset(GOOD);
    await replaceModelPresetBindings("kcode", "stepcode", {
      "stepcode/glm-5.4": { mode: "manual", presetId: preset.id },
      "stepcode/other": { mode: "none" },
    });
    await replaceModelPresetBindings("kcode", "volc", {
      "volc/glm-5.4": { mode: "manual", presetId: preset.id },
    });
    expect(await deleteModelPreset(preset.id)).toBe(true);
    expect(await readModelPresetBindings("kcode")).toEqual({
      stepcode: { "stepcode/other": { mode: "none" } },
    });
  });
});

describe("model preset bindings", () => {
  it("按作用域整体替换，传空对象即清空该作用域", async () => {
    await replaceModelPresetBindings("kcode", "stepcode", { a: { mode: "none" } });
    await replaceModelPresetBindings("kcode", "volc", {
      b: { mode: "manual", presetId: "p" },
    });
    expect(await readModelPresetBindings("kcode")).toEqual({
      stepcode: { a: { mode: "none" } },
      volc: { b: { mode: "manual", presetId: "p" } },
    });
    expect(await readModelPresetBindings("codex")).toEqual({});
    await replaceModelPresetBindings("kcode", "stepcode", {});
    expect(await readModelPresetBindings("kcode")).toEqual({
      volc: { b: { mode: "manual", presetId: "p" } },
    });
  });

  it("绑定文件里的坏条目被丢弃，结构损坏时拒绝写入", async () => {
    await writeFile(
      getModelPresetBindingsFilePath(),
      JSON.stringify({
        version: 1,
        bindings: {
          kcode: { stepcode: { good: { mode: "none" }, bad: { mode: "auto" } } },
        },
      }),
      "utf8",
    );
    expect(await readModelPresetBindings("kcode")).toEqual({
      stepcode: { good: { mode: "none" } },
    });
    await writeFile(getModelPresetBindingsFilePath(), "[]", "utf8");
    await expect(replaceModelPresetBindings("kcode", "stepcode", {})).rejects.toMatchObject({
      status: 500,
    });
    expect(await readFile(getModelPresetBindingsFilePath(), "utf8")).toBe("[]");
  });
});

describe("importModelPresetsFromHarness", () => {
  it("把 Kimi Code 里的模型收拢成预设：凭证不进库，同名模型只入一次", async () => {
    await writeKcodeConfig(KCODE_CONFIG);
    const result = await importModelPresetsFromHarness("kcode");
    expect(result.created.map((preset) => preset.name)).toEqual(["Step 3", "other"]);
    expect(result.skipped).toBe(1);
    const library = await readModelPresetLibrary();
    const text = await readFile(getModelPresetsFilePath(), "utf8");
    expect(text).not.toContain("sk-step-secret");
    expect(text).not.toContain("sk-backup-secret");
    expect(result.created[0]).toMatchObject({
      enabled: true,
      match: ["step-3"],
      limits: { context: 262_144 },
      capabilities: { tools: true, input: [] },
      reasoning: {
        mode: "switchable",
        levels: ["low", "high"],
      },
    });
    // 入库的预设立刻能被同名模型按名称匹配到，再导入一次全部跳过。
    expect(resolveModelPreset(library.presets, "stepcode/step-3")?.preset.name).toBe("Step 3");
    expect(await importModelPresetsFromHarness("kcode")).toEqual({
      created: [],
      skipped: 3,
    });
  });

  it("Kimi Code 配置无法解析时报错，不产生半截预设", async () => {
    await writeKcodeConfig("default_model = [unterminated");
    await expect(importModelPresetsFromHarness("kcode")).rejects.toMatchObject({
      status: 500,
    });
    await expect(readFile(getModelPresetsFilePath())).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("未注册适配器的 harness 报 400", async () => {
    await expect(importModelPresetsFromHarness("codex")).rejects.toBeInstanceOf(
      ModelPresetError,
    );
    await expect(importModelPresetsFromHarness("codex")).rejects.toMatchObject({
      status: 400,
    });
  });
});
