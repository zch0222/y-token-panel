"use client";

import { useState } from "react";
import {
  BookMarked,
  Check,
  Search,
  Wand2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  MODEL_PRESET_MODES,
  MODEL_PRESET_MODE_LABELS,
  resolveModelPreset,
  type ModelPreset,
  type ModelPresetMode,
} from "@/lib/harness-config/model-presets";
import { formatPresetSummary } from "@/components/dashboard/presets/preset-format";
import {
  applyPresetToModelDraft,
  modelDraftPresetDiff,
  resetPresetFields,
  resolveDraftPreset,
  type ModelDraft,
} from "@/components/dashboard/kcode/types";

interface ModelPresetSectionProps {
  draft: ModelDraft;
  presets: ModelPreset[];
  isNew: boolean;
  /** 有请求在进行中时禁用会改状态的按钮。 */
  disabled: boolean;
  onChange: (next: ModelDraft) => void;
  onSaveAsPreset?: () => void;
  savingPreset?: boolean;
  onOpenPresets: () => void;
}

/**
 * 模型行里的「模型预设」区块：选择匹配方式（按名称自动 / 手动 / 不使用），
 * 展示命中的预设与当前配置的差异，并一键把预设套用进这条模型的字段。
 * 只改草稿，落盘仍走模型行原有的保存流程。
 */
export function ModelPresetSection({
  draft,
  presets,
  isNew,
  disabled,
  onChange,
  onSaveAsPreset,
  savingPreset,
  onOpenPresets,
}: ModelPresetSectionProps) {
  const [filter, setFilter] = useState("");
  const resolved = resolveDraftPreset(draft, presets);
  const diff =
    resolved !== null ? modelDraftPresetDiff(draft, resolved.preset) : [];
  const autoApplied =
    isNew && resolved !== null && draft.autoAppliedPresetId === resolved.preset.id;
  /** 自动匹配落空时，名称其实对得上、只是那条预设被停用了：把真实原因说出来。 */
  const disabledMatch =
    draft.presetMode === "auto" && resolved === null
      ? resolveModelPreset(presets, draft.model, { includeDisabled: true })
      : null;

  const setMode = (mode: ModelPresetMode) => {
    if (mode === draft.presetMode) return;
    // 切到手动时先沿用按名称能对上的那条——连已停用的一起找，因为「刚停用、改用手动
    // 钉住」是最常见的来由；都对不上再取库里第一条，省得下拉是空的。
    const byName =
      mode === "manual"
        ? resolveModelPreset(presets, draft.model, { includeDisabled: true })
        : null;
    onChange({
      ...draft,
      presetMode: mode,
      presetId:
        mode === "manual" ? (byName?.preset.id ?? presets[0]?.id) : undefined,
      autoAppliedPresetId: undefined,
    });
  };

  const keyword = filter.trim().toLowerCase();
  const visiblePresets =
    keyword === ""
      ? presets
      : presets.filter(
          (preset) =>
            preset.name.toLowerCase().includes(keyword) ||
            preset.match.some((rule) => rule.includes(keyword)),
        );

  const goPresets = (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      disabled={disabled}
      onClick={onOpenPresets}
      className="text-muted-foreground hover:text-primary"
    >
      <BookMarked />
      前往模型预设
    </Button>
  );

  return (
    <div className="rounded-xl border border-primary/25 bg-primary/[0.045] px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] font-medium text-muted-foreground">
          <BookMarked className="size-3.5 text-primary" />
          模型预设
          <span className="font-mono text-[10px] font-normal opacity-75">
            model preset
          </span>
        </div>
        <div className="inline-flex h-7 items-center rounded-lg border border-border bg-card p-0.5">
          {MODEL_PRESET_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              disabled={disabled}
              onClick={() => setMode(mode)}
              className={cn(
                "inline-flex h-full items-center rounded-md px-2.5 text-[11px] font-medium transition-colors",
                draft.presetMode === mode
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {MODEL_PRESET_MODE_LABELS[mode]}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-2.5 space-y-2">
        {draft.presetMode === "none" ? (
          <div className="text-xs text-muted-foreground">
            不使用预设，按下方的字段手动维护这条模型。
          </div>
        ) : draft.presetMode === "manual" ? (
          presets.length === 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              预设库还是空的，先去维护一条预设。
              {goPresets}
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {presets.length >= 8 && (
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input
                      value={filter}
                      onChange={(event) => setFilter(event.target.value)}
                      placeholder="筛选预设…"
                      className="h-8 w-36 rounded-lg border border-border bg-background/70 pr-2.5 pl-7 text-xs outline-none transition-colors placeholder:text-muted-foreground/60 focus-visible:border-ring"
                    />
                  </div>
                )}
                <Select
                  value={draft.presetId ?? ""}
                  onValueChange={(value) => {
                    if (value) onChange({ ...draft, presetId: value });
                  }}
                >
                  <SelectTrigger className="h-8 min-w-56 max-w-full bg-background/70 text-xs">
                    <SelectValue>
                      {resolved ? (
                        <span className="truncate">{resolved.preset.name}</span>
                      ) : (
                        <span className="text-muted-foreground">选择一条预设…</span>
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {visiblePresets.map((preset) => (
                      <SelectItem key={preset.id} value={preset.id}>
                        <span className={cn("truncate", !preset.enabled && "opacity-60")}>
                          {preset.name}
                        </span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {formatPresetSummary(preset)}
                        </span>
                        {!preset.enabled && (
                          <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
                            已停用
                          </span>
                        )}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {draft.presetId !== undefined && resolved === null && (
                  <span className="text-[11px] text-amber-600 dark:text-amber-400">
                    所选预设已被删除，请重新选择
                  </span>
                )}
              </div>
              {/* 与自动匹配同款摘要：选的是哪条、会写进去什么，不用点开下拉也能看见。 */}
              {resolved !== null && (
                <div className="text-[11px] text-muted-foreground">
                  {formatPresetSummary(resolved.preset)}
                  {!resolved.preset.enabled && (
                    <span className="ml-1.5 rounded bg-muted px-1 text-[10px] text-muted-foreground">
                      已停用（手动选择仍然生效）
                    </span>
                  )}
                </div>
              )}
            </div>
          )
        ) : resolved === null ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              {presets.length === 0
                ? "预设库还是空的。"
                : draft.model.trim() === ""
                  ? "填写真实模型 ID 后，会按名称自动匹配预设。"
                  : disabledMatch !== null ? (
                      <>
                        按名称能匹配到{" "}
                        <strong className="font-semibold text-foreground">
                          {disabledMatch.preset.name}
                        </strong>
                        ，但这条预设已停用，不参与自动匹配。
                      </>
                    ) : (
                      "预设库里没有能按名称匹配上的规则。"
                    )}
            </span>
            {disabledMatch !== null && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={disabled}
                onClick={() => setMode("manual")}
              >
                改为手动选择
              </Button>
            )}
            {goPresets}
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <Check className="size-3.5 shrink-0 text-emerald-500" />
              <span>
                按名称匹配到{" "}
                <strong className="font-semibold text-foreground">
                  {resolved.preset.name}
                </strong>
              </span>
              {resolved.match !== undefined && (
                <span className="font-mono text-[11px] text-muted-foreground">
                  规则 {resolved.match.pattern}
                  {resolved.match.candidate !== draft.model.trim().toLowerCase() &&
                    ` · 比对名 ${resolved.match.candidate}`}
                </span>
              )}
            </div>
            <div className="text-[11px] text-muted-foreground">
              {formatPresetSummary(resolved.preset)}
            </div>
          </div>
        )}

        {resolved !== null && draft.presetMode !== "none" && (
          <div className="flex flex-wrap items-center gap-2">
            {diff.length === 0 ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                <Check className="size-3" />
                与当前配置一致
              </span>
            ) : (
              <>
                <span className="text-[11px] text-amber-600 dark:text-amber-400">
                  与当前配置有 {diff.length} 处差异：{diff.join("、")}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={disabled}
                  onClick={() =>
                    onChange(applyPresetToModelDraft(draft, resolved.preset))
                  }
                >
                  <Wand2 />
                  应用预设
                </Button>
              </>
            )}
            {autoApplied && (
              <>
                <span className="text-[11px] text-muted-foreground">
                  已按预设自动填充
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange(resetPresetFields(draft))}
                  className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  撤销
                </button>
              </>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {onSaveAsPreset && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled || savingPreset}
              title="把这条模型当前的配置存成一条模型预设"
              onClick={onSaveAsPreset}
              className="text-muted-foreground hover:text-foreground"
            >
              <BookMarked />
              {savingPreset ? "正在保存…" : "存为预设"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
