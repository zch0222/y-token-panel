# UI 交互问题与修复方案

> 创建日期：2026-12-24  
> 基线提交：`1944748`（`feat/ui-redesign`）  
> 适用范围：全部 11 个页面，含桌面、平板和手机宽度  
> 参考：[UI 重设计方案 v3](./Y%20Token%20Panel%20·%20UI%20重设计方案%20v3.md)（下文称“设计稿”）  
> 状态：A–E 类已实施；2026-12-25 复查，22 项到位，10 项有遗留或新问题，见[第 10 节](#review)

截图用虚构数据拍摄。红框和红底白字是标注，不是界面内容；本机路径已替换成 `C:\Users\demo`。

---

## 1. 问题总览

编号的字母代表类别：**A** 会丢内容或结果出错，**B** 操作费劲或反馈不清，**C** 手机端，**D** 可读性和键盘，**E** 顺手可改。建议先修 A 类。

| 编号 | 页面 | 问题 | 主要改动位置 |
| --- | --- | --- | --- |
| [A1](#a1) | Kimi Code、DeepSeek Harness、模型预设 | 改到一半离开，草稿全丢 | `usage-dashboard.tsx`、三个配置页 |
| [A2](#a2) | 所有数据页 | 从会话详情切走后，筛选栏消失 | `usage-dashboard.tsx`、`dashboard-url.ts` |
| [A3](#a3) | 价格目录、总览 | 补了价格，总览仍提示未定价 | `usage-dashboard.tsx`、`pricing-view.tsx` |
| [A4](#a4) | 价格目录 | 保存失败，看不到原因 | `pricing-view.tsx` |
| [A5](#a5) | 余额查询 | 查询失败一次，之前的余额就消失 | `balance-view.tsx`、`balance-store.ts` |
| [A6](#a6) | 模型预设、Kimi Code | 覆盖和清空配置都不确认 | `harness-apply-panel.tsx`、`global-settings-bar.tsx` |
| [A7](#a7) | 请求日志 | 搜索后不会回到第一页 | `usage-dashboard.tsx` |
| [A8](#a8) | Kimi Code | 思考档位打不出逗号 | `model-accordion-row.tsx` |
| [A9](#a9) | 手机筛选面板 | 选好的自定义时间被丢弃 | `global-filter-bar.tsx`、`custom-range-picker.tsx` |
| [A10](#a10) | 自定义时间 | 按小时选时，最后一小时没算进去 | `custom-range-picker.tsx`、`usage.ts` |
| [B1](#b1) | 会话、日志、性能、用量 | 翻页、排序、切标签都跳回页面顶部 | `use-dashboard-route.ts`、`usage-tables.tsx` |
| [B2](#b2) | Kimi Code、DeepSeek Harness | 保存失败的原因离按钮太远 | 两个 `provider-workbench.tsx` |
| [B3](#b3) | 所有数据页 | “未找到数据目录”横幅常驻，首次使用没有引导 | `data-notices.tsx` |
| [B4](#b4) | 请求日志 | 带条件跳进日志，可能得到 0 条 | `usage-dashboard.tsx` |
| [B5](#b5) | 用量日历 | “全部历史”旁边是另一个范围的请求数 | `usage-dashboard.tsx`、`stats-view.tsx` |
| [B6](#b6) | 配置页、余额、价格目录 | 没填也提示未保存，填了却会静默丢弃 | 三个编辑器、两个弹窗 |
| [B7](#b7) | 请求日志、用量表 | 列头看不出能排序 | `sortable-table-head.tsx` |
| [B8](#b8) | 余额、价格和配置页 | 最醒目的“立即同步”与本页无关 | `usage-dashboard.tsx` |
| [B9](#b9) | 导航 | 不能用中键在新标签页打开 | `sidebar.tsx` |
| [C1](#c1) | 价格目录 | 页头挤成一窄列，压在搜索框上 | `pricing-view.tsx` |
| [C2](#c2) | 请求日志 | 搜索框过窄，“列”菜单不起作用 | `request-log-view.tsx` |
| [C3](#c3) | 配置页 | 点选供应商后，编辑区在屏幕外 | 三个配置页 |
| [C4](#c4) | 顶栏、“更多”面板 | 没有登录账号和安装应用的入口 | `usage-dashboard.tsx`、`sidebar.tsx` |
| [D1](#d1) | 多个页面 | 浅色主题文字对比度不足 | `globals.css` 及各状态文字 |
| [D2](#d2) | 全站 | 键盘焦点框太淡 | `globals.css` |
| [D3](#d3) | Kimi Code | 键盘不能触发模型行里的按钮 | `model-accordion-row.tsx` |
| [D4](#d4) | 多个页面 | 等宽字体里的中文变成宋体 | `globals.css` |
| [D5](#d5) | 配置页 | 小字太多 | 配置页各组件 |
| [E1](#e1) | DeepSeek Harness | “选择器”误写成“选民” | `dsh/provider-workbench.tsx` |
| [E2](#e2) | 用量设置 | OpenCode、StepCode 缺环境变量名 | `settings-dialog.tsx` |
| [E3](#e3) | 所有数据页 | 断网时直接显示英文报错 | `usage-dashboard-controller.ts` |
| [E4](#e4) | 全站 | 打开链接时先闪一下“总览”和浅色主题 | `layout.tsx`、`use-dashboard-route.ts` |

---

## 2. A 类：会丢内容或结果出错

<a id="a1"></a>

### A1 配置改到一半离开，草稿全丢

![改到一半去总览再回来，内容没了](./ui-interaction-review/a1-draft-lost.png)

**问题**：在 Kimi Code、DeepSeek Harness、模型预设里改到一半，点侧边栏去别的页面，再回来内容就没了，中途没有提醒。页内切换供应商时反而会提示未保存。

DeepSeek Harness 新建供应商时，切一下“自定义模型 API / 内置目录提供商”，已填的内容也会清空：

![切换新建类型后表单被清空](./ui-interaction-review/a1-create-form-wiped.png)

**原因**：

- 三个页面按当前视图条件渲染，切走就卸载，草稿随之丢失（[usage-dashboard.tsx:110](../src/components/dashboard/usage-dashboard.tsx#L110)）。全站也没有关闭网页前的提醒。
- 切换新建类型时，直接用空草稿覆盖当前内容（[dsh/provider-workbench.tsx:195](../src/components/dashboard/dsh/provider-workbench.tsx#L195)）。

**修复**：

1. 三个配置页改用 React 的 `<Activity>` 包住，切走时只隐藏、不卸载，草稿自然保留。Next 自带文档 `02-guides/preserving-ui-state.md` 推荐这种做法。

   ```tsx
   <Activity mode={route.view === "kcode" ? "visible" : "hidden"}>
     <KcodeConfigView onOpenPresets={() => changeView("presets")} onDirtyChange={onKcodeDirty} />
   </Activity>
   ```

2. 每次切回页面都会重新读取配置，这时要区分有没有草稿：没有草稿就用 `refresh({ bumpRevision: true })` 重建编辑器，有草稿就只刷新数据。否则外部改动会被误标成“未保存”。位置：[kcode-config-view.tsx:138](../src/components/dashboard/kcode-config-view.tsx#L138)、[dsh-config-view.tsx:104](../src/components/dashboard/dsh-config-view.tsx#L104)、[model-presets-view.tsx:123](../src/components/dashboard/model-presets-view.tsx#L123)。
3. 三个页面用 `onDirtyChange` 上报是否有草稿，由 `UsageDashboard` 注册 `beforeunload`，刷新或关闭网页前提醒。
4. 新建供应商时，两种类型各存一份草稿，切换时存取，不再清空。

<a id="a2"></a>

### A2 从会话详情切走后，筛选栏消失

![从会话详情去总览和日志，筛选栏都不见了](./ui-interaction-review/a2-filter-bar-missing.png)

**问题**：看过会话详情后，总览、日志等页面的时间和筛选整行不见。点“查看同模型”进日志，模型条件已经生效，但页面上看不出来。再点“会话”仍停在详情里，回不到列表。

**原因**：切换页面时没有清掉 `route.session`（[usage-dashboard.tsx:65](../src/components/dashboard/usage-dashboard.tsx#L65)），而筛选栏只在没有打开会话时显示（[usage-dashboard.tsx:112](../src/components/dashboard/usage-dashboard.tsx#L112)）。网址里只有会话页才写会话，所以刷新后又正常，看起来像偶发问题。

**修复**：

1. `changeView` 里加上 `session: null`，点“会话”就回到列表。
2. 在 `dashboard-url.ts` 加一个归一化函数，`navigate` 和 `update` 都先过一遍，避免以后别处再漏：

   ```ts
   /** 会话详情只属于会话页，切到其他页面时一并清掉。 */
   export function normalizeDashboardRoute(route: DashboardRoute): DashboardRoute {
     return route.session !== null && route.view !== "sessions" ? { ...route, session: null } : route;
   }
   ```

<a id="a3"></a>

### A3 补了价格，总览仍提示未定价

![补完价格后横幅仍在，按 F5 才消失](./ui-interaction-review/a3-unpriced-banner-stale.png)

**问题**：

- 在价格目录补上模型价格后，总览仍说 362 条未定价，点“立即同步”也没用，按 F5 才消失。
- 改已有价格不会影响历史成本，编辑弹窗里没有说明。
- 横幅没写是哪个模型未定价，跳到价格目录后也查不到。

**原因**：价格变化不会改变用量数据的 revision，必须主动重查。“模型与价格”页传了 `onPricingChanged`（[usage-dashboard.tsx:121](../src/components/dashboard/usage-dashboard.tsx#L121)），价格目录没有传（[usage-dashboard.tsx:110](../src/components/dashboard/usage-dashboard.tsx#L110)）。后端只补算还没有成本的记录（[usage-store.ts:969](../src/lib/usage-store.ts#L969)）。

**修复**：

1. 改成 `<PricingView onPricingChanged={usage.controller.reload} />`，在保存、删除和同步 models.dev 成功后调用。
2. 保存成功后提示：“已保存。未定价的历史请求已按新价补算，之前算出成本的请求不变。”
3. 横幅按钮改为打开“模型与价格”页，那里每个未定价模型旁边就有“绑定价格”（[data-notices.tsx:51](../src/components/dashboard/data-notices.tsx#L51)）。

<a id="a4"></a>

### A4 价格保存失败，看不到原因

![错误显示在弹窗背后](./ui-interaction-review/a4-pricing-error-hidden.png)

**问题**：输入价格填 `abc` 再点保存，弹窗里没有任何反应。错误其实显示在弹窗背后的页面上，既模糊又被挡住。

**原因**：保存失败写进了页面级的 `error`（[pricing-view.tsx:153](../src/components/dashboard/pricing-view.tsx#L153)），显示位置在页面里（[pricing-view.tsx:222](../src/components/dashboard/pricing-view.tsx#L222)）。

**修复**：单独加一个 `editorError`，显示在弹窗的“保存”按钮上方，带 `role="alert"`；打开弹窗和重新保存时清空。四个价格输入框加 `inputMode="decimal"`。

<a id="a5"></a>

### A5 余额查询失败一次，之前的余额就消失

![查询失败后余额消失，刷新网页又出现](./ui-interaction-review/a5-balance-lost.png)

**问题**：

- 供应商限流一次，卡片上的余额就没了，刷新整个网页才回来。页面底部却写着“继续展示上次成功值”。
- 倒计时先显示几秒，等完再点一次又变成 293 秒。
- 限流被说成“网络波动或服务暂不可用”。

**原因**：前端自己推算缓存，只更新了 `lastResult`，没有更新上次成功值、冷却截止时间和冷却原因（[balance-view.tsx:913](../src/components/dashboard/balance-view.tsx#L913)）。这些服务端都已经存好了（[balance-store.ts:329](../src/lib/balance-store.ts#L329)）。

**修复**：

1. 查询接口多返回一个 `entry`，内容就是服务端存的完整缓存条目。`executeQuery` 的三个返回处都要带上。
2. 前端直接用它覆盖本地数据，删掉 `throttleUntil` 那套推算：

   ```ts
   setCache((previous) => ({ ...previous, [id]: outcome.entry }));
   ```

3. 冷却时显示原因和剩余时间，例如“供应商限流（HTTP 429），已暂停查询”“冷却中，4 分 53 秒后可刷新”。节流和冷却期间禁用刷新按钮。

<a id="a6"></a>

### A6 覆盖和清空配置都不确认

![直接写入会整条覆盖，只有一行灰字提示](./ui-interaction-review/a6-preset-overwrite.png)

**问题**：用预设“直接写入”时，如果 Kimi Code 里已有同名模型，会整条覆盖，点一下就生效。下面是一次写入前后的差别，1M 上下文、思考、图片能力和档位全没了：

```diff
 [models."acme/k3-pro"]
-max_context_size = 1048576
-capabilities = [ "thinking", "image_in", "tool_use" ]
-support_efforts = [ "low", "high" ]
-default_effort = "high"
+max_context_size = 200000
+capabilities = [ "tool_use" ]
```

Kimi Code 页的“清空子代理配置”（×）和“清空池”也一样，点一下就写入文件，不能撤销（[global-settings-bar.tsx:385](../src/components/dashboard/kcode/global-settings-bar.tsx#L385)、[global-settings-bar.tsx:418](../src/components/dashboard/kcode/global-settings-bar.tsx#L418)）。

**原因**：`write()` 直接提交整个模型节点，没有确认步骤（[harness-apply-panel.tsx:97](../src/components/dashboard/presets/harness-apply-panel.tsx#L97)）。

**修复**：

1. 目标已存在时，按钮文字改成“覆盖已有模型…”。点击后在原位展开确认框，列出会改动和会被删掉的字段，例如“max_context_size：1048576 → 200000”，再点“确认覆盖”才写入。比较时忽略接口附加的 `provider`、`has_api_key`、`api_key_masked`。
2. 两个清空按钮改成原位两步确认，和同页删除供应商的做法一致。

<a id="a7"></a>

### A7 搜索日志后不会回到第一页

![在第 41 页搜索，落在结果的最后一页](./ui-interaction-review/a7-log-search-last-page.png)

**问题**：在第 41 页搜索 `sonnet`，直接落在结果的第 10 页，也就是最后一页，看到的是最旧的记录。

**原因**：搜索时没有重置页码（[usage-dashboard.tsx:81](../src/components/dashboard/usage-dashboard.tsx#L81)），旧页码随后又被写回控制器（[use-usage-data.ts:37](../src/components/dashboard/hooks/use-usage-data.ts#L37)）。会话搜索已经处理了这一点（[usage-dashboard.tsx:86](../src/components/dashboard/usage-dashboard.tsx#L86)）。

**修复**：照会话搜索的写法，关键词变化时把页码归零：

```ts
const changeLogFilters = (next: LogFilters) => {
  const nextSearch = next.search ?? "";
  const searchChanged = nextSearch !== search;
  if (next.status !== route.logs.status || (searchChanged && route.logs.page !== 0)) {
    setRoute({ logs: { ...route.logs, status: next.status, page: 0 } });
  }
  if (searchChanged) setSearch(nextSearch);
};
```

<a id="a8"></a>

### A8 思考档位打不出逗号

![键入 low, high, max 变成 lowhighmax](./ui-interaction-review/a8-effort-comma.png)

**问题**：输入框提示用逗号分隔，实际键入 `low, high, max` 会变成 `lowhighmax`，只有整段粘贴才正常。

**原因**：输入框的内容由数组拼成，每按一个键又拆开并去掉空项，刚打的逗号马上被去掉（[model-accordion-row.tsx:748](../src/components/dashboard/kcode/model-accordion-row.tsx#L748)）。

**修复**：换成模型预设页已有的 `TagInput`（[preset-form.tsx:127](../src/components/dashboard/presets/preset-form.tsx#L127)），按回车或逗号添加一项，两个页面的输入方式也统一了。它的移除按钮读作“移除规则”，改成通用的“移除”。

<a id="a9"></a>

### A9 手机上选好的自定义时间被丢弃

![填好日期后点应用筛选，仍是近 30 天](./ui-interaction-review/a9-mobile-custom-range.png)

**问题**：选“自定义时间段”并填好日期，点底部最显眼的“应用筛选”，结果仍是近 30 天。必须先点中间的“应用时间”才有效，而且下拉框一直显示旧的范围。

**原因**：选“自定义时间段”只打开了内层选择器，没有改外层草稿（[global-filter-bar.tsx:301](../src/components/dashboard/global-filter-bar.tsx#L301)），“应用筛选”提交的是旧草稿（[global-filter-bar.tsx:349](../src/components/dashboard/global-filter-bar.tsx#L349)）。

**修复**：手机面板里去掉“取消 / 应用时间”，只留底部一个提交按钮。

1. `CustomRangePicker` 加 `onChange`，每次改日期都交给外层，日期无效时传 `null`；`onApply` 改为可选，不传就隐藏它自己的按钮。桌面弹窗保持现状。
2. 选“自定义时间段”时，立即把草稿改成 `range: "custom"` 并带上默认起止时间。
3. 日期无效时，现有的禁用条件会让“应用筛选”变灰，不用另外处理。

<a id="a10"></a>

### A10 按小时选时间，最后一小时没算进去

![界面说算到 18:59:59，实际只到 18:00:59](./ui-interaction-review/a10-hour-precision.png)

**问题**：结束时间选“18 时”，界面说明写着统计到 18:59:59，实际只到 18:00:59。示例数据因此少了 16 条（239 条，应为 255 条）。桌面和手机共用同一个组件，都受影响。设计稿 5.3 节也要求小时精度结束于 `HH:59:59.999`。

**原因**：小时精度下结束分钟固定为 0，换算时只补了秒（[custom-range-picker.tsx:86](../src/components/dashboard/custom-range-picker.tsx#L86)）。

**修复**：

1. 小时精度时，结束分钟按 59 计算。
2. `defaultCustomRange()` 的结束时间改成当天 23:59:59.999（[usage.ts:602](../src/lib/usage.ts#L602)），同时改 [usage.test.ts:273](../src/lib/usage.test.ts#L273) 的断言。
3. 再次打开选择器时，结束分钟是 59 也按小时精度显示（[custom-range-picker.tsx:79](../src/components/dashboard/custom-range-picker.tsx#L79)）。

---

## 3. B 类：操作费劲或反馈不清

<a id="b1"></a>

### B1 翻页、排序、切标签都跳回页面顶部

![翻页后页面跳回最顶部](./ui-interaction-review/b1-paging-jumps-to-top.png)

**问题**：会话列表在页面下半部分，每点一次“下一页”都要重新往下滚。日志排序、切换性能和用量的标签也会跳。页内的“返回会话列表”同样回到顶部，而浏览器后退能回到原位置。

**原因**：每次 `navigate` 都执行 `scrollTo(0, 0)`（[use-dashboard-route.ts:26](../src/components/dashboard/hooks/use-dashboard-route.ts#L26)）。

**修复**：

1. 只有页面或会话变了才回到顶部，翻页、排序、切标签保持原位置。
2. 翻页后如果列表顶部已在屏幕外，就把列表顶部滚回来。写在 `RequestPagination` 里，日志、会话和会话详情共用（[usage-tables.tsx:74](../src/components/dashboard/usage-tables.tsx#L74)）。
3. 从列表进入详情时，在历史记录里做个标记；“返回会话列表”看到标记就用浏览器后退，否则走原来的逻辑。

<a id="b2"></a>

### B2 保存失败的原因离按钮太远

![保存按钮在底部，失败原因在顶部](./ui-interaction-review/b2-save-error-offscreen.png)

**问题**：保存按钮在页面底部，失败原因显示在编辑区最上面。截图里两者相距约 1800px，点了保存像没反应。

**原因**：错误只渲染在编辑区顶部（[kcode/provider-workbench.tsx:573](../src/components/dashboard/kcode/provider-workbench.tsx#L573)、[dsh/provider-workbench.tsx:621](../src/components/dashboard/dsh/provider-workbench.tsx#L621)）。

**修复**：把错误显示在底部保存栏的提示文字位置，用红色并带 `role="alert"`，和模型预设页的现有做法一致（[preset-editor.tsx:887](../src/components/dashboard/presets/preset-editor.tsx#L887)）。校验失败时，顺便把出错的模型滚动到可见位置。

<a id="b3"></a>

### B3 “未找到数据目录”横幅常驻，首次使用没有引导

<img src="./ui-interaction-review/b3-source-banner-mobile.png" alt="手机首屏被两条横幅占掉四分之一" width="360">

![第一次使用时的总览](./ui-interaction-review/b3-first-run.png)

**问题**：

- 13 个来源没装全就会一直提示，每个数据页都有，不能关闭，还显示 `pidesktop` 这类内部代号。
- 第一次使用、一个来源都没有时，仍说“其他来源不受影响”，也没有告诉用户该做什么。

**原因**：只要有一个来源不可用就显示，名称直接取内部代号（[data-notices.tsx:50](../src/components/dashboard/data-notices.tsx#L50)）。

**修复**：

1. 只提醒“以前能读到、现在读不到”的来源。把出现过的来源记在 localStorage 里；从没装过的不算异常，在设置里照样能查看。
2. 名称改用 `getHarnessLabel()`，横幅加关闭按钮。
3. 一个来源都没有时，不显示横幅和空的指标卡，换成引导：支持哪些工具、默认读取哪些目录，并给出“检查数据源”按钮。

<a id="b4"></a>

### B4 带条件跳进日志，可能得到 0 条

![之前选的失败状态还在，结果是 0 条](./ui-interaction-review/b4-drilldown-empty.png)

**问题**：在日志页选过“失败”或留着搜索词，之后从用量表点“日志”，条件会叠加，经常得到 0 条。另外，从日历点“查看当日日志”后，总览的时间范围也变成了那一天，设计稿第 9 节要求保持不变。

**原因**：跳转时保留了日志页自己的状态和搜索词（[usage-dashboard.tsx:66](../src/components/dashboard/usage-dashboard.tsx#L66)）；当日日志直接改了全局时间范围（[usage-dashboard.tsx:120](../src/components/dashboard/usage-dashboard.tsx#L120)）。

**修复**：

1. `drilldown` 里清空搜索词，并把 `logs.status` 设为 `undefined`。
2. “查看当日日志”先记下原来的时间范围，从日志切到别的页面时还原。

<a id="b5"></a>

### B5 日历的请求数对不上“全部历史”

![写着全部历史，数字却是今天的](./ui-interaction-review/b5-calendar-count.png)

**问题**：日历页左边写“全部历史”，右边的请求数却来自看不见的全局时间范围，默认只有今天的数量。另外，看完某天的日志再返回，日历会跳回最近一天。

**原因**：请求数固定取全局筛选的汇总（[usage-dashboard.tsx:112](../src/components/dashboard/usage-dashboard.tsx#L112)）；选中的日期存在日历组件内部，离开就丢（[stats-view.tsx:1048](../src/components/dashboard/stats-view.tsx#L1048)）。

**修复**：

1. 日历标签下，请求数改用 `state.stats.data.daily` 的合计。
2. 把选中的日期、月份和视图模式提到 `UsageDashboard` 保存，返回时还原。

<a id="b6"></a>

### B6 没填也提示未保存，填了却会静默丢弃

![什么都没填也提示尚未保存](./ui-interaction-review/b6-empty-form-warns.png)

**问题**：

- 点“新增”后一个字没填，切到别的供应商也提示未保存。
- 填了很多内容再点“取消”，直接丢弃，不确认。
- 余额供应商和价格弹窗，点弹窗外面就关闭，已填内容全丢。

**原因**：

- 只要在新建就上报未保存：[kcode/provider-workbench.tsx:137](../src/components/dashboard/kcode/provider-workbench.tsx#L137)、[dsh/provider-workbench.tsx:167](../src/components/dashboard/dsh/provider-workbench.tsx#L167)、[preset-editor.tsx:194](../src/components/dashboard/presets/preset-editor.tsx#L194)。
- 弹窗默认允许点外部关闭：[balance-view.tsx:538](../src/components/dashboard/balance-view.tsx#L538)、[pricing-view.tsx:272](../src/components/dashboard/pricing-view.tsx#L272)。

**修复**：

1. 三处的 `onDirtyChange(isDirty || creating)` 都改成 `onDirtyChange(isDirty)`。DeepSeek Harness 的“内置目录提供商”会自动选中第一项，比较时要以这个初始值为准。
2. 点“取消”时，如果确实填了内容，先在原位确认。
3. 两个弹窗加上 Base UI 自带的 `disablePointerDismissal`，只能用按钮或 Esc 关闭。

<a id="b7"></a>

### B7 列头看不出能排序

![日志列头悬停没有提示，会话列表有](./ui-interaction-review/b7-sort-affordance.png)

**问题**：日志和用量表的列头能点击排序，但平时和悬停时都没有图标。会话列表悬停时有。

**原因**：图标平时透明，靠外层的 `group/header` 触发显示（[sortable-table-head.tsx:59](../src/components/dashboard/sortable-table-head.tsx#L59)），日志和用量表的表头没有加这个类。

**修复**：把触发条件放到按钮自己身上（`group/sort`），不再依赖外层。图标平时 40% 不透明，悬停或键盘聚焦时完全显示。

<a id="b8"></a>

### B8 最醒目的“立即同步”与本页无关

![余额页的立即同步只同步用量日志](./ui-interaction-review/b8-sync-button-on-tools.png)

**问题**：余额、价格目录和三个配置页的右上角也是“立即同步”，但它只同步用量日志，容易让人以为能刷新本页。

**修复**：只在数据页显示，用现有的 `dataViews.has(route.view)` 判断（[usage-dashboard.tsx:102](../src/components/dashboard/usage-dashboard.tsx#L102)）。

<a id="b9"></a>

### B9 不能用中键在新标签页打开

**问题**：侧边栏、平板导航和手机底部标签都是按钮，中键点击没反应，也没有链接的右键菜单。

**原因**：导航项用了 `<button>`（[sidebar.tsx:97](../src/components/dashboard/sidebar.tsx#L97)、[sidebar.tsx:154](../src/components/dashboard/sidebar.tsx#L154)、[sidebar.tsx:182](../src/components/dashboard/sidebar.tsx#L182)）。

**修复**：改成 `<a href={serializeDashboardRoute({ ...route, view, session: null })}>`。普通左键点击时阻止默认行为，走原来的切换逻辑；中键或带 Ctrl、Shift 时交给浏览器。`e2e/balance.spec.ts:18` 和 `e2e/dashboard.spec.ts:90` 按“按钮”查找导航，要一起改成“链接”。

---

## 4. C 类：手机端

<a id="c1"></a>

### C1 价格目录页头挤成一窄列

<img src="./ui-interaction-review/c1-mobile-pricing-header.png" alt="标题和说明只剩 44px 宽，压在搜索框上" width="360">

**问题**：标题和说明只剩 44px 宽，还压在搜索框上。下面的价格表只能看到模型名，价格和操作要横向滑动。

**原因**：标题区可以无限压缩，搜索框占住 260px，两者挤在同一行（[pricing-view.tsx:175](../src/components/dashboard/pricing-view.tsx#L175)）。

**修复**：手机上标题区独占一行（`basis-full sm:flex-1 sm:basis-0`），搜索框占满宽度，到 `sm` 以上才限制 260px。价格表在手机上改成卡片，一张卡放下四个价格和编辑、删除按钮。

<a id="c2"></a>

### C2 日志搜索框过窄，“列”菜单不起作用

![搜索框只剩 63px，勾选列后卡片不变](./ui-interaction-review/c2-mobile-log-toolbar.png)

**问题**：搜索框只剩 63px 宽，放不下几个字。“列”菜单里勾选任何一项，下面的卡片都不会变。

**原因**：状态、搜索和“列”挤在同一行（[request-log-view.tsx:133](../src/components/dashboard/request-log-view.tsx#L133)）；手机上显示的是卡片，不读取列和密度设置（[request-log-view.tsx:204](../src/components/dashboard/request-log-view.tsx#L204)）。

**修复**：手机上搜索框单独占一行（`order-last basis-full`），“列与密度”只在 `md` 以上显示。

<a id="c3"></a>

### C3 点选供应商后，编辑区在屏幕外

<img src="./ui-interaction-review/c3-mobile-editor-below.png" alt="点了供应商，编辑区在屏幕下方" width="360">

**问题**：点了列表里的供应商，只有列表项变色，编辑区在屏幕下方看不到，像没点中。

**原因**：窄屏改成单栏，列表和编辑区之间还隔着“原始配置”面板（[kcode-config-view.tsx:461](../src/components/dashboard/kcode-config-view.tsx#L461)）。

**修复**：点选后如果编辑区不在屏幕内，就滚到编辑区顶部。窄屏下把“原始配置”移到编辑区下面。DeepSeek Harness 是同样的布局，一起改；模型预设没有“原始配置”，只加滚动。

<a id="c4"></a>

### C4 没有登录账号和安装应用的入口

![顶栏和更多面板里都没有账号入口](./ui-interaction-review/c4-mobile-no-account-entry.png)

**问题**：手机上找不到登录账号和安装应用，“更多”面板里也没有。打开会话、模型等页面时，底部也没有任何一项高亮。

**原因**：两个按钮在窄屏被隐藏（[usage-dashboard.tsx:104](../src/components/dashboard/usage-dashboard.tsx#L104)）；“更多”从不高亮（[sidebar.tsx:180](../src/components/dashboard/sidebar.tsx#L180)）。

**修复**：把两个入口放到“更多”面板底部（[sidebar.tsx:121](../src/components/dashboard/sidebar.tsx#L121)）。`CloudAccountButton` 会定时查询状态，顶栏和面板不要同时挂载两份。当前页面不在底部标签里时，高亮“更多”。

---

## 5. D 类：可读性和键盘

<a id="d1"></a>

### D1 浅色主题文字对比度不足

![四处对比度过低的文字](./ui-interaction-review/d1-low-contrast.png)

**问题**：设计稿要求对比度至少 4.5 : 1，图中四处只有 1.1 到 2.1，云同步的“最近错误”几乎看不见。深色主题基本达标。

**原因**：这些地方直接写了偏亮的颜色，只适合深色背景：[cloud-account.tsx:336](../src/components/dashboard/cloud-account.tsx#L336)、[pricing-view.tsx:227](../src/components/dashboard/pricing-view.tsx#L227)、[balance-view.tsx:302](../src/components/dashboard/balance-view.tsx#L302)、[stats-view.tsx:136](../src/components/dashboard/stats-view.tsx#L136)。

**修复**：

1. 状态文字统一改用语义色：红色系用 `text-danger`，黄色系用 `text-warning`，绿色系用 `text-success`，底色用对应的 `bg-*-surface`。
2. 语义色本身也略浅，浅色主题按下表微调，设计稿 3.1 节的色表同步更新：

   | 变量 | 现在 | 建议 | 对比度变化 |
   | --- | --- | --- | --- |
   | `--primary` | `#0e7fb3` | `#0c76a8` | 白字 4.46 → 5.03 |
   | `--accent-foreground` | `#0e7fb3` | `#0b719f` | 浅蓝底 3.99 → 4.84 |
   | `--success` | `#0f8a4c` | `#0e7e46` | 浅绿底 3.96 → 4.61 |
   | `--warning` | `#a96500` | `#a05f00` | 浅橙底 4.20 → 4.62 |
   | `--danger` | `#c93a3a` | `#c33838` | 浅红底 4.42 → 4.65 |

3. 日历色阶改成 15%、30%、45%、100% 四档，只有最深一档用白字，其余用深色字。
4. 侧边栏的分组标题去掉 `/70` 透明度（[sidebar.tsx:89](../src/components/dashboard/sidebar.tsx#L89)）。

<a id="d2"></a>

### D2 键盘焦点框太淡

![焦点框几乎看不出来](./ui-interaction-review/d2-focus-ring.png)

**问题**：用 Tab 键移动时，很难看出焦点在哪。焦点框对比度只有约 1.2 到 1.4。

**原因**：浅色主题的 `--ring` 是很浅的蓝（[globals.css:85](../src/app/globals.css#L85)），全局轮廓又只用了一半透明度（[globals.css:132](../src/app/globals.css#L132)）。

**修复**：浅色主题 `--ring` 改成 `#0c76a8`，全局的 `outline-ring/50` 改成 `outline-ring`。

<a id="d3"></a>

### D3 键盘不能触发模型行里的按钮

![焦点在复制上按回车，只展开了这一行](./ui-interaction-review/d3-keyboard-copy.png)

**问题**：在 Kimi Code 的模型行里，用键盘选中“复制”再按回车，只会展开或收起这一行。“设为默认”和“删除”在同一行里，也有同样的问题。

**原因**：整行本身是一个按钮，按键先被它拦下（[model-accordion-row.tsx:212](../src/components/dashboard/kcode/model-accordion-row.tsx#L212)）。

**修复**：在行的 `onKeyDown` 开头加一句，只处理焦点在行本身的情况：

```ts
if (event.target !== event.currentTarget) return;
```

更彻底的做法是照 [dsh/model-row.tsx:149](../src/components/dashboard/dsh/model-row.tsx#L149) 的结构，让展开按钮和操作按钮并列，不再互相嵌套。

<a id="d4"></a>

### D4 等宽字体里的中文变成宋体

![分、秒和标题显示成宋体](./ui-interaction-review/d4-mono-chinese-font.png)

**问题**：会话时长里的“分”“秒”、配置页的“新建供应商”等文字，在 Windows 上显示成宋体，和其他文字不一致。

**原因**：等宽字体只指定了 JetBrains Mono，没有中文字体，系统自动换成了新宋体（[globals.css:11](../src/app/globals.css#L11)）。

**修复**：在后面补上中文字体：

```css
--font-mono: var(--font-jetbrains-mono), var(--font-noto-sans), "PingFang SC", "Microsoft YaHei", ui-monospace, monospace;
```

<a id="d5"></a>

### D5 小字太多

![红底是 11px 及以下的文字](./ui-interaction-review/d5-small-text.png)

**问题**：DeepSeek Harness 页 95 段文字里有 68 段不超过 11px，Kimi Code 页 84 段里有 45 段。设计稿规定辅助文字是 12px。

**原因**：面板组件里共有 317 处 `text-[10px]` 或 `text-[11px]`。

**修复**：先改配置页，字段名和说明统一到 12px（`text-xs`），旁边的英文键名（如 `display_name`）可以保留 11px。其他页面随后按同样标准处理。

---

## 6. E 类：顺手可改

![错别字和缺失的环境变量名](./ui-interaction-review/e1-copy-issues.png)

<a id="e1"></a>

- **E1 错别字**：“写入选民与设置页展示的 displayName”应为“写入选择器…”（[dsh/provider-workbench.tsx:732](../src/components/dashboard/dsh/provider-workbench.tsx#L732)）。

<a id="e2"></a>

- **E2 缺环境变量名**：设置里 OpenCode 和 StepCode 显示成“可通过 指定数据目录”，因为提示表里没有这两项（[settings-dialog.tsx:7](../src/components/dashboard/settings-dialog.tsx#L7)）。补上：
  - OpenCode：`OPENCODE_DB` 或 `OPENCODE_DATA_DIR`
  - StepCode：`STEP_CODING_AGENT_DIR` 或 `STEP_CODING_AGENT_SESSION_DIR`

<a id="e3"></a>

- **E3 英文报错**：连不上本地服务时直接显示 “Failed to fetch”，而且筛选已显示近 7 天，数字还是近 30 天的（见下图）。在 `queryError` 里遇到 `TypeError` 时，改成“连不上本地服务，请确认 Y Token 仍在运行”，并说明当前显示的是上一次的数据（[usage-dashboard-controller.ts:109](../src/lib/usage-dashboard-controller.ts#L109)）。

  ![断网时露出英文报错，数字与筛选不符](./ui-interaction-review/e3-offline-message.png)

<a id="e4"></a>

- **E4 打开时闪一下**：直接打开某个页面的链接，会先闪一下“总览”和浅色主题，因为网址和主题都要等页面加载后才读取（[use-dashboard-route.ts:7](../src/components/dashboard/hooks/use-dashboard-route.ts#L7)、[use-display-preferences.ts:6](../src/components/dashboard/hooks/use-display-preferences.ts#L6)）。
  - 主题：在 `layout.tsx` 的 `<head>` 里加一段内联脚本，绘制前就读取 `y-token-theme`。Next 自带文档 `02-guides/preventing-flash-before-hydration.md` 有现成写法。
  - 页面：`ready` 之前显示骨架屏，不显示“总览”。

---

## 7. 实施顺序

| 批次 | 内容 | 说明 |
| --- | --- | --- |
| 第一批 | A1–A10 | 影响数据和已填内容，优先修 |
| 第二批 | B1–B9、D3、D4、E1–E4 | 多数改动很小；B3、B9 稍大 |
| 第三批 | C1–C4 | 手机布局，集中改、集中看效果 |
| 第四批 | D1、D2、D5 | 影响全站观感，单独提交，方便对比 |

A1、A2、A3、A7、B1、B4、B5、B8、C4 都要改 `usage-dashboard.tsx`，按顺序改，不要并行。

## 8. 待确认

1. **改已有价格时，历史成本要不要重算？** 现在不重算，删除价格的确认框里也是这么写的。建议维持，只补上说明（A3）。如果要重算，可以复用绑定价格时的重算逻辑（[usage-store.ts:1113](../src/lib/usage-store.ts#L1113)）。
2. **主色能否略微加深？** D1 建议从 `#0e7fb3` 改成 `#0c76a8`，按钮上的白字才能达到 4.5 : 1。

## 9. 不作为问题处理

以下行为和设计稿一致，这次不改：

- 从排行跳转带上的模型、供应商等条件，会保留到其他页面（第 5 节）。
- 日志搜索词不写进网址（13.3 节）。
- 手机日志卡片不显示速度和首字，放在详情里（10.2 节）。

---

<a id="review"></a>

## 10. 复查：遗留和新问题

> 复查日期：2026-12-25  
> 复查范围：`1944748..5d640a7`，本节行号以 `5d640a7` 为准

32 项里有 22 项修复到位，另外 10 项有遗留或带出了新问题：A1、A6、A9、B2、B3、B4、B6、D1、E3、E4。

R1–R7 会丢内容、丢设置或误导用户，建议合并前先修。R8–R18 影响较小，其中 R15–R18 是已到位项里的小问题。

| 编号 | 对应 | 问题 | 主要改动位置 |
| --- | --- | --- | --- |
| [R1](#r1) | A1、B6 | DeepSeek Harness 新建时切换类型，草稿仍会丢 | `dsh/provider-workbench.tsx` |
| [R2](#r2) | A6 | 子代理下拉框仍能一键清空模型池 | `global-settings-bar.tsx` |
| [R3](#r3) | B4 | 在当日日志里改的时间会被丢掉 | `usage-dashboard.tsx`、`use-dashboard-route.ts` |
| [R4](#r4) | B3 | 首次导入时误报没有数据源 | `usage-dashboard.tsx` |
| [R5](#r5) | E3 | 断网点“立即同步”仍是英文报错 | `usage-refresh-controller.ts` |
| [R6](#r6) | B6 | 点底部的“取消”像没反应 | 三个编辑器 |
| [R7](#r7) | B2 | 校验失败时滚错模型，也看不到原因 | `dsh/provider-workbench.tsx`、三个编辑器 |
| [R8–R18](#r8) | 见各条 | 影响较小的问题 | 见各条 |

<a id="r1"></a>

### R1 新建时切换类型，草稿仍会丢（A1、B6）

![切换类型后换供应商，填的内容没了](./ui-interaction-review/r1-dsh-draft-lost.png)

**问题**：DeepSeek Harness 新建供应商时，填好自定义表单，再切到“内置目录提供商”。这时换供应商、去别的页面、点“取消”或关闭网页，都没有提醒，填的内容直接丢失。

**原因**：未保存判断只看当前显示的类型（[dsh/provider-workbench.tsx:185](../src/components/dashboard/dsh/provider-workbench.tsx#L185)）。B6 把上报条件从 `isDirty || creating` 改成 `isDirty` 之后，暂存在 `createDraftsRef` 里的另一份草稿就不算未保存了。

**修复**：

1. `createDraftsRef` 改成 state，内容变化时才会重新判断。
2. 两种类型都和各自的初始值比较，任意一份改过就算未保存。下面的 `initialSnapshots` 按类型存初始值的快照：

   ```ts
   const otherKind: CreateKind = createKind === "custom" ? "catalog" : "custom";
   const other = creating ? createDrafts[otherKind] : undefined;
   const isDirty =
     serializeDraftSnapshot(draft, models) !== initialSnapshots[createKind] ||
     (other !== undefined && serializeDraftSnapshot(other.draft, other.models) !== initialSnapshots[otherKind]);
   ```

3. 换供应商、换页面、取消和 `beforeunload` 本来就用 `isDirty`，不用另外改。

<a id="r2"></a>

### R2 子代理下拉框仍能一键清空模型池（A6）

![下拉框选“未配置”后，整个模型池被清空](./ui-interaction-review/r2-secondary-cleared.png)

**问题**：两个清空按钮加了确认，旁边的下拉框没有。选“未配置（跟随主模型）”会立刻写入文件，选好的模型池也一起删掉，不能撤销。

**原因**：这个选项直接提交 `secondaryModel: null`（[global-settings-bar.tsx:341](../src/components/dashboard/kcode/global-settings-bar.tsx#L341)）。

**修复**：选中时只打开已有的确认，不写入：

```ts
if (value === "__none__") {
  setConfirmClear("config");
  return;
}
```

确认旁边补一句影响，例如“模型池里的 3 个模型也会移除”。× 按钮用的是同一个确认，会一起生效。

<a id="r3"></a>

### R3 在当日日志里改的时间会被丢掉（B4）

![改成近 30 天，点总览又变回近 7 天](./ui-interaction-review/r3-day-range-override.png)

**问题**：

- 从日历点“查看当日日志”，再手动把时间改成近 30 天，离开日志后又变回进来前的范围。
- 进日志后刷新网页，或去会话页再用浏览器后退，之后打开总览，总览仍停在那一天，B4 的原问题还在。中键点侧边栏打开的新标签页也一样。

**原因**：原来的范围只记在组件的 ref 里（[usage-dashboard.tsx:68](../src/components/dashboard/usage-dashboard.tsx#L68)）。离开日志时只要有备份就还原，不管用户有没有改过（[usage-dashboard.tsx:94](../src/components/dashboard/usage-dashboard.tsx#L94)）；刷新网页或离开过日志页，备份又没了。侧边栏链接直接按当前范围生成（[sidebar.tsx:114](../src/components/dashboard/sidebar.tsx#L114)）。

**修复**：

1. 在 `DashboardRoute` 里加一个可选字段 `returnRange`，进入当日日志时记下原来的范围。它不写进网址，而是随 `pushState`、`replaceState` 存进 `history.state`，页面加载和 `popstate` 时再读回来，这样刷新和后退都不会丢。
2. 用户在日志页改了时间范围，就清掉 `returnRange`；只改其他条件时保留。
3. 离开日志页时用它还原。切换页面和生成侧边栏链接共用同一个函数算目标路由。
4. `update()` 现在会用 `null` 覆盖 `history.state`（[use-dashboard-route.ts:34](../src/components/dashboard/hooks/use-dashboard-route.ts#L34)），要改成保留原有内容，否则 B1 的返回标记也可能丢。

<a id="r4"></a>

### R4 首次导入时误报没有数据源（B3）

![正在导入，却显示还没有读到数据源](./ui-interaction-review/r4-first-import.png)

**问题**：第一次启动时，日志还在导入，页面就显示“还没有读到本机的数据源”，让人以为目录不对。[性能记录](./usage-api-performance-milestones.md)里首次导入约 10 到 12 秒，这段时间都是错误提示。

**原因**：导入完成前，接口返回 `snapshotAvailable: false` 和空的来源列表。`noSources` 没有区分“还没扫描”和“扫描了但没找到”（[usage-dashboard.tsx:152](../src/components/dashboard/usage-dashboard.tsx#L152)），而且排在“还没有快照”之前判断（[usage-dashboard.tsx:188](../src/components/dashboard/usage-dashboard.tsx#L188)）。

**修复**：

1. 等首次导入完成再判断。一个来源都没有时，首次导入后 `snapshotAvailable` 也是 `true`，引导照常出现：

   ```ts
   const noSources = view !== null && view.snapshotAvailable && !view.sources.some((source) => source.sourceAvailable);
   ```

2. 导入期间显示“正在导入本机会话记录，首次可能要十几秒”。可以用 `state.lastSyncedAt === null && !state.syncError` 判断还在导入，失败时才显示现有的“重新同步”。

<a id="r5"></a>

### R5 断网点“立即同步”仍是英文报错（E3）

![同步失败仍显示 Failed to fetch](./ui-interaction-review/r5-offline-sync.png)

**问题**：本地服务断开后点“立即同步”，显示“Failed to fetch，请检查本地数据目录”。默认每分钟一次的自动同步走同一段代码，不操作也会出现。

**原因**：E3 只改了查询用的 `queryError`。同步由 `UsageRefreshController` 负责，它直接显示原始报错（[usage-refresh-controller.ts:170](../src/lib/usage-refresh-controller.ts#L170)）。横幅里为“连不上本地服务”准备的说明（[data-notices.tsx:116](../src/components/dashboard/data-notices.tsx#L116)）因此从来不会出现。

**修复**：把 `queryError` 移到两个控制器都能引用的文件，例如 `src/lib/usage-error.ts`，同步失败时也用它转换。横幅改用导出的常量判断，不再匹配中文开头。

<a id="r6"></a>

### R6 点底部的“取消”像没反应（B6）

![点了底部的取消，确认条在屏幕外](./ui-interaction-review/r6-cancel-offscreen.png)

**问题**：新建时点底部的“取消”，确认条出现在编辑区最上面，截图里两者相距约 1350px，看起来像没点中，等于重现了 B2 的问题。Kimi Code、DeepSeek Harness 和模型预设都一样。

**原因**：顶部和底部的两个“取消”共用编辑区顶部的一条确认（[kcode/provider-workbench.tsx:465](../src/components/dashboard/kcode/provider-workbench.tsx#L465)、[dsh/provider-workbench.tsx:534](../src/components/dashboard/dsh/provider-workbench.tsx#L534)、[preset-editor.tsx:311](../src/components/dashboard/presets/preset-editor.tsx#L311)）。

**修复**：改成原位确认，和同页的删除供应商一致。点哪个“取消”，就在那个按钮的位置换成“放弃已填内容？”加“放弃”“继续编辑”两个按钮。做成一个小组件，三个编辑器共用，再删掉顶部的确认条。

<a id="r7"></a>

### R7 校验失败时滚错模型，也看不到原因（B2）

![出错的是第 5 个模型，却滚到第 1 个](./ui-interaction-review/r7-validation-wrong-model.png)

**问题**：

- DeepSeek Harness 里第 5 个模型没填 ID，点保存后页面跳到第 1 个模型，而它没有问题。
- 原因写在底部保存栏里，页面滚走后就看不到了，截图里在屏幕下方约 2550px 处。Kimi Code 会滚到正确的模型，但页面较长时同样看不到原因。

**原因**：

- 出错的模型是从报错文字里找模型 ID 认出来的（[dsh/provider-workbench.tsx:293](../src/components/dashboard/dsh/provider-workbench.tsx#L293)）。“第 5 个模型缺少模型 ID”里没有 ID，就退回到第一个。ID 互相包含时也会认错，例如 `k3` 和 `k3-pro`。
- 保存栏写了 `sticky bottom-0`（[dsh/provider-workbench.tsx:1266](../src/components/dashboard/dsh/provider-workbench.tsx#L1266)），但外层有 `overflow-hidden`（[dsh/provider-workbench.tsx:502](../src/components/dashboard/dsh/provider-workbench.tsx#L502)），实际不会固定在屏幕底部。另外两个编辑器相同。

**修复**：

1. 校验函数带上出错模型的序号，例如返回 `{ message, modelIndex }`，按序号滚动，不再从文字里猜。
2. 出错的模型行里也显示原因。
3. 三个编辑器外层的 `overflow-hidden` 改成 `overflow-clip`，保存栏就能固定在屏幕底部，原因始终可见。手机底部有标签栏，要用 `bottom-[calc(4rem+env(safe-area-inset-bottom))] md:bottom-0` 让开。

<a id="r8"></a>

### R8–R18 影响较小的问题

- **R8 “已保存”提示不消失（A1）**：保存后 3 秒内离开页面，再回来时提示一直在。`<Activity>` 隐藏页面时会执行清理函数，取消了负责清除提示的计时器（[kcode-config-view.tsx:82](../src/components/dashboard/kcode-config-view.tsx#L82)，另外两个配置页相同）。清理时同时把 `notice` 置空。
- **R9 草稿会覆盖外部改动（A1）**：带着草稿离开期间，如果 Kimi Code 自己给这个供应商新增了模型，回来保存会把它删掉，没有提示。草稿现在能长期保留，遇到这种情况的机会变大了。保存时带上开始编辑时的供应商内容，服务端发现和磁盘上的不一致就返回冲突，让用户选择重新载入还是仍然覆盖。DeepSeek Harness 也是整体替换模型列表，一起处理。
- **R10 覆盖确认没提到会删 API Key（A6）**：模型自带 `api_key` 时，用预设覆盖会把它一起删掉。确认框没有列出，因为比较时忽略了 `has_api_key`（[harness-apply-panel.tsx:32](../src/components/dashboard/presets/harness-apply-panel.tsx#L32)）。`upsertKcodeModel` 没收到 `api_key` 时应沿用磁盘上的值（[kcode.ts:571](../src/lib/harness-config/kcode.ts#L571)），和保存供应商的做法一致。
- **R11 手机日历页多出日期选择（A9）**：已应用自定义时间时，在日历页打开筛选面板会出现日期选择，但日历看的是全部历史。显示条件加上 `!calendar`（[global-filter-bar.tsx:315](../src/components/dashboard/global-filter-bar.tsx#L315)）。

  <img src="./ui-interaction-review/r11-mobile-calendar-filter.png" alt="日历页的筛选面板里出现了日期选择" width="360">

- **R12 横幅关掉又出现（B3）**：关闭状态只存在组件里（[data-notices.tsx:86](../src/components/dashboard/data-notices.tsx#L86)），去一趟余额、价格等工具页再回来又会显示。改为存进 localStorage，缺失的来源有变化时再提醒。
- **R13 配置页的状态文字仍偏淡（D1）**：点名的四处已达标，但配置页还在用 `text-amber-600` 和 `text-emerald-600`，对比度只有 2.8 到 3.6。换成 `text-warning`、`text-success` 和对应的 `bg-*-surface`。英文键名去掉 `opacity-75`，现在约 3.2。涉及三个配置页以及 `kcode/`、`dsh/`、`presets/` 下的组件。

  ![配置页里两处对比度不足的状态文字](./ui-interaction-review/r13-config-low-contrast.png)

- **R14 打开链接仍闪一下“总览”（E4）**：标题和内容已换成骨架屏，但 `ready` 之前侧边栏和底部标签仍高亮“总览”，工具页也会先出现“立即同步”（[usage-dashboard.tsx:164](../src/components/dashboard/usage-dashboard.tsx#L164)）。手机顶栏还会闪出账号按钮，因为服务端按桌面宽度渲染（[usage-dashboard.tsx:55](../src/components/dashboard/usage-dashboard.tsx#L55)）。`ready` 之前不高亮导航、不显示同步按钮；账号和安装按钮的外层保留 `hidden sm:contents`。
- **R15 档位没按回车就保存会丢（A8）**：在思考档位里输入后直接按 Ctrl+S，正在输入的内容不会保存（[preset-form.tsx:181](../src/components/dashboard/presets/preset-form.tsx#L181)）。保存前先让输入框失焦，等草稿更新后再提交。
- **R16 切换精度会改掉结束时间（A10）**：默认结束分钟是 59，切到“小时”再切回“分钟”就变成 00。切到“小时”时把 `endMinute` 设为 59（[custom-range-picker.tsx:107](../src/components/dashboard/custom-range-picker.tsx#L107)）。
- **R17 日历先显示“0 条请求”（B5）**：统计还没返回时，请求数按 0 显示（[usage-dashboard.tsx:185](../src/components/dashboard/usage-dashboard.tsx#L185)）。统计返回前不显示请求数。
- **R18 “原始配置”的位置和 Tab 顺序（C3）**：方案只要求窄屏移到编辑区下面，实际宽度小于 1800px 时都移了。画面靠 `order` 调换，DOM 里它仍在前面，按 Tab 会先跳到下方的原始配置，再回到编辑区（[kcode-config-view.tsx:484](../src/components/dashboard/kcode-config-view.tsx#L484)、[dsh-config-view.tsx:457](../src/components/dashboard/dsh-config-view.tsx#L457)）。建议位置保持现状，直接对调两块的 DOM 顺序，去掉 `order-1` 和 `order-2`。

### 需要补的测试

现有 44 条 e2e 全部通过，但没有覆盖上面这些情况。修的时候一起补上：

- **R1**：列表里至少放一个供应商，切换类型后分别换供应商、换页面、点“取消”。
- **R2**：选“未配置”后先出现确认，确认前没有写入请求。
- **R3**：在当日日志里改时间后离开；刷新或后退之后再离开。
- **R4**：首次同步还没返回时，不出现引导。
- **R5**：断网后点“立即同步”，不出现英文报错。
- **R6、R7**：用 `toBeInViewport()` 检查确认和报错在屏幕内。`toBeVisible()` 不管元素是否在屏幕内，所以现有测试发现不了。
- **R13**：按页面上的实际颜色计算对比度。现有测试只核对了颜色变量的值。

### 顺手整理

- `scrollToWorkbenchIfNeeded` 在三个配置页各有一份，提成公用的 hook。
- `followNavLink` 的 `afterNavigate` 参数没有用到，可以删掉（[sidebar.tsx:86](../src/components/dashboard/sidebar.tsx#L86)）。
- E2 已经补上 OpenCode 和 StepCode 的路径，`data-notices.tsx` 里重复的两行可以删掉（[data-notices.tsx:13](../src/components/dashboard/data-notices.tsx#L13)）。

### 实施顺序

| 批次 | 内容 | 说明 |
| --- | --- | --- |
| 第五批 | R1–R7 | 合并前修 |
| 第六批 | R8–R18 | 多数只改几行；R9 要改接口，R13 影响观感，这两项单独提交 |

R1、R6、R7 都要改 `dsh/provider-workbench.tsx`，R3、R4、R14、R17 都要改 `usage-dashboard.tsx`，按顺序改，不要并行。
