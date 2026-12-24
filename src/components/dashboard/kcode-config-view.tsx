"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  Check,
  CircleAlert,
  Copy,
  FileCode2,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { GlobalSettingsBar } from "@/components/dashboard/kcode/global-settings-bar";
import { ProviderWorkbench } from "@/components/dashboard/kcode/provider-workbench";
import { RawConfigPanel } from "@/components/dashboard/kcode/raw-config-panel";
import {
  extractHost,
  kcodeApi,
  str,
  type KcodeView,
} from "@/components/dashboard/kcode/types";
import type { ModelPreset } from "@/lib/harness-config/model-presets";

/**
 * Kimi Code（kcode）本地配置工作台：主从分栏 + 纯内联编辑（无弹窗）。
 * 读写 /api/harness/kcode，字段与 ~/.kimi-code/config.toml 一一对应。
 * 模型行可按名称或手动匹配「模型预设」库（/api/harness/model-presets）。
 */

type SelectionTarget =
  | { kind: "provider"; id: string }
  | { kind: "create" };

interface KcodeConfigViewProps {
  /** 跳到「模型预设」页；预设库为空或读取失败时，页面上的入口靠它导航。 */
  onOpenPresets?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function KcodeConfigView({ onOpenPresets, onDirtyChange }: KcodeConfigViewProps = {}) {
  const [view, setView] = useState<KcodeView | null>(null);
  const [presets, setPresets] = useState<ModelPreset[]>([]);
  const [presetsError, setPresetsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [workbenchDirty, setWorkbenchDirty] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<SelectionTarget | null>(
    null,
  );
  const [revision, setRevision] = useState(0);
  /** 每次成功读取视图后递增：展开中的原始配置面板据此立即重读磁盘。 */
  const [rawRevision, setRawRevision] = useState(0);

  const noticeTimerRef = useRef<number | null>(null);
  const hasMountedRef = useRef(false);
  const hasDraftRef = useRef(false);

  const showNotice = useCallback((message?: string) => {
    if (!message) return;
    setNotice(message);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const refresh = useCallback(
    async (options?: { selectId?: string; bumpRevision?: boolean }) => {
      setRefreshing(true);
      try {
        const data = await kcodeApi<KcodeView>("/api/harness/kcode");
        setView(data);
        setRawRevision((value) => value + 1);
        setError(null);
        if (options?.bumpRevision) {
          setRevision((r) => r + 1);
        }
        setSelectedId((current) => {
          if (options?.selectId) return options.selectId;
          if (
            current &&
            data.providers.some((provider) => provider.id === current)
          ) {
            return current;
          }
          return data.currentProvider ?? data.providers[0]?.id ?? null;
        });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "读取失败");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [],
  );

  /** 预设库读不到不该拖垮配置页：置空预设、给出提示，模型行照常手填。 */
  const loadPresets = useCallback(async () => {
    try {
      const library = await kcodeApi<{ presets: ModelPreset[]; readError?: string }>(
        "/api/harness/model-presets",
      );
      setPresets(library.presets);
      setPresetsError(
        library.readError !== undefined
          ? `模型预设文件无法解析，按名称匹配暂不可用：${library.readError}`
          : null,
      );
    } catch (cause) {
      setPresets([]);
      setPresetsError(
        `模型预设读取失败，按名称匹配暂不可用：${cause instanceof Error ? cause.message : "未知错误"}`,
      );
    }
  }, []);

  useEffect(() => {
    hasDraftRef.current = workbenchDirty;
    onDirtyChange?.(workbenchDirty);
  }, [workbenchDirty, onDirtyChange]);

  useEffect(() => {
    const hasDraft = hasMountedRef.current && hasDraftRef.current;
    hasMountedRef.current = true;
    const timer = window.setTimeout(() => {
      void refresh({ bumpRevision: !hasDraft });
      void loadPresets();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh, loadPresets]);

  const workbenchRef = useRef<HTMLDivElement>(null);
  const scrollToWorkbenchIfNeeded = () => {
    window.setTimeout(() => {
      const element = workbenchRef.current;
      if (!element || window.innerWidth >= 1024) return;
      const rect = element.getBoundingClientRect();
      if (rect.top < 0 || rect.top > window.innerHeight * 0.5) {
        window.scrollTo({ top: window.scrollY + rect.top - 12, behavior: "smooth" });
      }
    }, 0);
  };

  const applyTarget = (target: SelectionTarget) => {
    setPendingTarget(null);
    setWorkbenchDirty(false);
    if (target.kind === "create") {
      setCreating(true);
    } else {
      setCreating(false);
      setSelectedId(target.id);
    }
    scrollToWorkbenchIfNeeded();
  };

  const requestTarget = (target: SelectionTarget) => {
    if (target.kind === "create" && creating) return;
    if (
      target.kind === "provider" &&
      !creating &&
      target.id === selectedId
    ) {
      return;
    }
    if (workbenchDirty) {
      setPendingTarget(target);
      return;
    }
    applyTarget(target);
  };

  const selectedProvider = useMemo(
    () =>
      creating
        ? null
        : (view?.providers.find((provider) => provider.id === selectedId) ??
          view?.providers[0] ??
          null),
    [creating, view, selectedId],
  );

  const pendingSwitchLabel =
    pendingTarget === null
      ? null
      : pendingTarget.kind === "create"
        ? "新建供应商"
        : pendingTarget.id;

  const handleCopyPath = async () => {
    if (!view?.path) return;
    try {
      await navigator.clipboard.writeText(view.path);
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      // 忽略剪贴板权限拒绝
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-9 rounded-lg" />
        <Skeleton className="h-24 rounded-xl" />
        <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
          <Skeleton className="h-80 rounded-xl" />
          <Skeleton className="h-[460px] rounded-xl" />
        </div>
      </div>
    );
  }

  const providers = view?.providers ?? [];
  const totalModels = providers.reduce(
    (sum, p) => sum + Object.keys(p.models).length,
    0,
  );

  return (
    <div className="space-y-4">
      {/* 顶部路径与状态条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border/80 bg-card/70 px-2.5 py-1 text-xs text-muted-foreground">
            <FileCode2 className="size-3.5 shrink-0 text-primary/80" />
            <span className="truncate font-mono">{view?.path}</span>
            <button
              type="button"
              onClick={() => void handleCopyPath()}
              title="复制配置文件路径"
              aria-label="复制配置文件路径"
              className="ml-0.5 rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {copiedPath ? (
                <Check className="size-3 text-emerald-500" />
              ) : (
                <Copy className="size-3" />
              )}
            </button>
          </div>

          {view?.exists === false && (
            <Badge
              variant="outline"
              className="border-amber-500/40 bg-amber-500/10 text-xs text-amber-600 dark:text-amber-400"
            >
              文件不存在，保存时自动创建
            </Badge>
          )}

          {notice !== null && (
            <Badge
              variant="outline"
              className="gap-1 border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-600 dark:text-emerald-400"
            >
              <Check className="size-3" />
              {notice}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {providers.length} 个供应商 · {totalModels} 个模型
          </span>
          {onOpenPresets && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              title="维护模型预设库：各模型的通用配置，可按名称或手动匹配到模型行"
              onClick={onOpenPresets}
            >
              <BookMarked />
              模型预设
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => void refresh({ bumpRevision: !workbenchDirty })}
          >
            <RefreshCw className={cn(refreshing && "animate-spin")} />
            刷新
          </Button>
        </div>
      </div>

      {/* 预设库读取失败：不阻断配置编辑，只是自动匹配不可用 */}
      {presetsError !== null && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>{presetsError}</span>
        </div>
      )}

      {/* 全局错误 */}
      {view?.readError !== undefined && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            config.toml 解析失败：{view.readError}
            （面板不会覆盖损坏的文件，请先手工修复）
          </span>
        </div>
      )}
      {error !== null && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 全局设置（默认模型 / 思考模式 / 子代理模型池） */}
      {view !== null && (
        <GlobalSettingsBar
          view={view}
          onChanged={(msg) => {
            showNotice(msg);
            void refresh();
          }}
        />
      )}

      {/* 主从分栏工作区：左侧供应商列表 + 右侧直接编辑区 */}
      {view !== null && (
        <div className="grid gap-4 lg:grid-cols-[276px_minmax(0,1fr)] lg:items-start xl:grid-cols-[300px_minmax(0,1fr)]">
          {/* 左侧：供应商导航栏 */}
          <aside className="panel overflow-hidden lg:sticky lg:top-4">
            <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Server className="size-3.5 text-primary" />
                <span>供应商</span>
                <span className="font-mono text-[11px] font-normal text-muted-foreground">
                  ({providers.length})
                </span>
              </div>
              <Button
                type="button"
                size="xs"
                variant={creating ? "secondary" : "default"}
                onClick={() => requestTarget({ kind: "create" })}
              >
                <Plus />
                新增
              </Button>
            </div>

            <div className="space-y-1 p-2">
              {creating && (
                <button
                  type="button"
                  onClick={() => requestTarget({ kind: "create" })}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-primary/45 bg-primary/10 px-3 py-2.5 text-left transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Plus className="size-3.5 text-primary" />
                      <span>新建供应商</span>
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      右侧填写后直接保存
                    </div>
                  </div>
                  <span className="size-2 shrink-0 rounded-full bg-amber-500" />
                </button>
              )}

              {providers.map((provider) => {
                const isSelected =
                  !creating && selectedProvider?.id === provider.id;
                const isActive = view.currentProvider === provider.id;
                const modelCount = Object.keys(provider.models).length;
                const displayName = str(provider.provider.display_name);
                const host = extractHost(str(provider.provider.base_url));
                const providerType = str(provider.provider.type);

                return (
                  <button
                    key={provider.id}
                    type="button"
                    onClick={() =>
                      requestTarget({ kind: "provider", id: provider.id })
                    }
                    className={cn(
                      "group flex w-full flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors",
                      isSelected
                        ? "border-primary/45 bg-primary/10 shadow-2xs"
                        : "border-transparent hover:border-border/70 hover:bg-muted/50",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            isActive
                              ? "bg-primary shadow-[0_0_6px_var(--primary)]"
                              : "bg-muted-foreground/30",
                          )}
                          title={isActive ? "当前使用中" : undefined}
                        />
                        <span className="truncate font-mono text-xs font-semibold text-foreground">
                          {provider.id}
                        </span>
                        {provider.official && (
                          <ShieldCheck
                            className="size-3.5 shrink-0 text-emerald-500"
                            aria-label="官方登录"
                          />
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {isSelected && workbenchDirty && (
                          <span
                            title="有未保存更改"
                            className="size-1.5 rounded-full bg-amber-500"
                          />
                        )}
                        {isActive && (
                          <Badge className="h-5 px-1.5 text-xs">
                            使用中
                          </Badge>
                        )}
                      </div>
                    </div>

                    {displayName && displayName !== provider.id && (
                      <div className="truncate pl-3 text-xs text-foreground/75">
                        {displayName}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pl-3 text-xs text-muted-foreground">
                      <span className="truncate font-mono text-[11px]">
                        {providerType}
                        {host ? ` · ${host}` : ""}
                      </span>
                      <span className="shrink-0 text-xs">
                        {modelCount} 模型
                      </span>
                    </div>
                  </button>
                );
              })}

              {providers.length === 0 && !creating && (
                <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                  暂无供应商
                </div>
              )}
            </div>
          </aside>

          {/* 右侧：编辑工作台 + 原始配置（原始配置置于工作台下方，超宽屏停靠最右侧） */}
          <div className="flex min-w-0 flex-col gap-4 min-[1800px]:flex-row min-[1800px]:items-start">
            <div className="order-2 min-w-0 min-[1800px]:sticky min-[1800px]:top-4 min-[1800px]:w-[clamp(340px,26vw,760px)] min-[1800px]:shrink-0">
              <RawConfigPanel path={view.path} refreshKey={rawRevision} />
            </div>

            <div ref={workbenchRef} className="order-1 min-w-0 min-[1800px]:flex-1">
              {creating || selectedProvider !== null ? (
                <ProviderWorkbench
                  key={
                    creating
                      ? `__create__:${revision}`
                      : `${selectedProvider?.id ?? ""}:${revision}`
                  }
                  existing={creating ? null : selectedProvider}
                  view={view}
                  presets={presets}
                  pendingSwitchLabel={pendingSwitchLabel}
                  onConfirmSwitch={() => {
                    if (pendingTarget) applyTarget(pendingTarget);
                  }}
                  onCancelSwitch={() => setPendingTarget(null)}
                  onDirtyChange={setWorkbenchDirty}
                  onSaved={(savedId, msg) => {
                    setCreating(false);
                    setPendingTarget(null);
                    setWorkbenchDirty(false);
                    showNotice(msg);
                    void refresh({ selectId: savedId, bumpRevision: true });
                  }}
                  onCancelCreate={
                    providers.length > 0
                      ? () => {
                          setCreating(false);
                          setPendingTarget(null);
                          setWorkbenchDirty(false);
                        }
                      : undefined
                  }
                  onDeleted={(deletedId) => {
                    setPendingTarget(null);
                    setWorkbenchDirty(false);
                    showNotice(`已删除供应商 ${deletedId}`);
                    const fallback = providers.find((p) => p.id !== deletedId)?.id;
                    void refresh({ selectId: fallback, bumpRevision: true });
                  }}
                  onSwitchedProvider={(msg) => {
                    showNotice(msg);
                    void refresh();
                  }}
                  onChangedDefaultModel={(msg) => {
                    showNotice(msg);
                    void refresh();
                  }}
                  onPresetsChanged={(msg) => {
                    showNotice(msg);
                    void loadPresets();
                  }}
                  onOpenPresets={() => onOpenPresets?.()}
                />
              ) : (
                <div className="panel flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
                  <Server className="size-8 text-muted-foreground/50" />
                  <div className="space-y-1">
                    <div className="text-sm font-medium text-foreground">
                      还没有配置任何供应商
                    </div>
                    <div className="text-xs text-muted-foreground">
                      直接在当前页面新增第一个供应商并配置模型，无需弹窗切换。
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => applyTarget({ kind: "create" })}
                  >
                    <Plus />
                    新建第一个供应商
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
