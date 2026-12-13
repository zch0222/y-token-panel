"use client";

import {
  Blocks,
  BookMarked,
  Boxes,
  ChartPie,
  Database,
  Ellipsis,
  FolderKanban,
  LayoutDashboard,
  ListChecks,
  PanelLeftClose,
  PanelLeftOpen,
  Tags,
  Wallet,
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

interface NavItem {
  id: DashboardView;
  label: string;
  icon: LucideIcon;
}

const navigationGroups: Array<{ label: string; items: NavItem[] }> = [
  {
    label: "概览",
    items: [
      { id: "overview", label: "用量概览", icon: LayoutDashboard },
      { id: "stats", label: "统计面板", icon: ChartPie },
    ],
  },
  {
    label: "明细",
    items: [
      { id: "logs", label: "请求日志", icon: ListChecks },
      { id: "models", label: "模型分析", icon: Boxes },
      { id: "projects", label: "项目统计", icon: FolderKanban },
      { id: "harnesses", label: "Harness 对比", icon: Blocks },
    ],
  },
  {
    label: "配置",
    items: [
      { id: "balance", label: "余额查询", icon: Wallet },
      { id: "pricing", label: "模型价格", icon: Tags },
      { id: "presets", label: "模型预设", icon: BookMarked },
      { id: "kcode", label: "Kimi Code", icon: Wrench },
    ],
  },
];

function BrandMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-primary font-mono text-[15px] font-semibold text-primary-foreground",
        className,
      )}
      aria-hidden="true"
    >
      Y
    </span>
  );
}

function NavigationList({
  view,
  collapsed = false,
  onViewChange,
}: Pick<SidebarProps, "view" | "onViewChange"> & { collapsed?: boolean }) {
  const renderItem = (item: NavItem) => {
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
          "flex h-10 w-full items-center rounded-md text-[13px] transition-colors",
          collapsed ? "justify-center" : "gap-2.5 px-3",
          active
            ? "bg-accent font-medium text-accent-foreground"
            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        )}
      >
        <Icon className="size-4" strokeWidth={1.75} />
        {!collapsed && <span>{item.label}</span>}
      </button>
    );
  };
  return (
    <nav className="space-y-1" aria-label="主导航">
      {navigationGroups.map((group, index) => (
        <div key={group.label} className={cn(index > 0 && "pt-3")}>
          {collapsed ? (
            index > 0 && <div className="mx-2 mb-1 border-t border-border/60" />
          ) : (
            <div className="mb-1 px-3 text-[11px] font-medium tracking-wider text-muted-foreground/70">
              {group.label}
            </div>
          )}
          {group.items.map(renderItem)}
        </div>
      ))}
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
          <BrandMark />
          <div>
            <DialogTitle className="text-[15px] tracking-[0.12em]">Y TOKEN</DialogTitle>
            <DialogDescription className="mt-1 text-[11px]">AI Harness Monitor</DialogDescription>
          </div>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto p-3">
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

const mobileTabs: Array<{ id: DashboardView | "more"; label: string; icon: LucideIcon }> = [
  { id: "overview", label: "概览", icon: LayoutDashboard },
  { id: "logs", label: "日志", icon: ListChecks },
  { id: "models", label: "分析", icon: Boxes },
  { id: "more", label: "更多", icon: Ellipsis },
];

export function MobileTabBar({
  view,
  onViewChange,
  onOpenNavigation,
}: Pick<SidebarProps, "view" | "onViewChange"> & {
  onOpenNavigation: () => void;
}) {
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] lg:hidden"
      aria-label="移动端底部导航"
    >
      {mobileTabs.map((tab) => {
        const Icon = tab.icon;
        const active = tab.id !== "more" && view === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            aria-label={tab.id === "more" ? "打开主导航" : tab.label}
            aria-current={active ? "page" : undefined}
            onClick={() => (tab.id === "more" ? onOpenNavigation() : onViewChange(tab.id))}
            className={cn(
              "flex h-14 flex-col items-center justify-center gap-1 text-[11px]",
              active ? "font-medium text-primary" : "text-muted-foreground",
            )}
          >
            <Icon className="size-[18px]" strokeWidth={1.75} />
            {tab.label}
          </button>
        );
      })}
    </nav>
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
        collapsed ? "w-[56px]" : "w-[224px]",
      )}
    >
      <div
        className={cn(
          "flex h-[72px] items-center border-b border-border/70",
          collapsed ? "justify-center px-3" : "gap-3 px-5",
        )}
      >
        <BrandMark />
        {!collapsed && (
          <div className="min-w-0">
            <div className="text-[15px] font-semibold tracking-[0.12em]">Y TOKEN</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">AI Harness Monitor</div>
          </div>
        )}
      </div>

      <div className="flex-1 px-2.5 py-5">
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
              <div className="mt-2 font-mono text-xl font-semibold tabular-nums">
                {formatCredits(today.credits, today.hasCredit)}
              </div>
            )}
            <div className="mt-1.5 text-[11px] text-muted-foreground">
              {today.hasCost ? `≈ ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(today.costUsd)} · ` : ""}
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
                  connected ? "bg-[var(--success)]" : "bg-muted-foreground/50",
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
