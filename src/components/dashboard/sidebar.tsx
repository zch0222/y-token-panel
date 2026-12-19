"use client";

import {
  BookMarked,
  Bot,
  Boxes,
  Coins,
  Database,
  Gauge,
  Ellipsis,
  LayoutDashboard,
  ListChecks,
  MessagesSquare,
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
import type { DashboardView } from "@/lib/dashboard-url";
import { cn } from "@/lib/utils";
import { formatTime } from "@/lib/usage";

interface SidebarProps {
  view: DashboardView;
  onViewChange: (view: DashboardView) => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  availableSources: number;
  sourceCount: number;
  connected: boolean;
  lastSyncedAt: number | null;
}

interface NavItem {
  id: DashboardView;
  label: string;
  icon: LucideIcon;
}

const navigationGroups: Array<{ label: string; items: NavItem[] }> = [
  {
    label: "数据",
    items: [
      { id: "overview", label: "总览", icon: LayoutDashboard },
      { id: "performance", label: "性能", icon: Gauge },
      { id: "tokens", label: "Token 用量", icon: Coins },
      { id: "sessions", label: "会话", icon: MessagesSquare },
      { id: "models", label: "模型与价格", icon: Boxes },
      { id: "logs", label: "请求日志", icon: ListChecks },
    ],
  },
  {
    label: "工具与配置",
    items: [
      { id: "balance", label: "余额查询", icon: Wallet },
      { id: "pricing", label: "价格目录", icon: Tags },
      { id: "presets", label: "模型预设", icon: BookMarked },
      { id: "kcode", label: "Kimi Code", icon: Wrench },
      { id: "dsh", label: "DeepSeek Harness", icon: Bot },
    ],
  },
];

function BrandMark({ className }: { className?: string }) {
  return (
    <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-primary font-mono text-[15px] font-semibold text-primary-foreground", className)} aria-hidden="true">Y</span>
  );
}

function NavigationList({
  view,
  collapsed = false,
  onViewChange,
}: Pick<SidebarProps, "view" | "onViewChange"> & { collapsed?: boolean }) {
  return (
    <nav className="space-y-1" aria-label="主导航">
      {navigationGroups.map((group, index) => (
        <div key={group.label} className={cn(index > 0 && "pt-4")}>
          <div className={cn("mb-1 px-3 text-[11px] font-medium tracking-wider text-muted-foreground/70", collapsed ? "hidden" : "hidden xl:block")}>
            {group.label}
          </div>
          {index > 0 && <div className={cn("mx-2 mb-2 border-t border-border/60", collapsed ? "block" : "xl:hidden")} />}
          {group.items.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={collapsed ? item.label : undefined}
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                onClick={() => onViewChange(item.id)}
                className={cn(
                  "flex h-10 w-full items-center rounded-lg text-[13px] transition-colors",
                  collapsed ? "justify-center" : "justify-center gap-2.5 px-3 xl:justify-start",
                  active ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <Icon className="size-4 shrink-0" strokeWidth={1.75} />
                <span className={collapsed ? "hidden" : "hidden xl:inline"}>{item.label}</span>
              </button>
            );
          })}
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
}: Pick<SidebarProps, "view" | "onViewChange"> & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="inset-y-0 left-0 flex h-dvh max-h-none w-[280px] max-w-[calc(100%-3rem)] translate-x-0 translate-y-0 flex-col gap-0 rounded-none rounded-r-xl border-r border-border p-0 data-open:slide-in-from-left data-closed:slide-out-to-left sm:max-w-[280px]">
        <DialogHeader className="flex h-16 shrink-0 flex-row items-center gap-3 border-b border-border/70 px-5">
          <BrandMark />
          <div><DialogTitle className="text-[15px] tracking-[0.12em]">Y TOKEN</DialogTitle><DialogDescription className="mt-1 text-[11px]">AI Harness Monitor</DialogDescription></div>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto p-3 [&_span]:inline [&_div.mb-1]:block">
          <NavigationList view={view} onViewChange={(next) => { onViewChange(next); onOpenChange(false); }} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

const primaryTabs = navigationGroups[0].items;

export function TabletNavigation({
  view,
  onViewChange,
  onOpenNavigation,
}: Pick<SidebarProps, "view" | "onViewChange"> & { onOpenNavigation: () => void }) {
  return (
    <nav className="hidden h-12 items-center gap-1 overflow-x-auto border-b border-border/70 px-5 md:flex lg:hidden" aria-label="平板导航">
      {primaryTabs.map((item) => {
        const Icon = item.icon;
        return (
          <button key={item.id} type="button" onClick={() => onViewChange(item.id)} aria-current={view === item.id ? "page" : undefined} className={cn("flex h-8 items-center gap-2 rounded-lg px-3 text-xs", view === item.id ? "bg-accent text-accent-foreground" : "text-muted-foreground")}>
            <Icon className="size-4" />{item.label}
          </button>
        );
      })}
      <Button type="button" variant="ghost" size="sm" onClick={onOpenNavigation} className="ml-auto"><Ellipsis />更多</Button>
    </nav>
  );
}

export function MobileTabBar({
  view,
  onViewChange,
  onOpenNavigation,
}: Pick<SidebarProps, "view" | "onViewChange"> & { onOpenNavigation: () => void }) {
  const tabs: Array<{ id: DashboardView | "more"; label: string; icon: LucideIcon }> = [
    { id: "overview", label: "总览", icon: LayoutDashboard },
    { id: "performance", label: "性能", icon: Gauge },
    { id: "tokens", label: "用量", icon: Coins },
    { id: "logs", label: "日志", icon: ListChecks },
    { id: "more", label: "更多", icon: Ellipsis },
  ];
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] md:hidden" aria-label="移动端底部导航">
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const active = tab.id !== "more" && view === tab.id;
        return (
          <button key={tab.id} type="button" aria-label={tab.id === "more" ? "打开主导航" : tab.label} aria-current={active ? "page" : undefined} onClick={() => tab.id === "more" ? onOpenNavigation() : onViewChange(tab.id)} className={cn("flex h-16 flex-col items-center justify-center gap-1 text-[11px]", active ? "font-medium text-primary" : "text-muted-foreground")}>
            <Icon className="size-[18px]" strokeWidth={1.75} />{tab.label}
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
  availableSources,
  sourceCount,
  connected,
  lastSyncedAt,
}: SidebarProps) {
  return (
    <aside className={cn("sticky top-0 hidden h-screen shrink-0 flex-col border-r border-border bg-sidebar transition-[width] duration-200 lg:flex", collapsed ? "w-16" : "w-16 xl:w-56")}>
      <div className={cn("flex h-16 items-center border-b border-border/70", collapsed ? "justify-center px-3" : "justify-center gap-3 px-5 xl:justify-start")}>
        <BrandMark />
        {!collapsed && <div className="hidden min-w-0 xl:block"><div className="text-[15px] font-semibold tracking-[0.12em]">Y TOKEN</div><div className="mt-0.5 text-[11px] text-muted-foreground">AI Harness Monitor</div></div>}
      </div>
      <div className="flex-1 overflow-y-auto px-2.5 py-5"><NavigationList view={view} collapsed={collapsed} onViewChange={onViewChange} /></div>
      <div className={cn("border-t border-border/70", collapsed ? "p-3" : "p-3 xl:p-4")}>
        <div className={cn("flex items-center", collapsed ? "justify-center" : "justify-center xl:justify-between")}>
          {!collapsed && (
            <div className="hidden min-w-0 xl:block">
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground"><span className={cn("size-1.5 rounded-full", connected ? "bg-success" : "bg-muted-foreground/50")} />{availableSources}/{sourceCount} 来源可用</div>
              <div className="mt-1 text-[10px] text-muted-foreground">{lastSyncedAt ? `本地数据 · ${formatTime(lastSyncedAt)} 更新` : "等待本地数据"}</div>
            </div>
          )}
          <Button type="button" variant="ghost" size="icon-sm" aria-label={collapsed ? "展开侧栏" : "收起侧栏"} title={collapsed ? "展开侧栏" : "收起侧栏"} onClick={() => onCollapsedChange(!collapsed)} className="text-muted-foreground">
            {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </Button>
        </div>
        {collapsed && <Database className="mx-auto mt-2 size-3.5 text-muted-foreground" aria-hidden="true" />}
      </div>
    </aside>
  );
}
