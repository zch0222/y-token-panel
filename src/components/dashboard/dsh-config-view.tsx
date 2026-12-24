"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CircleAlert,
  Copy,
  FileCode2,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Star,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { DshProviderWorkbench } from "@/components/dashboard/dsh/provider-workbench";
import { RawConfigPanel } from "@/components/dashboard/kcode/raw-config-panel";
import {
  dshApi,
  extractHost,
  str,
  type DshConfigView as DshView,
} from "@/components/dashboard/dsh/types";

/**
 * DeepSeek Harness（DSH）本地供应商配置工作台：主从分栏 + 纯内联编辑（无弹窗）。
 * 读写 /api/harness/dsh：
 * - 供应商与模型来自 $DSH_HOME/profiles/<profile>/cordis.patch.yml
 *   的 llm-pi-ai.config.providers（与 DSH 模型设置页同一份配置）；
 * - 默认模型来自同文件 agent-default-model 行；
 * - API 密钥只写入 $DSH_HOME/.credentials.yaml 的 refs，视图只接收脱敏预览。
 */

type SelectionTarget = { kind: "provider"; id: string } | { kind: "create" };

export function DshConfigView({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void } = {}) {
  const [view, setView] = useState<DshView | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [workbenchDirty, setWorkbenchDirty] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<SelectionTarget | null>(null);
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
    }, 3600);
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
        const data = await dshApi<DshView>("/api/harness/dsh");
        setView(data);
        setRawRevision((value) => value + 1);
        setError(null);
        if (options?.bumpRevision) setRevision((value) => value + 1);
        setSelectedId((current) => {
          if (options?.selectId) return options.selectId;
          if (current && data.providers.some((provider) => provider.id === current)) {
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

  useEffect(() => {
    hasDraftRef.current = workbenchDirty;
    onDirtyChange?.(workbenchDirty);
  }, [workbenchDirty, onDirtyChange]);

  useEffect(() => {
    const hasDraft = hasMountedRef.current && hasDraftRef.current;
    hasMountedRef.current = true;
    const timer = window.setTimeout(() => void refresh({ bumpRevision: !hasDraft }), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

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
    if (target.kind === "provider" && !creating && target.id === selectedId) return;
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
    [creating, selectedId, view],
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
  const explicitModelCount = providers.reduce(
    (sum, provider) => sum + provider.models.length,
    0,
  );
  const inheritedCount = providers.filter(
    (provider) => !provider.hasExplicitModels && provider.catalog,
  ).length;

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

          {view !== null && (
            <Badge variant="outline" className="font-mono text-[11px]">
              profile: {view.profile}
            </Badge>
          )}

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
          <span
            className="hidden text-xs text-muted-foreground sm:inline"
            title={
              inheritedCount > 0
                ? `${inheritedCount} 个内置目录路由沿用内置模型目录，不计入显式模型数`
                : undefined
            }
          >
            {providers.length} 个供应商 · {explicitModelCount} 个显式模型
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => void refresh({ bumpRevision: !workbenchDirty && !creating })}
          >
            <RefreshCw className={cn(refreshing && "animate-spin")} />
            刷新
          </Button>
        </div>
      </div>

      {/* 全局错误与提示（不阻断读取可修复的配置） */}
      {view?.readError !== undefined && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            cordis.patch.yml 解析失败：{view.readError}
            （面板不会覆盖损坏的文件，请先手工修复）
          </span>
        </div>
      )}
      {view?.credentialsError !== undefined && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
          <KeyRound className="mt-0.5 size-4 shrink-0" />
          <span>
            {view.credentialsError}
            。供应商配置仍可读取；保存新密钥或清除密钥前请先修复{" "}
            <code className="font-mono">.credentials.yaml</code>，面板不会覆盖无法解析的凭据文件。
          </span>
        </div>
      )}
      {view?.entryDisabled === true && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            profile 中的 <code className="font-mono">llm-pi-ai</code> 行当前为{" "}
            <code className="font-mono">disabled: true</code>。本页保存不会改动该开关；启用后 DSH
            才会加载这里的供应商。
          </span>
        </div>
      )}
      {error !== null && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 新会话默认模型摘要 */}
      {view !== null && <DshDefaultSelectionBar view={view} />}

      {/* 主从分栏工作区：左侧供应商列表 + 右侧直接编辑区 */}
      {view !== null && (
        <div className="grid gap-4 lg:grid-cols-[276px_minmax(0,1fr)] lg:items-start xl:grid-cols-[300px_minmax(0,1fr)]">
          {/* 左侧：供应商导航栏 */}
          <aside className="panel overflow-hidden lg:sticky lg:top-4">
            <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Server className="size-3.5 text-primary" />
                <span>pi-ai 供应商</span>
                <span className="font-mono text-[11px] font-normal text-muted-foreground">
                  ({providers.length})
                </span>
              </div>
              <Button
                type="button"
                size="xs"
                variant={creating ? "secondary" : "default"}
                onClick={() => requestTarget({ kind: "create" })}
                title="新增 llm-pi-ai 供应商：自定义模型 API 或内置目录提供商"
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
                const isSelected = !creating && selectedProvider?.id === provider.id;
                const isActive = view.currentProvider === provider.id;
                const displayName = str(provider.profile.displayName);
                const protocol = str(provider.profile.api);
                const host = extractHost(str(provider.profile.baseURL));
                const protocolText = protocol
                  ? protocol
                  : provider.catalog
                    ? "继承目录协议"
                    : "未声明协议";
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
                          title={isActive ? "当前默认供应商" : undefined}
                        />
                        <span className="truncate font-mono text-xs font-semibold text-foreground">
                          {provider.id}
                        </span>
                        {provider.catalog && (
                          <ShieldCheck
                            className="size-3.5 shrink-0 text-sky-500"
                            aria-label="内置目录路由"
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
                          <Badge className="h-5 px-1.5 text-xs">当前默认</Badge>
                        )}
                      </div>
                    </div>

                    {displayName !== "" && displayName !== provider.id && (
                      <div className="truncate pl-3 text-xs text-foreground/75">
                        {displayName}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pl-3 text-xs text-muted-foreground">
                      <span className="truncate text-xs">
                        {protocolText}
                        {host ? ` · ${host}` : provider.catalog && !host ? " · 内置端点" : ""}
                      </span>
                      <span className="shrink-0 text-xs">
                        {provider.hasExplicitModels
                          ? `${provider.models.length} 模型`
                          : provider.catalog
                            ? "沿用目录"
                            : "0 模型"}
                      </span>
                    </div>
                  </button>
                );
              })}

              {providers.length === 0 && !creating && (
                <div className="px-3 py-6 text-center text-xs leading-5 text-muted-foreground">
                  暂无 pi-ai 供应商
                </div>
              )}
            </div>
            <div className="border-t border-border/60 px-3.5 py-2.5 text-xs leading-5 text-muted-foreground">
              管理 <code className="font-mono">llm-pi-ai.providers</code>
              ；DeepSeek 直连路由与部署方 home patch 提供商不在此列表。
            </div>
          </aside>

          {/* 右侧：编辑工作台 + 原始配置（原始配置置于工作台下方，超宽屏停靠最右侧） */}
          <div className="flex min-w-0 flex-col gap-4 min-[1800px]:flex-row min-[1800px]:items-start">
            <div className="order-2 min-w-0 min-[1800px]:sticky min-[1800px]:top-4 min-[1800px]:w-[clamp(340px,26vw,760px)] min-[1800px]:shrink-0">
              <RawConfigPanel
                path={view.path}
                refreshKey={rawRevision}
                endpoint="/api/harness/dsh/raw"
                fileName="cordis.patch.yml"
                emptyHint="配置文件尚未创建；保存任意供应商后，这里会实时出现内容。凭据与 API 密钥不会出现在此文件。"
              />
            </div>

            <div ref={workbenchRef} className="order-1 min-w-0 min-[1800px]:flex-1">
              {creating || selectedProvider !== null ? (
                <DshProviderWorkbench
                  key={
                    creating
                      ? `__create__:${revision}`
                      : `${selectedProvider?.id ?? ""}:${revision}`
                  }
                  existing={creating ? null : selectedProvider}
                  view={view}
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
                  onDeleted={(deletedId, msg) => {
                    setPendingTarget(null);
                    setWorkbenchDirty(false);
                    showNotice(msg || `已删除供应商 ${deletedId}`);
                    const fallback =
                      providers.find((provider) => provider.id !== deletedId)?.id;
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
                />
              ) : (
                <div className="panel flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
                  <Server className="size-8 text-muted-foreground/50" />
                  <div className="space-y-1">
                    <div className="text-sm font-medium text-foreground">
                      当前 profile 还没有 llm-pi-ai 供应商
                    </div>
                    <div className="max-w-md text-xs leading-5 text-muted-foreground">
                      新增供应商后会写入 <code className="font-mono">cordis.patch.yml</code>{" "}
                      的 <code className="font-mono">llm-pi-ai.config.providers</code>
                      ；DSH 下次请求即读取，无需重启。API 密钥单独保存在{" "}
                      <code className="font-mono">.credentials.yaml</code>。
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

/** 顶部只读摘要：当前 profile 的 agent-default-model 选择及其受管状态。 */
function DshDefaultSelectionBar({ view }: { view: DshView }) {
  const selection = view.defaultSelection;
  const activeProvider =
    selection === undefined
      ? undefined
      : view.providers.find((provider) => provider.id === selection.provider);
  const managed = selection !== undefined && activeProvider !== undefined;
  const modelMissing =
    selection !== undefined &&
    activeProvider !== undefined &&
    activeProvider.hasExplicitModels &&
    !activeProvider.models.some(
      (model) =>
        typeof model.id === "string" && model.id.trim() === selection.model,
    );
  return (
    <section className="panel flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Star className="size-3.5" />
        </span>
        <span className="text-xs font-semibold text-foreground">新会话默认模型</span>
        {selection !== undefined ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
              {selection.provider}
            </code>
            <span className="text-muted-foreground">/</span>
            <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
              {selection.model}
            </code>
            {selection.reasoningEffort !== undefined && (
              <Badge variant="secondary" className="h-5 px-1.5 text-xs">
                思考档位 {selection.reasoningEffort}
              </Badge>
            )}
            {!managed && (
              <Badge
                variant="outline"
                className="h-5 border-amber-500/40 bg-amber-500/10 px-1.5 text-xs text-amber-700 dark:text-amber-300"
              >
                不在 llm-pi-ai 列表（可能由其他插件提供）
              </Badge>
            )}
            {modelMissing && (
              <Badge
                variant="outline"
                className="h-5 border-amber-500/40 bg-amber-500/10 px-1.5 text-xs text-amber-700 dark:text-amber-300"
              >
                该模型已不在供应商的显式 models 中，请在 DSH 重新选择默认模型
              </Badge>
            )}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">
            profile 尚未覆盖 <code className="font-mono">agent-default-model</code>，沿用
            DSH 组合层默认值
          </span>
        )}
      </div>
      <span className="text-xs leading-5 text-muted-foreground">
        来自 <code className="font-mono">agent-default-model</code> 行；在模型行点「设为默认」更新
      </span>
    </section>
  );
}
