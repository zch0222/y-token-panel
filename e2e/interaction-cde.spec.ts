import { expect, test, type Page } from "@playwright/test";
import { mockUsageApi } from "./fixtures";

const kcodeProviders = Array.from({ length: 10 }, (_, index) => ({
  id: `provider-${index + 1}`,
  official: false,
  provider: {
    type: "openai",
    base_url: `https://api-${index + 1}.example.com/v1`,
    has_api_key: true,
    api_key_masked: "sk-…1234",
  },
  models:
    index === 0
      ? {
          "acme/model-1": {
            model: "model-1",
            display_name: "Model One",
            max_context_size: 200_000,
            capabilities: ["tool_use"],
            provider: "provider-1",
          },
        }
      : {
          [`provider-${index + 1}/model-${index + 1}`]: {
            model: `model-${index + 1}`,
            max_context_size: 200_000,
            capabilities: ["tool_use"],
            provider: `provider-${index + 1}`,
          },
        },
}));

async function mockKcode(page: Page) {
  await page.route("**/api/harness/kcode", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            path: "C:\\Users\\demo\\.kimi-code\\config.toml",
            exists: true,
            defaultModel: "acme/model-1",
            currentProvider: "provider-1",
            providers: kcodeProviders,
          }),
        })
      : route.fulfill({ status: 405, contentType: "application/json", body: JSON.stringify({ error: "unexpected write" }) }),
  );
  await page.route("**/api/harness/kcode/raw", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ content: "[models]", exists: true }) }),
  );
  await page.route("**/api/harness/kcode/**", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true }) }),
  );
  await page.route("**/api/harness/model-presets", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ path: "model-presets.json", exists: true, presets: [] }) }),
  );
}

async function mockCloudStatus(page: Page) {
  await page.route("**/api/cloud/status", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        enabled: true,
        signedIn: false,
        state: "signed_out",
        login: { state: "idle" },
        pendingCount: 0,
        lastSuccessAt: null,
        lastLocalCommitAt: null,
        uploadProject: false,
        lastError: null,
      }),
    }),
  );
}

test("C1 手机价格目录标题独占一行，价格以卡片展示", async ({ page }) => {
  await mockUsageApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=pricing");

  const title = page.getByRole("heading", { name: "模型价格目录" });
  await expect(title).toBeVisible();
  const titleBox = await page.getByText("模型价格目录", { exact: true }).locator("..").boundingBox();
  const searchBox = await page.getByLabel("搜索模型价格").boundingBox();
  expect(titleBox!.width).toBeGreaterThan(300);
  expect(searchBox!.width).toBeGreaterThan(300);
  expect(searchBox!.y).toBeGreaterThan(titleBox!.y);

  await expect(page.getByRole("button", { name: "编辑 claude-sonnet-e2e" })).toBeVisible();
  await expect(page.locator("dt").filter({ hasText: "输入 / 1M" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("C2 手机日志搜索框独占一行，列与密度只在 md 以上显示", async ({ page }) => {
  await mockUsageApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=logs");

  const search = page.getByLabel("检索请求日志");
  await expect(search).toBeVisible();
  const searchBox = await search.locator("..").boundingBox();
  const statusBox = await page.getByRole("group", { name: "请求状态" }).boundingBox();
  expect(searchBox!.width).toBeGreaterThan(300);
  expect(searchBox!.y).toBeGreaterThan(statusBox!.y);
  await expect(page.getByRole("button", { name: "列与密度" })).toBeHidden();

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole("button", { name: "列与密度" })).toBeVisible();
});

test("C3 手机 Kimi Code 点选列表靠下供应商后滚到编辑区，原始配置在编辑区下方", async ({ page }) => {
  await mockUsageApi(page);
  await mockKcode(page);
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/?view=kcode");

  const target = page.locator("aside button").filter({ hasText: "provider-10" }).first();
  await target.scrollIntoViewIfNeeded();
  await target.click();

  const baseUrlLabel = page.locator("label").filter({ hasText: "接口地址" }).first();
  await expect(baseUrlLabel).toBeVisible();
  await expect.poll(async () => {
    const box = await baseUrlLabel.boundingBox();
    return box ? box.y + box.height : Infinity;
  }).toBeLessThan(690);
  const rawBox = await page.getByText("原始配置", { exact: true }).boundingBox();
  expect(rawBox!.y).toBeGreaterThan(300);
});

test("C4 手机更多面板提供账号与安装入口且不重复挂载，非底部标签页高亮更多", async ({ page }) => {
  await mockUsageApi(page);
  await mockCloudStatus(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=pricing");

  const more = page.getByRole("button", { name: "打开主导航" });
  await expect(more).toHaveClass(/text-primary/);
  await more.click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "登录账号" })).toBeVisible();
  const install = dialog.getByRole("button", { name: "安装应用" });
  await expect(install).toBeVisible();
  await expect(install).toContainText("安装应用");
  await expect(page.getByRole("button", { name: "安装应用" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "登录账号" })).toHaveCount(1);

  await page.keyboard.press("Escape");
  await page.goto("/?view=overview");
  await expect(page.getByRole("button", { name: "打开主导航" })).not.toHaveClass(/text-primary/);
});

test("D1/D2/D4 浅色语义色、焦点环与中英文等宽回退变量生效", async ({ page }) => {
  await mockUsageApi(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();

  const vars = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return {
      primary: style.getPropertyValue("--primary").trim(),
      accentForeground: style.getPropertyValue("--accent-foreground").trim(),
      success: style.getPropertyValue("--success").trim(),
      warning: style.getPropertyValue("--warning").trim(),
      danger: style.getPropertyValue("--danger").trim(),
      ring: style.getPropertyValue("--ring").trim(),
      mono: style.getPropertyValue("--font-mono"),
    };
  });
  expect(vars).toMatchObject({
    primary: "#0c76a8",
    accentForeground: "#0b719f",
    success: "#0e7e46",
    warning: "#a05f00",
    danger: "#c33838",
    ring: "#0c76a8",
  });
  expect(vars.mono).toContain("Noto Sans SC");

  const outline = await page.getByRole("button", { name: "用量设置" }).evaluate((el) => getComputedStyle(el).outlineColor);
  expect(outline).not.toBe("rgba(0, 0, 0, 0)");
});

test("D3/D5 键盘在模型行复制按钮按回车触发复制且不展开行，字段标签为 12px", async ({ page }) => {
  await mockUsageApi(page);
  await mockKcode(page);
  await page.goto("/?view=kcode");

  const row = page.locator('div[role="button"][aria-expanded]', { hasText: "acme/model-1" }).first();
  await expect(row).toHaveAttribute("aria-expanded", "false");

  await page.locator('button[aria-label="复制模型 acme/model-1"]').focus();
  await page.keyboard.press("Enter");

  await expect(page.locator('div[role="button"]', { hasText: "acme/model-1-copy" }).first()).toBeVisible();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("label").filter({ hasText: "别名键" }).first()).toHaveCSS("font-size", "12px");
});

test("E2/E4 设置补全 OpenCode 与 StepCode 环境变量；深色主题首屏直接生效且直达链接不闪总览", async ({ page }) => {
  await mockUsageApi(page);
  await mockKcode(page);
  await page.addInitScript(() => {
    localStorage.setItem("y-token-theme", "dark");
    (window as unknown as { __h1Texts: string[] }).__h1Texts = [];
    new MutationObserver(() => {
      document.querySelectorAll("h1").forEach((el) => {
        const store = (window as unknown as { __h1Texts: string[] }).__h1Texts;
        if (store[store.length - 1] !== el.textContent) store.push(el.textContent ?? "");
      });
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });

  await page.goto("/?view=kcode");
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(17, 18, 20)");
  const h1Texts = await page.evaluate(() => (window as unknown as { __h1Texts: string[] }).__h1Texts);
  expect(h1Texts).not.toContain("总览");

  await page.getByRole("button", { name: "用量设置" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/OPENCODE_DB 或 OPENCODE_DATA_DIR/)).toBeVisible();
  await expect(dialog.getByText(/STEP_CODING_AGENT_DIR 或 STEP_CODING_AGENT_SESSION_DIR/)).toBeVisible();
});

test("E3 断网 TypeError 显示中文提示并说明沿用上一次数据", async ({ page }) => {
  await mockUsageApi(page);
  let offline = false;
  await page.route("**/api/usage/**", (route) =>
    offline ? route.abort("internetdisconnected") : route.fallback(),
  );
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await expect(page.getByLabel("时间范围")).toBeVisible();

  offline = true;
  await page.getByLabel("时间范围").click();
  await page.getByRole("menuitem", { name: "近 7 天" }).click();

  const alert = page.getByRole("alert").filter({ hasText: "连不上本地服务，请确认 Y Token 仍在运行" });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("已保留上一份可用数据");
  await expect(page.getByLabel("时间范围")).toContainText("近 7 天");
});
