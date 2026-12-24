import { expect, test } from "@playwright/test";
import { mockUsageApi, pricingCatalog } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "nextjs-portal{display:none!important}";
      document.documentElement.appendChild(style);
    }, { once: true });
  });
});

test("总览以速度和首 Token 为先，筛选、趋势指标与深色模式生效", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "总览" })).toBeVisible();
  await expect(page.getByRole("region", { name: "输出速度" })).toContainText("tok/s");
  await expect(page.getByRole("region", { name: "首 Token P50" })).toBeVisible();
  await expect(page.getByRole("region", { name: "缓存命中率" })).toContainText("缓存读取");
  await expect(page.getByRole("region", { name: "总 Tokens" })).toContainText("38.8K");
  await expect(page.getByRole("region", { name: "估算费用" })).toBeVisible();
  await expect(page.getByRole("region", { name: "计费 Credits" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "按供应商" })).toContainText("DeepSeek");
  await expect(page.getByRole("region", { name: "按 Harness" })).toContainText("Claude Code");

  const performanceScale = page.getByLabel("性能趋势刻度");
  await expect(performanceScale).toContainText("自动 · 按小时");
  await expect(page.getByRole("region", { name: "用量趋势" })).toContainText("自动 · 按小时");
  await performanceScale.click();
  await page.getByRole("option", { name: "按分钟", exact: true }).click();
  await expect.poll(() => requests.some((url) =>
    url.pathname === "/api/usage/trend" &&
    url.searchParams.get("granularity") === "minute" &&
    url.searchParams.get("range") === "today",
  )).toBe(true);
  await expect(performanceScale).toContainText("按分钟");
  await expect(page).toHaveURL(/granularity=minute/);
  // 性能趋势的显式刻度不影响同一视图里的用量趋势。
  await expect(page.getByRole("region", { name: "用量趋势" })).toContainText("自动 · 按小时");
  const performanceRegion = page.getByRole("region", { name: "性能趋势" });
  await expect(performanceRegion).not.toContainText("正在加载");
  await expect(performanceRegion.locator(".recharts-wrapper").first()).toBeVisible();

  await page.getByLabel("Harness 筛选").first().click();
  await page.getByRole("option", { name: /DeepSeek Harness/ }).click();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/query" && url.searchParams.get("harness") === "dsh")).toBe(true);
  await page.getByRole("button", { name: "重置", exact: true }).click();

  await page.getByLabel("趋势指标").click();
  await page.getByRole("option", { name: "请求数", exact: true }).click();
  await expect(page.getByLabel("趋势指标")).toContainText("请求数");
  await page.getByRole("button", { name: "切换到深色模式" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: "切换到浅色模式" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);

  await page.getByLabel("时间范围").click();
  await page.getByRole("menuitem", { name: "近 7 天" }).click();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/query" && url.searchParams.get("range") === "7d")).toBe(true);
  await page.getByRole("button", { name: "重置", exact: true }).click();
  await expect(page.getByLabel("时间范围")).toContainText("今天");

  await page.getByLabel("时间范围").click();
  await page.getByRole("menuitem", { name: "自定义时间段" }).click();
  await expect(page.getByRole("dialog", { name: "选择统计时间" })).toBeVisible();
  await page.getByRole("group", { name: "时间精度" }).getByRole("button", { name: "分钟" }).click();
  await page.getByLabel("开始分钟").click();
  await page.getByRole("option", { name: "15 分" }).click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  expect(requests.some((url) => url.pathname === "/api/usage/query" && url.searchParams.get("range") === "custom")).toBe(false);

  await page.getByLabel("时间范围").click();
  await page.getByRole("menuitem", { name: "自定义时间段" }).click();
  await page.getByRole("group", { name: "时间精度" }).getByRole("button", { name: "分钟" }).click();
  await page.getByLabel("开始分钟").click();
  await page.getByRole("option", { name: "15 分" }).click();
  await page.getByLabel("开始小时").click();
  await page.getByRole("option", { name: "10 时" }).click();
  expect(requests.some((url) => url.pathname === "/api/usage/query" && url.searchParams.get("range") === "custom")).toBe(false);
  await page.getByRole("button", { name: "应用时间" }).click();
  await expect(page.getByLabel("时间范围")).toContainText("10:15–23:59");
  await expect.poll(() => requests.filter((url) => url.pathname === "/api/usage/query" && url.searchParams.get("range") === "custom").length).toBe(1);
  const customQuery = requests.filter((url) => url.pathname === "/api/usage/query" && url.searchParams.get("range") === "custom").at(-1);
  expect(Number(customQuery?.searchParams.get("end"))).toBe(new Date(new Date().setHours(23, 59, 59, 999)).getTime());
});

test("请求日志全量排序、分页、局部筛选、详情和导出共用条件", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/");
  await page.getByRole("button", { name: "请求日志", exact: true }).first().click();

  await expect(page.getByRole("heading", { name: "请求日志" })).toBeVisible();
  await expect(page.getByRole("button", { name: "首字 排序" })).toBeVisible();
  const harnessFilter = page.getByLabel("Harness 筛选").first();
  await expect(harnessFilter).toContainText("全部 Harness");
  await harnessFilter.click();
  await expect(page.getByRole("option", { name: /^CodeBuddy/ })).toBeEnabled();
  await expect(page.getByRole("option", { name: /DeepSeek Harness/ })).toContainText("13");
  await page.keyboard.press("Escape");
  await expect(page.locator("tbody tr")).toHaveCount(20);
  await expect(page.getByRole("heading", { name: "日志结果 25 条" })).toBeVisible();
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(5);
  await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "成本 / Credits 排序" }).click();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("sort") === "costUsd" && url.searchParams.get("order") === "desc" && url.searchParams.get("page") === "0")).toBe(true);
  await expect(page.locator("tbody tr")).toHaveCount(20);
  await page.getByRole("button", { name: "成本 / Credits 排序" }).click();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("sort") === "costUsd" && url.searchParams.get("order") === "asc")).toBe(true);

  await page.locator("tbody tr").first().focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText("request-2", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByLabel("检索请求日志").fill("request-2");
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("search") === "request-2")).toBe(true);
  await page.getByRole("button", { name: "成功", exact: true }).click();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("status") === "success")).toBe(true);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: /导出 CSV/ }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("usage-e2e.csv");
  const exported = requests.find((url) => url.pathname === "/api/usage/export" && url.searchParams.get("search") === "request-2");
  expect(exported?.searchParams.get("status")).toBe("success");
  expect(exported?.searchParams.get("sort")).toBe("costUsd");
  expect(exported?.searchParams.get("order")).toBe("asc");
});

test("速度与首字列在窄屏下始终展示", async ({ page }) => {
  await mockUsageApi(page);
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto("/?view=logs");
  await expect(page.getByRole("button", { name: "速度 排序" })).toBeVisible();
  await expect(page.getByRole("button", { name: "首字 排序" })).toBeVisible();
  await page.getByRole("button", { name: "列与密度" }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "速度" })).toHaveCount(0);
  await expect(page.getByRole("menuitemcheckbox", { name: "首字" })).toHaveCount(0);
});

test("性能页切换维度并展示排行和样本表格", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/?view=performance&range=7d");
  await expect(page.getByRole("heading", { name: "性能", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "模型", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "输出速度排行" })).toContainText("kimi-k3.1-pro");
  await expect(page.getByRole("region", { name: "首 Token 排行" })).toBeVisible();
  await expect(page.getByRole("region", { name: "性能分组表" })).toContainText("速度样本");

  const scale = page.getByLabel("性能趋势刻度");
  await expect(scale).toContainText("自动 · 按日期");
  await scale.click();
  await page.getByRole("option", { name: "按小时", exact: true }).click();
  await expect.poll(() => requests.some((url) =>
    url.pathname === "/api/usage/trend" &&
    url.searchParams.get("granularity") === "hour" &&
    url.searchParams.get("range") === "7d",
  )).toBe(true);
  await expect(scale).toContainText("按小时");
  await expect(page).toHaveURL(/granularity=hour/);

  await page.getByRole("tab", { name: "Harness", exact: true }).click();
  await expect(page).toHaveURL(/view=performance/);
  await expect(page).toHaveURL(/dimension=harness/);
  await expect(page).toHaveURL(/granularity=hour/);
  await expect(page.getByRole("region", { name: "输出速度排行" })).toContainText("DeepSeek Harness");
  const firstLogs = page.getByRole("region", { name: "性能分组表" }).getByRole("button", { name: "日志" }).first();
  await firstLogs.click();
  await expect(page.getByRole("heading", { name: "请求日志" })).toBeVisible();
});

test("Token 页按供应商和 Harness 拆分，日历可下钻当日日志", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/?view=tokens&range=7d");
  await expect(page.getByRole("heading", { name: "Token 用量" })).toBeVisible();
  await expect(page.getByRole("region", { name: "供应商占比" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Token 构成" })).toBeVisible();
  await expect(page.getByRole("region", { name: "供应商 × Harness" })).toBeVisible();

  await page.getByRole("tab", { name: "Harness", exact: true }).click();
  await expect(page.getByRole("region", { name: "Harness × 供应商" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Credits 排序" })).toBeVisible();

  await page.getByRole("tab", { name: "日历", exact: true }).click();
  await expect(page.getByText("全部历史 · 日历浏览")).toBeVisible();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/stats" && url.searchParams.get("range") === "all")).toBe(true);
  await page.getByRole("button", { name: "选择 2026-11-09" }).click();
  await page.getByRole("button", { name: "查看当日日志" }).click();
  await expect(page.getByRole("heading", { name: "请求日志" })).toBeVisible();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("range") === "custom" && url.searchParams.get("start") === String(new Date("2026-11-09T00:00:00").getTime()))).toBe(true);
});

test("模型页展示费用构成、目录单价和未定价模型", async ({ page }) => {
  await mockUsageApi(page);
  await page.goto("/?view=models&range=7d");
  await expect(page.getByRole("heading", { name: "模型与价格" })).toBeVisible();
  await expect(page.getByRole("region", { name: "估算费用" })).toBeVisible();
  await expect(page.getByRole("region", { name: "缓存命中率", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "每百万 Tokens 均价" })).toBeVisible();
  await expect(page.getByRole("region", { name: "费用构成" })).toBeVisible();
  await expect(page.getByRole("region", { name: "模型缓存命中率排行" })).toBeVisible();
  const table = page.getByRole("region", { name: "模型用量与价格" });
  await expect(table).toContainText("$3 / $15");
  await expect(table).toContainText("未定价");
});

test("未定价模型可绑定已有价格并刷新用量统计", async ({ page }) => {
  const requests = await mockUsageApi(page);
  let modelBindings: Array<{ modelId: string; targetModelId: string }> = [];
  let posted: unknown;
  await page.route("**/api/pricing", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ...pricingCatalog, modelBindings }),
  }));
  await page.route("**/api/pricing/bindings", async (route) => {
    posted = route.request().postDataJSON();
    modelBindings = [posted as { modelId: string; targetModelId: string }];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ binding: modelBindings[0], recalculated: 13 }),
    });
  });

  await page.goto("/?view=models&range=7d");
  const table = page.getByRole("region", { name: "模型用量与价格" });
  await expect(table.getByRole("button", { name: "为 kimi-k3.1-pro 绑定价格" })).toBeVisible();
  const initialViewRequests = requests.filter((url) => url.pathname === "/api/usage/query").length;
  await table.getByRole("button", { name: "为 kimi-k3.1-pro 绑定价格" }).click();
  const dialog = page.getByRole("dialog", { name: "绑定模型价格" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("搜索价格模型").fill("Claude");
  await dialog.getByLabel("目标价格模型").selectOption("claude-sonnet-e2e");
  await expect(dialog).toContainText("输入 $3 / 1M");
  await dialog.getByRole("button", { name: "保存绑定" }).click();

  await expect(dialog).toHaveCount(0);
  expect(posted).toEqual({ modelId: "kimi-k3.1-pro", targetModelId: "claude-sonnet-e2e" });
  await expect(table.getByRole("button", { name: "修改 kimi-k3.1-pro 的价格绑定" })).toBeVisible();
  const boundRow = table.getByRole("row").filter({ hasText: "kimi-k3.1-pro" });
  await expect(boundRow.getByText("$3 / $15", { exact: true })).toBeVisible();
  await expect.poll(() => requests.filter((url) => url.pathname === "/api/usage/query").length).toBeGreaterThan(initialViewRequests);
});

test("会话列表展示 KPI 与表格，点击会话进入详情并可返回", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/?view=sessions&range=all");

  await expect(page.getByRole("heading", { name: "会话", exact: true })).toBeVisible();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/sessions")).toBe(true);
  await expect(page.getByRole("region", { name: "会话数" })).toContainText("2");
  await expect(page.getByRole("region", { name: "会话缓存命中率分布" })).toBeVisible();
  await expect(page.getByRole("region", { name: "会话列表" })).toContainText("session-1");

  await page.getByRole("row", { name: "打开会话 session-1 详情" }).click();
  await expect(page.getByRole("heading", { name: "会话详情" })).toBeVisible();
  await expect(page.getByRole("region", { name: "缓存命中率", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "逐请求 Token 构成与缓存命中率" })).toBeVisible();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("session") === "session-1")).toBe(true);

  await page.getByRole("button", { name: "返回会话列表" }).first().click();
  await expect(page.getByRole("heading", { name: "会话", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "会话列表" })).toBeVisible();
});

test("旧分析 URL 映射到新的 Token 供应商页", async ({ page }) => {
  await mockUsageApi(page);
  await page.goto("/?view=analysis&dimension=provider");
  await expect(page.getByRole("heading", { name: "Token 用量" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "供应商", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("390px 移动端使用 KPI 2×2、日志卡片和草稿筛选面板", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await expect(page.getByRole("region", { name: "输出速度" })).toBeVisible();
  const costKpi = page.getByRole("region", { name: "估算费用" });
  await expect(costKpi).toHaveClass(/col-span-2/);
  const kpiGrid = costKpi.locator("xpath=..");
  await expect(kpiGrid).toHaveClass(/grid-cols-2/);
  await expect(kpiGrid.locator("> section")).toHaveCount(5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "筛选统计范围" });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel("Harness 筛选").click();
  await page.getByRole("option", { name: "Claude Code" }).click();
  expect(requests.some((url) => url.pathname === "/api/usage/query" && url.searchParams.get("harness") === "claude")).toBe(false);
  await sheet.getByRole("button", { name: "应用筛选" }).click();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/query" && url.searchParams.get("harness") === "claude")).toBe(true);

  await page.getByRole("button", { name: "日志", exact: true }).click();
  await expect(page.locator("tbody")).toBeHidden();
  await page.getByLabel("日志排序字段").click();
  await page.getByRole("option", { name: "估算成本", exact: true }).click();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("sort") === "costUsd")).toBe(true);
  await page.getByRole("button", { name: /claude-sonnet-e2e/ }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await page.goto("/?view=models");
  await expect(page.getByRole("heading", { name: "模型与价格" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("日志查询失败保留错误状态，重试后恢复记录", async ({ page }) => {
  let failRecords = true;
  await mockUsageApi(page, { failRecords: () => failRecords });
  await page.goto("/?view=logs");

  const errorAlert = page.getByRole("alert").filter({ hasText: "读取请求日志失败" });
  await expect(errorAlert).toBeVisible();
  await expect(page.getByText("请求日志加载失败", { exact: true })).toBeVisible();
  failRecords = false;
  await page.getByRole("button", { name: "重试" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(20);
  await expect(errorAlert).toHaveCount(0);
});

test("快速关闭并重开详情时，旧的慢响应不会覆盖新记录", async ({ page }) => {
  await mockUsageApi(page, { detailDelay: (id) => (id === "record-25" ? 500 : 20) });
  await page.goto("/?view=logs");

  await page.locator("tbody tr").first().click();
  await expect(page.getByText("request-25", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("tbody tr").nth(1).click();
  await expect(page.getByText("request-24", { exact: true })).toBeVisible();
  await page.waitForTimeout(650);
  await expect(page.getByText("request-24", { exact: true })).toBeVisible();
  await expect(page.getByText("request-25", { exact: true })).toHaveCount(0);
});
