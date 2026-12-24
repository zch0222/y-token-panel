"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookMarked,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  FileCode2,
  Loader2,
  RotateCcw,
  Save,
  SendToBack,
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
import {
  modelMatchCandidates,
  modelPresetMatchRules,
  modelPresetRuleMatches,
  MODEL_PRESET_MODALITIES,
  MODEL_PRESET_PROTOCOLS,
  MODEL_PRESET_REASONING_MODES,
  MODEL_PRESET_REASONING_MODE_LABELS,
  type ModelPreset,
  type ModelPresetProtocol,
  type ModelPresetReasoningMode,
} from "@/lib/harness-config/model-presets";
import {
  COMMON_EFFORTS,
  CONTEXT_PRESETS,
  fieldInputClass,
  kcodeApi,
  toggleInList,
} from "@/components/dashboard/kcode/types";
import {
  PRESET_MODALITY_LABELS,
  PRESET_PROTOCOL_SHORT_LABELS,
} from "@/components/dashboard/presets/preset-format";
import { HarnessApplyPanel } from "@/components/dashboard/presets/harness-apply-panel";
import { PresetPreview } from "@/components/dashboard/presets/preset-preview";
import {
  presetDraftFrom,
  presetInputFromDraft,
  type PresetDraft,
} from "@/components/dashboard/presets/types";
import { ChipGroup, Field, Segmented, TagInput } from "@/components/dashboard/presets/preset-form";

interface PresetEditorProps {
  preset: ModelPreset | null; // null = 新建模式
  pendingSwitchLabel: string | null;
  onConfirmSwitch: () => void;
  onCancelSwitch: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (savedId: string, notice: string) => void;
  onCancelCreate?: () => void;
  onDeleted: (name: string) => void;
  /** 复制成一条新预设（由父组件发请求并选中新条目）。 */
  onDuplicate: (preset: ModelPreset) => void;
}

const REASONING_MODE_OPTIONS = MODEL_PRESET_REASONING_MODES.map((mode) => ({
  value: mode,
  label: MODEL_PRESET_REASONING_MODE_LABELS[mode],
}));

const CAPABILITY_OPTIONS = [
  { value: "tools", label: "工具调用", title: "模型是否能调用工具" },
  ...MODEL_PRESET_MODALITIES.map((modality) => ({
    value: modality,
    label: PRESET_MODALITY_LABELS[modality],
  })),
];

const PROTOCOL_OPTIONS: Array<{ value: ModelPresetProtocol | ""; label: string }> = [
  { value: "", label: "跟随供应商默认" },
  ...MODEL_PRESET_PROTOCOLS.map((protocol) => ({
    value: protocol,
    label: PRESET_PROTOCOL_SHORT_LABELS[protocol],
  })),
];

type BottomTab = "preview" | "apply";

interface DraftMatchResult {
  ok: boolean;
  rule?: string;
  candidate?: string;
}

/** 用草稿里的名称与规则试一个模型 ID：哪条规则、按哪个归一化后的名字命中。 */
function matchDraftRules(
  modelId: string,
  name: string,
  rules: string[],
): DraftMatchResult {
  const candidates = modelMatchCandidates(modelId);
  for (const rule of modelPresetMatchRules({ name, match: rules })) {
    for (const candidate of candidates) {
      if (modelPresetRuleMatches(rule.pattern, candidate)) {
        return { ok: true, rule: rule.pattern, candidate };
      }
    }
  }
  return { ok: false };
}

function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * 模型预设编辑器（纯内联，无弹窗）：维护一条预设的通用结构，
 * 底部可切换「生成结果预览」与「直接写入 harness」。
 * 保存前在客户端用服务端同一套归一化 + 校验先过一遍。
 */
export function PresetEditor({
  preset,
  pendingSwitchLabel,
  onConfirmSwitch,
  onCancelSwitch,
  onDirtyChange,
  onSaved,
  onCancelCreate,
  onDeleted,
  onDuplicate,
}: PresetEditorProps) {
  const creating = preset === null;
  const initialDraft = useMemo(() => presetDraftFrom(preset), [preset]);
  const [draft, setDraft] = useState<PresetDraft>(() => initialDraft);
  const [matchTest, setMatchTest] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [bottomTab, setBottomTab] = useState<BottomTab>("preview");
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingCancelCreate, setConfirmingCancelCreate] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(initialDraft),
    [draft, initialDraft],
  );
  const conversion = useMemo(() => presetInputFromDraft(draft), [draft]);
  const kcodeFieldsError = useMemo(() => {
    const text = draft.kcodeFields.trim();
    if (text === "") return null;
    try {
      const parsed: unknown = JSON.parse(text);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? null
        : "必须是 JSON 对象";
    } catch {
      return "不是合法的 JSON";
    }
  }, [draft.kcodeFields]);
  const kcodeFieldCount = useMemo(() => {
    if (kcodeFieldsError !== null) return 0;
    return draft.kcodeFields.trim() === ""
      ? 0
      : Object.keys(JSON.parse(draft.kcodeFields) as object).length;
  }, [draft.kcodeFields, kcodeFieldsError]);

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  /** 用草稿里的规则试一个模型 ID：解释「这条预设会不会被它匹配到」。 */
  const matchTestModelId = matchTest.trim();
  const matchResult =
    matchTestModelId === ""
      ? { ok: false }
      : matchDraftRules(matchTestModelId, draft.name, draft.match);

  const resetDraft = () => {
    setDraft(initialDraft);
    setMatchTest("");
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
    if (conversion.error !== null) {
      setError(conversion.error);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = await kcodeApi<{ preset: ModelPreset }>(
        creating
          ? "/api/harness/model-presets"
          : `/api/harness/model-presets/${encodeURIComponent(preset.id)}`,
        {
          method: creating ? "POST" : "PATCH",
          body: JSON.stringify(conversion.input),
        },
      );
      onSaved(
        payload.preset.id,
        creating
          ? `已创建预设「${payload.preset.name}」`
          : `已保存预设「${payload.preset.name}」`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }, [conversion, creating, onSaved, preset]);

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

  const handleDelete = async () => {
    if (creating) return;
    setDeleting(true);
    setError(null);
    try {
      await kcodeApi(`/api/harness/model-presets/${encodeURIComponent(preset.id)}`, {
        method: "DELETE",
      });
      onDeleted(preset.name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除失败");
      setConfirmingDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const reasoningOff = draft.reasoningMode === "none";
  const kcodeCapabilityCount = draft.kcodeCapabilities
    .split(/[\s,，]+/)
    .filter(Boolean).length;

  return (
    <div className="panel flex min-w-0 flex-col overflow-hidden">
      {/* 切换预设时的内联未保存提醒条（替代 confirm 弹窗） */}
      {pendingSwitchLabel !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300">
            <span>
              当前更改尚未保存，确定放弃并切换到{" "}
              <strong className="font-mono">{pendingSwitchLabel}</strong> 吗？
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button type="button" variant="outline" size="xs" onClick={onCancelSwitch}>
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
          <h2 className="truncate text-base font-semibold text-foreground">
            {creating ? "新建预设" : preset.name}
          </h2>
          {!creating && !preset.enabled && (
            <Badge
              variant="outline"
              className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-600 dark:text-amber-400"
            >
              已停用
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
          {!creating && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={deleting}
              onClick={() => onDuplicate(preset)}
              className="text-muted-foreground hover:text-foreground"
            >
              <Copy />
              复制为新预设
            </Button>
          )}

          {/* 内联两步删除确认（无弹窗） */}
          {!creating &&
            (confirmingDelete ? (
              <div className="inline-flex items-center gap-1 rounded-lg border border-destructive/40 bg-destructive/10 px-2 py-0.5">
                <span className="text-[11px] font-medium text-destructive">
                  删除后不可恢复，手动绑定它的模型将回到自动匹配
                </span>
                <Button
                  type="button"
                  variant="destructive"
                  size="xs"
                  disabled={deleting}
                  onClick={() => void handleDelete()}
                >
                  {deleting ? <Loader2 className="animate-spin" /> : "确认删除"}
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
                disabled={deleting}
                onClick={() => setConfirmingDelete(true)}
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 />
                删除
              </Button>
            ))}

          {creating && onCancelCreate && (
            <Button type="button" variant="ghost" size="sm" onClick={requestCancelCreate}>
              <X />
              取消
            </Button>
          )}
        </div>
      </div>

      {/* 主体内容区 */}
      <div className="space-y-6 p-5">
        {error !== null && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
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

        {/* Section 1: 基本信息 */}
        <Section title="基本信息">
          <div className="grid gap-3.5 rounded-xl border border-border/75 bg-background/35 p-4 sm:grid-cols-2">
            <Field label="预设名称" code="name" required className="sm:col-span-2">
              <input
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                placeholder="如 GLM-5.4"
                autoFocus={creating}
                className={fieldInputClass}
              />
            </Field>
            <Field label="厂商" code="vendor" hint="可选，只用于列表展示">
              <input
                value={draft.vendor}
                onChange={(event) => setDraft({ ...draft, vendor: event.target.value })}
                placeholder="如 Z.ai / Anthropic / OpenAI"
                className={fieldInputClass}
              />
            </Field>
            <Field label="匹配状态" code="enabled">
              <Segmented
                value={draft.enabled ? "on" : "off"}
                options={[
                  { value: "on", label: "参与自动匹配" },
                  { value: "off", label: "已停用", title: "停用后不参与按名称匹配，仍可在 harness 里手动选择" },
                ]}
                onChange={(value) => setDraft({ ...draft, enabled: value === "on" })}
              />
            </Field>
            <Field label="说明" code="note" hint="可选" className="sm:col-span-2">
              <input
                value={draft.note}
                onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                placeholder="给自己看的备注，不写入任何 harness 配置"
                className={fieldInputClass}
              />
            </Field>
          </div>
        </Section>

        {/* Section 2: 名称匹配规则 */}
        <Section
          title="名称匹配规则"
          aside={
            <span className="text-[11px] text-muted-foreground">
              harness 里选「自动匹配」的模型按这些规则找到这条预设
            </span>
          }
        >
          <div className="space-y-3 rounded-xl border border-border/75 bg-background/35 p-4">
            <Field
              label="匹配规则"
              code="match"
              hint="不分大小写；* 匹配任意多个字符，? 匹配单个字符"
            >
              <TagInput
                values={draft.match}
                onChange={(match) => setDraft({ ...draft, match })}
                placeholder="如 glm-5.4 或 glm-5*，回车添加；留空则按预设名称精确匹配"
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={matchTest}
                onChange={(event) => setMatchTest(event.target.value)}
                placeholder="输入一个模型 ID，试试能否匹配到这条预设"
                className={cn(fieldInputClass, "h-8 max-w-sm font-mono text-xs")}
              />
              {matchTestModelId !== "" && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 text-[11px]",
                    matchResult.ok
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-muted-foreground",
                  )}
                >
                  {matchResult.ok ? (
                    <>
                      <Check className="size-3" />
                      匹配（规则 {matchResult.rule}，比对名 {matchResult.candidate}）
                    </>
                  ) : (
                    "不匹配"
                  )}
                </span>
              )}
            </div>
            <p className="text-[11px] leading-5 text-muted-foreground">
              模型 ID 会先归一化再比对：去掉 <code className="font-mono">[1m]</code>、
              <code className="font-mono">:thinking</code> 这类工具链标注，
              去掉 <code className="font-mono">厂商/</code> 命名空间与发布日期
              （如 <code className="font-mono">us.anthropic.claude-sonnet-4-5-20250929</code>{" "}
              会按 <code className="font-mono">claude-sonnet-4-5</code> 比对）。
              多条预设同时命中时，精确规则优先、更具体的规则优先。
            </p>
          </div>
        </Section>

        {/* Section 3: 上下文与输出 */}
        <Section title="上下文与输出" aside={<span className="text-[11px] text-muted-foreground">单位：tokens</span>}>
          <div className="grid gap-3.5 rounded-xl border border-border/75 bg-background/35 p-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="sm:col-span-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-muted-foreground">
                  最大上下文 <span className="text-destructive">*</span>{" "}
                  <span className="font-mono text-[10px] font-normal opacity-75">
                    limits.context
                  </span>
                </span>
                <div className="flex items-center gap-1">
                  {CONTEXT_PRESETS.map((quick) => {
                    const active = Number(draft.context) === quick.value;
                    return (
                      <button
                        key={quick.label}
                        type="button"
                        onClick={() => setDraft({ ...draft, context: String(quick.value) })}
                        className={cn(
                          "rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                          active
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground",
                        )}
                      >
                        {quick.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <input
                value={draft.context}
                onChange={(event) => setDraft({ ...draft, context: event.target.value })}
                placeholder="例如 200000 或 1048576"
                inputMode="numeric"
                className={cn(
                  fieldInputClass,
                  "font-mono text-xs",
                  !/^\d+$/.test(draft.context.trim()) && "border-amber-500/70",
                )}
              />
            </div>
            <Field label="最大输入" code="limits.input" hint="可选">
              <input
                value={draft.maxInput}
                onChange={(event) => setDraft({ ...draft, maxInput: event.target.value })}
                placeholder="留空由 harness 推断"
                inputMode="numeric"
                className={cn(fieldInputClass, "font-mono text-xs")}
              />
            </Field>
            <Field label="最大输出" code="limits.output" hint="可选">
              <input
                value={draft.maxOutput}
                onChange={(event) => setDraft({ ...draft, maxOutput: event.target.value })}
                placeholder="留空由 harness 推断"
                inputMode="numeric"
                className={cn(fieldInputClass, "font-mono text-xs")}
              />
            </Field>
          </div>
        </Section>

        {/* Section 4: 能力与思考 */}
        <Section title="能力与思考">
          <div className="space-y-4 rounded-xl border border-border/75 bg-background/35 p-4">
            <Field label="支持能力" code="capabilities">
              <ChipGroup
                items={CAPABILITY_OPTIONS}
                selected={[
                  ...(draft.tools ? ["tools"] : []),
                  ...draft.input,
                ]}
                onToggle={(value, on) => {
                  if (value === "tools") setDraft({ ...draft, tools: on });
                  else {
                    const modality = value as (typeof MODEL_PRESET_MODALITIES)[number];
                    setDraft({
                      ...draft,
                      input: on ? [...draft.input, modality] : draft.input.filter((item) => item !== modality),
                    });
                  }
                }}
              />
            </Field>

            <Field label="思考模式" code="reasoning.mode">
              <Segmented
                value={draft.reasoningMode}
                options={REASONING_MODE_OPTIONS}
                onChange={(value: ModelPresetReasoningMode) => {
                  setDraft({
                    ...draft,
                    reasoningMode: value,
                    // 不支持思考就没有档位可言，一并清空免得留下自相矛盾的草稿。
                    ...(value === "none"
                      ? { levels: [], defaultLevel: "", offLevel: "" }
                      : {}),
                  });
                }}
              />
            </Field>

            {/* 排法与 Kimi Code 模型行一致：档位占两列，快捷开关贴在标签行右侧。 */}
            <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.8fr)_minmax(0,1.1fr)_minmax(0,1.1fr)]">
              <div className="sm:col-span-2 xl:col-span-1">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    思考档位{" "}
                    <span className="font-mono text-[10px] font-normal opacity-75">
                      reasoning.levels
                    </span>
                  </span>
                  <div className="flex items-center gap-1">
                    {COMMON_EFFORTS.map((level) => {
                      const active = draft.levels.includes(level);
                      return (
                        <button
                          key={level}
                          type="button"
                          disabled={reasoningOff}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              levels: toggleInList(draft.levels, level, !active),
                            })
                          }
                          className={cn(
                            "rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors disabled:opacity-40",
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
                <TagInput
                  values={draft.levels}
                  disabled={reasoningOff}
                  onChange={(levels) => setDraft({ ...draft, levels })}
                  placeholder={
                    reasoningOff
                      ? "不支持思考，没有档位"
                      : "点上方快捷开关，或输入自定义档位后回车"
                  }
                />
                <div className="mt-1 text-[10px] text-muted-foreground">
                  可选；档位的实际取值由各协议决定
                </div>
              </div>
              <Field label="默认档位" code="reasoning.defaultLevel">
                {draft.levels.length > 0 ? (
                  <Select
                    value={draft.defaultLevel || "__none__"}
                    onValueChange={(value) => {
                      if (value !== null) {
                        setDraft({
                          ...draft,
                          defaultLevel: value === "__none__" ? "" : value,
                        });
                      }
                    }}
                    disabled={reasoningOff}
                  >
                    <SelectTrigger className="h-9 w-full bg-background/70 text-xs">
                      <SelectValue>
                        {draft.defaultLevel === "" ? (
                          <span className="text-muted-foreground">不指定</span>
                        ) : (
                          <span className="font-mono">{draft.defaultLevel}</span>
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">不指定</SelectItem>
                      {draft.levels.map((level) => (
                        <SelectItem key={level} value={level}>
                          <span className="font-mono text-xs">{level}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <input
                    value={draft.defaultLevel}
                    onChange={(event) =>
                      setDraft({ ...draft, defaultLevel: event.target.value.trim() })
                    }
                    placeholder={reasoningOff ? "—" : "不指定"}
                    disabled={reasoningOff}
                    className={cn(fieldInputClass, "font-mono text-xs")}
                  />
                )}
              </Field>
              <Field label="关闭档位" code="reasoning.offLevel">
                <input
                  value={draft.offLevel}
                  onChange={(event) =>
                    setDraft({ ...draft, offLevel: event.target.value.trim() })
                  }
                  placeholder={reasoningOff ? "—" : "可选，如 none"}
                  disabled={reasoningOff}
                  className={cn(fieldInputClass, "font-mono text-xs")}
                />
              </Field>
            </div>
          </div>
        </Section>

        {/* Section 5: 接口协议 */}
        <Section
          title="接口协议"
          aside={
            <span className="text-[11px] text-muted-foreground">
              这条模型走哪种上游协议；各 harness 会翻译成自己的叫法
            </span>
          }
        >
          <div className="rounded-xl border border-border/75 bg-background/35 p-4">
            <Field label="协议" code="protocol" className="max-w-md">
              <Select
                value={draft.protocol || "__auto__"}
                onValueChange={(value) => {
                  if (value !== null) {
                    setDraft({
                      ...draft,
                      protocol: value === "__auto__" ? "" : (value as ModelPresetProtocol),
                    });
                  }
                }}
              >
                <SelectTrigger className="h-9 w-full bg-background/70 text-xs">
                  <SelectValue>
                    {PROTOCOL_OPTIONS.find((option) => option.value === draft.protocol)
                      ?.label ?? PROTOCOL_OPTIONS[0].label}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {PROTOCOL_OPTIONS.map((option) => (
                    <SelectItem key={option.value || "__auto__"} value={option.value || "__auto__"}>
                      {option.label}
                      {option.value !== "" && (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {option.value}
                        </span>
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
        </Section>

        {/* Section 6: harness 专属补充（高级） */}
        <Section
          title="Harness 专属补充"
          aside={
            <button
              type="button"
              onClick={() => setAdvancedOpen((open) => !open)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {advancedOpen ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              {kcodeCapabilityCount + kcodeFieldCount > 0
                ? `已配置 ${kcodeCapabilityCount + kcodeFieldCount} 项`
                : "未配置"}
            </button>
          }
        >
          {advancedOpen && (
            <div className="space-y-3.5 rounded-xl border border-border/75 bg-background/35 p-4">
              <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                <BookMarked className="size-3.5 text-primary" />
                Kimi Code
                <span className="font-mono text-[10px] font-normal text-muted-foreground">
                  harness.kcode
                </span>
              </div>
              <p className="text-[11px] leading-5 text-muted-foreground">
                通用结构表达不了、但要写进 Kimi Code{" "}
                <code className="font-mono">[models.&lt;alias&gt;]</code> 的内容。
                归属（provider / model）与凭证不会进入预设库。
              </p>
              <Field
                label="追加能力词"
                code="harness.kcode.capabilities"
                hint="追加进 capabilities，如 dynamically_loaded_tools"
              >
                <input
                  value={draft.kcodeCapabilities}
                  onChange={(event) =>
                    setDraft({ ...draft, kcodeCapabilities: event.target.value })
                  }
                  placeholder="逗号分隔，如 dynamically_loaded_tools"
                  className={cn(fieldInputClass, "font-mono text-xs")}
                />
              </Field>
              <Field
                label="透传字段"
                code="harness.kcode.fields"
                hint="JSON 对象，原样写入模型条目"
                error={kcodeFieldsError}
              >
                <textarea
                  value={draft.kcodeFields}
                  onChange={(event) =>
                    setDraft({ ...draft, kcodeFields: event.target.value })
                  }
                  placeholder={'{\n  "adaptive_thinking": true,\n  "reasoning_key": "reasoning_content"\n}'}
                  rows={5}
                  spellCheck={false}
                  className={cn(
                    fieldInputClass,
                    "h-auto resize-y py-2 font-mono text-xs leading-5",
                    kcodeFieldsError !== null && "border-destructive/70",
                  )}
                />
              </Field>
            </div>
          )}
        </Section>

        {/* Section 7: 生成结果预览 / 直接写入 harness */}
        <Section
          title="应用到 Harness"
          aside={
            <div className="inline-flex h-7 items-center rounded-lg border border-border bg-card p-0.5">
              {(
                [
                  { value: "preview" as const, label: "生成结果预览" },
                  { value: "apply" as const, label: "直接写入" },
                ]
              ).map((tab) => (
                <button
                  key={tab.value}
                  type="button"
                  onClick={() => setBottomTab(tab.value)}
                  className={cn(
                    "inline-flex h-full items-center gap-1 rounded-md px-2.5 text-[11px] font-medium transition-colors",
                    bottomTab === tab.value
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tab.value === "preview" ? <FileCode2 className="size-3" /> : <SendToBack className="size-3" />}
                  {tab.label}
                </button>
              ))}
            </div>
          }
        >
          {bottomTab === "preview" ? (
            <PresetPreview preset={conversion.input} />
          ) : preset !== null && !isDirty ? (
            <HarnessApplyPanel key={preset.id} preset={preset} />
          ) : (
            <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
              {creating
                ? "先保存这条预设，才能直接写进 harness。"
                : "预设有未保存的修改，请先保存，再写入 harness。"}
            </div>
          )}
        </Section>
      </div>

      {/* 底部粘性保存条（有未保存修改或新建模式时出现） */}
      {(isDirty || creating) && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-card/95 px-5 py-3 backdrop-blur-sm">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="size-2 rounded-full bg-amber-500" />
            <span>
              {conversion.error ??
                (creating
                  ? "填写名称与最大上下文后即可保存（支持 Ctrl+S）"
                  : "检测到未保存的修改（支持 Ctrl+S 快速保存）")}
            </span>
          </div>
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
              disabled={saving || conversion.error !== null}
              onClick={() => void save()}
            >
              {saving ? <Loader2 className="animate-spin" /> : <Save />}
              {creating ? "创建预设" : "保存更改"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
