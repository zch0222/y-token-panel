import { expect, test, type Page } from "@playwright/test";
import { mockUsageApi } from "./fixtures";

const kcodeView = {
  path: "C:\\Users\\demo\\.kimi-code\\config.toml",
  exists: true,
  defaultModel: "acme/model-1",
  currentProvider: "acme",
  providers: [
    {
      id: "acme",
      official: false,
      provider: {
        type: "openai",
        base_url: "https://api.example.com/v1",
        has_api_key: true,
        api_key_masked: "sk-…1234",
      },
      models: {
        "acme/model-1": {
          model: "model-1",
          display_name: "Model One",
          max_context_size: 1_048_576,
          capabilities: ["tool_use", "thinking", "image_in"],
          support_efforts: ["low", "high"],
          default_effort: "high",
          provider: "acme",
          has_api_key: true,
          api_key_masked: "sk-…1234",
        },
      },
    },
  ],
};

const preset = {
  id: "preset-1",
  name: "K3 Pro",
  enabled: true,
  match: [],
  limits: { context: 200_000 },
  capabilities: { tools: true, input: [] },
  reasoning: { mode: "none", levels: [] },
  createdAt: 1,
  updatedAt: 1,
};

async function mockHarnessApis(page: Page) {
  await page.route("**/api/harness/kcode", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ contentType: "application/json", body: JSON.stringify(kcodeView) })
      : route.fulfill({ status: 405, contentType: "application/json", body: JSON.stringify({ error: "unexpected write" }) }),
  );
  await page.route("**/api/harness/kcode/**", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true }) }),
  );
  await page.route("**/api/harness/model-presets", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ path: "model-presets.json", exists: true, presets: [preset] }) }),
  );
  await page.route("**/api/harness/dsh", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ harness: "dsh", profile: "default", path: "cordis.patch.yml", exists: true, providers: [] }),
    }),
  );
  await page.route("**/api/harness/dsh/**", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ content: "", exists: false }) }),
  );
}

test("A1 Kimi Code 改到一半切去总览再回来草稿保留，未保存时拦截离开页面", async ({ page }) => {
  await mockUsageApi(page);
  await mockHarnessApis(page);
  await page.goto("/?view=kcode");

  const baseUrlInput = page.getByPlaceholder("https://api.example.com/v1");
  await expect(baseUrlInput).toHaveValue("https://api.example.com/v1");
  await baseUrlInput.fill("https://draft.example.com/v2");

  const beforeUnloadPrevented = await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(beforeUnloadPrevented).toBe(true);

  const sidebar = page.locator("aside");
  await sidebar.getByRole("button", { name: "总览", exact: true }).click();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await sidebar.getByRole("button", { name: "Kimi Code", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Kimi Code 配置" })).toBeVisible();
  await expect(baseUrlInput).toHaveValue("https://draft.example.com/v2");
});

test("A1 DeepSeek Harness 新建时切换自定义/目录类型保留各自草稿", async ({ page }) => {
  await mockUsageApi(page);
  await mockHarnessApis(page);
  await page.goto("/?view=dsh");

  await page.getByRole("button", { name: "新建第一个供应商" }).click();
  const idInput = page.getByPlaceholder("acme-gateway");
  await idInput.fill("my-custom-provider");
  await page.getByRole("button", { name: "内置目录提供商" }).click();
  await expect(page.getByPlaceholder("acme-gateway")).toHaveCount(0);
  await page.getByRole("button", { name: "自定义模型 API" }).click();
  await expect(page.getByPlaceholder("acme-gateway")).toHaveValue("my-custom-provider");
});

test("A2 从会话详情切到总览恢复筛选栏，点会话导航回到列表", async ({ page }) => {
  await mockUsageApi(page);
  await mockHarnessApis(page);
  await page.goto("/?view=sessions&sessionHarness=dsh&session=session-1");
  await expect(page.getByRole("heading", { name: "会话详情" })).toBeVisible();

  const sidebar = page.locator("aside");
  await sidebar.getByRole("button", { name: "总览", exact: true }).click();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await expect(page.getByLabel("时间范围")).toBeVisible();
  await expect(page).toHaveURL(/view=overview/);
  await expect(page).not.toHaveURL(/session=/);

  await page.goto("/?view=sessions&sessionHarness=dsh&session=session-1");
  await expect(page.getByRole("heading", { name: "会话详情" })).toBeVisible();
  await sidebar.getByRole("button", { name: "会话", exact: true }).click();
  await expect(page.getByRole("region", { name: "会话列表" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "会话", exact: true })).toBeVisible();
});

test("A3/A4 价格保存失败在弹窗内报错，成功提示补算并触发用量重查", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await mockHarnessApis(page);
  let failSave = true;
  await page.route("**/api/pricing", (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({
        status: failSave ? 400 : 200,
        contentType: "application/json",
        body: JSON.stringify(failSave ? { error: "价格必须是非负数字" } : { ok: true }),
      });
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        models: [{
          modelId: "model-1",
          displayName: "Model One",
          inputCostPerMillion: "1",
          outputCostPerMillion: "2",
          cacheReadCostPerMillion: "0.1",
          cacheCreationCostPerMillion: "0.2",
        }],
        sync: { autoSyncEnabled: false, includeCommonModels: true },
        configPath: "pricing.json",
      }),
    });
  });

  await page.goto("/?view=pricing");
  await page.getByRole("button", { name: "编辑" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑模型价格" });
  await expect(dialog).toBeVisible();
  for (const label of ["输入价格", "输出价格", "缓存读取价格", "缓存写入价格"]) {
    await expect(dialog.getByLabel(label)).toHaveAttribute("inputmode", "decimal");
  }
  await dialog.getByLabel("输入价格").fill("abc");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("价格必须是非负数字");

  failSave = false;
  const viewFetchesBefore = requests.filter((url) => url.pathname === "/api/usage/query").length;
  await dialog.getByLabel("输入价格").fill("2");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("已保存。未定价的历史请求已按新价补算，之前算出成本的请求不变。")).toBeVisible();
  await expect.poll(() => requests.filter((url) => url.pathname === "/api/usage/query").length).toBeGreaterThan(viewFetchesBefore);
});

test("A8 思考档位用逗号键入可添加标签且移除按钮文案通用", async ({ page }) => {
  await mockUsageApi(page);
  await mockHarnessApis(page);
  await page.goto("/?view=kcode");

  await page.locator('[role="button"][aria-expanded]').filter({ hasText: "model-1" }).click();
  const tagInputField = page.getByPlaceholder("回车添加");
  await expect(tagInputField).toBeVisible();
  await tagInputField.pressSequentially("max,");
  await expect(tagInputField).toHaveValue("");
  await expect(page.getByRole("button", { name: "移除 max" })).toBeVisible();
});

test("A6 预设覆盖已有模型需二次确认并列出改动字段", async ({ page }) => {
  await mockUsageApi(page);
  await mockHarnessApis(page);
  const putBodies: unknown[] = [];
  await page.route("**/api/harness/kcode/providers/*/models", (route) => {
    putBodies.push(route.request().postDataJSON());
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });

  await page.goto("/?view=presets");
  await page.getByRole("button", { name: "直接写入" }).click();
  const modelIdInput = page.getByPlaceholder("这条模型在供应商那边的真实 ID");
  await modelIdInput.fill("model-1");

  const overwriteButton = page.getByRole("button", { name: "覆盖已有模型…" });
  await expect(overwriteButton).toBeVisible();
  await overwriteButton.click();

  await expect(page.getByText("确认覆盖")).toBeVisible();
  await expect(page.getByText("1048576")).toBeVisible();
  expect(putBodies).toHaveLength(0);

  await page.getByRole("button", { name: "确认覆盖", exact: true }).click();
  await expect.poll(() => putBodies.length).toBe(1);
});

test("A7 日志翻页后搜索关键词会回到第一页", async ({ page }) => {
  await mockUsageApi(page);
  await mockHarnessApis(page);
  await page.goto("/?view=logs&page=1");
  await expect(page.getByLabel("检索请求日志")).toBeVisible();
  await page.getByLabel("检索请求日志").fill("sonnet");
  await expect(page).not.toHaveURL(/[?&]page=/);
});

test("A9/A10 手机自定义时间无需单独应用时间，小时精度统计到 59:59.999", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await mockHarnessApis(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "筛选", exact: true }).click();

  const sheet = page.getByRole("dialog", { name: "筛选统计范围" });
  await sheet.getByLabel("移动端时间范围").click();
  await page.getByRole("option", { name: "自定义时间段" }).click();
  await expect(sheet.getByRole("button", { name: "应用时间" })).toHaveCount(0);

  await sheet.getByLabel("开始日期").fill("2026-11-01");
  await sheet.getByLabel("结束日期").fill("2026-11-01");
  await sheet.getByLabel("开始小时").click();
  await page.getByRole("option", { name: "09 时" }).click();
  await sheet.getByLabel("结束小时").click();
  await page.getByRole("option", { name: "18 时" }).click();

  await expect(sheet.getByRole("button", { name: "应用筛选" })).toBeEnabled();
  await sheet.getByRole("button", { name: "应用筛选" }).click();
  await expect(sheet).toBeHidden();

  await expect.poll(() => requests.some((url) =>
    url.pathname === "/api/usage/query" &&
    url.searchParams.get("range") === "custom" &&
    url.searchParams.get("start") === String(new Date(2026, 10, 1, 9, 0, 0, 0).getTime()) &&
    url.searchParams.get("end") === String(new Date(2026, 10, 1, 18, 59, 59, 999).getTime()),
  )).toBe(true);
});
