"use client";

import {
  BookMarked,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Image as ImageIcon,
  Loader2,
  Mic,
  Sparkles,
  Trash2,
  Video,
  Wrench,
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
import { ModelPresetSection } from "@/components/dashboard/kcode/model-preset-section";
import {
  COMMON_EFFORTS,
  CONTEXT_PRESETS,
  fieldInputClass,
  formatContextSize,
  KNOWN_CAPABILITIES,
  MODEL_PROTOCOLS,
  applyPresetToModelDraft,
  modelDraftIsUntouched,
  modelDraftPresetDiff,
  resetPresetFields,
  resolveDraftPreset,
  toggleInList,
  type ModelDraft,
} from "@/components/dashboard/kcode/types";
import {
  resolveModelPreset,
  type ModelPreset,
} from "@/lib/harness-config/model-presets";

interface ModelAccordionRowProps {
  draft: ModelDraft;
  providerId: string;
  /** 模型预设库；模型行按名称匹配或手动选择时用。 */
  presets: ModelPreset[];
  expanded: boolean;
  onToggleExpand: () => void;
  usedKeys: Set<string>;
  isDefault: boolean;
  isInSecondaryPool: boolean;
  canRemove: boolean;
  removeDisabledReason?: string;
  settingDefault: boolean;
  hasUnsavedChanges: boolean;
  onChange: (next: ModelDraft) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onSetDefault?: () => void;
  /** 把这条模型当前的配置存成预设；不传则不显示入口。 */
  onSaveAsPreset?: () => void;
  savingPreset?: boolean;
  onOpenPresets: () => void;
}

function splitAlias(alias: string, providerId: string): { prefix: string; name: string } {
  const expectedPrefix = providerId ? `${providerId}/` : "";
  if (expectedPrefix && alias.startsWith(expectedPrefix)) {
    return { prefix: expectedPrefix, name: alias.slice(expectedPrefix.length) };
  }
  const slash = alias.indexOf("/");
  if (slash > 0 && slash < alias.length - 1) {
    return { prefix: alias.slice(0, slash + 1), name: alias.slice(slash + 1) };
  }
  return { prefix: "", name: alias };
}

export function ModelAccordionRow({
  draft,
  providerId,
  presets,
  expanded,
  onToggleExpand,
  usedKeys,
  isDefault,
  isInSecondaryPool,
  canRemove,
  removeDisabledReason,
  settingDefault,
  hasUnsavedChanges,
  onChange,
  onDuplicate,
  onRemove,
  onSetDefault,
  onSaveAsPreset,
  savingPreset,
  onOpenPresets,
}: ModelAccordionRowProps) {
  const isNew = draft.original === undefined;
  const trimmedKey = draft.key.trim();
  const keyTaken = trimmedKey !== "" && usedKeys.has(trimmedKey);
  const ctxNum = Number(draft.maxContextSize);
  const ctxInvalid =
    draft.maxContextSize.trim() === "" ||
    !Number.isInteger(ctxNum) ||
    ctxNum <= 0;
  const modelInvalid = draft.model.trim() === "";
  const keyInvalid = trimmedKey === "" || keyTaken;
  const hasValidationIssue = keyInvalid || modelInvalid || ctxInvalid;

  const resolvedPreset = resolveDraftPreset(draft, presets);
  const presetDiff =
    resolvedPreset !== null
      ? modelDraftPresetDiff(draft, resolvedPreset.preset)
      : [];

  const unknownCaps = draft.capabilities.filter(
    (cap) => !KNOWN_CAPABILITIES.some((known) => known.key === cap),
  );
  const hasThinking =
    draft.capabilities.includes("thinking") ||
    draft.capabilities.includes("always_thinking");
  const hasTools =
    draft.capabilities.includes("tool_use") ||
    draft.capabilities.includes("dynamically_loaded_tools");
  const hasImage = draft.capabilities.includes("image_in");
  const hasVideo = draft.capabilities.includes("video_in");
  const hasAudio = draft.capabilities.includes("audio_in");

  const { prefix, name } = splitAlias(trimmedKey || "未命名模型", providerId);
  const selectedProtocolLabel =
    MODEL_PROTOCOLS.find((item) => item.value === draft.protocol)?.label ??
    draft.protocol;

  const customEfforts = draft.supportEfforts.filter(
    (item) => !(COMMON_EFFORTS as readonly string[]).includes(item),
  );

  /**
   * 改真实模型 ID。自动匹配模式下顺手看一眼新名称命中了哪条预设：
   * - 新模型还停在初始值上 → 直接按命中的预设填充（省去再点一次「应用」）；
   * - 上一次就是自动填充的，且受管字段没被手工改过 → 跟着换到新命中的预设，
   *   新名称不再命中任何预设时则退回这条模型自己的底稿
   *   （新模型的初始值 / 已有模型磁盘上的值）；
   * - 其余情况只更新匹配结果，绝不悄悄盖掉用户已经填过的内容。
   */
  const handleModelIdChange = (nextModel: string) => {
    const prefix = providerId.trim() ? `${providerId.trim()}/` : "";
    const base: ModelDraft = {
      ...draft,
      model: nextModel,
      key: draft.autoKey && isNew ? `${prefix}${nextModel.trim()}` : draft.key,
    };
    if (draft.presetMode !== "auto" || presets.length === 0) {
      onChange(base);
      return;
    }
    const match = resolveModelPreset(presets, nextModel);
    const autoApplied = presets.find(
      (item) => item.id === draft.autoAppliedPresetId,
    );
    // 受管字段自上次自动填充后没被手工改过。
    const followsAutoFill =
      autoApplied !== undefined &&
      modelDraftPresetDiff(draft, autoApplied).length === 0;

    if (match === null) {
      onChange(
        followsAutoFill ? resetPresetFields(base) : { ...base, autoAppliedPresetId: undefined },
      );
      return;
    }
    if (match.preset.id === draft.autoAppliedPresetId) {
      onChange(base);
      return;
    }
    if (draft.autoAppliedPresetId === undefined) {
      onChange(
        isNew && modelDraftIsUntouched(draft)
          ? applyPresetToModelDraft(base, match.preset)
          : base,
      );
      return;
    }
    onChange(
      followsAutoFill
        ? applyPresetToModelDraft(base, match.preset)
        : { ...base, autoAppliedPresetId: undefined },
    );
  };

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border transition-colors",
        expanded
          ? "border-primary/45 bg-card shadow-xs"
          : isDefault
            ? "border-primary/30 bg-primary/[0.03] hover:border-primary/45"
            : "border-border/75 bg-background/40 hover:border-border hover:bg-background/70",
        hasValidationIssue && !expanded && "border-amber-500/50",
      )}
    >
      {/* 紧凑可扫描摘要行（点击整行展开/收起内联编辑） */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={onToggleExpand}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onToggleExpand();
          }
        }}
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 select-none"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground">
            {expanded ? (
              <ChevronDown className="size-4 text-primary" />
            ) : (
              <ChevronRight className="size-4" />
            )}
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate font-mono text-xs">
                {prefix && (
                  <span className="text-muted-foreground/75">{prefix}</span>
                )}
                <span className="font-semibold text-foreground">{name}</span>
              </span>

              {isDefault && (
                <Badge className="h-4 px-1.5 text-[10px]">
                  <Sparkles className="size-2.5" />
                  默认
                </Badge>
              )}
              {isInSecondaryPool && (
                <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                  子代理
                </Badge>
              )}
              {isNew && (
                <Badge
                  variant="outline"
                  className="h-4 border-amber-500/40 bg-amber-500/10 px-1.5 text-[10px] text-amber-600 dark:text-amber-400"
                >
                  未保存
                </Badge>
              )}
              {hasValidationIssue && (
                <Badge
                  variant="destructive"
                  className="h-4 px-1.5 text-[10px]"
                >
                  待完善
                </Badge>
              )}
            </div>

            <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
              {draft.displayName && (
                <span className="truncate text-foreground/80">
                  {draft.displayName}
                </span>
              )}
              {draft.model && draft.model !== name && (
                <span className="truncate font-mono text-[10px] text-muted-foreground/80">
                  id: {draft.model}
                </span>
              )}
              {draft.protocol && (
                <span className="font-mono text-[10px] text-muted-foreground/80">
                  {draft.protocol}
                </span>
              )}
              {draft.presetMode !== "none" && resolvedPreset !== null && (
                <span
                  title={
                    draft.presetMode === "manual"
                      ? `手动匹配到预设「${resolvedPreset.preset.name}」`
                      : `按名称匹配到预设「${resolvedPreset.preset.name}」`
                  }
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px]",
                    presetDiff.length > 0
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                      : "border-primary/25 bg-primary/10 text-primary",
                  )}
                >
                  <BookMarked className="size-3" />
                  {draft.presetMode === "manual" ? "手动 · " : ""}预设{" "}
                  {resolvedPreset.preset.name}
                  {presetDiff.length > 0 && ` · ${presetDiff.length} 处差异`}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 右侧：上下文、能力图标组、档位、快捷操作 */}
        <div
          className="flex items-center gap-2"
          onClick={(event) => event.stopPropagation()}
        >
          {/* 上下文大小 */}
          <span
            title={
              Number.isFinite(ctxNum) && ctxNum > 0
                ? `最大上下文：${ctxNum.toLocaleString()} tokens`
                : "未设置有效上下文大小"
            }
            className="rounded-md bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
          >
            {formatContextSize(draft.maxContextSize)}
          </span>

          {/* 精简能力图标簇（替代 6-7 个冗余文字标签） */}
          <div className="hidden items-center gap-1 sm:flex">
            {hasThinking && (
              <span
                title={
                  draft.capabilities.includes("always_thinking")
                    ? "思考模式（始终思考）"
                    : "支持思考模式"
                }
                className="flex size-5 items-center justify-center rounded-md bg-primary/12 text-primary"
              >
                <Brain className="size-3" />
              </span>
            )}
            {hasTools && (
              <span
                title={
                  draft.capabilities.includes("dynamically_loaded_tools")
                    ? "支持工具调用 + 动态工具"
                    : "支持工具调用"
                }
                className="flex size-5 items-center justify-center rounded-md bg-muted text-foreground/75"
              >
                <Wrench className="size-3" />
              </span>
            )}
            {hasImage && (
              <span
                title="支持图片输入"
                className="flex size-5 items-center justify-center rounded-md bg-muted text-foreground/75"
              >
                <ImageIcon className="size-3" />
              </span>
            )}
            {hasVideo && (
              <span
                title="支持视频输入"
                className="flex size-5 items-center justify-center rounded-md bg-muted text-foreground/75"
              >
                <Video className="size-3" />
              </span>
            )}
            {hasAudio && (
              <span
                title="支持音频输入"
                className="flex size-5 items-center justify-center rounded-md bg-muted text-foreground/75"
              >
                <Mic className="size-3" />
              </span>
            )}
            {unknownCaps.length > 0 && (
              <span
                title={`透传能力：${unknownCaps.join(", ")}`}
                className="rounded-md border border-dashed border-border px-1 text-[10px] text-muted-foreground"
              >
                +{unknownCaps.length}
              </span>
            )}
          </div>

          {/* 思考强度摘要 */}
          {draft.supportEfforts.length > 0 && (
            <span
              title={`支持档位：${draft.supportEfforts.join(" / ")}${
                draft.defaultEffort ? `（默认 ${draft.defaultEffort}）` : ""
              }`}
              className="hidden rounded-md border border-border/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground xl:inline-block"
            >
              {draft.supportEfforts.join("/")}
            </span>
          )}

          {/* 快捷操作区 */}
          <div className="flex items-center gap-0.5 pl-1">
            {!isNew && !isDefault && onSetDefault && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={settingDefault || hasUnsavedChanges}
                title={
                  hasUnsavedChanges
                    ? "请先保存当前修改后再设为默认"
                    : `将 ${trimmedKey} 设为默认模型`
                }
                onClick={onSetDefault}
                className="h-6 px-2 text-[11px] text-muted-foreground hover:text-primary"
              >
                {settingDefault ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  "设为默认"
                )}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="复制此模型"
              aria-label={`复制模型 ${trimmedKey}`}
              onClick={onDuplicate}
              className="text-muted-foreground hover:text-foreground"
            >
              <Copy className="size-3" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!canRemove}
              title={removeDisabledReason ?? "删除此模型"}
              aria-label={`删除模型 ${trimmedKey}`}
              onClick={onRemove}
              className="text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="size-3" />
            </Button>
          </div>
        </div>
      </div>

      {/* 展开后的内联编辑表单 */}
      {expanded && (
        <div className="space-y-4 border-t border-border/70 bg-muted/20 px-4 py-4">
          {/* 0. 模型预设：先匹配、再套用，下面的字段随之更新 */}
          <ModelPresetSection
            draft={draft}
            presets={presets}
            isNew={isNew}
            disabled={savingPreset === true}
            onChange={onChange}
            onSaveAsPreset={onSaveAsPreset}
            savingPreset={savingPreset}
            onOpenPresets={onOpenPresets}
          />

          {/* 1. 基础字段 */}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div>
              <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>真实模型 ID *</span>
                <span className="font-mono text-[10px] font-normal opacity-75">
                  model
                </span>
              </label>
              <input
                value={draft.model}
                onChange={(event) => handleModelIdChange(event.target.value)}
                placeholder="如 claude-sonnet-4"
                className={cn(
                  fieldInputClass,
                  "font-mono text-xs",
                  modelInvalid && "border-amber-500/70",
                )}
              />
            </div>

            <div>
              <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>别名键 *</span>
                {keyTaken ? (
                  <span className="text-[10px] text-destructive">键名重复</span>
                ) : (
                  <span className="font-mono text-[10px] font-normal opacity-75">
                    {isNew ? "models.<key>" : "只读"}
                  </span>
                )}
              </label>
              <input
                value={draft.key}
                onChange={(event) =>
                  onChange({ ...draft, key: event.target.value, autoKey: false })
                }
                placeholder={`${providerId || "provider"}/model`}
                disabled={!isNew}
                title={
                  !isNew
                    ? "已有别名键不可改名；如需改名可点右上角复制后再删旧项"
                    : undefined
                }
                className={cn(
                  fieldInputClass,
                  "font-mono text-xs",
                  keyInvalid && isNew && "border-destructive/70",
                )}
              />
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
                  onChange({ ...draft, displayName: event.target.value })
                }
                placeholder="可选，如 Claude Sonnet 4"
                className={fieldInputClass}
              />
            </div>

            <div>
              <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>协议覆盖</span>
                <span className="font-mono text-[10px] font-normal opacity-75">
                  protocol
                </span>
              </label>
              <Select
                value={draft.protocol || "__auto__"}
                onValueChange={(value) => {
                  if (value === null) return;
                  onChange({
                    ...draft,
                    protocol: value === "__auto__" ? "" : value,
                  });
                }}
              >
                <SelectTrigger className="h-9 w-full bg-background/70 text-xs">
                  <SelectValue>{selectedProtocolLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {MODEL_PROTOCOLS.map((protocol) => (
                    <SelectItem
                      key={protocol.value || "__auto__"}
                      value={protocol.value || "__auto__"}
                    >
                      {protocol.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* 2. 上下文窗口 */}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="sm:col-span-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-muted-foreground">
                  最大上下文 *{" "}
                  <span className="font-mono text-[10px] font-normal opacity-75">
                    max_context_size
                  </span>
                </label>
                <div className="flex items-center gap-1">
                  {CONTEXT_PRESETS.map((preset) => {
                    const active = Number(draft.maxContextSize) === preset.value;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          onChange({
                            ...draft,
                            maxContextSize: String(preset.value),
                          })
                        }
                        className={cn(
                          "rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                          active
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground",
                        )}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <input
                value={draft.maxContextSize}
                onChange={(event) =>
                  onChange({ ...draft, maxContextSize: event.target.value })
                }
                placeholder="例如 131072 或 1048576"
                inputMode="numeric"
                className={cn(
                  fieldInputClass,
                  "font-mono text-xs",
                  ctxInvalid && "border-amber-500/70",
                )}
              />
            </div>

            <div>
              <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>最大输入</span>
                <span className="font-mono text-[10px] font-normal opacity-75">
                  max_input_size
                </span>
              </label>
              <input
                value={draft.maxInputSize}
                onChange={(event) =>
                  onChange({ ...draft, maxInputSize: event.target.value })
                }
                placeholder="可选"
                inputMode="numeric"
                className={cn(fieldInputClass, "font-mono text-xs")}
              />
            </div>

            <div>
              <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>最大输出</span>
                <span className="font-mono text-[10px] font-normal opacity-75">
                  max_output_size
                </span>
              </label>
              <input
                value={draft.maxOutputSize}
                onChange={(event) =>
                  onChange({ ...draft, maxOutputSize: event.target.value })
                }
                placeholder="可选"
                inputMode="numeric"
                className={cn(fieldInputClass, "font-mono text-xs")}
              />
            </div>
          </div>

          {/* 3. 模型能力 */}
          <div>
            <div className="mb-1.5 flex items-center gap-2 text-[11px] font-medium text-muted-foreground">
              <span>支持能力</span>
              <span className="font-mono text-[10px] font-normal opacity-75">
                capabilities
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {KNOWN_CAPABILITIES.map((cap) => {
                const active = draft.capabilities.includes(cap.key);
                return (
                  <button
                    key={cap.key}
                    type="button"
                    title={cap.key}
                    onClick={() =>
                      onChange({
                        ...draft,
                        capabilities: toggleInList(
                          draft.capabilities,
                          cap.key,
                          !active,
                        ),
                      })
                    }
                    className={cn(
                      "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors",
                      active
                        ? "border-primary/50 bg-primary/14 font-medium text-foreground"
                        : "border-border/80 bg-background/50 text-muted-foreground hover:border-border hover:text-foreground",
                    )}
                  >
                    {active && <Check className="size-3 text-primary" />}
                    {cap.label}
                  </button>
                );
              })}
              {unknownCaps.map((cap) => (
                <span
                  key={cap}
                  title="面板未识别的能力词，保存时原样透传保留"
                  className="rounded-lg border border-dashed border-border px-2.5 py-1 font-mono text-[11px] text-muted-foreground"
                >
                  {cap}
                </span>
              ))}
            </div>
          </div>

          {/* 4. 思考档位 */}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="sm:col-span-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-muted-foreground">
                  思考档位{" "}
                  <span className="font-mono text-[10px] font-normal opacity-75">
                    support_efforts
                  </span>
                </label>
                <div className="flex items-center gap-1">
                  {COMMON_EFFORTS.map((level) => {
                    const active = draft.supportEfforts.includes(level);
                    return (
                      <button
                        key={level}
                        type="button"
                        onClick={() =>
                          onChange({
                            ...draft,
                            supportEfforts: toggleInList(
                              draft.supportEfforts,
                              level,
                              !active,
                            ),
                          })
                        }
                        className={cn(
                          "rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                          active
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {level}
                      </button>
                    );
                  })}
                </div>
              </div>
              <input
                value={draft.supportEfforts.join(", ")}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    supportEfforts: event.target.value
                      .split(",")
                      .map((item) => item.trim())
                      .filter(Boolean),
                  })
                }
                placeholder="点上方快捷开关或输入逗号分隔，如 low, high, max"
                className={cn(fieldInputClass, "font-mono text-xs")}
              />
              {customEfforts.length > 0 && (
                <div className="mt-1 text-[10px] text-muted-foreground">
                  包含自定义档位：{customEfforts.join(", ")}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>默认档位</span>
                <span className="font-mono text-[10px] font-normal opacity-75">
                  default_effort
                </span>
              </label>
              <input
                value={draft.defaultEffort}
                onChange={(event) =>
                  onChange({ ...draft, defaultEffort: event.target.value.trim() })
                }
                placeholder="如 high"
                className={cn(fieldInputClass, "font-mono text-xs")}
              />
            </div>

            <div>
              <label className="mb-1 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>关闭档位</span>
                <span className="font-mono text-[10px] font-normal opacity-75">
                  off_effort
                </span>
              </label>
              <input
                value={draft.offEffort}
                onChange={(event) =>
                  onChange({ ...draft, offEffort: event.target.value.trim() })
                }
                placeholder="可选，如 none"
                className={cn(fieldInputClass, "font-mono text-xs")}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
