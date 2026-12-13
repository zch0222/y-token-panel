import { expect, test } from "@playwright/test";
import { mockUsageApi } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "nextjs-portal{display:none!important}";
      document.documentElement.appendChild(style);
    }, { once: true });
  });
});

test("桌面概览使用同范围数据，自定义时间只在应用后查询", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "用量概览" })).toBeVisible();
  const requestsCard = page.getByRole("region", { name: "请求数" });
  await expect(requestsCard).toContainText("25");
  await expect(page.getByRole("button", { name: /^总请求数/ })).toHaveCount(0);
  await expect(requestsCard.getByRole("button", { name: /排序/ })).toHaveCount(0);
  const sources = page.getByRole("region", { name: "来源排行" });
  await expect(sources).toContainText("DeepSeek Harness");
  await expect(sources).toContainText("13");
  await expect(sources).toContainText("Claude Code");
  await expect(sources).toContainText("12");
  await expect(sources).not.toContainText("1,300");
  const harnessCards = page.getByRole("region", { name: "Harness 来源筛选" });
  const dshCard = harnessCards.getByRole("button", { name: /DeepSeek Harness/ });
  await expect(harnessCards.getByRole("button", { name: /CodeBuddy/ })).toBeEnabled();
  await expect(dshCard).toContainText("13");
  await dshCard.click();
  await expect(dshCard).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/query" && url.searchParams.get("harness") === "dsh")).toBe(true);
  await page.getByRole("button", { name: "重置", exact: true }).click();

  await page.getByLabel("趋势指标").click();
  await page.getByRole("option", { name: "请求数", exact: true }).click();
  await expect(page.getByLabel("趋势指标")).toContainText("请求数");
  await requestsCard.click();
  await expect(page.getByLabel("趋势指标")).toContainText("请求数");
  await page.getByRole("button", { name: "面积图" }).click();
  await expect(page.getByRole("button", { name: "面积图" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "切换到深色模式" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("button", { name: "切换到浅色模式" })).toBeVisible();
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
  await expect(page.getByLabel("时间范围")).toContainText("10:15–23:00");
  await expect.poll(() => requests.filter((url) => url.pathname === "/api/usage/query" && url.searchParams.get("range") === "custom").length).toBe(1);
  const custom = requests.find((url) => url.pathname === "/api/usage/query" && url.searchParams.get("range") === "custom");
  const end = new Date(Number(custom?.searchParams.get("end")));
  expect(end.getSeconds()).toBe(59);
  expect(end.getMilliseconds()).toBe(999);
});

test("请求日志全量排序、分页、局部筛选、详情和导出共用条件", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/");
  await page.getByRole("button", { name: "请求日志", exact: true }).click();

  await expect(page.getByRole("heading", { name: "请求日志" })).toBeVisible();
  const harnessFilter = page.getByLabel("Harness 筛选");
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
  await expect(page.getByRole("button", { name: "成本 / Credits 排序" }).locator("..")).toHaveAttribute("aria-sort", "descending");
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
  expect(exported).toBeDefined();
  expect(exported?.searchParams.get("status")).toBe("success");
  expect(exported?.searchParams.get("sort")).toBe("costUsd");
  expect(exported?.searchParams.get("order")).toBe("asc");
});

test("四维分析保留下钻条件，Harness 对比显式选择来源", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/");
  await page.getByRole("button", { name: "用量分析", exact: true }).click();

  await expect(page.getByRole("heading", { name: "用量分析" })).toBeVisible();
  await expect(page.getByRole("region", { name: "选中项摘要" })).toContainText("选择一行查看完整摘要");
  const modelRow = page.locator("tbody tr").filter({ hasText: "kimi-k3.1-pro" });
  await modelRow.click();
  const profile = page.getByRole("region", { name: "选中项摘要" });
  await expect(profile).toContainText("kimi-k3.1-pro");
  await expect(page.getByRole("heading", { name: "请求日志" })).toHaveCount(0);
  await modelRow.getByRole("button", { name: "查看日志" }).click();
  await expect(page.getByRole("heading", { name: "请求日志" })).toBeVisible();
  await expect(page.getByText("模型：kimi-k3.1-pro")).toBeVisible();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("model") === "kimi-k3.1-pro")).toBe(true);

  await page.getByRole("button", { name: "用量分析", exact: true }).click();
  await page.getByRole("tab", { name: "Harness", exact: true }).click();
  await page.getByRole("button", { name: "对比模式" }).click();
  await expect(page.getByText("手动选择两个来源后开始对比")).toBeVisible();
  await page.getByLabel("选择来源 A").click();
  await page.getByRole("option", { name: "DeepSeek Harness" }).click();
  await expect(page.getByRole("option", { name: "DeepSeek Harness" })).toHaveCount(0);
  await page.getByLabel("选择来源 B").click();
  await page.getByRole("option", { name: "Claude Code" }).click();
  await expect(page.getByRole("region", { name: "Harness 指标对比" })).toContainText("请求数");
  await page.getByRole("button", { name: "交换对比位置" }).click();
  await expect(page.getByLabel("选择来源 A")).toContainText("Claude Code");
});

test("日历独立浏览历史，跳当日日志后才创建自定义范围", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.goto("/");
  await page.getByRole("button", { name: "用量日历", exact: true }).click();

  await expect(page.getByRole("heading", { name: "用量日历" })).toBeVisible();
  await expect(page.getByText("全部历史 · 日历浏览")).toBeVisible();
  await expect(page.getByLabel("时间范围")).toHaveCount(0);
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/stats" && url.searchParams.get("range") === "all")).toBe(true);
  await page.getByRole("button", { name: "选择 2026-11-09" }).click();
  await expect(page.getByRole("heading", { name: /2026-11-09/ })).toBeVisible();
  await page.getByRole("button", { name: "查看当日日志" }).click();
  await expect(page.getByRole("heading", { name: "请求日志" })).toBeVisible();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("range") === "custom" && url.searchParams.get("start") === String(new Date("2026-11-09T00:00:00").getTime()))).toBe(true);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "用量日历" })).toBeVisible();
});

test("390px 移动端使用 KPI 2×2、日志卡片和草稿筛选面板", async ({ page }) => {
  const requests = await mockUsageApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await expect(page.getByRole("region", { name: "请求数" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "筛选统计范围" });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel("Harness 筛选").click();
  await page.getByRole("option", { name: "Claude Code" }).click();
  expect(requests.some((url) => url.pathname === "/api/usage/query" && url.searchParams.get("harness") === "claude")).toBe(false);
  await sheet.getByRole("button", { name: "应用筛选" }).click();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/query" && url.searchParams.get("harness") === "claude")).toBe(true);
  await expect(sheet).toHaveCount(0);

  await page.getByRole("button", { name: "日志", exact: true }).click();
  await expect(page.locator("tbody")).toBeHidden();
  await page.getByLabel("日志排序字段").click();
  await page.getByRole("option", { name: "估算成本", exact: true }).click();
  await expect.poll(() => requests.some((url) => url.pathname === "/api/usage/records" && url.searchParams.get("sort") === "costUsd")).toBe(true);
  await page.getByRole("button", { name: /claude-sonnet-e2e/ }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await page.getByRole("button", { name: "分析", exact: true }).click();
  await expect(page.getByRole("heading", { name: "用量分析" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("日志查询失败保留错误状态，重试后恢复记录", async ({ page }) => {
  let failRecords = true;
  await mockUsageApi(page, { failRecords: () => failRecords });
  await page.goto("/");
  await page.getByRole("button", { name: "请求日志", exact: true }).click();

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
  await page.goto("/");
  await page.getByRole("button", { name: "请求日志", exact: true }).click();

  await page.locator("tbody tr").first().click();
  await expect(page.getByText("request-25", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("tbody tr").nth(1).click();
  await expect(page.getByText("request-24", { exact: true })).toBeVisible();
  await page.waitForTimeout(650);
  await expect(page.getByText("request-24", { exact: true })).toBeVisible();
  await expect(page.getByText("request-25", { exact: true })).toHaveCount(0);
});
