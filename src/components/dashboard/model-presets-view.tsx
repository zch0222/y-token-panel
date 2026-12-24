"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  Brain,
  Check,
  CircleAlert,
  Copy,
  Download,
  Image as ImageIcon,
  Loader2,
  Mic,
  Plus,
  RefreshCw,
  Search,
  Video,
  Wrench,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  normalizeModelPresetInput,
  resolveModelPreset,
  type ModelPreset,
} from "@/lib/harness-config/model-presets";
import { kcodeApi } from "@/components/dashboard/kcode/types";
import {
  formatPresetRules,
  formatPresetSummary,
} from "@/components/dashboard/presets/preset-format";
import { PresetEditor } from "@/components/dashboard/presets/preset-editor";

interface PresetLibrary {
  path: string;
  exists: boolean;
  presets: ModelPreset[];
  /** 文件存在但无法解析；此时 presets 为空，写操作会被服务端拒绝。 */
  readError?: string;
}

/**
 * 模型预设维护页：主从分栏 + 纯内联编辑（与 Kimi Code 工作台同一套交互）。
 * 预设是与 harness 无关的通用结构，各 harness 的模型配置页面据此按名称或手动匹配；
 * 读写 /api/harness/model-presets，文件在 ~/.y-token-panel/model-presets.json。
 */

type SelectionTarget =
  | { kind: "preset"; id: string }
  | { kind: "create" };

export function ModelPresetsView({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void } = {}) {
  const [library, setLibrary] = useState<PresetLibrary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editorDirty, setEditorDirty] = useState(false);
  const [pendingTarget, setPendingTarget] = useState<SelectionTarget | null>(
    null,
  );
  const [revision, setRevision] = useState(0);

  const [search, setSearch] = useState("");
  const [matchTest, setMatchTest] = useState("");

  const noticeTimerRef = useRef<number | null>(null);
  const hasMountedRef = useRef(false);
  const hasDraftRef = useRef(false);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 4200);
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
        const data = await kcodeApi<PresetLibrary>("/api/harness/model-presets");
        setLibrary(data);
        setError(null);
        if (options?.bumpRevision) {
          setRevision((r) => r + 1);
        }
        setSelectedId((current) => {
          if (options?.selectId) return options.selectId;
          if (current && data.presets.some((preset) => preset.id === current)) {
            return current;
          }
          return data.presets[0]?.id ?? null;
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
    hasDraftRef.current = editorDirty;
    onDirtyChange?.(editorDirty);
  }, [editorDirty, onDirtyChange]);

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
    setEditorDirty(false);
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
      target.kind === "preset" &&
      !creating &&
      target.id === selectedId
    ) {
      return;
    }
    if (editorDirty) {
      setPendingTarget(target);
      return;
    }
    applyTarget(target);
  };

  const selectedPreset = useMemo(
    () =>
      creating
        ? null
        : (library?.presets.find((preset) => preset.id === selectedId) ??
          library?.presets[0] ??
          null),
    [creating, library, selectedId],
  );

  const presets = useMemo(() => library?.presets ?? [], [library]);
  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (keyword === "") return presets;
    return presets.filter(
      (preset) =>
        preset.name.toLowerCase().includes(keyword) ||
        (preset.vendor ?? "").toLowerCase().includes(keyword) ||
        (preset.note ?? "").toLowerCase().includes(keyword) ||
        preset.match.some((rule) => rule.includes(keyword)),
    );
  }, [presets, search]);

  // 匹配测试：输入一个模型 ID，看按名称会落到哪条预设（与 harness 页面同一套规则）。
  const matchResult = useMemo(() => {
    const modelId = matchTest.trim();
    if (modelId === "") return null;
    return resolveModelPreset(presets, modelId);
  }, [matchTest, presets]);

  const pendingSwitchLabel =
    pendingTarget === null
      ? null
      : pendingTarget.kind === "create"
        ? "新建预设"
        : (presets.find((preset) => preset.id === pendingTarget.id)?.name ??
          pendingTarget.id);

  const handleCopyPath = async () => {
    if (!library?.path) return;
    try {
      await navigator.clipboard.writeText(library.path);
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      // 忽略剪贴板权限拒绝
    }
  };

  /** 从 Kimi Code 已有的模型配置收拢预设：预设库的冷启动入口。 */
  const importFromKcode = async () => {
    setImporting(true);
    setError(null);
    try {
      const payload = await kcodeApi<{
        created: ModelPreset[];
        skipped: number;
        library: PresetLibrary;
      }>("/api/harness/model-presets/import", {
        method: "POST",
        body: JSON.stringify({ harness: "kcode" }),
      });
      setLibrary(payload.library);
      setSelectedId(
        (current) => current ?? payload.library.presets[0]?.id ?? null,
      );
      showNotice(
        payload.created.length === 0
          ? "没有可导入的模型：Kimi Code 里还没有配置模型，或都已有专属预设"
          : `已从 Kimi Code 导入 ${payload.created.length} 个预设${
              payload.skipped > 0 ? `，跳过 ${payload.skipped} 个` : ""
            }`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "导入失败");
    } finally {
      setImporting(false);
    }
  };

  const duplicatePreset = async (preset: ModelPreset) => {
    // 归一化只保留可编辑部分，正好把 id 与时间戳留在原预设上。
    const input = normalizeModelPresetInput(preset);
    try {
      const payload = await kcodeApi<{ preset: ModelPreset }>(
        "/api/harness/model-presets",
        {
          method: "POST",
          body: JSON.stringify({ ...input, name: `${preset.name}（副本）` }),
        },
      );
      showNotice(`已复制为「${payload.preset.name}」`);
      void refresh({ selectId: payload.preset.id, bumpRevision: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "复制失败");
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-9 rounded-lg" />
        <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <Skeleton className="h-96 rounded-xl" />
          <Skeleton className="h-[560px] rounded-xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 顶部路径与状态条 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border/80 bg-card/70 px-2.5 py-1 text-xs text-muted-foreground">
            <BookMarked className="size-3.5 shrink-0 text-primary/80" />
            <span className="truncate font-mono">{library?.path}</span>
            <button
              type="button"
              onClick={() => void handleCopyPath()}
              title="复制预设库文件路径"
              aria-label="复制预设库文件路径"
              className="ml-0.5 rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {copiedPath ? (
                <Check className="size-3 text-emerald-500" />
              ) : (
                <Copy className="size-3" />
              )}
            </button>
          </div>

          {library?.exists === false && (
            <Badge
              variant="outline"
              className="border-amber-500/40 bg-amber-500/10 text-xs text-amber-600 dark:text-amber-400"
            >
              文件不存在，保存第一条预设时自动创建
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
            {presets.length} 个预设 ·
            {presets.filter((preset) => preset.enabled).length} 个参与自动匹配
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={importing || library?.readError !== undefined}
            title="把 Kimi Code 里已有的模型配置收拢成预设；已有专属预设的模型会跳过"
            onClick={() => void importFromKcode()}
          >
            {importing ? (
              <Loader2 className="animate-spin" />
            ) : (
              <Download />
            )}
            从 Kimi Code 导入
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => void refresh({ bumpRevision: !editorDirty })}
          >
            <RefreshCw className={cn(refreshing && "animate-spin")} />
            刷新
          </Button>
        </div>
      </div>

      {/* 全局错误 / 文件损坏提示 */}
      {library?.readError !== undefined && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>
            model-presets.json 解析失败：{library.readError}
            （面板不会覆盖损坏的文件，请先手工修复）
          </span>
        </div>
      )}
      {error !== null && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-destructive/70 hover:text-destructive"
            aria-label="关闭错误提示"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {/* 主从分栏工作区：左侧预设列表 + 右侧编辑器 */}
      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start xl:grid-cols-[340px_minmax(0,1fr)]">
        <aside className="panel overflow-hidden lg:sticky lg:top-4">
          <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <BookMarked className="size-3.5 text-primary" />
              <span>模型预设</span>
              <span className="font-mono text-[11px] font-normal text-muted-foreground">
                ({presets.length})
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

          <div className="space-y-2 border-b border-border/70 p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索名称、厂商、匹配规则…"
                className="h-8 w-full rounded-lg border border-border bg-background/70 pr-2.5 pl-7 text-xs outline-none transition-colors placeholder:text-muted-foreground/60 focus-visible:border-ring"
              />
            </div>
            <div>
              <input
                value={matchTest}
                onChange={(event) => setMatchTest(event.target.value)}
                placeholder="输入模型 ID，测试会匹配到哪条预设"
                className={cn(
                  "h-8 w-full rounded-lg border border-border bg-background/70 px-2.5 font-mono text-xs outline-none transition-colors placeholder:font-sans placeholder:text-muted-foreground/60 focus-visible:border-ring",
                  matchTest.trim() !== "" &&
                    (matchResult === null
                      ? "border-amber-500/60"
                      : "border-emerald-500/50"),
                )}
              />
              {matchTest.trim() !== "" && (
                <div
                  className={cn(
                    "mt-1.5 px-1 text-xs",
                    matchResult === null ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400",
                  )}
                >
                  {matchResult === null
                    ? "没有匹配到任何预设"
                    : `→ ${matchResult.preset.name}${matchResult.source === "name" ? "（按预设名称）" : `（规则 ${matchResult.pattern}）`}`}
                </div>
              )}
            </div>
          </div>

          <div className="max-h-[calc(100vh-330px)] space-y-1 overflow-y-auto p-2 scrollbar-subtle">
            {creating && (
              <button
                type="button"
                onClick={() => requestTarget({ kind: "create" })}
                className="flex w-full items-center justify-between gap-2 rounded-lg border border-primary/45 bg-primary/10 px-3 py-2.5 text-left transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Plus className="size-3.5 text-primary" />
                    <span>新建预设</span>
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    右侧填写后直接保存
                  </div>
                </div>
                <span className="size-2 shrink-0 rounded-full bg-amber-500" />
              </button>
            )}

            {filtered.map((preset) => {
              const isSelected = !creating && selectedPreset?.id === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => requestTarget({ kind: "preset", id: preset.id })}
                  className={cn(
                    "group flex w-full flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors",
                    isSelected
                      ? "border-primary/45 bg-primary/10 shadow-2xs"
                      : "border-transparent hover:border-border/70 hover:bg-muted/50",
                    !preset.enabled && "opacity-65",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {preset.name}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isSelected && editorDirty && (
                        <span
                          title="有未保存更改"
                          className="size-1.5 rounded-full bg-amber-500"
                        />
                      )}
                      {!preset.enabled && (
                        <Badge
                          variant="outline"
                          className="h-5 px-1.5 text-xs text-muted-foreground"
                        >
                          已停用
                        </Badge>
                      )}
                      {preset.vendor && (
                        <Badge
                          variant="secondary"
                          className="max-w-24 px-1.5 text-xs font-normal"
                        >
                          <span className="truncate">{preset.vendor}</span>
                        </Badge>
                      )}
                    </div>
                  </div>

                  <div className="truncate text-xs text-muted-foreground">
                    {formatPresetRules(preset) || "未设置匹配规则"}
                  </div>

                  {/* 摘要允许换行：右侧能力图标最多占 5 个，信息多的预设截断会丢掉协议等尾部信息。 */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 text-xs leading-5 text-muted-foreground">
                      {formatPresetSummary(preset)}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {preset.capabilities.tools && (
                        <span
                          title="工具调用"
                          className="flex size-5 items-center justify-center rounded-md bg-muted text-foreground/75"
                        >
                          <Wrench className="size-3" />
                        </span>
                      )}
                      {preset.reasoning.mode !== "none" && (
                        <span
                          title={
                            preset.reasoning.mode === "always"
                              ? "始终思考"
                              : "支持思考模式"
                          }
                          className="flex size-5 items-center justify-center rounded-md bg-primary/12 text-primary"
                        >
                          <Brain className="size-3" />
                        </span>
                      )}
                      {preset.capabilities.input.includes("image") && (
                        <span
                          title="图片输入"
                          className="flex size-5 items-center justify-center rounded-md bg-muted text-foreground/75"
                        >
                          <ImageIcon className="size-3" />
                        </span>
                      )}
                      {preset.capabilities.input.includes("video") && (
                        <span
                          title="视频输入"
                          className="flex size-5 items-center justify-center rounded-md bg-muted text-foreground/75"
                        >
                          <Video className="size-3" />
                        </span>
                      )}
                      {preset.capabilities.input.includes("audio") && (
                        <span
                          title="音频输入"
                          className="flex size-5 items-center justify-center rounded-md bg-muted text-foreground/75"
                        >
                          <Mic className="size-3" />
                        </span>
                      )}
                    </span>
                  </div>
                </button>
              );
            })}

            {filtered.length === 0 && !creating && (
              <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                {presets.length === 0
                  ? "还没有模型预设，可新建或从 Kimi Code 导入"
                  : "没有匹配的预设"}
              </div>
            )}
          </div>
        </aside>

        {/* 右侧：预设编辑器 */}
        <div ref={workbenchRef} className="min-w-0">
          {creating || selectedPreset !== null ? (
            <PresetEditor
              key={
                creating
                  ? `__create__:${revision}`
                  : `${selectedPreset?.id ?? ""}:${revision}`
              }
              preset={creating ? null : selectedPreset}
              pendingSwitchLabel={pendingSwitchLabel}
              onConfirmSwitch={() => {
                if (pendingTarget) applyTarget(pendingTarget);
              }}
              onCancelSwitch={() => setPendingTarget(null)}
              onDirtyChange={setEditorDirty}
              onSaved={(savedId, msg) => {
                setCreating(false);
                setPendingTarget(null);
                setEditorDirty(false);
                showNotice(msg);
                void refresh({ selectId: savedId, bumpRevision: true });
              }}
              onCancelCreate={
                presets.length > 0
                  ? () => {
                      setCreating(false);
                      setPendingTarget(null);
                      setEditorDirty(false);
                    }
                  : undefined
              }
              onDeleted={(name) => {
                setPendingTarget(null);
                setEditorDirty(false);
                showNotice(`已删除预设「${name}」`);
                void refresh({ bumpRevision: true });
              }}
              onDuplicate={(preset) => void duplicatePreset(preset)}
            />
          ) : (
            <div className="panel flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
              <BookMarked className="size-8 text-muted-foreground/50" />
              <div className="space-y-1">
                <div className="text-sm font-medium text-foreground">
                  还没有模型预设
                </div>
                <div className="max-w-md text-xs leading-5 text-muted-foreground">
                  预设记录每种模型的上下文上限、能力、思考档位与协议，是各 Harness
                  配置的公共来源。配好之后，在 Harness 的模型配置页面可以按名称自动匹配，
                  也可以手动指定。
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button type="button" size="sm" onClick={() => applyTarget({ kind: "create" })}>
                  <Plus />
                  新建第一个预设
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={importing || library?.readError !== undefined}
                  onClick={() => void importFromKcode()}
                >
                  {importing ? <Loader2 className="animate-spin" /> : <Download />}
                  从 Kimi Code 导入
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
