"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Star,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ModelAccordionRow } from "@/components/dashboard/kcode/model-accordion-row";
import {
  buildProviderNode,
  duplicateModelDraft,
  emptyModelDraft,
  fieldInputClass,
  kcodeApi,
  modelBindingsEqual,
  modelBindingsFromDrafts,
  modelDraftFrom,
  modelDraftToNode,
  presetInputFromModelDraft,
  PROVIDER_TYPES,
  providerDraftFrom,
  serializeDraftSnapshot,
  str,
  type CredentialMode,
  type KcodeView,
  type ModelBindings,
  type ModelDraft,
  type ProviderDraft,
  type ProviderView,
  type TomlValue,
} from "@/components/dashboard/kcode/types";
import type { ModelPreset } from "@/lib/harness-config/model-presets";

interface ProviderWorkbenchProps {
  existing: ProviderView | null; // null = 新建模式
  view: KcodeView;
  /** 模型预设库：模型行按名称匹配或手动选择预设时用。 */
  presets: ModelPreset[];
  pendingSwitchLabel: string | null;
  onConfirmSwitch: () => void;
  onCancelSwitch: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (savedId: string, notice: string) => void;
  onCancelCreate?: () => void;
  onDeleted: (deletedId: string) => void;
  onSwitchedProvider: (notice: string) => void;
  onChangedDefaultModel: (notice: string) => void;
  /** 预设库发生变化（「存为预设」之后），父组件据此重新拉取预设。 */
  onPresetsChanged: (notice: string) => void;
  onOpenPresets: () => void;
}

export function ProviderWorkbench({
  existing,
  view,
  presets,
  pendingSwitchLabel,
  onConfirmSwitch,
  onCancelSwitch,
  onDirtyChange,
  onSaved,
  onCancelCreate,
  onDeleted,
  onSwitchedProvider,
  onChangedDefaultModel,
  onPresetsChanged,
  onOpenPresets,
}: ProviderWorkbenchProps) {
  const creating = existing === null;
  const locked = existing?.official === true;
  const isActive = existing !== null && view.currentProvider === existing.id;
  // 该供应商已保存的预设绑定；没记录的模型即按名称自动匹配。
  const modelBindings = useMemo<ModelBindings>(
    () => (existing === null ? {} : (view.modelBindings?.[existing.id] ?? {})),
    [existing, view.modelBindings],
  );

  const initialDraft = useMemo(() => providerDraftFrom(existing), [existing]);
  const initialModels = useMemo<ModelDraft[]>(
    () =>
      existing === null
        ? [emptyModelDraft("")]
        : Object.entries(existing.models).map(([key, node]) =>
            modelDraftFrom(key, node, modelBindings[key]),
          ),
    [existing, modelBindings],
  );
  const initialSnapshot = useMemo(
    () => serializeDraftSnapshot(initialDraft, initialModels),
    [initialDraft, initialModels],
  );

  const [draft, setDraft] = useState<ProviderDraft>(() => initialDraft);
  const [models, setModels] = useState<ModelDraft[]>(() => initialModels);
  const [expandedUids, setExpandedUids] = useState<Set<string>>(() =>
    creating && initialModels[0] ? new Set([initialModels[0].uid]) : new Set(),
  );
  const [modelSearch, setModelSearch] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingCancelCreate, setConfirmingCancelCreate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isDirty = useMemo(
    () => serializeDraftSnapshot(draft, models) !== initialSnapshot,
    [draft, models, initialSnapshot],
  );

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const modelRowRefs = useRef(new Map<string, HTMLDivElement>());
  const showModelError = useCallback((uid: string, message: string) => {
    setError(message);
    setExpandedUids((prev) => new Set(prev).add(uid));
    window.setTimeout(() => {
      modelRowRefs.current.get(uid)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 0);
  }, []);

  const takenProviderIds = useMemo(
    () => new Set(view.providers.map((p) => p.id)),
    [view.providers],
  );

  const otherProviderModelKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const provider of view.providers) {
      if (existing && provider.id === existing.id) continue;
      for (const alias of Object.keys(provider.models)) {
        keys.add(alias);
      }
    }
    return keys;
  }, [view.providers, existing]);

  const secondaryModelKeys = useMemo(() => {
    const sec = view.secondaryModel ?? {};
    const keys = new Set<string>(
      Object.keys((sec.models ?? {}) as Record<string, unknown>),
    );
    if (typeof sec.default_model === "string" && sec.default_model !== "") {
      keys.add(sec.default_model);
    }
    return keys;
  }, [view.secondaryModel]);

  const handleProviderIdChange = (nextId: string) => {
    setDraft((prev) => ({ ...prev, id: nextId }));
    setModels((prev) =>
      prev.map((m) => {
        if (!m.autoKey || m.original !== undefined) return m;
        const prefix = nextId.trim() !== "" ? `${nextId.trim()}/` : "";
        return { ...m, key: `${prefix}${m.model.trim()}` };
      }),
    );
  };

  const resetDraft = () => {
    setDraft(initialDraft);
    setModels(initialModels);
    setExpandedUids(new Set());
    setError(null);
    setConfirmingDelete(false);
    setConfirmingCancelCreate(false);
  };

  const requestCancelCreate = () => {
    if (!onCancelCreate) return;
    if (isDirty) setConfirmingCancelCreate(true);
    else onCancelCreate();
  };

  const save = useCallback(async () => {
    const trimmedId = draft.id.trim();
    if (trimmedId === "") {
      setError("请填写供应商键（如 new-api）");
      return;
    }
    if (creating && takenProviderIds.has(trimmedId)) {
      setError(`供应商键「${trimmedId}」已存在，请换一个名称`);
      return;
    }
    if (models.length === 0) {
      setError("请至少添加一个模型");
      return;
    }
    const seen = new Set<string>();
    for (const model of models) {
      const k = model.key.trim();
      if (k === "") {
        showModelError(model.uid, "每个模型都需要填写别名键");
        return;
      }
      if (seen.has(k)) {
        showModelError(model.uid, `模型别名键「${k}」重复`);
        return;
      }
      if (otherProviderModelKeys.has(k)) {
        showModelError(model.uid, `模型别名键「${k}」已被其他供应商占用`);
        return;
      }
      seen.add(k);
      if (model.model.trim() === "") {
        showModelError(model.uid, `模型「${k}」缺少真实模型 ID`);
        return;
      }
      const ctx = Number(model.maxContextSize);
      if (!Number.isInteger(ctx) || ctx <= 0) {
        showModelError(model.uid, `模型「${k}」的最大上下文必须是正整数`);
        return;
      }
    }

    setSaving(true);
    setError(null);
    try {
      const payload = {
        provider: buildProviderNode(draft, existing?.provider),
        models: Object.fromEntries(
          models.map((model) => [model.key.trim(), modelDraftToNode(model)]),
        ),
      };
      await kcodeApi(
        creating
          ? "/api/harness/kcode/providers"
          : `/api/harness/kcode/providers/${encodeURIComponent(trimmedId)}`,
        {
          method: creating ? "POST" : "PATCH",
          body: JSON.stringify(
            creating ? { id: trimmedId, ...payload } : payload,
          ),
        },
      );
      let notice = creating
        ? `已创建供应商 ${trimmedId}`
        : `已保存 ${trimmedId}`;
      // 预设绑定（手动选择 / 不使用）跟着模型一起保存：整体替换该供应商名下的绑定表。
      // 模型配置此时已经落盘，所以绑定失败只提示、不回滚。
      const nextBindings = modelBindingsFromDrafts(models);
      if (!modelBindingsEqual(nextBindings, modelBindings)) {
        try {
          await kcodeApi(
            `/api/harness/kcode/providers/${encodeURIComponent(trimmedId)}/model-bindings`,
            { method: "PUT", body: JSON.stringify({ bindings: nextBindings }) },
          );
        } catch (cause) {
          notice = `${notice}，但预设绑定未能保存：${
            cause instanceof Error ? cause.message : "未知错误"
          }`;
        }
      }
      onSaved(trimmedId, notice);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }, [
    creating,
    draft,
    existing,
    modelBindings,
    models,
    onSaved,
    otherProviderModelKeys,
    takenProviderIds,
    showModelError,
  ]);

  // Ctrl+S / Cmd+S 快捷键直接保存
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        if (!isDirty && !creating) return;
        event.preventDefault();
        if (!saving) void save();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDirty, creating, saving, save]);

  const handleUseProvider = async () => {
    if (!existing) return;
    setBusyAction("use");
    setError(null);
    try {
      await kcodeApi(
        `/api/harness/kcode/providers/${encodeURIComponent(existing.id)}/use`,
        { method: "POST" },
      );
      onSwitchedProvider(`已切换当前供应商为 ${existing.id}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "切换失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteProvider = async () => {
    if (!existing) return;
    setBusyAction("delete");
    setError(null);
    try {
      await kcodeApi(
        `/api/harness/kcode/providers/${encodeURIComponent(existing.id)}`,
        { method: "DELETE" },
      );
      onDeleted(existing.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除失败");
      setConfirmingDelete(false);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSetDefaultModel = async (alias: string) => {
    setBusyAction(`default:${alias}`);
    setError(null);
    try {
      await kcodeApi("/api/harness/kcode", {
        method: "PUT",
        body: JSON.stringify({ defaultModel: alias }),
      });
      onChangedDefaultModel(`默认模型已设为 ${alias}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "设置默认模型失败");
    } finally {
      setBusyAction(null);
    }
  };

  const addModel = () => {
    const fresh = emptyModelDraft(draft.id);
    setModels((prev) => [...prev, fresh]);
    setExpandedUids((prev) => new Set(prev).add(fresh.uid));
    setModelSearch("");
  };

  /**
   * 把一条模型的当前配置存成预设（用草稿值，不必先保存）。新预设的匹配规则就是
   * 模型 ID 本身，所以存完这条模型立刻能按名称匹配到它。
   */
  const handleSaveAsPreset = async (model: ModelDraft) => {
    const input = presetInputFromModelDraft(model);
    if (input === null) {
      setError("请先填写真实模型 ID，再存为预设");
      setExpandedUids((prev) => new Set(prev).add(model.uid));
      return;
    }
    setBusyAction(`save-preset:${model.uid}`);
    setError(null);
    try {
      const payload = await kcodeApi<{ preset: ModelPreset }>(
        "/api/harness/model-presets",
        { method: "POST", body: JSON.stringify(input) },
      );
      onPresetsChanged(`已存为模型预设「${payload.preset.name}」`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "存为预设失败");
    } finally {
      setBusyAction(null);
    }
  };

  const toggleExpand = (uid: string) => {
    setExpandedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const filteredModels = useMemo(() => {
    const keyword = modelSearch.trim().toLowerCase();
    if (!keyword) return models;
    return models.filter(
      (m) =>
        m.key.toLowerCase().includes(keyword) ||
        m.model.toLowerCase().includes(keyword) ||
        m.displayName.toLowerCase().includes(keyword),
    );
  }, [models, modelSearch]);

  const allExpanded =
    filteredModels.length > 0 &&
    filteredModels.every((m) => expandedUids.has(m.uid));

  const selectedTypeMeta =
    PROVIDER_TYPES.find((item) => item.value === draft.type) ?? {
      value: draft.type,
      label: draft.type,
      hint: "",
    };

  const oauthKey = str(
    (existing?.provider.oauth as TomlValue | undefined)?.key,
  );

  return (
    <div className="panel flex min-w-0 flex-col overflow-hidden">
      {/* 切换供应商时的内联未保存提醒条（替代 confirm 弹窗） */}
      {pendingSwitchLabel !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300">
            <CircleAlert className="size-4 shrink-0" />
            <span>
              当前更改尚未保存，确定放弃并切换到{" "}
              <strong className="font-mono">{pendingSwitchLabel}</strong> 吗？
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={onCancelSwitch}
            >
              继续编辑
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="xs"
              onClick={onConfirmSwitch}
            >
              放弃更改并切换
            </Button>
          </div>
        </div>
      )}

      {confirmingCancelCreate && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-2.5 text-xs">
          <span>当前填写的内容尚未保存，确定放弃并取消新建吗？</span>
          <div className="flex items-center gap-1.5">
            <Button type="button" variant="outline" size="xs" onClick={() => setConfirmingCancelCreate(false)}>继续编辑</Button>
            <Button type="button" variant="destructive" size="xs" onClick={() => { setConfirmingCancelCreate(false); onCancelCreate?.(); }}>放弃并取消</Button>
          </div>
        </div>
      )}

      {/* 顶部标题与操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 px-5 py-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="truncate font-mono text-base font-semibold text-foreground">
            {creating ? "新建供应商" : existing.id}
          </h2>
          {!creating && (
            <Badge variant="secondary" className="font-mono text-[10px]">
              {draft.type}
            </Badge>
          )}
          {locked && (
            <Badge
              variant="outline"
              className="gap-1 border-emerald-500/40 bg-emerald-500/10 text-[10px] text-emerald-600 dark:text-emerald-400"
            >
              <ShieldCheck className="size-3" />
              官方登录
            </Badge>
          )}
          {isActive && (
            <Badge className="gap-1 text-[10px]">
              <Check className="size-3" />
              使用中
            </Badge>
          )}
          {isDirty && !creating && (
            <Badge
              variant="outline"
              className="border-amber-500/45 bg-amber-500/10 text-[10px] text-amber-600 dark:text-amber-400"
            >
              未保存
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!creating && !isActive && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyAction !== null || isDirty}
              title={
                isDirty
                  ? "请先保存当前修改后再切换供应商"
                  : `切换到 ${existing.id}`
              }
              onClick={() => void handleUseProvider()}
            >
              {busyAction === "use" ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Star />
              )}
              设为当前供应商
            </Button>
          )}

          {/* 内联两步删除确认（无弹窗） */}
          {!creating && !locked && (
            confirmingDelete ? (
              <div className="inline-flex items-center gap-1 rounded-lg border border-destructive/40 bg-destructive/10 px-2 py-0.5">
                <span className="text-[11px] font-medium text-destructive">
                  移除及其 {Object.keys(existing.models).length} 个模型？
                </span>
                <Button
                  type="button"
                  variant="destructive"
                  size="xs"
                  disabled={busyAction !== null}
                  onClick={() => void handleDeleteProvider()}
                >
                  {busyAction === "delete" ? (
                    <Loader2 className="animate-spin" />
                  ) : (
                    "确认删除"
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={busyAction !== null}
                  aria-label="取消删除"
                  onClick={() => setConfirmingDelete(false)}
                >
                  <X className="size-3" />
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busyAction !== null}
                onClick={() => setConfirmingDelete(true)}
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 />
                删除
              </Button>
            )
          )}

          {creating && onCancelCreate && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={requestCancelCreate}
            >
              <X />
              取消
            </Button>
          )}
        </div>
      </div>

      {/* 主体内容区 */}
      <div className="space-y-6 p-5">
        {/* Section 1: 连接配置 */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              连接配置
            </h3>
            {!locked && (
              <span className="text-[11px] text-muted-foreground">
                未展示的高级字段（env、custom_headers 等）保存时原样保留
              </span>
            )}
          </div>

          {locked ? (
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.04] px-4 py-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-foreground">
                <Lock className="size-3.5 shrink-0 text-emerald-500" />
                <span className="font-medium">
                  官方 OAuth 托管节点，连接凭据由 Kimi Code 自动维护
                </span>
                <span className="text-muted-foreground">
                  （下方模型列表可直接增删改）
                </span>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
                <span>type: {str(existing?.provider.type)}</span>
                {str(existing?.provider.base_url) && (
                  <span className="truncate">
                    base_url: {str(existing?.provider.base_url)}
                  </span>
                )}
                {oauthKey && <span>oauth: {oauthKey}</span>}
              </div>
            </div>
          ) : (
            <div className="space-y-3.5 rounded-xl border border-border/75 bg-background/35 p-4">
              <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
                {creating && (
                  <div>
                    <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                      <span>供应商键 *</span>
                      <span className="font-mono text-[10px] font-normal opacity-75">
                        providers.&lt;id&gt;
                      </span>
                    </label>
                    <input
                      value={draft.id}
                      onChange={(event) =>
                        handleProviderIdChange(event.target.value)
                      }
                      placeholder="如 new-api、volc"
                      autoFocus
                      className={cn(
                        fieldInputClass,
                        "font-mono text-xs",
                        creating &&
                          draft.id.trim() !== "" &&
                          takenProviderIds.has(draft.id.trim()) &&
                          "border-destructive",
                      )}
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                    <span>协议类型 *</span>
                    <span className="font-mono text-[10px] font-normal opacity-75">
                      type
                    </span>
                  </label>
                  <Select
                    value={draft.type}
                    onValueChange={(value) => {
                      if (value) setDraft((prev) => ({ ...prev, type: value }));
                    }}
                  >
                    <SelectTrigger className="h-9 w-full bg-background/70 text-xs">
                      <SelectValue>
                        <span className="font-mono">{selectedTypeMeta.value}</span>
                        {selectedTypeMeta.label !== selectedTypeMeta.value && (
                          <span className="text-muted-foreground">
                            · {selectedTypeMeta.label}
                          </span>
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {PROVIDER_TYPES.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          <span className="font-mono text-xs">{item.value}</span>
                          <span className="text-[11px] text-muted-foreground">
                            {item.hint}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                    <span>显示名称</span>
                    <span className="font-mono text-[10px] font-normal opacity-75">
                      display_name
                    </span>
                  </label>
                  <input
                    value={draft.displayName}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        displayName: event.target.value,
                      }))
                    }
                    placeholder="可选，如 字节方舟"
                    className={fieldInputClass}
                  />
                </div>

                <div className={creating ? "sm:col-span-2 xl:col-span-3" : ""}>
                  <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                    <span>接口地址</span>
                    <span className="font-mono text-[10px] font-normal opacity-75">
                      base_url
                    </span>
                  </label>
                  <input
                    value={draft.baseUrl}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        baseUrl: event.target.value,
                      }))
                    }
                    placeholder="https://api.example.com/v1"
                    className={cn(fieldInputClass, "font-mono text-xs")}
                  />
                </div>
              </div>

              {/* 互斥凭证区：API Key vs 环境变量 */}
              <div className="border-t border-border/60 pt-3.5">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      鉴权凭证
                    </span>
                    <div className="inline-flex h-7 items-center rounded-lg border border-border bg-card p-0.5">
                      {(
                        [
                          {
                            value: "api_key" as CredentialMode,
                            label: "API Key",
                            icon: KeyRound,
                          },
                          {
                            value: "api_key_env" as CredentialMode,
                            label: "环境变量",
                            icon: Terminal,
                          },
                        ] as const
                      ).map((tab) => {
                        const Icon = tab.icon;
                        const active = draft.credentialMode === tab.value;
                        return (
                          <button
                            key={tab.value}
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                credentialMode: tab.value,
                              }))
                            }
                            className={cn(
                              "inline-flex h-full items-center gap-1 rounded-md px-2.5 text-[11px] font-medium transition-colors",
                              active
                                ? "bg-primary text-primary-foreground shadow-xs"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            <Icon className="size-3" />
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  {!creating &&
                    draft.credentialMode === "api_key" &&
                    existing?.provider.has_api_key === true && (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        当前已保存：{existing.provider.api_key_masked}
                      </span>
                    )}
                </div>

                {draft.credentialMode === "api_key" ? (
                  <div className="relative">
                    <input
                      value={draft.apiKey}
                      onChange={(event) =>
                        setDraft((prev) => ({
                          ...prev,
                          apiKey: event.target.value,
                        }))
                      }
                      type={showApiKey ? "text" : "password"}
                      placeholder={
                        creating
                          ? "输入 API Key（如 sk-…）"
                          : existing?.provider.has_api_key === true
                            ? "留空保持现有 Key 不变，输入新值则覆盖"
                            : "输入 API Key（如 sk-…）"
                      }
                      autoComplete="off"
                      className={cn(
                        fieldInputClass,
                        "pr-10 font-mono text-xs",
                      )}
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((prev) => !prev)}
                      aria-label={showApiKey ? "隐藏 API Key" : "显示 API Key"}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                    >
                      {showApiKey ? (
                        <EyeOff className="size-3.5" />
                      ) : (
                        <Eye className="size-3.5" />
                      )}
                    </button>
                  </div>
                ) : (
                  <input
                    value={draft.apiKeyEnv}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        apiKeyEnv: event.target.value,
                      }))
                    }
                    placeholder="填写环境变量名，如 OPENAI_API_KEY（自动清除静态 api_key）"
                    className={cn(fieldInputClass, "font-mono text-xs")}
                  />
                )}
              </div>
            </div>
          )}
        </section>

        {/* Section 2: 模型列表（手风琴内联展开编辑） */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                模型列表
              </h3>
              <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px]">
                {models.length}
              </Badge>
              <span className="hidden text-[11px] text-muted-foreground sm:inline">
                点击任意行直接展开编辑
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {models.length >= 5 && (
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    value={modelSearch}
                    onChange={(event) => setModelSearch(event.target.value)}
                    placeholder="筛选模型…"
                    className="h-7 w-40 rounded-lg border border-border bg-background/70 pr-2.5 pl-7 text-xs outline-none transition-colors placeholder:text-muted-foreground/60 focus-visible:border-ring"
                  />
                </div>
              )}

              {filteredModels.length >= 2 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (allExpanded) {
                      setExpandedUids(new Set());
                    } else {
                      setExpandedUids(new Set(filteredModels.map((m) => m.uid)));
                    }
                  }}
                  className="text-muted-foreground"
                >
                  {allExpanded ? (
                    <>
                      <ChevronsDownUp />
                      全部收起
                    </>
                  ) : (
                    <>
                      <ChevronsUpDown />
                      全部展开
                    </>
                  )}
                </Button>
              )}

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addModel}
              >
                <Plus />
                添加模型
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            {filteredModels.map((model) => {
              const trimmedKey = model.key.trim();
              const isDefaultModel =
                !creating &&
                model.original !== undefined &&
                view.defaultModel === trimmedKey;
              const isInSecondary =
                !creating &&
                model.original !== undefined &&
                secondaryModelKeys.has(trimmedKey);

              let removeDisabledReason: string | undefined;
              if (models.length <= 1) {
                removeDisabledReason = "每个供应商至少保留 1 个模型";
              } else if (isDefaultModel) {
                removeDisabledReason =
                  "该模型当前是默认模型，请先切换默认模型后再删除";
              } else if (isInSecondary) {
                removeDisabledReason =
                  "该模型在子代理模型池中，请先在上方移出模型池后再删除";
              }

              const siblingKeys = new Set(otherProviderModelKeys);
              for (const other of models) {
                if (other.uid !== model.uid && other.key.trim() !== "") {
                  siblingKeys.add(other.key.trim());
                }
              }

              return (
                <div
                  key={model.uid}
                  ref={(node) => {
                    if (node) modelRowRefs.current.set(model.uid, node);
                    else modelRowRefs.current.delete(model.uid);
                  }}
                >
                <ModelAccordionRow
                  draft={model}
                  providerId={draft.id}
                  presets={presets}
                  expanded={expandedUids.has(model.uid)}
                  onToggleExpand={() => toggleExpand(model.uid)}
                  usedKeys={siblingKeys}
                  isDefault={isDefaultModel}
                  isInSecondaryPool={isInSecondary}
                  canRemove={removeDisabledReason === undefined}
                  removeDisabledReason={removeDisabledReason}
                  settingDefault={busyAction === `default:${trimmedKey}`}
                  hasUnsavedChanges={isDirty}
                  onChange={(next) =>
                    setModels((prev) =>
                      prev.map((item) => (item.uid === model.uid ? next : item)),
                    )
                  }
                  onDuplicate={() => {
                    const allUsed = new Set([
                      ...otherProviderModelKeys,
                      ...models.map((m) => m.key.trim()),
                    ]);
                    const copy = duplicateModelDraft(model, allUsed);
                    setModels((prev) => {
                      const idx = prev.findIndex((item) => item.uid === model.uid);
                      if (idx < 0) return [...prev, copy];
                      const next = [...prev];
                      next.splice(idx + 1, 0, copy);
                      return next;
                    });
                    setExpandedUids((prev) => new Set(prev).add(copy.uid));
                  }}
                  onRemove={() => {
                    setModels((prev) =>
                      prev.filter((item) => item.uid !== model.uid),
                    );
                    setExpandedUids((prev) => {
                      const next = new Set(prev);
                      next.delete(model.uid);
                      return next;
                    });
                  }}
                  onSetDefault={
                    !creating && model.original !== undefined
                      ? () => void handleSetDefaultModel(trimmedKey)
                      : undefined
                  }
                  onSaveAsPreset={() => void handleSaveAsPreset(model)}
                  savingPreset={busyAction === `save-preset:${model.uid}`}
                  onOpenPresets={onOpenPresets}
                />
                </div>
              );
            })}

            {filteredModels.length === 0 && models.length > 0 && (
              <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                没有匹配「{modelSearch}」的模型
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 底部粘性保存条（有未保存修改或新建模式时出现） */}
      {(isDirty || creating || error !== null) && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-card/95 px-5 py-3 backdrop-blur-sm">
          {error !== null ? (
            <div role="alert" className="flex flex-1 items-center gap-2 text-xs text-danger">
              <CircleAlert className="size-3.5 shrink-0" />
              <span className="flex-1">{error}</span>
              <button type="button" onClick={() => setError(null)} aria-label="关闭错误提示" className="text-danger/70 hover:text-danger"><X className="size-3.5" /></button>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="size-2 rounded-full bg-amber-500" />
              <span>
                {creating
                  ? "填写连接信息与至少 1 个模型后即可保存"
                  : "检测到未保存的修改（支持 Ctrl+S 快速保存）"}
              </span>
            </div>
          )}
          <div className="flex items-center gap-2">
            {creating ? (
              onCancelCreate && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={requestCancelCreate}
                >
                  取消
                </Button>
              )
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={resetDraft}
              >
                <RotateCcw />
                重置修改
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Save />
              )}
              {creating ? "创建并写入配置" : "保存更改"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
