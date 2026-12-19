"use client";

import {
  ChevronDown,
  ChevronRight,
  Copy,
  Image as ImageIcon,
  Loader2,
  Plus,
  Star,
  Trash2,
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
  addReasoningLevel,
  changeReasoningLevel,
  changeReasoningWire,
  disableReasoning,
  dshFallbackInput,
  dshReasoningLevelsFor,
  enableReasoning,
  fieldInputClass,
  formatCapacityShort,
  parseCapacity,
  reasoningEnabled,
  removeReasoningLevel,
  DSH_DEFAULT_CONTEXT_WINDOW,
  DSH_DEFAULT_MAX_TOKENS,
  DSH_MODALITIES,
  type ModelDraft,
} from "@/components/dashboard/dsh/types";

/**
 * DSH llm-pi-ai 的单条模型行：折叠只展示概览，展开后内联编辑
 * id / name / contextWindow / maxTokens / input / reasoningEfforts。
 * 其余字段（如 compat）与无关未知字段由 original 原样保留。
 */

const MANAGED_MODEL_KEYS = new Set([
  "id",
  "name",
  "contextWindow",
  "maxTokens",
  "input",
  "reasoningEfforts",
]);

interface DshModelRowProps {
  model: ModelDraft;
  index: number;
  /** 当前草稿供应商的 API 协议；空串表示沿用内置目录。 */
  protocol: string;
  routeDefaultInput?: unknown;
  defaultContextWindow?: number;
  defaultMaxTokens?: number;
  isDefault: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onChange: (next: ModelDraft) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onSetDefault?: () => void;
  setDefaultDisabledReason?: string;
  settingDefault: boolean;
}

export function DshModelRow({
  model,
  index,
  protocol,
  routeDefaultInput,
  defaultContextWindow = DSH_DEFAULT_CONTEXT_WINDOW,
  defaultMaxTokens = DSH_DEFAULT_MAX_TOKENS,
  isDefault,
  expanded,
  onToggleExpand,
  onChange,
  onDuplicate,
  onRemove,
  onSetDefault,
  setDefaultDisabledReason,
  settingDefault,
}: DshModelRowProps) {
  const parsedContext = parseCapacity(model.contextWindow);
  const parsedMaxTokens = parseCapacity(model.maxTokens);
  const contextInvalid =
    model.contextWindow.trim() !== "" &&
    (parsedContext === undefined ||
      !Number.isFinite(parsedContext) ||
      parsedContext <= 0 ||
      !Number.isInteger(parsedContext));
  const maxTokensInvalid =
    model.maxTokens.trim() !== "" &&
    (parsedMaxTokens === undefined ||
      !Number.isFinite(parsedMaxTokens) ||
      parsedMaxTokens <= 0 ||
      !Number.isInteger(parsedMaxTokens));
  const enabled = reasoningEnabled(model);
  const record =
    model.reasoningEfforts !== undefined && model.reasoningEfforts !== false
      ? model.reasoningEfforts
      : {};
  const reasoning = dshReasoningLevelsFor(protocol);
  const remainingLevels = reasoning.levels.filter(
    (level) => !Object.prototype.hasOwnProperty.call(record, level),
  );
  const inheritedInput = dshFallbackInput(routeDefaultInput);
  const preservedKeys = Object.keys(model.original ?? {}).filter(
    (key) => !MANAGED_MODEL_KEYS.has(key),
  );

  const toggleInput = (modality: string, checked: boolean) => {
    const next = checked
      ? Array.from(new Set([...model.input, modality]))
      : model.input.filter((item) => item !== modality);
    onChange({ ...model, input: next, inputExplicit: true });
  };

  const reasoningSummary = (() => {
    if (model.reasoningEfforts === undefined) return null;
    if (model.reasoningEfforts === false) {
      return <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">非推理</Badge>;
    }
    const levels = Object.keys(model.reasoningEfforts);
    return (
      <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
        {levels.length} 档思考
      </Badge>
    );
  })();

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border bg-card/60 transition-colors",
        expanded ? "border-primary/35 bg-card" : "border-border/70 hover:border-border",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          className="group flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          {expanded ? (
            <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          ) : (
            <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          )}
          <span className="w-5 shrink-0 text-right font-mono text-[10px] text-muted-foreground/70">
            {index + 1}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="truncate font-mono text-xs font-semibold text-foreground">
                {model.id.trim() || "（未填写模型 ID）"}
              </span>
              {model.id.trim() === "" && (
                <Badge
                  variant="outline"
                  className="h-4 border-amber-500/40 bg-amber-500/10 px-1.5 text-[10px] text-amber-600 dark:text-amber-400"
                >
                  必填
                </Badge>
              )}
              {isDefault && (
                <Badge className="h-4 gap-1 px-1.5 text-[10px]">
                  <Star className="size-2.5 fill-current" />
                  默认模型
                </Badge>
              )}
            </div>
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
              {model.name.trim() !== "" && (
                <span className="truncate">{model.name.trim()}</span>
              )}
              <span className="font-mono text-[10px]">
                上下文 {formatCapacityShort(Number.isFinite(parsedContext) ? parsedContext : undefined)}
              </span>
              <span className="font-mono text-[10px]">
                输出 {formatCapacityShort(Number.isFinite(parsedMaxTokens) ? parsedMaxTokens : undefined)}
              </span>
              {model.input.includes("image") && (
                <span className="inline-flex items-center gap-0.5 text-[10px]">
                  <ImageIcon className="size-2.5" />
                  图片
                </span>
              )}
              {reasoningSummary}
            </div>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {onSetDefault && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={settingDefault || setDefaultDisabledReason !== undefined}
              title={
                setDefaultDisabledReason ??
                (isDefault ? "当前已是默认模型" : "设为新会话默认模型")
              }
              onClick={onSetDefault}
              className="h-7 px-2 text-[11px]"
            >
              {settingDefault ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Star className={cn("size-3", isDefault && "fill-current text-amber-500")} />
              )}
              <span className="hidden sm:inline">设为默认</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title="复制模型"
            aria-label={`复制模型 ${model.id || index + 1}`}
            onClick={onDuplicate}
            className="text-muted-foreground"
          >
            <Copy className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title={isDefault ? "删除当前默认模型后，DSH 默认选择会失效，需重新指定" : "从草稿移除该模型"}
            aria-label={`删除模型 ${model.id || index + 1}`}
            onClick={onRemove}
            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="space-y-4 border-t border-border/65 bg-muted/10 px-4 py-4 sm:px-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">
                模型 ID <span className="text-destructive">*</span>
              </span>
              <input
                value={model.id}
                onChange={(event) => onChange({ ...model, id: event.target.value })}
                placeholder="如 deepseek-v4.1-flash"
                spellCheck={false}
                className={cn(fieldInputClass, "font-mono text-xs")}
              />
              <span className="block text-[10px] leading-4 text-muted-foreground">
                作为请求的模型 ID，保存时去除首尾空白；同一供应商内不可重复。
              </span>
            </label>
            <label className="block space-y-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">显示名称</span>
              <input
                value={model.name}
                onChange={(event) => onChange({ ...model, name: event.target.value })}
                placeholder="留空时由 DSH 回退为模型 ID"
                className={fieldInputClass}
              />
              <span className="block text-[10px] leading-4 text-muted-foreground">
                写入 models[].name，仅用于选择器与列表展示。
              </span>
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">最大上下文（tokens）</span>
              <input
                value={model.contextWindow}
                onChange={(event) =>
                  onChange({ ...model, contextWindow: event.target.value })
                }
                placeholder={`留空继承（默认 ${formatCapacityShort(defaultContextWindow)}）`}
                spellCheck={false}
                className={cn(
                  fieldInputClass,
                  "font-mono text-xs",
                  contextInvalid && "border-destructive/60 focus-visible:ring-destructive/25",
                )}
              />
              {contextInvalid ? (
                <span className="block text-[10px] leading-4 text-destructive">
                  需为正整数，支持 256K / 1M 简写；留空表示沿用默认。
                </span>
              ) : (
                <span className="block text-[10px] leading-4 text-muted-foreground">
                  {model.contextWindow.trim() === ""
                    ? "不写 contextWindow，按路由 defaultContextWindow 或内置目录回退。"
                    : "将写入 models[].contextWindow（整数 token 数）；支持 K / M 简写。"}
                </span>
              )}
            </label>
            <label className="block space-y-1.5">
              <span className="text-[11px] font-medium text-muted-foreground">最大输出（maxTokens）</span>
              <input
                value={model.maxTokens}
                onChange={(event) => onChange({ ...model, maxTokens: event.target.value })}
                placeholder={`留空继承（默认 ${formatCapacityShort(defaultMaxTokens)}）`}
                spellCheck={false}
                className={cn(
                  fieldInputClass,
                  "font-mono text-xs",
                  maxTokensInvalid && "border-destructive/60 focus-visible:ring-destructive/25",
                )}
              />
              {maxTokensInvalid ? (
                <span className="block text-[10px] leading-4 text-destructive">
                  需为正整数，支持 256K / 1M 简写；留空表示沿用默认。
                </span>
              ) : (
                <span className="block text-[10px] leading-4 text-muted-foreground">
                  {model.maxTokens.trim() === ""
                    ? "不写 maxTokens，按路由 defaultMaxTokens / 目录 / 128K 回退。"
                    : "显式 maxTokens 也会成为该模型的配置输出上限。"}
                </span>
              )}
            </label>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">输入模态（input）</span>
              <span className="text-[10px] text-muted-foreground">
                {model.inputExplicit
                  ? "显式声明，保存时写入 models[].input"
                  : `未覆盖，按目录 / defaultInput / text 回退${
                      inheritedInput.length > 0 ? `（${inheritedInput.join(" + ")}）` : ""
                    }`}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {DSH_MODALITIES.map((modality) => {
                const checked = model.input.includes(modality);
                const onlyOne = checked && model.input.length === 1;
                return (
                  <label
                    key={modality}
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
                      checked
                        ? "border-primary/40 bg-primary/8 text-foreground"
                        : "border-border bg-background/60 text-muted-foreground hover:border-border/90",
                      onlyOne && "cursor-default",
                    )}
                    title={onlyOne ? "至少保留一种输入模态；如需仅图片，先勾选另一项再取消本项" : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={onlyOne}
                      onChange={(event) => toggleInput(modality, event.target.checked)}
                      className="size-3.5 accent-primary"
                    />
                    {modality === "text" ? "文本（text）" : "图片（image）"}
                  </label>
                );
              })}
              {model.inputExplicit && (
                <button
                  type="button"
                  onClick={() =>
                    onChange({
                      ...model,
                      input: inheritedInput,
                      inputExplicit: false,
                    })
                  }
                  className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  恢复继承
                </button>
              )}
            </div>
            <p className="text-[10px] leading-4 text-muted-foreground">
              只声明端点实际支持的模态；DSH 的 pi-ai 模型仅接受 text / image。没有声明 input
              的模型先沿用目录，再回退到路由 defaultInput（默认 [text]）。
            </p>
          </div>

          <div className="rounded-lg border border-border/70 bg-background/45 px-3 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[11px] font-medium text-foreground">
                  思考档位（reasoningEfforts）
                </div>
                <div className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                  每个键是选择器提供的档位，值是发给 API 的写法（如 max → xhigh 可重命名网关档位）。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label="启用思考档位声明"
                onClick={() =>
                  onChange(
                    enabled
                      ? disableReasoning(model)
                      : enableReasoning(model, protocol || undefined),
                  )
                }
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors",
                  enabled
                    ? "border-primary/50 bg-primary"
                    : "border-border bg-muted",
                )}
              >
                <span
                  className={cn(
                    "block size-3.5 rounded-full bg-background shadow-xs transition-transform",
                    enabled ? "translate-x-[18px]" : "translate-x-[3px]",
                  )}
                />
              </button>
            </div>

            {!enabled ? (
              <p className="mt-2 text-[10px] leading-4 text-muted-foreground">
                {model.reasoningEfforts === false
                  ? "已显式声明 reasoningEfforts: false（非推理模型）。打开开关后会改为显式档位；不打开则保存时保留 false。"
                  : "未声明 reasoningEfforts：内置目录模型沿用目录记录的推理能力；未收录的手写模型默认不推理。打开开关后初始提供 low / medium / high。"}
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {Object.entries(record).length === 0 && (
                  <div className="rounded-md border border-destructive/35 bg-destructive/8 px-2.5 py-2 text-[11px] text-destructive">
                    尚未声明任何档位；请至少添加一个 off 以外的思考档位，或关闭开关。
                  </div>
                )}
                {Object.entries(record).map(([level, wire]) => {
                  // 与 DSH ModelReasoningEfforts 一致：下拉只列尚未占用的档位
                  // （当前档位始终保留在选项里，未知的已存键也保留以便改回或删除）。
                  const options = [
                    level,
                    ...reasoning.levels.filter(
                      (option) =>
                        option !== level &&
                        !Object.prototype.hasOwnProperty.call(record, option),
                    ),
                  ];
                  const wireMissing =
                    level !== "off" &&
                    (typeof wire !== "string" || wire.length === 0);
                  return (
                    <div key={level} className="flex flex-wrap items-center gap-2">
                      <Select
                        value={level}
                        onValueChange={(nextLevel) => {
                          if (nextLevel === null) return;
                          const nextRecord = changeReasoningLevel(
                            record,
                            level,
                            nextLevel,
                          );
                          if (reasoning.fixedValues) {
                            nextRecord[nextLevel] = nextLevel;
                          }
                          onChange({
                            ...model,
                            reasoningEfforts: nextRecord,
                          });
                        }}
                      >
                        <SelectTrigger
                          className="h-8 w-[132px] rounded-lg bg-background/70 text-xs"
                          aria-label={`档位 ${level}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {options.map((option) => (
                            <SelectItem key={option} value={option}>
                              {option}
                              {!(reasoning.levels as readonly string[]).includes(option)
                                ? "（未在 schema 中）"
                                : ""}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <span className="text-[11px] text-muted-foreground">→</span>
                      <input
                        value={wire ?? ""}
                        disabled={level === "off" || reasoning.fixedValues}
                        onChange={(event) =>
                          onChange({
                            ...model,
                            reasoningEfforts: changeReasoningWire(record, level, event.target.value),
                          })
                        }
                        placeholder={
                          level === "off"
                            ? "留空：按协议发送关闭思考"
                            : reasoning.fixedValues
                              ? level
                              : `API 参数值，默认 ${level}`
                        }
                        spellCheck={false}
                        aria-label={`${level} 的 API 参数值`}
                        className={cn(
                          fieldInputClass,
                          "h-8 min-w-[160px] flex-1 font-mono text-xs",
                          wireMissing && "border-destructive/60",
                        )}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        title={`删除档位 ${level}`}
                        aria-label={`删除档位 ${level}`}
                        onClick={() =>
                          onChange({
                            ...model,
                            reasoningEfforts: removeReasoningLevel(record, level),
                          })
                        }
                        className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  );
                })}
                {remainingLevels.length > 0 && (
                  <Select
                    value=""
                    onValueChange={(level) => {
                      if (level === null) return;
                      onChange({
                        ...model,
                        reasoningEfforts: addReasoningLevel(record, level),
                      });
                    }}
                  >
                    <SelectTrigger
                      className="h-8 w-[180px] rounded-lg border-dashed bg-background/50 text-xs text-muted-foreground"
                      aria-label="添加思考档位"
                    >
                      <Plus className="size-3.5" />
                      <SelectValue placeholder="添加档位…" />
                    </SelectTrigger>
                    <SelectContent>
                      {remainingLevels.map((level) => (
                        <SelectItem key={level} value={level}>
                          {level}
                          {level === "off" ? "（支持关闭思考时）" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <p className="text-[10px] leading-4 text-muted-foreground">
                  {reasoning.fixedValues
                    ? "Gemini API 协议只接受 minimal / low / medium / high / xhigh，且值固定与档位同名、没有 off。"
                    : "只有 off 可留空或自定义值；其他档位必须填写非空字符串，且至少保留一个思考档位。"}
                  {protocol === "" &&
                    " 当前协议沿用内置目录；目录中不同模型的协议可能不同，保存时由 DSH 解析校验。"}
                </p>
              </div>
            )}
          </div>

          {preservedKeys.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
              <span>未在此处展示的模型字段保存时原样保留：</span>
              {preservedKeys.map((key) => (
                <code key={key} className="rounded bg-muted px-1.5 py-0.5 font-mono">
                  {key}
                </code>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
