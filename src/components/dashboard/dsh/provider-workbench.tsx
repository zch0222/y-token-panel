"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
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
import { DshModelRow } from "@/components/dashboard/dsh/model-row";
import {
  DSH_CATALOG_PROVIDER_IDS,
  DSH_DEFAULT_CONTEXT_WINDOW,
  DSH_DEFAULT_MAX_TOKENS,
  DSH_PI_AI_PROTOCOLS,
  DSH_PROTOCOL_LABELS,
  buildProviderProfile,
  deriveDshKeyRef,
  dshApi,
  dshApiKeyDraftFailure,
  duplicateModelDraft,
  emptyModelDraft,
  fieldInputClass,
  isDshCatalogProvider,
  modelDraftFrom,
  providerDraftFrom,
  serializeDraftSnapshot,
  validateProviderDraft,
  type DshConfigView,
  type DshProviderView,
  type ModelDraft,
  type ProviderDraft,
} from "@/components/dashboard/dsh/types";

/**
 * DeepSeek Harness（DSH）供应商配置工作台：
 * 主从分栏中的右侧内联编辑区，写的是 DSH 模型页同一份 profile patch
 * （llm-pi-ai.config.providers）与凭据库 refs，不弹窗。
 */

type CreateKind = "custom" | "catalog";

interface DshProviderWorkbenchProps {
  existing: DshProviderView | null; // null = 新建模式
  view: DshConfigView;
  pendingSwitchLabel: string | null;
  onConfirmSwitch: () => void;
  onCancelSwitch: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (savedId: string, notice: string) => void;
  onCancelCreate?: () => void;
  onDeleted: (deletedId: string, notice: string) => void;
  onSwitchedProvider: (notice: string) => void;
  onChangedDefaultModel: (notice: string) => void;
}

const MANAGED_PROFILE_KEYS = new Set([
  "displayName",
  "api",
  "baseURL",
  "apiKeyEnv",
  "models",
]);

const BASE_URL_PLACEHOLDERS: Record<string, string> = {
  "openai-completions": "https://gateway.example/v1",
  "openai-responses": "https://gateway.example/v1",
  "anthropic-messages": "https://gateway.example/v1",
  "google-generative-ai": "https://generativelanguage.googleapis.com/v1beta",
};

function isDshProtocol(value: string): value is keyof typeof DSH_PROTOCOL_LABELS {
  return (DSH_PI_AI_PROTOCOLS as readonly string[]).includes(value);
}

export function DshProviderWorkbench({
  existing,
  view,
  pendingSwitchLabel,
  onConfirmSwitch,
  onCancelSwitch,
  onDirtyChange,
  onSaved,
  onCancelCreate,
  onDeleted,
  onSwitchedProvider,
  onChangedDefaultModel,
}: DshProviderWorkbenchProps) {
  const creating = existing === null;
  const isActive = existing !== null && view.currentProvider === existing.id;
  const [createKind, setCreateKind] = useState<CreateKind>("custom");
  const createDraftsRef = useRef<
    Partial<
      Record<
        CreateKind,
        { draft: ProviderDraft; models: ModelDraft[]; expandedUids: Set<string> }
      >
    >
  >({});

  const takenProviderIds = useMemo(
    () => new Set(view.providers.map((provider) => provider.id)),
    [view.providers],
  );
  const availableCatalogIds = useMemo(
    () => DSH_CATALOG_PROVIDER_IDS.filter((id) => !takenProviderIds.has(id)),
    [takenProviderIds],
  );
  const catalogInitialDraft = useMemo<ProviderDraft>(() => ({
    id: availableCatalogIds[0] ?? "",
    displayName: "",
    api: "",
    baseUrl: "",
    apiKeyEnv: "",
    apiKey: "",
    clearApiKey: false,
  }), [availableCatalogIds]);

  const initialDraft = useMemo(() => providerDraftFrom(existing), [existing]);
  const initialModels = useMemo<ModelDraft[]>(
    () =>
      existing === null
        ? [emptyModelDraft()]
        : existing.models.map((entry) =>
            modelDraftFrom(entry, existing.profile.defaultInput),
          ),
    [existing],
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
  const [deleting, setDeleting] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [settingDefaultUid, setSettingDefaultUid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isCatalogCreate = creating && createKind === "catalog";
  const activeInitialSnapshot = useMemo(
    () => isCatalogCreate ? serializeDraftSnapshot(catalogInitialDraft, []) : initialSnapshot,
    [isCatalogCreate, catalogInitialDraft, initialSnapshot],
  );
  const isDirty = useMemo(
    () => serializeDraftSnapshot(draft, models) !== activeInitialSnapshot,
    [draft, models, activeInitialSnapshot],
  );

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const modelRowRefs = useRef(new Map<string, HTMLDivElement>());
  const scrollToModel = useCallback((uid: string) => {
    window.setTimeout(() => {
      modelRowRefs.current.get(uid)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 0);
  }, []);
  const isCatalogRoute =
    existing !== null
      ? existing.catalog
      : isCatalogCreate || isDshCatalogProvider(draft.id.trim());
  const routeDefaultInput = existing?.profile.defaultInput;
  const routeDefaultContextWindow =
    typeof existing?.profile.defaultContextWindow === "number"
      ? existing.profile.defaultContextWindow
      : DSH_DEFAULT_CONTEXT_WINDOW;
  const routeDefaultMaxTokens =
    typeof existing?.profile.defaultMaxTokens === "number"
      ? existing.profile.defaultMaxTokens
      : DSH_DEFAULT_MAX_TOKENS;
  const preservedProfileKeys = Object.keys(existing?.profile ?? {}).filter(
    (key) => !MANAGED_PROFILE_KEYS.has(key),
  );

  const setProviderField = <K extends keyof ProviderDraft>(
    key: K,
    value: ProviderDraft[K],
  ) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
  };

  const switchCreateKind = (kind: CreateKind) => {
    if (kind === createKind) return;
    createDraftsRef.current[createKind] = { draft, models, expandedUids };
    setCreateKind(kind);
    setError(null);
    setModelSearch("");
    setConfirmingDelete(false);
    setShowApiKey(false);
    const saved = createDraftsRef.current[kind];
    if (saved) {
      setDraft(saved.draft);
      setModels(saved.models);
      setExpandedUids(saved.expandedUids);
      return;
    }
    if (kind === "catalog") {
      setDraft({ ...catalogInitialDraft });
      setModels([]);
      setExpandedUids(new Set());
    } else {
      setDraft(providerDraftFrom(null));
      const fresh = emptyModelDraft();
      setModels([fresh]);
      setExpandedUids(new Set([fresh.uid]));
    }
  };

  const resetDraft = () => {
    setDraft(isCatalogCreate ? { ...catalogInitialDraft } : initialDraft);
    setModels(isCatalogCreate ? [] : initialModels);
    setExpandedUids(new Set());
    setError(null);
    setConfirmingDelete(false);
    setConfirmingCancelCreate(false);
    setShowApiKey(false);
  };

  const requestCancelCreate = () => {
    if (!onCancelCreate) return;
    if (isDirty) setConfirmingCancelCreate(true);
    else onCancelCreate();
  };

  const activeCredentialRef = useMemo(() => {
    const explicit = draft.apiKeyEnv.trim();
    if (explicit !== "") return explicit;
    const id = draft.id.trim();
    return id === "" ? "<route>_API_KEY" : deriveDshKeyRef(id);
  }, [draft.apiKeyEnv, draft.id]);

  const apiKeyFailure =
    draft.apiKey.length > 0 ? dshApiKeyDraftFailure(draft.apiKey) : undefined;
  const existingKeyStoredAtActiveRef =
    existing !== null &&
    existing.credential.ref === activeCredentialRef &&
    existing.credential.stored;
  const canStageClear = existingKeyStoredAtActiveRef && draft.apiKey.length === 0;

  const save = useCallback(async () => {
    const trimmedId = draft.id.trim();
    const validation = validateProviderDraft(draft, existing, models);
    if (validation !== undefined) {
      setError(validation);
      if (
        /模型|reasoningEfforts|contextWindow|maxTokens|defaultInput|input/.test(
          validation,
        )
      ) {
        setExpandedUids(new Set(models.map((model) => model.uid)));
        const target = models.find((model) => model.id && validation.includes(model.id)) ?? models[0];
        if (target) scrollToModel(target.uid);
      }
      return;
    }
    if (creating && takenProviderIds.has(trimmedId)) {
      setError(`供应商路由键「${trimmedId}」已存在，请换一个名称`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const profile = buildProviderProfile(draft, existing, models);
      const payload: Record<string, unknown> = { provider: profile };
      if (draft.apiKey !== "") payload.apiKey = draft.apiKey;
      else if (draft.clearApiKey) payload.clearApiKey = true;
      await dshApi(
        creating
          ? "/api/harness/dsh/providers"
          : `/api/harness/dsh/providers/${encodeURIComponent(existing.id)}`,
        {
          method: creating ? "POST" : "PATCH",
          body: JSON.stringify(
            creating ? { id: trimmedId, ...payload } : payload,
          ),
        },
      );
      let notice = creating ? `已创建供应商 ${trimmedId}` : `已保存 ${trimmedId}`;
      if (draft.apiKey !== "") {
        const effectiveRef = activeCredentialRef;
        notice += `（密钥已写入凭据库 ${effectiveRef}）`;
      } else if (draft.clearApiKey) {
        notice += `（已清除凭据库 ${activeCredentialRef}）`;
      }
      onSaved(trimmedId, notice);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }, [
    activeCredentialRef,
    creating,
    draft,
    existing,
    models,
    onSaved,
    setError,
    setExpandedUids,
    takenProviderIds,
    scrollToModel,
  ]);

  // Ctrl+S / Cmd+S 快捷键直接保存（与 Kimi Code 工作台一致）。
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
  }, [creating, isDirty, save, saving]);

  const handleUseProvider = async () => {
    if (!existing) return;
    setSwitching(true);
    setError(null);
    try {
      const result = await dshApi<{
        defaultSelection: { provider: string; model: string };
      }>(`/api/harness/dsh/providers/${encodeURIComponent(existing.id)}/use`, {
        method: "POST",
      });
      onSwitchedProvider(
        `默认模型已切换为 ${result.defaultSelection.provider} / ${result.defaultSelection.model}`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "切换失败");
    } finally {
      setSwitching(false);
    }
  };

  const handleDeleteProvider = async () => {
    if (!existing) return;
    setDeleting(true);
    setError(null);
    try {
      const result = await dshApi<{
        removed: boolean;
        credentialCleared?: boolean;
      }>(`/api/harness/dsh/providers/${encodeURIComponent(existing.id)}`, {
        method: "DELETE",
      });
      onDeleted(
        existing.id,
        result.credentialCleared
          ? `已删除供应商 ${existing.id}，并清理了派生凭据`
          : `已删除供应商 ${existing.id}`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除失败");
      setConfirmingDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const handleSetDefaultModel = async (model: ModelDraft) => {
    if (!existing || !model.original) return;
    const savedModelId =
      typeof model.original.id === "string" ? model.original.id.trim() : "";
    if (savedModelId === "") return;
    setSettingDefaultUid(model.uid);
    setError(null);
    try {
      const keepCurrentEffort =
        view.defaultSelection?.provider === existing.id &&
        view.defaultSelection.model === savedModelId &&
        view.defaultSelection.reasoningEffort !== undefined
          ? { reasoningEffort: view.defaultSelection.reasoningEffort }
          : {};
      await dshApi("/api/harness/dsh", {
        method: "PUT",
        body: JSON.stringify({
          defaultSelection: {
            provider: existing.id,
            model: savedModelId,
            ...keepCurrentEffort,
          },
        }),
      });
      onChangedDefaultModel(`默认模型已设为 ${existing.id} / ${savedModelId}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "设置默认模型失败");
    } finally {
      setSettingDefaultUid(null);
    }
  };

  const addModel = () => {
    const fresh = emptyModelDraft(routeDefaultInput);
    setModels((previous) => [...previous, fresh]);
    setExpandedUids((previous) => new Set(previous).add(fresh.uid));
    setModelSearch("");
  };

  const updateModel = (uid: string, next: ModelDraft) => {
    setModels((previous) =>
      previous.map((model) => (model.uid === uid ? next : model)),
    );
  };

  const toggleExpand = (uid: string) => {
    setExpandedUids((previous) => {
      const next = new Set(previous);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const removeModel = (uid: string) => {
    setModels((previous) => previous.filter((model) => model.uid !== uid));
    setExpandedUids((previous) => {
      const next = new Set(previous);
      next.delete(uid);
      return next;
    });
  };

  const duplicateModel = (source: ModelDraft) => {
    const usedIds = new Set(models.map((model) => model.id.trim()));
    const copy = duplicateModelDraft(source, usedIds);
    setModels((previous) => {
      const index = previous.findIndex((model) => model.uid === source.uid);
      if (index < 0) return [...previous, copy];
      const next = [...previous];
      next.splice(index + 1, 0, copy);
      return next;
    });
    setExpandedUids((previous) => new Set(previous).add(copy.uid));
  };

  const filteredModels = useMemo(() => {
    const keyword = modelSearch.trim().toLowerCase();
    if (!keyword) return models;
    return models.filter(
      (model) =>
        model.id.toLowerCase().includes(keyword) ||
        model.name.toLowerCase().includes(keyword),
    );
  }, [modelSearch, models]);

  const allExpanded =
    filteredModels.length > 0 &&
    filteredModels.every((model) => expandedUids.has(model.uid));

  const protocolIsCatalog = draft.api === "";
  const protocolBadge = protocolIsCatalog
    ? "继承目录协议"
    : isDshProtocol(draft.api)
      ? DSH_PROTOCOL_LABELS[draft.api]
      : draft.api || "未选协议";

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
              {protocolBadge}
            </Badge>
          )}
          {!creating && existing.catalog && (
            <Badge
              variant="outline"
              className="gap-1 border-sky-500/35 bg-sky-500/10 text-[10px] text-sky-700 dark:text-sky-300"
            >
              <ShieldCheck className="size-3" />
              内置目录路由
            </Badge>
          )}
          {creating && (
            <Badge variant="secondary" className="text-[10px]">
              {isCatalogCreate ? "内置目录提供商" : "自定义模型 API"}
            </Badge>
          )}
          {isActive && (
            <Badge className="gap-1 text-[10px]">
              <Check className="size-3" />
              当前默认供应商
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
              disabled={switching || isDirty || !existing.hasExplicitModels}
              title={
                isDirty
                  ? "请先保存当前修改后再切换默认模型"
                  : existing.hasExplicitModels
                    ? `将 ${existing.id} 的模型设为默认`
                    : "该供应商未显式声明 models，无法在面板内选择默认模型"
              }
              onClick={() => void handleUseProvider()}
            >
              {switching ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Star />
              )}
              设为当前供应商
            </Button>
          )}

          {/* 内联两步删除确认（无弹窗） */}
          {!creating &&
            (confirmingDelete ? (
              <div className="inline-flex items-center gap-1 rounded-lg border border-destructive/40 bg-destructive/10 px-2 py-0.5">
                <span className="px-1 text-[11px] font-medium text-destructive">
                  删除 {existing.id} 及其 {existing.models.length} 个显式模型？
                </span>
                <Button
                  type="button"
                  variant="destructive"
                  size="xs"
                  disabled={deleting}
                  onClick={() => void handleDeleteProvider()}
                >
                  {deleting ? (
                    <Loader2 className="animate-spin" />
                  ) : (
                    "确认删除"
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={deleting}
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
                disabled={deleting || switching}
                onClick={() => setConfirmingDelete(true)}
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 />
                删除
              </Button>
            ))}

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
        {/* Section 1: 路由与连接 */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              路由与连接
            </h3>
            {!creating && preservedProfileKeys.length > 0 && (
              <span className="text-[11px] text-muted-foreground">
                未展示的高级字段（{preservedProfileKeys.join("、")}）保存时原样保留
              </span>
            )}
          </div>

          {creating && (
            <div className="space-y-2">
              <div className="inline-flex rounded-lg border border-border bg-muted/30 p-1">
                {(
                  [
                    ["custom", "自定义模型 API"],
                    ["catalog", "内置目录提供商"],
                  ] as const
                ).map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => switchCreateKind(kind)}
                    aria-pressed={createKind === kind}
                    className={cn(
                      "h-7 rounded-md px-3 text-xs font-medium transition-colors",
                      createKind === kind
                        ? "bg-card text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] leading-5 text-muted-foreground">
                {createKind === "custom"
                  ? "中继站、公司网关或自建服务器：声明 Provider ID、基础 URL、API 协议与至少 1 个模型。一个供应商只使用一种协议。"
                  : "选用 DSH 已安装的 pi-ai 目录提供商（如 openai、anthropic、moonshotai）。协议、地址和模型目录默认继承，只需填写凭据；显式填写 api / baseURL / models 会覆盖目录默认。"}
              </p>
            </div>
          )}

          {isCatalogCreate ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  Provider ID <span className="text-destructive">*</span>
                </span>
                {availableCatalogIds.length > 0 ? (
                  <Select
                    value={draft.id}
                    onValueChange={(value) => {
                      if (value === null) return;
                      setDraft((previous) => ({
                        ...previous,
                        id: value,
                        // 内置目录路由保留 apiKeyEnv/密钥输入；切换 ID 时引用跟随重新推导。
                        clearApiKey: false,
                      }));
                    }}
                  >
                    <SelectTrigger className="h-9 w-full rounded-lg bg-background/70 text-xs">
                      <SelectValue placeholder="选择内置目录提供商…" />
                    </SelectTrigger>
                    <SelectContent>
                      {availableCatalogIds.map((id) => (
                        <SelectItem key={id} value={id} className="font-mono text-xs">
                          {id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <div className="flex h-9 items-center rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground">
                    所有内置目录提供商都已在配置中
                  </div>
                )}
                <span className="block text-[10px] leading-4 text-muted-foreground">
                  目录路由 ID 取自本机 DSH 已安装的 pi-ai 提供商列表。
                </span>
              </label>
              <label className="block space-y-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">显示名称（displayName）</span>
                <input
                  value={draft.displayName}
                  onChange={(event) =>
                    setProviderField("displayName", event.target.value)
                  }
                  placeholder="留空时沿用路由键"
                  className={fieldInputClass}
                />
                <span className="block text-[10px] leading-4 text-muted-foreground">
                  可选；写入选民与设置页展示的 displayName。
                </span>
              </label>
              <div className="rounded-lg border border-sky-500/25 bg-sky-500/8 px-3 py-2.5 text-[11px] leading-5 text-muted-foreground sm:col-span-2">
                <ShieldCheck className="mr-1.5 inline size-3.5 text-sky-600 dark:text-sky-400" />
                此模式下不会写入 <code className="font-mono">api</code>、
                <code className="font-mono">baseURL</code> 或{" "}
                <code className="font-mono">models</code>；DSH 运行时按内置目录解析端点、协议与模型。
                如需覆盖端点或新增目录外模型，可在保存后到编辑页填写，或在下方显式添加模型（会整体替换该路由的内置目录）。
              </div>
            </div>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Provider ID（providers 字典键）{" "}
                    {creating && <span className="text-destructive">*</span>}
                  </span>
                  <div className="relative">
                    <input
                      value={draft.id}
                      onChange={(event) =>
                        setProviderDraftId(setDraft, event.target.value)
                      }
                      disabled={!creating}
                      placeholder="acme-gateway"
                      spellCheck={false}
                      autoCapitalize="off"
                      autoComplete="off"
                      className={cn(fieldInputClass, "font-mono text-xs")}
                    />
                    {!creating && (
                      <Lock className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/60" />
                    )}
                  </div>
                  <span className="block text-[10px] leading-4 text-muted-foreground">
                    {creating
                      ? "DSH 路由键即请求/会话/凭据使用的 Provider ID，创建后不可改名；小写字母、数字、连字符，以字母开头。"
                      : "Provider ID 是设置键、请求与会话引用的路由名，创建后固定不可改名。"}
                  </span>
                </label>
                <label className="block space-y-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">显示名称（displayName）</span>
                  <input
                    value={draft.displayName}
                    onChange={(event) =>
                      setProviderField("displayName", event.target.value)
                    }
                    placeholder="可选，留空不写该字段"
                    className={fieldInputClass}
                  />
                  <span className="block text-[10px] leading-4 text-muted-foreground">
                    可选；不写入 / 删除该字段时由 DSH 回退为路由键。
                  </span>
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    API 协议（api）
                  </span>
                  <Select
                    value={
                      draft.api === "" && isCatalogRoute ? "__inherit__" : draft.api
                    }
                    onValueChange={(value) =>
                      setProviderField(
                        "api",
                        value === null || value === "__inherit__" ? "" : value,
                      )
                    }
                  >
                    <SelectTrigger className="h-9 w-full rounded-lg bg-background/70 text-xs">
                      <SelectValue placeholder="选择 API 协议…" />
                    </SelectTrigger>
                    <SelectContent>
                      {isCatalogRoute && (
                        <SelectItem value="__inherit__">
                          沿用内置目录默认协议
                        </SelectItem>
                      )}
                      {DSH_PI_AI_PROTOCOLS.map((protocol) => (
                        <SelectItem key={protocol} value={protocol}>
                          {DSH_PROTOCOL_LABELS[protocol]}
                          <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                            {protocol}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="block text-[10px] leading-4 text-muted-foreground">
                    {isCatalogRoute
                      ? "内置目录路由可留空沿用目录协议；显式选择会覆盖整条路由的协议（用于把目录模型指向网关）。"
                      : "自定义路由必须选择端点实际使用的协议；选择错误会导致请求被网关拒绝。"}
                  </span>
                </label>
                <label className="block space-y-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Base URL（baseURL）{" "}
                    {!isCatalogRoute && <span className="text-destructive">*</span>}
                  </span>
                  <input
                    value={draft.baseUrl}
                    onChange={(event) =>
                      setProviderField("baseUrl", event.target.value)
                    }
                    placeholder={
                      isCatalogRoute
                        ? "留空沿用内置目录端点"
                        : (BASE_URL_PLACEHOLDERS[draft.api] ??
                          "https://gateway.example/v1")
                    }
                    spellCheck={false}
                    className={cn(fieldInputClass, "font-mono text-xs")}
                  />
                  <span className="block text-[10px] leading-4 text-muted-foreground">
                    {isCatalogRoute
                      ? "不写 baseURL 时沿用 DSH 内置目录/环境变量解析出的端点；填写则覆盖。"
                      : draft.api === "google-generative-ai"
                        ? "Gemini API 的基础 URL 需包含 API 版本，例如 https://gateway.example/v1beta。"
                        : "支持 http(s) URL；DSH 按所选协议在其后拼接请求路径，保持与网关文档一致。"}
                  </span>
                </label>
              </div>
            </>
          )}

          {/* 凭据引用与只写密钥 */}
          <div className="space-y-3 rounded-xl border border-border/75 bg-muted/15 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <KeyRound className="size-4 text-primary" />
              <span className="text-xs font-semibold text-foreground">API 凭据</span>
              <span className="text-[10px] text-muted-foreground">
                配置只保存引用，密钥字面量只进 $DSH_HOME/.credentials.yaml
              </span>
            </div>

            <div className="grid gap-3 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
              <label className="block space-y-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  凭据引用（apiKeyEnv）
                </span>
                <input
                  value={draft.apiKeyEnv}
                  onChange={(event) =>
                    setDraft((previous) => ({
                      ...previous,
                      apiKeyEnv: event.target.value,
                      clearApiKey: false,
                    }))
                  }
                  placeholder={
                    draft.id.trim() !== ""
                      ? `留空时按需推导为 ${deriveDshKeyRef(draft.id.trim())}`
                      : "如 ACME_GATEWAY_API_KEY"
                  }
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  className={cn(fieldInputClass, "font-mono text-xs")}
                />
                <span className="block text-[10px] leading-4 text-muted-foreground">
                  POSIX 环境变量名（字母/下划线开头，仅字母数字下划线）。留空时：内置目录路由走提供商原生认证；输入新密钥时自动写入{" "}
                  <code className="font-mono">{activeCredentialRef}</code>。
                </span>
              </label>

              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  API 密钥（只写，保存后不再回显明文）
                </span>
                <div className="relative">
                  <input
                    type={showApiKey ? "text" : "password"}
                    value={draft.apiKey}
                    onChange={(event) =>
                      setDraft((previous) => ({
                        ...previous,
                        apiKey: event.target.value,
                        clearApiKey: false,
                      }))
                    }
                    placeholder={
                      existing?.credential.stored
                        ? "留空保留凭据库已存密钥"
                        : "输入 API 密钥后随配置一起保存"
                    }
                    autoComplete="new-password"
                    spellCheck={false}
                    className={cn(
                      fieldInputClass,
                      "pr-10 font-mono text-xs",
                      apiKeyFailure !== undefined &&
                        "border-destructive/60 focus-visible:ring-destructive/25",
                    )}
                  />
                  {draft.apiKey.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowApiKey((value) => !value)}
                      title={showApiKey ? "隐藏密钥" : "显示密钥"}
                      aria-label={showApiKey ? "隐藏密钥" : "显示密钥"}
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      {showApiKey ? (
                        <EyeOff className="size-3.5" />
                      ) : (
                        <Eye className="size-3.5" />
                      )}
                    </button>
                  )}
                </div>
                {apiKeyFailure !== undefined && (
                  <span className="block text-[10px] leading-4 text-destructive">
                    {apiKeyFailure === "blank"
                      ? "密钥不能只包含空白字符。"
                      : "只能输入可打印 ASCII 字符（不含空格）；不能粘贴整行 NAME=value 或带引号的文本。"}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-[11px]">
              <div className="min-w-0 space-y-1">
                {draft.apiKey.length > 0 ? (
                  <div className="flex items-center gap-1.5 text-sky-700 dark:text-sky-300">
                    <span className="size-1.5 rounded-full bg-sky-500" />
                    <span>
                      保存时写入凭据库 <code className="font-mono">{activeCredentialRef}</code>
                      {existing?.credential.stored &&
                      existing.credential.ref === activeCredentialRef
                        ? "（替换旧值）"
                        : ""}
                    </span>
                  </div>
                ) : draft.clearApiKey ? (
                  <div className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
                    <CircleAlert className="size-3.5 shrink-0" />
                    <span>
                      保存后将清除凭据库 <code className="font-mono">{activeCredentialRef}</code>{" "}
                      的已存值；删除不可恢复，但不会影响其他 refs / records。
                    </span>
                  </div>
                ) : existing?.credential.stored ? (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                      <span className="size-1.5 rounded-full bg-emerald-500" />
                      凭据库已保存
                    </span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                      refs.{existing.credential.ref}
                    </code>
                    <span className="font-mono text-[10px]">
                      {existing.credential.masked ?? "••••••••"}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <span className="size-1.5 rounded-full bg-muted-foreground/40" />
                    <span>
                      凭据库 <code className="font-mono">refs.{activeCredentialRef}</code>{" "}
                      尚无已存值；也可能由环境变量或 .env 提供，面板不会读取环境变量值。
                    </span>
                  </div>
                )}

                {existing !== null &&
                  existing.credential.stored &&
                  existing.credential.ref !== activeCredentialRef &&
                  draft.apiKey.length === 0 &&
                  !draft.clearApiKey && (
                    <div className="text-amber-700 dark:text-amber-300">
                      生效引用已从{" "}
                      <code className="font-mono">{existing.credential.ref}</code> 改为{" "}
                      <code className="font-mono">{activeCredentialRef}</code>：旧密钥不会自动迁移，
                      新引用需要输入密钥或由环境提供。
                    </div>
                  )}
              </div>

              {canStageClear && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={saving}
                  onClick={() =>
                    setDraft((previous) => ({ ...previous, clearApiKey: true }))
                  }
                  className="shrink-0 border-destructive/30 text-destructive hover:bg-destructive/10"
                >
                  <Trash2 className="size-3" />
                  清除已保存密钥
                </Button>
              )}
              {draft.clearApiKey && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={saving}
                  onClick={() =>
                    setDraft((previous) => ({ ...previous, clearApiKey: false }))
                  }
                  className="shrink-0"
                >
                  <RotateCcw className="size-3" />
                  撤销清除
                </Button>
              )}
            </div>
          </div>
        </section>

        {/* Section 2: 模型列表 */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                模型
              </h3>
              <Badge variant="secondary" className="h-5 px-1.5 font-mono text-[10px]">
                {models.length}
              </Badge>
              {!creating && existing.hasExplicitModels && (
                <Badge
                  variant="outline"
                  className="h-4 border-sky-500/35 bg-sky-500/10 px-1.5 text-[10px] text-sky-700 dark:text-sky-300"
                >
                  显式列表 · 替换内置目录
                </Badge>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {models.length > 0 && (
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
                  <input
                    value={modelSearch}
                    onChange={(event) => setModelSearch(event.target.value)}
                    placeholder="筛选模型…"
                    className="h-7 w-36 rounded-lg border border-border bg-background/70 pr-2.5 pl-7 text-xs outline-none transition-colors placeholder:text-muted-foreground/60 focus-visible:border-ring"
                  />
                </div>
              )}
              {filteredModels.length >= 2 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (allExpanded) setExpandedUids(new Set());
                    else
                      setExpandedUids(
                        new Set(filteredModels.map((model) => model.uid)),
                      );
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
                title={
                  !creating && existing.catalog && !existing.hasExplicitModels
                    ? "显式 models 列表会整体替换内置目录；仅调整单个内置模型请用 modelOverrides"
                    : undefined
                }
              >
                <Plus />
                添加模型
              </Button>
            </div>
          </div>

          {models.length === 0 ? (
            <div className="space-y-2 rounded-xl border border-dashed border-border px-4 py-6 text-center">
              {isCatalogRoute ? (
                <>
                  <div className="text-xs font-medium text-foreground">
                    沿用 DSH 已安装目录的模型列表
                  </div>
                  <p className="mx-auto mt-1 max-w-2xl text-[11px] leading-5 text-muted-foreground">
                    未声明 <code className="font-mono">models</code>：不写该字段，DSH
                    按内置目录提供协议、端点与模型。显式声明 models
                    会整体替换该路由的内置目录；只修正个别内置模型应使用 DSH 配置里的{" "}
                    <code className="font-mono">modelOverrides</code>。
                  </p>
                </>
              ) : (
                <>
                  <div className="text-xs font-medium text-foreground">还没有模型</div>
                  <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                    自定义模型 API 至少需要 1 个模型；点击「添加模型」填写模型 ID 与可选容量。
                  </p>
                </>
              )}
            </div>
          ) : (
            <>
              {isCatalogRoute && (
                <div className="flex items-start gap-2 rounded-lg border border-sky-500/25 bg-sky-500/8 px-3 py-2.5 text-[11px] leading-5 text-muted-foreground">
                  <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                  <span>
                    {!creating && existing.catalog && existing.hasExplicitModels
                      ? "该内置目录路由已声明显式 models：这是对内置目录的整表替换，不是增量追加。"
                      : "显式 models 列表会替换该路由的内置目录，而不是在其上追加；保留哪些模型由这份列表决定。"}
                  </span>
                </div>
              )}

              <div className="space-y-2">
                {filteredModels.map((model) => {
                  const originalId =
                    typeof model.original?.id === "string"
                      ? model.original.id.trim()
                      : undefined;
                  const isDefaultModel =
                    !creating &&
                    originalId !== undefined &&
                    existing.id === view.defaultSelection?.provider &&
                    originalId === view.defaultSelection?.model;
                  const savedModelId = originalId;
                  const canSetDefault =
                    !creating &&
                    existing.hasExplicitModels &&
                    savedModelId !== undefined &&
                    savedModelId !== "";
                  const defaultDisabledReason = !canSetDefault
                    ? undefined
                    : isDefaultModel
                      ? "当前已是默认模型"
                      : isDirty
                        ? "请先保存或重置修改，再将磁盘上的模型设为默认"
                        : undefined;
                  return (
                    <div
                      key={model.uid}
                      ref={(node) => {
                        if (node) modelRowRefs.current.set(model.uid, node);
                        else modelRowRefs.current.delete(model.uid);
                      }}
                    >
                    <DshModelRow
                      model={model}
                      index={models.findIndex((item) => item.uid === model.uid)}
                      protocol={draft.api || ""}
                      routeDefaultInput={routeDefaultInput}
                      defaultContextWindow={routeDefaultContextWindow}
                      defaultMaxTokens={routeDefaultMaxTokens}
                      isDefault={isDefaultModel}
                      expanded={expandedUids.has(model.uid)}
                      onToggleExpand={() => toggleExpand(model.uid)}
                      onChange={(next) => updateModel(model.uid, next)}
                      onDuplicate={() => duplicateModel(model)}
                      onRemove={() => removeModel(model.uid)}
                      onSetDefault={
                        canSetDefault
                          ? () => void handleSetDefaultModel(model)
                          : undefined
                      }
                      setDefaultDisabledReason={defaultDisabledReason}
                      settingDefault={settingDefaultUid === model.uid}
                    />
                    </div>
                  );
                })}
              </div>

              {filteredModels.length === 0 && models.length > 0 && (
                <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                  没有匹配「{modelSearch}」的模型
                </div>
              )}
            </>
          )}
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
                  ? isCatalogCreate
                    ? "选择内置目录提供商并填写凭据后保存；新路由写入 llm-pi-ai.config.providers"
                    : "填写路由信息与至少 1 个模型后保存；新路由写入 llm-pi-ai.config.providers"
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
              disabled={saving || apiKeyFailure !== undefined}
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

/** 新建自定义路由时只改 id，不清空用户已填的其他字段。 */
function setProviderDraftId(
  setDraft: Dispatch<SetStateAction<ProviderDraft>>,
  id: string,
) {
  setDraft((previous) => ({ ...previous, id, clearApiKey: false }));
}
