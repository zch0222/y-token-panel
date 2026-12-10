"use client";

import {
  Blocks,
  BookMarked,
  ChartColumn,
  ChartPie,
  Database,
  FolderKanban,
  LayoutDashboard,
  ListChecks,
  Boxes,
  PanelLeftClose,
  PanelLeftOpen,
  Wallet,
  Tags,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CreditBreakdown } from "@/components/dashboard/credit-breakdown";
import { cn } from "@/lib/utils";
import {
  formatCompact,
  formatCredits,
  type UsageSummary,
} from "@/lib/usage";

export type DashboardView =
  | "overview"
  | "stats"
  | "logs"
  | "models"
  | "projects"
  | "harnesses"
  | "pricing"
  | "balance"
  | "presets"
  | "kcode";

interface SidebarProps {
  view: DashboardView;
  onViewChange: (view: DashboardView) => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  today: UsageSummary;
  connected: boolean;
}

const navigation = [
  { id: "overview" as const, label: "用量概览", icon: LayoutDashboard },
  { id: "stats" as const, label: "统计面板", icon: ChartPie },
  { id: "logs" as const, label: "请求日志", icon: ListChecks },
  { id: "models" as const, label: "模型分析", icon: Boxes },
  { id: "harnesses" as const, label: "Harness 对比", icon: Blocks },
  { id: "projects" as const, label: "项目统计", icon: FolderKanban },
  { id: "pricing" as const, label: "模型价格", icon: Tags },
  { id: "balance" as const, label: "余额查询", icon: Wallet },
];

// 「Harness 管理」分组：模型预设是各 harness 配置的公共来源，排在最前；
// 其后每个受管 harness 一项，后续新 harness 在此追加。
const harnessNavigation = [
  { id: "presets" as const, label: "模型预设", icon: BookMarked },
  { id: "kcode" as const, label: "Kimi Code", icon: Wrench },
];

function NavigationList({
  view,
  collapsed = false,
  onViewChange,
}: Pick<SidebarProps, "view" | "onViewChange"> & { collapsed?: boolean }) {
  const renderItem = (
    item: { id: DashboardView; label: string; icon: LucideIcon },
  ) => {
    const Icon = item.icon;
    const active = view === item.id;
    return (
      <button
        key={item.id}
        type="button"
        title={collapsed ? item.label : undefined}
        aria-current={active ? "page" : undefined}
        onClick={() => onViewChange(item.id)}
        className={cn(
          "flex h-10 w-full items-center rounded-lg text-sm transition-colors",
          collapsed ? "justify-center" : "gap-3 px-3",
          active
            ? "bg-secondary font-medium text-foreground"
            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        )}
      >
        <Icon className={cn("size-[17px]", active && "text-primary")} />
        {!collapsed && <span>{item.label}</span>}
      </button>
    );
  };
  return (
    <nav className="space-y-1" aria-label="主导航">
      {navigation.map(renderItem)}
      <div className="pt-3">
        {collapsed ? (
          <div className="mx-2 mb-1 border-t border-border/60" />
        ) : (
          <div className="mb-1 px-3 text-[11px] font-medium tracking-wider text-muted-foreground/70">
            Harness 管理
          </div>
        )}
        {harnessNavigation.map(renderItem)}
      </div>
    </nav>
  );
}

export function MobileNavigation({
  view,
  onViewChange,
  open,
  onOpenChange,
}: Pick<SidebarProps, "view" | "onViewChange"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="inset-y-0 left-0 flex h-dvh max-h-none w-[280px] max-w-[calc(100%-3rem)] -translate-x-0 -translate-y-0 flex-col gap-0 rounded-none rounded-r-xl border-r border-border p-0 data-open:slide-in-from-left data-closed:slide-out-to-left sm:max-w-[280px]"
        aria-label="移动端主导航"
      >
        <DialogHeader className="flex h-[72px] shrink-0 flex-row items-center gap-3 border-b border-border/70 px-5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-gradient-to-br from-amber-300 via-orange-400 to-rose-500 text-white">
            <ChartColumn className="size-5" />
          </div>
          <div>
            <DialogTitle className="text-[15px] tracking-[0.12em]">Y TOKEN</DialogTitle>
            <DialogDescription className="mt-1 text-[11px]">AI Harness Monitor</DialogDescription>
          </div>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto p-3">
          <div className="mb-2 px-3 text-[11px] font-medium tracking-wider text-muted-foreground/70">
            工作台
          </div>
          <NavigationList
            view={view}
            onViewChange={(next) => {
              onViewChange(next);
              onOpenChange(false);
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function Sidebar({
  view,
  onViewChange,
  collapsed,
  onCollapsedChange,
  today,
  connected,
}: SidebarProps) {
  return (
    <aside
      className={cn(
        "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-border bg-sidebar transition-[width] duration-200 lg:flex",
        collapsed ? "w-[76px]" : "w-[224px]",
      )}
    >
      <div
        className={cn(
          "flex h-[72px] items-center border-b border-border/70",
          collapsed ? "justify-center px-3" : "gap-3 px-5",
        )}
      >
        <div className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-gradient-to-br from-amber-300 via-orange-400 to-rose-500 text-white shadow-[0_5px_18px_rgba(244,146,64,0.2)]">
          <ChartColumn className="size-5" strokeWidth={2.2} />
        </div>
        {!collapsed && (
          <div className="min-w-0">
            <div className="text-[15px] font-semibold tracking-[0.12em]">Y TOKEN</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">AI Harness Monitor</div>
          </div>
        )}
      </div>

      <div className={cn("flex-1 py-5", collapsed ? "px-3" : "px-3")}>
        {!collapsed && (
          <div className="mb-2 px-3 text-[11px] font-medium tracking-wider text-muted-foreground/70">
            工作台
          </div>
        )}
        <NavigationList view={view} collapsed={collapsed} onViewChange={onViewChange} />
      </div>

      <div className={cn("border-t border-border/70", collapsed ? "p-3" : "p-4")}>
        {!collapsed ? (
          <div className="mb-4 rounded-xl border border-border/80 bg-card/70 p-3.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>今日消耗</span>
              <span className="text-[10px] text-muted-foreground/70">Credits</span>
            </div>
            {today.mixedCreditUnits ? (
              <CreditBreakdown items={today.creditsByHarness} className="mt-2 text-sm font-semibold" />
            ) : (
              <div className="mt-2 text-xl font-semibold tabular-nums">
                {formatCredits(today.credits, today.hasCredit)}
              </div>
            )}
            <div className="mt-1.5 text-[11px] text-muted-foreground">
              {today.hasCost ? `估算 ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(today.costUsd)} · ` : ""}{today.hasTokens ? `${formatCompact(today.tokens)} Tokens · ` : ""}
              {today.requests} 次请求
            </div>
          </div>
        ) : (
          <div className="mb-3 flex justify-center" title="本地数据源">
            <Database className="size-4 text-muted-foreground" />
          </div>
        )}
        <div
          className={cn(
            "flex items-center",
            collapsed ? "justify-center" : "justify-between gap-2 px-1",
          )}
        >
          {!collapsed && (
            <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  connected ? "bg-emerald-400" : "bg-zinc-500",
                )}
              />
              <span className="truncate">{connected ? "本地数据已连接" : "等待数据源"}</span>
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            onClick={() => onCollapsedChange(!collapsed)}
            className="text-muted-foreground"
          >
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </Button>
        </div>
      </div>
    </aside>
  );
}
