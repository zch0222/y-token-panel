import { expect, test, type Page } from "@playwright/test";
import { mockUsageApi, usageView } from "./fixtures";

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
          capabilities: ["tool_use"],
          provider: "acme",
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
  await page.route("**/api/harness/model-presets/**", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ preset }) }),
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

test("B1/B7 分页、排序不跳回顶部，离屏列表翻页后滚回列表顶部，排序图标常显", async ({ page }) => {
  await mockUsageApi(page);
  await page.setViewportSize({ width: 1440, height: 420 });
  await page.goto("/?view=logs");

  const section = page.getByRole("region", { name: "请求日志列表" });
  const sortButton = page.getByRole("button", { name: "成本 / Credits 排序" });
  await expect(sortButton.locator("svg")).toHaveClass(/opacity-40/);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => section.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(0);
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
  await expect.poll(() => section.evaluate((el) => Math.abs(Math.round(el.getBoundingClientRect().top)))).toBeLessThan(30);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await sortButton.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
});

test("B1 从会话列表进入详情后返回使用浏览器后退并恢复原滚动位置", async ({ page }) => {
  await mockUsageApi(page);
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto("/?view=sessions&range=all");

  const list = page.getByRole("region", { name: "会话列表" });
  await expect(list).toContainText("session-1");
  await list.evaluate((el) => el.scrollIntoView({ block: "start" }));
  const savedY = await page.evaluate(() => window.scrollY);
  expect(savedY).toBeGreaterThan(100);

  await page.getByRole("row", { name: "打开会话 session-1 详情" }).click();
  await expect(page.getByRole("heading", { name: "会话详情" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.getByRole("button", { name: "返回会话列表" }).first().click();
  await expect(list).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(savedY - 80);
});

test("B4 下钻日志清空旧状态与搜索词，当日日志离开后恢复原时间范围", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/?view=logs");
  await page.getByRole("button", { name: "失败", exact: true }).click();
  await page.getByLabel("检索请求日志").fill("sonnet");
  await expect(page).toHaveURL(/status=error/);

  const sidebar = page.locator("aside").first();
  await sidebar.getByRole("link", { name: "模型与价格", exact: true }).click();
  const modelTable = page.getByRole("region", { name: "模型用量与价格" });
  await modelTable.getByRole("button", { name: "日志", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "请求日志" })).toBeVisible();
  await expect(page.getByLabel("检索请求日志")).toHaveValue("");
  await expect(page).not.toHaveURL(/status=error/);
  await expect.poll(() => {
    const last = requests.filter((url) => url.pathname === "/api/usage/records").at(-1);
    return Boolean(last && !last.searchParams.get("status") && !last.searchParams.get("search"));
  }).toBe(true);

  await page.goto("/?view=tokens&range=7d&tab=calendar");
  await expect(page.getByText("40 条请求", { exact: true })).toBeVisible();
  const dayButton = page.getByRole("button", { name: "选择 2026-11-09", exact: true });
  await dayButton.click();
  await expect(dayButton).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "查看当日日志" }).click();
  await expect(page.getByRole("heading", { name: "请求日志" })).toBeVisible();
  await expect(page).toHaveURL(/range=custom/);

  await sidebar.getByRole("link", { name: "Token 用量", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Token 用量" })).toBeVisible();
  await expect(page).toHaveURL(/range=7d/);
  await expect(page).not.toHaveURL(/range=custom/);
  await expect(page.getByRole("button", { name: "选择 2026-11-09", exact: true })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "月视图", exact: true }).click();
  await sidebar.getByRole("link", { name: "总览", exact: true }).click();
  await sidebar.getByRole("link", { name: "Token 用量", exact: true }).click();
  await expect(page.getByRole("button", { name: "月视图", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("B8 立即同步只在数据页显示", async ({ page }) => {
  await mockUsageApi(page);
  await page.goto("/");
  const sync = page.getByRole("button", { name: "同步数据" });
  await expect(sync).toBeVisible();
  const sidebar = page.locator("aside").first();
  for (const name of ["价格目录", "余额查询", "模型预设", "Kimi Code", "DeepSeek Harness"]) {
    await sidebar.getByRole("link", { name, exact: true }).click();
    await expect(sync).toHaveCount(0);
  }
  await sidebar.getByRole("link", { name: "总览", exact: true }).click();
  await expect(sync).toBeVisible();
});

test("B9 导航使用链接 href，普通点击原地切换，修饰键点击不覆盖当前页", async ({ page }) => {
  await mockUsageApi(page);
  await page.goto("/");
  const link = page.locator("aside").first().getByRole("link", { name: "请求日志", exact: true });
  await expect(link).toHaveAttribute("href", /view=logs/);
  const popupPromise = page.context().waitForEvent("page");
  await link.click({ modifiers: ["Control"] });
  const popup = await popupPromise;
  await popup.close();
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();

  await link.click();
  await expect(page.getByRole("heading", { name: "请求日志" })).toBeVisible();
});

test("B3 首次无来源显示引导且隐藏空指标卡，已见来源消失才提示且可关闭", async ({ page }) => {
  await mockUsageApi(page);
  const customSources = [
    { harness: "dsh", scannedFiles: 0, skippedFiles: 0, source: "~/.dsh/sessions", sourceAvailable: true, recordCount: 10 },
    { harness: "pidesktop", scannedFiles: 0, skippedFiles: 0, source: "~/.pi-desktop/sessions", sourceAvailable: false, recordCount: 0 },
    { harness: "kcode", scannedFiles: 0, skippedFiles: 0, source: "~/.kimi-code/sessions", sourceAvailable: false, recordCount: 0 },
    { harness: "codex", scannedFiles: 0, skippedFiles: 0, source: "~/.codex/sessions", sourceAvailable: false, recordCount: 0 },
  ];
  let sources = customSources.map((source) => ({ ...source, sourceAvailable: false }));
  await page.route("**/api/usage/query**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ...usageView, sources, summary: { ...usageView.summary, requests: 0, unpricedRequests: 0 } }),
  }));
  await page.goto("/");
  await expect(page.getByRole("region", { name: "数据源引导" })).toBeVisible();
  await expect(page.getByRole("region", { name: "输出速度" })).toHaveCount(0);
  await expect(page.getByText(/未找到 .* 的数据目录/)).toHaveCount(0);
  await page.getByRole("button", { name: "检查数据源", exact: true }).last().click();
  await expect(page.getByRole("dialog", { name: "用量设置" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.evaluate(() => localStorage.setItem("y-token-seen-sources", JSON.stringify(["pidesktop", "kcode"])));
  sources = customSources;
  await page.goto("/");
  const banner = page.getByText(/未找到 .* 的数据目录/);
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Pi Desktop");
  await expect(banner).toContainText("KCode");
  await expect(banner).not.toContainText("pidesktop");
  await expect(banner).not.toContainText("Codex");
  await page.getByRole("button", { name: "关闭数据源提示" }).click();
  await expect(banner).toHaveCount(0);
});

test("B2 保存失败原因显示在底部保存栏内并位于可视区域", async ({ page }) => {
  await mockUsageApi(page);
  await mockHarnessApis(page);
  await page.route("**/api/harness/kcode/providers/acme", (route) => {
    if (route.request().method() === "PATCH") {
      return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "模拟失败：base_url 无法连接" }) });
    }
    return route.fallback();
  });
  await page.goto("/?view=kcode");
  await page.getByPlaceholder("https://api.example.com/v1").fill("https://bad.example.com/v1");
  await page.getByRole("button", { name: "保存更改", exact: true }).click();
  const alert = page.getByRole("alert").filter({ hasText: "模拟失败：base_url 无法连接" });
  await expect(alert).toBeVisible();
  const box = await alert.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThan(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);

  await page.goto("/?view=dsh");
  await page.getByRole("button", { name: "新建第一个供应商" }).click();
  await page.getByPlaceholder("acme-gateway").fill("acme-gateway");
  await page.getByPlaceholder("https://gateway.example/v1").first().fill("not-a-url");
  await page.getByRole("button", { name: "创建并写入配置", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Base URL 必须是有效的 HTTP(S) 地址" })).toBeVisible();
});

test("B6 空新建不误报未保存，有内容取消先确认，目录初始值不算脏", async ({ page }) => {
  await mockUsageApi(page);
  await mockHarnessApis(page);

  await page.goto("/?view=kcode");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  await page.locator("main aside").first().getByRole("button").filter({ hasText: "acme" }).first().click();
  await expect(page.getByText("当前更改尚未保存，确定放弃并切换到")).toHaveCount(0);
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const urlInput = page.getByPlaceholder("https://api.example.com/v1");
  await urlInput.fill("https://draft-filled.example/v1");
  await page.getByRole("button", { name: "取消", exact: true }).last().click();
  await expect(page.getByText("当前填写的内容尚未保存，确定放弃并取消新建吗？")).toBeVisible();
  await page.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(urlInput).toHaveValue("https://draft-filled.example/v1");
  await page.getByRole("button", { name: "取消", exact: true }).last().click();
  await page.getByRole("button", { name: "放弃并取消", exact: true }).click();
  await expect(page.getByPlaceholder("https://api.example.com/v1")).toHaveValue("https://api.example.com/v1");

  await page.goto("/?view=dsh");
  await page.getByRole("button", { name: "新建第一个供应商" }).click();
  await page.getByRole("button", { name: "内置目录提供商", exact: true }).click();
  await expect(page.getByText("当前填写的内容尚未保存，确定放弃并取消新建吗？")).toHaveCount(0);
  expect(await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(false);

  await page.goto("/?view=presets");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  await page.locator("main aside").first().getByRole("button").filter({ hasText: "K3 Pro" }).first().click();
  await expect(page.getByText("当前更改尚未保存，确定放弃并切换到")).toHaveCount(0);
  await page.getByRole("button", { name: "新增", exact: true }).click();
  await page.getByPlaceholder("如 GLM-5.4", { exact: true }).fill("未保存的新预设");
  await page.getByRole("button", { name: "取消", exact: true }).last().click();
  await expect(page.getByText("当前填写的内容尚未保存，确定放弃并取消新建吗？")).toBeVisible();
  await page.getByRole("button", { name: "放弃并取消", exact: true }).click();
  await expect(page.getByPlaceholder("如 GLM-5.4", { exact: true })).toHaveValue("K3 Pro");
});

test("B6 价格和余额弹窗点击遮罩不关闭，Esc 仍可关闭", async ({ page }) => {
  await mockUsageApi(page);
  await page.route("**/api/balance/providers", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ providers: [], cache: {}, storePath: "/tmp/balance.json" }) }),
  );

  await page.goto("/?view=pricing");
  await page.getByRole("button", { name: "新增价格", exact: true }).click();
  const pricingDialog = page.getByRole("dialog", { name: "新增模型价格" });
  await pricingDialog.getByLabel("模型 ID").fill("keep/model");
  await page.mouse.click(4, 4);
  await expect(pricingDialog).toBeVisible();
  await expect(pricingDialog.getByLabel("模型 ID")).toHaveValue("keep/model");
  await page.keyboard.press("Escape");
  await expect(pricingDialog).toBeHidden();

  await page.goto("/");
  await page.getByRole("link", { name: "余额查询", exact: true }).click();
  await page.getByRole("button", { name: "添加第一个供应商" }).click();
  await page.getByRole("button", { name: "自定义供应商", exact: true }).click();
  const balanceDialog = page.getByRole("dialog", { name: "添加供应商" });
  await balanceDialog.getByLabel("名称", { exact: true }).fill("保留的余额供应商");
  await page.mouse.click(4, 4);
  await expect(balanceDialog).toBeVisible();
  await expect(balanceDialog.getByLabel("名称", { exact: true })).toHaveValue("保留的余额供应商");
  await page.keyboard.press("Escape");
  await expect(balanceDialog).toBeHidden();
});
