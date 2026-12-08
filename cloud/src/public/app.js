const app = document.getElementById("app");
const topbar = document.getElementById("topbar");
const accountEmail = document.getElementById("account-email");
const toastNode = document.getElementById("toast");

const state = {
  me: null,
  route: "overview",
  latestRevision: 0,
  sse: null,
  pollTimer: null,
  refreshTimer: null,
  loadingOverview: false,
  overviewGeneration: 0,
  overview: {
    preset: "7d",
    customFrom: null,
    customTo: null,
    deviceIds: new Set(),
    harness: "all",
    provider: "all",
    model: "all",
    project: "all",
    by: "device",
    data: null,
    error: null,
    lastLoadedAt: null,
  },
};

class ApiError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method ?? "GET",
    headers: {
      "content-type": "application/json",
      "x-requested-with": "ytp-web",
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: "same-origin",
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(
      response.status,
      body.message || body.error || `请求失败（${response.status}）`,
      body,
    );
  }
  return body;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "value") node.value = value;
    else if (key === "checked") node.checked = Boolean(value);
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2), value);
    } else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const numberFormat = new Intl.NumberFormat("en-US");
const compactFormat = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const creditFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

function fmtInt(value) {
  return numberFormat.format(Math.round(value ?? 0));
}
function fmtCompact(value) {
  return compactFormat.format(value ?? 0);
}
function fmtCredits(value) {
  return value === null || value === undefined ? "—" : creditFormat.format(value);
}
function fmtPercent(value) {
  return value === null || value === undefined || value === 0
    ? "—"
    : `${(value * 100).toFixed(1)}%`;
}
function fmtDateTime(timestamp, timezone) {
  if (!timestamp) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: timezone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(timestamp));
}
function fmtRelative(timestamp) {
  if (!timestamp) return "—";
  const delta = Date.now() - timestamp;
  if (delta < 60_000) return "刚刚";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  return `${Math.floor(delta / 86_400_000)} 天前`;
}

function tzParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const map = {};
  for (const part of parts) map[part.type] = part.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function tzOffset(date, timeZone) {
  const parts = tzParts(date, timeZone);
  return (
    Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) -
    date.getTime()
  );
}

function zonedToUtc(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let timestamp = guess - tzOffset(new Date(guess), timeZone);
  timestamp = guess - tzOffset(new Date(timestamp), timeZone);
  return timestamp;
}

function startOfDayInTz(timestamp, timeZone) {
  const parts = tzParts(new Date(timestamp), timeZone);
  return zonedToUtc(parts.year, parts.month, parts.day, 0, 0, timeZone);
}

function previousDayStart(timestamp, timeZone) {
  const parts = tzParts(new Date(timestamp - 1), timeZone);
  return zonedToUtc(parts.year, parts.month, parts.day, 0, 0, timeZone);
}

function timezone() {
  return state.me?.account?.timezone ?? "UTC";
}

function currentRange() {
  const tz = timezone();
  const now = Date.now();
  const preset = state.overview.preset;
  if (preset === "custom") {
    const from = state.overview.customFrom ?? now - 7 * 86_400_000;
    const to = state.overview.customTo ?? now;
    return { from, to };
  }
  const today = startOfDayInTz(now, tz);
  if (preset === "today") return { from: today, to: now };
  if (preset === "yesterday") return { from: previousDayStart(today, tz), to: today - 1 };
  if (preset === "30d") {
    let start = today;
    for (let index = 0; index < 29; index += 1) start = previousDayStart(start, tz);
    return { from: start, to: now };
  }
  let start = today;
  for (let index = 0; index < 6; index += 1) start = previousDayStart(start, tz);
  return { from: start, to: now };
}

function bucketForRange(range) {
  if (state.overview.preset === "today" || state.overview.preset === "yesterday") return "hour";
  if (state.overview.preset === "custom") {
    return range.to - range.from <= 7 * 86_400_000 ? "hour" : "day";
  }
  return "day";
}

function showToast(message, kind = "info") {
  toastNode.textContent = message;
  toastNode.className = `toast${kind === "error" ? " error" : ""}`;
  toastNode.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toastNode.hidden = true;
  }, 4200);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function renderTopbar() {
  const loggedIn = Boolean(state.me);
  topbar.hidden = !loggedIn;
  if (!loggedIn) return;
  accountEmail.textContent = state.me.account.email;
  document.querySelectorAll(".nav-link").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.route === `#/${state.route}` ||
        (state.route === "authorize" && button.dataset.route === "#/overview"),
    );
  });
}

document.querySelectorAll(".nav-link").forEach((button) => {
  button.addEventListener("click", () => {
    location.hash = button.dataset.route;
  });
});

document.getElementById("logout-button").addEventListener("click", async () => {
  try {
    await api("/v1/auth/logout", { method: "POST", body: {} });
  } catch {
    // 本地会话已失效也按退出处理。
  }
  state.me = null;
  disconnectStream();
  topbar.hidden = true;
  location.hash = "#/login";
  renderLogin();
});

function parseHash() {
  const raw = location.hash.startsWith("#") ? location.hash.slice(1) : location.hash;
  const [path, query] = (raw || "/overview").split("?");
  return { path: path || "/overview", params: new URLSearchParams(query ?? "") };
}

async function boot() {
  const previousAccountId = state.me?.account?.id ?? null;
  try {
    state.me = await api("/v1/me");
    state.latestRevision = Math.max(
      state.latestRevision,
      state.me.account.usage_revision ?? 0,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) state.me = null;
    else showToast(errorMessage(error), "error");
  }
  const nextAccountId = state.me?.account?.id ?? null;
  if (nextAccountId !== previousAccountId) {
    state.latestRevision = state.me?.account?.usage_revision ?? 0;
    state.overview.data = null;
    state.overview.deviceIds.clear();
    state.overview.error = null;
  }
  renderTopbar();
  if (state.me) connectStream();
  await route();
}

async function route() {
  const { path, params } = parseHash();
  if (path === "/authorize") {
    state.route = "authorize";
    renderTopbar();
    await renderAuthorize(params.get("code") ?? "");
    return;
  }
  if (!state.me) {
    state.route = "login";
    renderTopbar();
    renderLogin();
    return;
  }
  if (path === "/devices") {
    state.route = "devices";
    renderTopbar();
    await renderDevices();
  } else if (path === "/settings") {
    state.route = "settings";
    renderTopbar();
    await renderSettings();
  } else {
    state.route = "overview";
    renderTopbar();
    renderOverview();
    await loadOverview();
  }
}

window.addEventListener("hashchange", () => {
  void route();
});

/* ----------------------------- 登录 / 注册 ----------------------------- */

function renderLogin(message = "") {
  app.replaceChildren();
  const mode = { value: "login" };
  const errorNode = el("div", { class: "error-text" });
  const submitButton = el("button", { class: "button primary", type: "submit" }, "登录");
  const title = el("h1", { class: "auth-title" }, "登录云端用量");
  const subtitle = el(
    "div",
    { class: "auth-sub" },
    "同一账号的多台设备用量会汇总到这里；本地面板仍展示本地数据。",
  );
  const email = el("input", {
    class: "field",
    type: "email",
    name: "email",
    autocomplete: "email",
    placeholder: "you@example.com",
    required: true,
  });
  const password = el("input", {
    class: "field",
    type: "password",
    name: "password",
    autocomplete: "current-password",
    placeholder: "至少 8 位",
    required: true,
  });
  const displayName = el("input", {
    class: "field",
    type: "text",
    name: "display_name",
    autocomplete: "nickname",
    placeholder: "显示名（可选）",
  });
  const displayRow = el(
    "div",
    { class: "form-row hidden" },
    el("label", {}, "显示名"),
    displayName,
  );
  const switchButton = el("button", { type: "button" }, "注册新账号");
  const form = el(
    "form",
    { class: "card auth-card" },
    title,
    subtitle,
    message ? el("div", { class: "banner" }, message) : null,
    el("div", { class: "form-row" }, el("label", {}, "邮箱"), email),
    el("div", { class: "form-row" }, el("label", {}, "密码"), password),
    displayRow,
    errorNode,
    el("div", { class: "form-actions" }, submitButton),
    el(
      "div",
      { class: "auth-switch" },
      mode.value === "login" ? "还没有账号？" : "已有账号？",
      switchButton,
    ),
  );

  switchButton.addEventListener("click", () => {
    mode.value = mode.value === "login" ? "register" : "login";
    title.textContent = mode.value === "login" ? "登录云端用量" : "注册云端账号";
    submitButton.textContent = mode.value === "login" ? "登录" : "注册并登录";
    displayRow.classList.toggle("hidden", mode.value === "login");
    password.autocomplete = mode.value === "login" ? "current-password" : "new-password";
    errorNode.textContent = "";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorNode.textContent = "";
    submitButton.disabled = true;
    try {
      const payload =
        mode.value === "login"
          ? { email: email.value.trim(), password: password.value }
          : {
              email: email.value.trim(),
              password: password.value,
              display_name: displayName.value.trim() || undefined,
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            };
      await api(mode.value === "login" ? "/v1/auth/login" : "/v1/auth/register", {
        method: "POST",
        body: payload,
      });
      await boot();
    } catch (error) {
      errorNode.textContent = errorMessage(error);
    } finally {
      submitButton.disabled = false;
    }
  });

  app.append(el("div", { class: "auth-wrap" }, form));
}

/* ----------------------------- 设备授权 ----------------------------- */

function renderAuthorizeEntry(message = "", code = "") {
  app.replaceChildren();
  const input = el("input", {
    class: "field",
    placeholder: "XXXX-XXXX",
    value: code,
    autocomplete: "one-time-code",
  });
  const errorNode = el("div", { class: "error-text" }, message);
  const form = el(
    "form",
    { class: "card auth-card" },
    el("h1", { class: "auth-title" }, "确认设备授权"),
    el(
      "div",
      { class: "auth-sub" },
      "输入本地应用显示的设备码；批准后，这台设备会上传统计元数据到当前账号。",
    ),
    el("div", { class: "form-row" }, el("label", {}, "设备码"), input),
    errorNode,
    el(
      "div",
      { class: "form-actions" },
      el("button", { class: "button primary", type: "submit" }, "继续"),
    ),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (value === "") {
      errorNode.textContent = "请输入设备码";
      return;
    }
    location.hash = `#/authorize?code=${encodeURIComponent(value)}`;
  });
  app.append(el("div", { class: "auth-wrap" }, form));
}

async function renderAuthorize(code) {
  app.replaceChildren();
  if (!state.me) {
    renderLogin("请先登录账号，再确认本地设备的授权请求。");
    return;
  }
  if (!code) {
    renderAuthorizeEntry();
    return;
  }
  app.append(el("div", { class: "loading" }, "正在读取设备授权…"));
  try {
    const result = await api(
      `/v1/device-authorizations/lookup?code=${encodeURIComponent(code)}`,
    );
    const statusText = {
      pending: "等待确认",
      approved: "已批准",
      denied: "已拒绝",
      consumed: "已完成",
      expired: "已过期",
    }[result.status] ?? result.status;
    const card = el(
      "div",
      { class: "card auth-card" },
      el("h1", { class: "auth-title" }, "确认设备授权"),
      el(
        "div",
        { class: "auth-sub" },
        "批准后，这台设备会上传统计元数据到当前账号；不会上传对话正文、代码、提示词或文件路径。",
      ),
      el("div", { class: "code-display" }, result.user_code),
      el(
        "div",
        { class: "grid" },
        el(
          "div",
          {},
          el("div", { class: "metric-label" }, "设备名称"),
          el("div", { class: "device-name" }, result.device_name),
        ),
        el(
          "div",
          {},
          el("div", { class: "metric-label" }, "平台"),
          el("div", {}, result.platform),
        ),
        el(
          "div",
          {},
          el("div", { class: "metric-label" }, "状态"),
          el("div", {}, statusText),
        ),
      ),
    );
    if (result.status === "pending") {
      const errorNode = el("div", { class: "error-text" });
      const approve = el("button", { class: "button primary", type: "button" }, "批准设备");
      const deny = el("button", { class: "button danger", type: "button" }, "拒绝");
      const finish = async (decision) => {
        approve.disabled = true;
        deny.disabled = true;
        try {
          await api("/v1/device-authorizations/approve", {
            method: "POST",
            body: { user_code: result.user_code, decision },
          });
          showToast(decision === "approve" ? "设备已批准" : "设备请求已拒绝");
          await renderAuthorize(code);
        } catch (error) {
          errorNode.textContent = errorMessage(error);
          approve.disabled = false;
          deny.disabled = false;
        }
      };
      approve.addEventListener("click", () => void finish("approve"));
      deny.addEventListener("click", () => void finish("deny"));
      card.append(errorNode, el("div", { class: "form-actions" }, approve, deny));
    } else {
      card.append(
        el("div", { class: "banner" }, "该授权请求已经处理，无需重复操作。"),
        el(
          "div",
          { class: "form-actions" },
          el("button", { class: "button", type: "button", onclick: () => (location.hash = "#/overview") }, "返回用量概览"),
        ),
      );
    }
    app.replaceChildren(el("div", { class: "auth-wrap" }, card));
  } catch (error) {
    renderAuthorizeEntry(`${errorMessage(error)}，请检查设备码后重试。`, code);
  }
}

/* ----------------------------- 概览 ----------------------------- */

function renderOverview() {
  app.replaceChildren();
  const overview = state.overview;
  const data = overview.data;

  const head = el(
    "div",
    { class: "page-head" },
    el(
      "div",
      {},
      el("h1", {}, "用量概览"),
      el(
        "div",
        { class: "page-sub" },
        data
          ? `设备 ${data.summary.summary.devices} 台 · 数据更新时间 ${fmtDateTime(overview.lastLoadedAt, timezone())}`
          : "汇总当前账号全部设备的用量",
      ),
    ),
    el(
      "div",
      { class: "row" },
      el("span", { class: "small muted" }, `账号时区 ${timezone()}`),
      el(
        "button",
        {
          class: "button",
          type: "button",
          onclick: () => void loadOverview(),
        },
        "刷新",
      ),
    ),
  );

  const filters = buildFilters();
  app.append(head, filters);

  const devices = data?.devices?.devices ?? [];
  const initialSync = devices.filter((device) => device.initial_sync && device.status === "active");
  if (initialSync.length > 0) {
    const received = initialSync.reduce(
      (sum, device) => sum + (device.fact_count ?? 0),
      0,
    );
    app.append(
      el(
        "div",
        { class: "banner" },
        `初始同步中：${initialSync.length} 台设备尚未完成首批历史同步，远端已接收 ${fmtInt(received)} 条记录，当前汇总可能还不完整。`,
      ),
    );
  }
  if (overview.error) {
    app.append(el("div", { class: "banner" }, overview.error));
  }
  if (!data) {
    app.append(el("div", { class: "loading" }, "正在查询云端用量…"));
    return;
  }

  const summary = data.summary.summary;
  const cards = el(
    "div",
    { class: "grid cols-4" },
    metricCard(
      "请求数",
      fmtInt(summary.requests),
      `成功率 ${fmtPercent(summary.success_rate)} · ${fmtInt(summary.success_requests)} 次成功`,
    ),
    metricCard(
      "总 Tokens",
      summary.has_tokens ? fmtCompact(summary.tokens) : "—",
      summary.has_tokens
        ? `输入 ${fmtCompact(summary.input_tokens)} · 输出 ${fmtCompact(summary.output_tokens)}` +
          (summary.token_requests < summary.requests
            ? ` · ${fmtInt(summary.requests - summary.token_requests)} 条请求未上报 Token`
            : "")
        : "当前筛选内没有 Token 用量数据",
    ),
    metricCard(
      "缓存读取",
      summary.has_tokens ? fmtCompact(summary.cache_read_tokens) : "—",
      `命中率 ${fmtPercent(summary.cache_rate)} · 写入 ${fmtCompact(summary.cache_creation_tokens)}`,
    ),
    creditCard(summary),
  );

  const trendCard = el(
    "div",
    { class: "card" },
    el(
      "div",
      { class: "row" },
      el("h2", {}, "趋势"),
      el("span", { class: "spacer" }),
      el("span", { class: "small muted" }, data.bucket === "hour" ? "按小时" : "按天"),
    ),
    renderChart(data.trend.points),
    el(
      "div",
      { class: "chart-legend" },
      el("span", {}, el("span", { class: "legend-dot", style: "background:var(--accent)" }), "Tokens"),
      el("span", {}, el("span", { class: "legend-dot", style: "background:#60a5fa" }), "请求数"),
    ),
  );

  const breakdownCard = el(
    "div",
    { class: "card" },
    el("h2", {}, "维度分析"),
    buildBreakdownTabs(),
    buildBreakdownTable(),
  );

  app.append(cards, trendCard, breakdownCard);
}

function metricCard(label, value, detail) {
  return el(
    "div",
    { class: "card metric" },
    el("div", { class: "metric-label" }, label),
    el("div", { class: "metric-value" }, value),
    el("div", { class: "metric-detail" }, detail),
  );
}

function creditCard(summary) {
  let value;
  let detail;
  if (summary.mixed_credit_units) {
    value = el(
      "div",
      { class: "metric-value", style: "font-size:16px;display:flex;flex-direction:column;gap:2px" },
      summary.credits_by_harness.map((item) =>
        el("span", {}, `${item.harness}: ${fmtCredits(item.credits)}`),
      ),
    );
    detail = "不同 Harness 的 Credits 单位不同，不合并展示";
  } else {
    value = el("div", { class: "metric-value" }, fmtCredits(summary.credits));
    detail =
      summary.credits_by_harness.length === 0
        ? "当前筛选内没有 Credits 数据"
        : `来自 ${summary.credits_by_harness[0].harness}`;
    if (summary.unbilled_credits > 0) {
      detail += ` · 未计费 ${fmtCredits(summary.unbilled_credits)}`;
    }
  }
  return el(
    "div",
    { class: "card metric" },
    el("div", { class: "metric-label" }, "Credits"),
    value,
    el("div", { class: "metric-detail" }, detail),
  );
}

function buildFilters() {
  const overview = state.overview;
  const data = overview.data;
  const facets = data?.facets;
  const devices = data?.devices?.devices ?? [];
  const filters = el("div", { class: "filters" });

  const presetLabels = [
    ["today", "今天"],
    ["yesterday", "昨天"],
    ["7d", "近 7 天"],
    ["30d", "近 30 天"],
    ["custom", "自定义"],
  ];
  const presetSelect = el(
    "select",
    {
      class: "select",
      "aria-label": "时间范围",
      onchange: (event) => {
        overview.preset = event.target.value;
        if (overview.preset === "custom" && overview.customFrom === null) {
          overview.customFrom = Date.now() - 7 * 86_400_000;
          overview.customTo = Date.now();
        }
        void loadOverview();
      },
    },
    presetLabels.map(([value, label]) =>
      el("option", { value, selected: overview.preset === value }, label),
    ),
  );
  filters.append(el("span", { class: "filter-label" }, "时间"), presetSelect);

  if (overview.preset === "custom") {
    const fromInput = el("input", {
      class: "field",
      type: "datetime-local",
      value: toDateTimeLocal(overview.customFrom),
      onchange: (event) => {
        overview.customFrom = fromLocalInput(event.target.value);
      },
    });
    const toInput = el("input", {
      class: "field",
      type: "datetime-local",
      value: toDateTimeLocal(overview.customTo),
      onchange: (event) => {
        overview.customTo = fromLocalInput(event.target.value);
      },
    });
    filters.append(
      fromInput,
      el("span", { class: "muted small" }, "至"),
      toInput,
      el(
        "button",
        { class: "button small", type: "button", onclick: () => void loadOverview() },
        "应用",
      ),
    );
  }

  filters.append(buildDeviceFilter(devices));

  const selectFilter = (label, key, options, current, onChange) => {
    const select = el(
      "select",
      {
        class: "select",
        "aria-label": label,
        onchange: (event) => {
          onChange(event.target.value);
          void loadOverview();
        },
      },
      el("option", { value: "all" }, `全部${label}`),
      options.map((option) =>
        el("option", { value: option, selected: current === option }, option),
      ),
    );
    return el("span", { class: "row" }, el("span", { class: "filter-label" }, label), select);
  };

  if (facets) {
    filters.append(
      selectFilter("Harness", "harness", facets.harnesses, overview.harness, (value) => {
        overview.harness = value;
        overview.provider = "all";
        overview.model = "all";
      }),
      selectFilter("供应商", "provider", facets.providers, overview.provider, (value) => {
        overview.provider = value;
        overview.model = "all";
      }),
      selectFilter("模型", "model", facets.models, overview.model, (value) => {
        overview.model = value;
      }),
    );
    if (facets.project_upload_enabled) {
      filters.append(
        selectFilter("项目", "project", facets.projects, overview.project, (value) => {
          overview.project = value;
        }),
      );
    }
  }
  return filters;
}

function buildDeviceFilter(devices) {
  const overview = state.overview;
  const label =
    overview.deviceIds.size === 0 ? "全部设备" : `已选 ${overview.deviceIds.size} 台设备`;
  const button = el(
    "button",
    {
      class: "button",
      type: "button",
      onclick: (event) => {
        event.stopPropagation();
        panel.classList.toggle("hidden");
      },
    },
    label,
  );
  const updateLabel = () => {
    button.textContent =
      overview.deviceIds.size === 0
        ? "全部设备"
        : `已选 ${overview.deviceIds.size} 台设备`;
  };
  const panel = el(
    "div",
    { class: "dropdown-panel hidden" },
    devices.length === 0
      ? el("div", { class: "small muted" }, "暂无设备")
      : devices.map((device) => {
          const checkbox = el("input", {
            type: "checkbox",
            checked: overview.deviceIds.has(device.id),
            onchange: (event) => {
              if (event.target.checked) overview.deviceIds.add(device.id);
              else overview.deviceIds.delete(device.id);
              updateLabel();
            },
          });
          return el(
            "label",
            {},
            checkbox,
            el("span", {}, device.display_name),
            el("span", { class: "small muted" }, device.status === "revoked" ? "已撤销" : device.platform),
          );
        }),
    devices.length === 0
      ? null
      : el(
          "button",
          {
            class: "button small",
            type: "button",
            style: "margin:8px 0 0 8px",
            onclick: () => {
              panel.classList.add("hidden");
              void loadOverview();
            },
          },
          "应用设备筛选",
        ),
  );
  const wrapper = el("div", { class: "dropdown" }, button, panel);
  document.addEventListener(
    "click",
    (event) => {
      if (!wrapper.contains(event.target)) panel.classList.add("hidden");
    },
    { once: true },
  );
  return el("span", { class: "row" }, el("span", { class: "filter-label" }, "设备"), wrapper);
}

function toDateTimeLocal(timestamp) {
  if (!timestamp) return "";
  const parts = tzParts(new Date(timestamp), timezone());
  const pad = (value) => String(value).padStart(2, "0");
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

function fromLocalInput(value) {
  if (!value) return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return null;
  return zonedToUtc(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    timezone(),
  );
}

function buildBreakdownTabs() {
  const overview = state.overview;
  const tabs = [
    ["device", "设备"],
    ["harness", "Harness"],
    ["provider", "供应商"],
    ["model", "模型"],
  ];
  if (overview.data?.facets?.project_upload_enabled) tabs.push(["project", "项目"]);
  return el(
    "div",
    { class: "tabs" },
    tabs.map(([value, label]) =>
      el(
        "button",
        {
          class: `tab${overview.by === value ? " active" : ""}`,
          type: "button",
          onclick: () => {
            overview.by = value;
            void loadOverview();
          },
        },
        label,
      ),
    ),
  );
}

function buildBreakdownTable() {
  const overview = state.overview;
  const rows = overview.data?.breakdown?.rows ?? [];
  const showCredits = overview.by === "harness" || overview.harness !== "all";
  const header = el(
    "tr",
    {},
    el("th", {}, "分组"),
    el("th", { class: "num" }, "请求"),
    el("th", { class: "num" }, "Tokens"),
    el("th", { class: "num" }, "输入"),
    el("th", { class: "num" }, "输出"),
    el("th", { class: "num" }, "缓存读取"),
    el("th", { class: "num" }, "缓存率"),
    el("th", { class: "num" }, "成功率"),
    showCredits ? el("th", { class: "num" }, "Credits") : null,
    el("th", { class: "num" }, "最近使用"),
  );
  const body = rows.map((row) =>
    el(
      "tr",
      {},
      el("td", {}, row.label),
      el("td", { class: "num" }, fmtInt(row.requests)),
      el("td", { class: "num" }, row.has_tokens ? fmtCompact(row.tokens) : "—"),
      el("td", { class: "num" }, fmtCompact(row.input_tokens)),
      el("td", { class: "num" }, fmtCompact(row.output_tokens)),
      el("td", { class: "num" }, fmtCompact(row.cache_read_tokens)),
      el("td", { class: "num" }, fmtPercent(row.cache_rate)),
      el("td", { class: "num" }, fmtPercent(row.success_rate)),
      showCredits ? el("td", { class: "num" }, fmtCredits(row.credits)) : null,
      el("td", { class: "num" }, fmtDateTime(row.last_used, timezone())),
    ),
  );
  const table = el(
    "div",
    { class: "table-wrap" },
    el("table", {}, el("thead", {}, header), el("tbody", {}, body)),
  );
  if (rows.length === 0) {
    table.replaceChildren(el("div", { class: "empty" }, "当前筛选没有用量记录"));
  }
  const truncated = overview.data?.breakdown?.truncated
    ? el("div", { class: "small muted", style: "margin-top:8px" }, "分组过多，仅展示前 200 项")
    : null;
  return el("div", {}, table, truncated);
}

function renderChart(points) {
  if (!points || points.length === 0) {
    return el("div", { class: "empty" }, "当前筛选没有可展示的趋势数据");
  }
  const width = 960;
  const height = 220;
  const padding = { left: 46, right: 16, top: 12, bottom: 26 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const maxTokens = Math.max(...points.map((point) => point.tokens), 1);
  const maxRequests = Math.max(...points.map((point) => point.requests), 1);
  const barSlot = plotWidth / points.length;
  const barWidth = Math.max(2, Math.min(28, barSlot * 0.62));

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "chart");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Tokens 与请求数趋势图");

  for (let index = 0; index <= 4; index += 1) {
    const y = padding.top + (plotHeight / 4) * index;
    const line = document.createElementNS(svgNS, "line");
    line.setAttribute("x1", String(padding.left));
    line.setAttribute("x2", String(width - padding.right));
    line.setAttribute("y1", String(y));
    line.setAttribute("y2", String(y));
    line.setAttribute("class", "chart-axis");
    svg.append(line);
    const label = document.createElementNS(svgNS, "text");
    label.setAttribute("x", String(padding.left - 8));
    label.setAttribute("y", String(y + 3));
    label.setAttribute("text-anchor", "end");
    label.setAttribute("class", "chart-label");
    label.textContent = fmtCompact(maxTokens * (1 - index / 4));
    svg.append(label);
  }

  points.forEach((point, index) => {
    const x = padding.left + index * barSlot + (barSlot - barWidth) / 2;
    const barHeight = maxTokens > 0 ? (point.tokens / maxTokens) * plotHeight : 0;
    const rect = document.createElementNS(svgNS, "rect");
    rect.setAttribute("x", String(x));
    rect.setAttribute("y", String(padding.top + plotHeight - barHeight));
    rect.setAttribute("width", String(barWidth));
    rect.setAttribute("height", String(Math.max(0, barHeight)));
    rect.setAttribute("rx", "2");
    rect.setAttribute("class", "chart-bar");
    const title = document.createElementNS(svgNS, "title");
    title.textContent = `${point.key}\nTokens ${fmtInt(point.tokens)}\n请求 ${fmtInt(point.requests)}`;
    rect.append(title);
    svg.append(rect);
  });

  const linePoints = points
    .map((point, index) => {
      const x = padding.left + index * barSlot + barSlot / 2;
      const y = padding.top + plotHeight - (point.requests / maxRequests) * plotHeight;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const polyline = document.createElementNS(svgNS, "polyline");
  polyline.setAttribute("points", linePoints);
  polyline.setAttribute("class", "chart-line");
  svg.append(polyline);

  const labelIndexes = new Set([0, Math.floor(points.length / 2), points.length - 1]);
  for (const index of labelIndexes) {
    const point = points[index];
    if (!point) continue;
    const label = document.createElementNS(svgNS, "text");
    const x = padding.left + index * barSlot + barSlot / 2;
    label.setAttribute("x", String(x));
    label.setAttribute("y", String(height - 8));
    label.setAttribute("text-anchor", index === 0 ? "start" : index === points.length - 1 ? "end" : "middle");
    label.setAttribute("class", "chart-label");
    label.textContent = point.key;
    svg.append(label);
  }

  return el("div", { class: "chart-wrap" }, svg);
}

async function loadOverview(options = {}) {
  const overview = state.overview;
  const generation = ++state.overviewGeneration;
  overview.loadingOverview = true;
  overview.error = null;
  if (!options.silent && state.route === "overview") renderOverview();
  try {
    const range = currentRange();
    const params = new URLSearchParams();
    params.set("from", String(Math.floor(range.from)));
    params.set("to", String(Math.floor(range.to)));
    for (const deviceId of overview.deviceIds) params.append("device", deviceId);
    if (overview.harness !== "all") params.set("harness", overview.harness);
    if (overview.provider !== "all") params.set("provider", overview.provider);
    if (overview.model !== "all") params.set("model", overview.model);
    if (overview.project !== "all") params.set("project", overview.project);
    const query = params.toString();
    const bucket = bucketForRange(range);
    const [summary, trend, breakdown, facets, devices] = await Promise.all([
      api(`/v1/usage/summary?${query}`),
      api(`/v1/usage/trend?${query}&bucket=${bucket}`),
      api(`/v1/usage/breakdown?${query}&by=${overview.by}`),
      api(`/v1/usage/facets?${query}`),
      api("/v1/devices"),
    ]);
    if (generation !== state.overviewGeneration) return;
    overview.data = { summary, trend, breakdown, facets, devices, range, bucket };
    overview.lastLoadedAt = Date.now();
    const revision = Math.max(summary.revision, trend.revision, breakdown.revision);
    state.latestRevision = Math.max(state.latestRevision, revision);
    if (revision < state.latestRevision) scheduleRefresh();
  } catch (error) {
    if (generation !== state.overviewGeneration) return;
    if (error instanceof ApiError && error.status === 401) {
      state.me = null;
      disconnectStream();
      topbar.hidden = true;
      renderLogin("会话已过期，请重新登录。");
      return;
    }
    overview.error = errorMessage(error);
  } finally {
    if (generation === state.overviewGeneration) {
      overview.loadingOverview = false;
      if (state.route === "overview") renderOverview();
    }
  }
}

/* ----------------------------- 实时刷新 ----------------------------- */

function connectStream() {
  disconnectStream();
  if (!state.me) return;
  try {
    const source = new EventSource("/v1/usage/stream");
    source.addEventListener("revision", (event) => {
      try {
        const data = JSON.parse(event.data);
        if (Number.isFinite(data.account_revision)) {
          noteRevision(data.account_revision);
        }
      } catch {
        // 忽略坏消息；轮询兜底。
      }
    });
    state.sse = source;
  } catch {
    state.sse = null;
  }
  state.pollTimer = setInterval(async () => {
    if (!state.me) return;
    try {
      const me = await api("/v1/me");
      state.me = me;
      noteRevision(me.account.usage_revision ?? 0);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        state.me = null;
        disconnectStream();
        topbar.hidden = true;
        location.hash = "#/login";
        renderLogin("会话已过期，请重新登录。");
      }
    }
  }, 15_000);
}

function disconnectStream() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function noteRevision(revision) {
  if (!Number.isFinite(revision) || revision <= state.latestRevision) return;
  state.latestRevision = revision;
  scheduleRefresh();
}

function scheduleRefresh() {
  if (state.route !== "overview") return;
  clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(() => {
    if (state.route === "overview" && state.me) void loadOverview({ silent: true });
  }, 420);
}

/* ----------------------------- 设备页 ----------------------------- */

async function renderDevices() {
  app.replaceChildren(el("div", { class: "loading" }, "正在读取设备…"));
  try {
    const data = await api("/v1/devices");
    const devices = data.devices ?? [];
    const cards = devices.map(renderDeviceCard);
    app.replaceChildren(
      el(
        "div",
        { class: "page-head" },
        el(
          "div",
          {},
          el("h1", {}, "设备"),
          el("div", { class: "page-sub" }, "每台安装实例独立上报；撤销只停止后续上报，历史数据保留。"),
        ),
      ),
      devices.length === 0
        ? el("div", { class: "card empty" }, "还没有授权设备，请在本地面板点击“登录账号”。")
        : el("div", { class: "device-grid" }, cards),
    );
  } catch (error) {
    app.replaceChildren(el("div", { class: "card empty" }, errorMessage(error)));
  }
}

function renderDeviceCard(device) {
  const tz = timezone();
  const statusClass =
    device.status === "revoked" ? "revoked" : device.online ? "online" : "offline";
  const statusLabel =
    device.status === "revoked" ? "已撤销" : device.online ? "在线" : "离线";
  const renameButton = el(
    "button",
    {
      class: "button small",
      type: "button",
      onclick: async () => {
        const next = prompt("设备名称", device.display_name);
        if (next === null || next.trim() === "" || next.trim() === device.display_name) return;
        try {
          await api(`/v1/devices/${encodeURIComponent(device.id)}`, {
            method: "PATCH",
            body: { display_name: next.trim() },
          });
          showToast("设备已重命名");
          await renderDevices();
        } catch (error) {
          showToast(errorMessage(error), "error");
        }
      },
    },
    "重命名",
  );
  const revokeButton =
    device.status === "active"
      ? el(
          "button",
          {
            class: "button small danger",
            type: "button",
            onclick: async () => {
              if (!confirm(`撤销设备“${device.display_name}”？该设备将停止上报，历史数据保留。`)) return;
              try {
                await api(`/v1/devices/${encodeURIComponent(device.id)}`, {
                  method: "DELETE",
                  body: {},
                });
                showToast("设备已撤销");
                await renderDevices();
              } catch (error) {
                showToast(errorMessage(error), "error");
              }
            },
          },
          "撤销",
        )
      : null;
  const deleteButton = el(
    "button",
    {
      class: "button small danger",
      type: "button",
      onclick: async () => {
        if (
          !confirm(
            `删除设备“${device.display_name}”的全部云端事实数据？该操作不可恢复，设备需要重新校准后才能继续上报。`,
          )
        ) {
          return;
        }
        try {
          await api(`/v1/devices/${encodeURIComponent(device.id)}/data`, {
            method: "DELETE",
            body: { confirm: true },
          });
          showToast("设备数据已删除");
          await renderDevices();
        } catch (error) {
          showToast(errorMessage(error), "error");
        }
      },
    },
    "删除数据",
  );

  return el(
    "div",
    { class: "device-card" },
    el(
      "div",
      { class: "device-head" },
      el(
        "div",
        {},
        el("div", { class: "device-name" }, device.display_name),
        el(
          "div",
          { class: "device-meta" },
          el("span", { class: `status-dot ${statusClass}` }),
          `${statusLabel} · ${device.platform}`,
          device.app_version ? ` · v${device.app_version}` : "",
        ),
      ),
      device.initial_sync && device.status === "active"
        ? el("span", { class: "small muted" }, "初始同步中")
        : null,
    ),
    el(
      "div",
      { class: "device-stats" },
      el("div", {}, el("span", {}, "最近心跳"), el("div", {}, fmtRelative(device.last_heartbeat_at))),
      el("div", {}, el("span", {}, "最近上报"), el("div", {}, fmtRelative(device.last_report_at))),
      el("div", {}, el("span", {}, "待上报"), el("div", {}, fmtInt(device.pending_count))),
      el("div", {}, el("span", {}, "云端记录"), el("div", {}, fmtInt(device.fact_count))),
      el(
        "div",
        {},
        el("span", {}, "最近发生"),
        el("div", {}, fmtDateTime(device.last_fact_at, tz)),
      ),
      el("div", {}, el("span", {}, "流序号"), el("div", {}, fmtInt(device.last_seq ?? 0))),
    ),
    el("div", { class: "device-actions" }, renameButton, revokeButton, deleteButton),
  );
}

/* ----------------------------- 设置页 ----------------------------- */

async function renderSettings() {
  app.replaceChildren(el("div", { class: "loading" }, "正在读取账号设置…"));
  try {
    const me = await api("/v1/me");
    state.me = me;
    const account = me.account;
    const errorNode = el("div", { class: "error-text" });
    const displayName = el("input", { class: "field", type: "text", value: account.display_name });
    const tzInput = el("input", {
      class: "field",
      type: "text",
      value: account.timezone,
      list: "timezone-options",
    });
    const datalist = el(
      "datalist",
      { id: "timezone-options" },
      [
        "UTC",
        "Asia/Shanghai",
        "Asia/Tokyo",
        "Asia/Singapore",
        "Europe/London",
        "Europe/Berlin",
        "America/New_York",
        "America/Los_Angeles",
      ].map((zone) => el("option", { value: zone })),
    );
    const projectToggle = el("input", {
      type: "checkbox",
      checked: Boolean(account.upload_project),
    });
    const saveButton = el("button", { class: "button primary", type: "button" }, "保存设置");
    saveButton.addEventListener("click", async () => {
      errorNode.textContent = "";
      saveButton.disabled = true;
      try {
        await api("/v1/me", {
          method: "PATCH",
          body: {
            display_name: displayName.value.trim(),
            timezone: tzInput.value.trim(),
            upload_project: projectToggle.checked,
          },
        });
        showToast("设置已保存");
        await renderSettings();
      } catch (error) {
        errorNode.textContent = errorMessage(error);
      } finally {
        saveButton.disabled = false;
      }
    });

    const currentPassword = el("input", {
      class: "field",
      type: "password",
      placeholder: "当前密码",
      autocomplete: "current-password",
    });
    const newPassword = el("input", {
      class: "field",
      type: "password",
      placeholder: "至少 8 位",
      autocomplete: "new-password",
    });
    const changeButton = el("button", { class: "button", type: "button" }, "更新密码");
    changeButton.addEventListener("click", async () => {
      if (!currentPassword.value || newPassword.value.length < 8) {
        showToast("请输入当前密码和至少 8 位的新密码", "error");
        return;
      }
      changeButton.disabled = true;
      try {
        await api("/v1/auth/password", {
          method: "POST",
          body: {
            current_password: currentPassword.value,
            new_password: newPassword.value,
          },
        });
        currentPassword.value = "";
        newPassword.value = "";
        showToast("密码已更新，其他网页会话已退出");
      } catch (error) {
        showToast(errorMessage(error), "error");
      } finally {
        changeButton.disabled = false;
      }
    });

    const password = el("input", {
      class: "field",
      type: "password",
      placeholder: "当前密码",
      autocomplete: "current-password",
    });
    const deleteButton = el("button", { class: "button danger", type: "button" }, "删除账号");
    deleteButton.addEventListener("click", async () => {
      if (!password.value) {
        showToast("请输入密码后再删除账号", "error");
        return;
      }
      if (!confirm("删除账号会移除全部设备、云端用量事实和会话，且不可恢复。确认继续？")) return;
      try {
        await api("/v1/me", { method: "DELETE", body: { password: password.value } });
        state.me = null;
        disconnectStream();
        topbar.hidden = true;
        showToast("账号已删除");
        location.hash = "#/login";
        renderLogin();
      } catch (error) {
        showToast(errorMessage(error), "error");
      }
    });

    app.replaceChildren(
      el(
        "div",
        { class: "page-head" },
        el(
          "div",
          {},
          el("h1", {}, "账号设置"),
          el("div", { class: "page-sub" }, `账号 ${account.email} · 创建于 ${fmtDateTime(account.created_at, account.timezone)}`),
        ),
      ),
      el(
        "div",
        { class: "settings-grid" },
        el(
          "div",
          { class: "card" },
          el("h2", {}, "展示与数据授权"),
          el(
            "div",
            { class: "form-row" },
            el("label", {}, "显示名"),
            displayName,
          ),
          el(
            "div",
            { class: "form-row" },
            el("label", {}, "IANA 时区"),
            tzInput,
            datalist,
            el("div", { class: "small muted" }, "网页的“今天”和日桶按此时区切分。"),
          ),
          el(
            "div",
            { class: "form-row" },
            el(
              "label",
              { class: "checkbox-row" },
              projectToggle,
              el(
                "span",
                {},
                "允许上报项目显示名（默认关闭）。开启后只上传项目名称，绝不上传完整路径；本地需在下一次心跳后生效。",
              ),
            ),
          ),
          errorNode,
          el("div", { class: "form-actions" }, saveButton),
        ),
        el(
          "div",
          {},
          el(
            "div",
            { class: "card" },
            el("h2", {}, "数据导出"),
            el(
              "div",
              { class: "small muted", style: "margin-bottom:12px" },
              "导出账号、设备与全部用量事实为 JSON；不包含对话正文或凭据。",
            ),
            el(
              "a",
              { class: "button", href: "/v1/me/export", download: "" },
              "下载 JSON",
            ),
          ),
          el(
            "div",
            { class: "card" },
            el("h2", {}, "修改密码"),
            el(
              "div",
              { class: "small muted", style: "margin-bottom:12px" },
              "修改后撤销其他网页会话，当前会话保持登录。",
            ),
            el(
              "div",
              { class: "form-row" },
              el("label", {}, "当前密码"),
              currentPassword,
            ),
            el("div", { class: "form-row" }, el("label", {}, "新密码"), newPassword),
            changeButton,
          ),
          el(
            "div",
            { class: "card" },
            el("h2", {}, "删除账号"),
            el(
              "div",
              { class: "small muted", style: "margin-bottom:12px" },
              "删除会立即撤销全部设备凭据并清除云端事实；本地数据不受影响。",
            ),
            el("div", { class: "form-row" }, password),
            deleteButton,
          ),
        ),
      ),
    );
  } catch (error) {
    app.replaceChildren(el("div", { class: "card empty" }, errorMessage(error)));
  }
}

boot();
