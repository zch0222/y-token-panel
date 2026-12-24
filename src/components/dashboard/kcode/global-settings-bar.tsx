"use client";

import { useMemo, useState } from "react";
import {
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Layers,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  kcodeApi,
  str,
  strList,
  type KcodeView,
} from "@/components/dashboard/kcode/types";

interface GlobalSettingsBarProps {
  view: KcodeView;
  onChanged: (notice?: string) => void;
}

export function GlobalSettingsBar({ view, onChanged }: GlobalSettingsBarProps) {
  const thinking = view.thinking ?? {};
  const secondary = view.secondaryModel ?? {};
  const secondaryModels = (secondary.models ?? {}) as Record<string, string>;
  const secondaryKeys = Object.keys(secondaryModels);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [poolOpen, setPoolOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState<"config" | "pool" | null>(null);

  const allModels = useMemo(
    () =>
      view.providers.flatMap((provider) =>
        Object.entries(provider.models).map(([alias, node]) => ({
          providerId: provider.id,
          alias,
          displayName: str(node.display_name) || str(node.model) || alias,
        })),
      ),
    [view.providers],
  );

  const modelLookup = useMemo(
    () => new Map(allModels.map((item) => [item.alias, item])),
    [allModels],
  );

  const effortOptions = useMemo(
    () =>
      [
        "",
        ...new Set(
          view.providers.flatMap((provider) =>
            Object.values(provider.models).flatMap((model) =>
              strList(model.support_efforts),
            ),
          ),
        ),
        "low",
        "medium",
        "high",
        "max",
      ].filter((item, index, list) => list.indexOf(item) === index),
    [view.providers],
  );

  const patch = async (body: Record<string, unknown>, notice: string) => {
    setBusy(true);
    setError(null);
    try {
      await kcodeApi("/api/harness/kcode", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      onChanged(notice);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const thinkingEnabled = thinking.enabled !== false;
  const effort = str(thinking.effort);
  const forcedEffort = str(thinking.forced_effort);
  const secondaryDefault = str(secondary.default_model);

  const togglePoolModel = (alias: string) => {
    const nextPool = { ...secondaryModels };
    if (alias in nextPool) {
      delete nextPool[alias];
      const remaining = Object.keys(nextPool);
      if (remaining.length === 0) {
        void patch({ secondaryModel: null }, "已清空子代理模型池");
        return;
      }
      const nextDefault =
        secondaryDefault === alias ? remaining[0] : secondaryDefault || remaining[0];
      void patch(
        {
          secondaryModel: {
            ...secondary,
            default_model: nextDefault,
            models: nextPool,
          },
        },
        `已从子代理池移除 ${alias}`,
      );
    } else {
      nextPool[alias] = modelLookup.get(alias)?.displayName ?? alias;
      const nextDefault = secondaryDefault || alias;
      void patch(
        {
          secondaryModel: {
            ...secondary,
            default_model: nextDefault,
            models: nextPool,
          },
        },
        `已加入子代理池 ${alias}`,
      );
    }
  };

  return (
    <section className="panel overflow-hidden">
      <div className="grid divide-y divide-border/70 lg:grid-cols-3 lg:divide-x lg:divide-y-0">
        {/* 1. 默认模型 */}
        <div className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Sparkles className="size-3.5 text-primary" />
              默认模型
              <span className="font-mono text-[10px] font-normal text-muted-foreground">
                default_model
              </span>
            </label>
            {busy && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
          </div>
          <Select
            value={view.defaultModel ?? ""}
            onValueChange={(value) => {
              if (value && value !== view.defaultModel) {
                void patch({ defaultModel: value }, `默认模型已切换为 ${value}`);
              }
            }}
            disabled={busy || allModels.length === 0}
          >
            <SelectTrigger className="h-9 w-full bg-background/60 text-xs">
              <SelectValue>
                {view.defaultModel ? (
                  <span className="truncate font-mono">{view.defaultModel}</span>
                ) : (
                  <span className="text-muted-foreground">未设置默认模型</span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {view.providers.map((provider) => {
                const entries = Object.entries(provider.models);
                if (entries.length === 0) return null;
                return (
                  <SelectGroup key={provider.id}>
                    <SelectLabel className="font-mono text-[10px]">
                      {provider.id}
                    </SelectLabel>
                    {entries.map(([alias, node]) => {
                      const label = str(node.display_name) || str(node.model);
                      return (
                        <SelectItem key={alias} value={alias}>
                          <span className="font-mono text-xs">{alias}</span>
                          {label && label !== alias && (
                            <span className="truncate text-[11px] text-muted-foreground">
                              {label}
                            </span>
                          )}
                        </SelectItem>
                      );
                    })}
                  </SelectGroup>
                );
              })}
            </SelectContent>
          </Select>
        </div>

        {/* 2. 思考模式 */}
        <div className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Brain className="size-3.5 text-primary" />
              思考模式
              <span className="font-mono text-[10px] font-normal text-muted-foreground">
                [thinking]
              </span>
            </label>
            {forcedEffort !== "" && (
              <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                强制 {forcedEffort}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex h-9 shrink-0 items-center rounded-lg border border-border bg-background/60 p-0.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!thinkingEnabled) {
                    void patch(
                      { thinking: { ...thinking, enabled: true } },
                      "已开启思考模式",
                    );
                  }
                }}
                className={cn(
                  "h-full rounded-md px-2.5 text-xs font-medium transition-colors",
                  thinkingEnabled
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                开启
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (thinkingEnabled) {
                    void patch(
                      { thinking: { ...thinking, enabled: false } },
                      "已关闭思考模式",
                    );
                  }
                }}
                className={cn(
                  "h-full rounded-md px-2.5 text-xs font-medium transition-colors",
                  !thinkingEnabled
                    ? "bg-secondary text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                关闭
              </button>
            </div>

            <Select
              value={effort || "__default__"}
              onValueChange={(value) => {
                if (value === null) return;
                const nextEffort = value === "__default__" ? undefined : value;
                void patch(
                  {
                    thinking: {
                      ...thinking,
                      enabled: thinkingEnabled,
                      effort: nextEffort,
                    },
                  },
                  nextEffort
                    ? `思考强度已设为 ${nextEffort}`
                    : "思考强度已恢复跟随模型默认",
                );
              }}
              disabled={busy || !thinkingEnabled}
            >
              <SelectTrigger className="h-9 flex-1 bg-background/60 text-xs">
                <SelectValue>
                  {effort === "" ? (
                    <span className="text-muted-foreground">强度：跟随模型默认</span>
                  ) : (
                    <span>
                      强度：<span className="font-mono font-medium">{effort}</span>
                    </span>
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {effortOptions.map((option) => (
                  <SelectItem
                    key={option || "__default__"}
                    value={option || "__default__"}
                  >
                    {option === "" ? "跟随模型默认" : option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* 3. 子代理模型池 */}
        <div className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Layers className="size-3.5 text-primary" />
              子代理模型
              <span className="font-mono text-[10px] font-normal text-muted-foreground">
                [secondary_model]
              </span>
            </label>
            <button
              type="button"
              onClick={() => setPoolOpen((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <span>
                模型池{secondaryKeys.length > 0 ? ` (${secondaryKeys.length})` : ""}
              </span>
              {poolOpen ? (
                <ChevronUp className="size-3" />
              ) : (
                <ChevronDown className="size-3" />
              )}
            </button>
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={secondaryDefault || "__none__"}
              onValueChange={(value) => {
                if (value === null) return;
                if (value === "__none__") {
                  void patch({ secondaryModel: null }, "已清空子代理模型配置");
                  return;
                }
                const pool = { ...secondaryModels };
                if (!(value in pool)) {
                  pool[value] = modelLookup.get(value)?.displayName ?? value;
                }
                void patch(
                  {
                    secondaryModel: {
                      ...secondary,
                      default_model: value,
                      models: pool,
                    },
                  },
                  `子代理默认模型已设为 ${value}`,
                );
              }}
              disabled={busy || allModels.length === 0}
            >
              <SelectTrigger className="h-9 flex-1 bg-background/60 text-xs">
                <SelectValue>
                  {secondaryDefault ? (
                    <span className="truncate font-mono">{secondaryDefault}</span>
                  ) : (
                    <span className="text-muted-foreground">未配置（跟随主模型）</span>
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value="__none__">未配置（跟随主模型）</SelectItem>
                {allModels.map((item) => (
                  <SelectItem key={item.alias} value={item.alias}>
                    <span className="font-mono text-xs">{item.alias}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {secondaryDefault && (
              confirmClear === "config" ? (
                <div className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-destructive/40 bg-destructive/10 px-1.5 py-0.5">
                  <Button
                    type="button"
                    variant="destructive"
                    size="xs"
                    disabled={busy}
                    onClick={() => {
                      setConfirmClear(null);
                      void patch({ secondaryModel: null }, "已清空子代理模型配置");
                    }}
                  >
                    确认清空
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() => setConfirmClear(null)}
                  >
                    取消
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  title="清空子代理配置"
                  aria-label="清空子代理配置"
                  onClick={() => setConfirmClear("config")}
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                >
                  <X className="size-3.5" />
                </Button>
              )
            )}
          </div>
        </div>
      </div>

      {/* 展开的子代理模型池多选托盘（纯内联，无弹窗） */}
      {poolOpen && (
        <div className="border-t border-border/70 bg-muted/25 px-4 py-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-muted-foreground">
              点击勾选加入 <span className="font-mono text-foreground">[secondary_model.models]</span>{" "}
              的候选模型（已选 {secondaryKeys.length} 个）
            </div>
            {secondaryKeys.length > 0 && (
              confirmClear === "pool" ? (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-xs text-destructive">
                  <span>确认清空整个模型池（{secondaryKeys.length} 项）？</span>
                  <Button
                    type="button"
                    variant="destructive"
                    size="xs"
                    disabled={busy}
                    onClick={() => {
                      setConfirmClear(null);
                      void patch({ secondaryModel: null }, "已清空子代理模型池");
                    }}
                  >
                    确认清空
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() => setConfirmClear(null)}
                  >
                    取消
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => setConfirmClear("pool")}
                  className="text-muted-foreground hover:text-destructive"
                >
                  清空池
                </Button>
              )
            )}
          </div>
          {allModels.length === 0 ? (
            <div className="text-xs text-muted-foreground">暂无可选模型</div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {allModels.map((item) => {
                const selected = item.alias in secondaryModels;
                const isSecondaryDefault = secondaryDefault === item.alias;
                return (
                  <button
                    key={item.alias}
                    type="button"
                    disabled={busy}
                    onClick={() => togglePoolModel(item.alias)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors",
                      selected
                        ? "border-primary/50 bg-primary/12 text-foreground"
                        : "border-border/80 bg-card/60 text-muted-foreground hover:border-border hover:text-foreground",
                    )}
                  >
                    {selected && <Check className="size-3 text-primary" />}
                    <span className="font-mono text-[11px]">{item.alias}</span>
                    {isSecondaryDefault && (
                      <span className="rounded bg-primary/20 px-1 text-[10px] font-medium text-primary">
                        默认
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {error !== null && (
        <div className="flex items-start gap-2 border-t border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </section>
  );
}
