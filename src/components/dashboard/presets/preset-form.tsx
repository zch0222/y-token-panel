"use client";

import { useState, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { fieldInputClass } from "@/components/dashboard/kcode/types";

/**
 * 预设编辑器用到的几个表单零件：字段外壳、分段选择、多选胶囊、规则标签输入。
 * 只负责外观与输入手感，不带业务状态。
 */

export function Field({
  label,
  code,
  required,
  error,
  hint,
  className,
  children,
}: {
  label: string;
  /** 对应到预设结构里的字段名（等宽小字）。 */
  code?: string;
  required?: boolean;
  /** 校验提示文案；有值才显示。 */
  error?: string | null;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
      <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
        <span>
          {label}
          {required && <span className="ml-0.5 text-destructive">*</span>}
          {hint && (
            <span className="ml-1.5 font-normal opacity-70">{hint}</span>
          )}
        </span>
        {code && (
          <span className="font-mono text-[10px] font-normal opacity-75">
            {code}
          </span>
        )}
      </div>
      {children}
      {error && <div className="mt-1 text-[10px] text-destructive">{error}</div>}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: Array<{ value: T; label: string; title?: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="inline-flex h-7 items-center rounded-lg border border-border bg-card p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          disabled={disabled}
          title={option.title}
          onClick={() => onChange(option.value)}
          className={cn(
            "inline-flex h-full items-center rounded-md px-2.5 text-[11px] font-medium transition-colors",
            value === option.value
              ? "bg-primary text-primary-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function ChipGroup({
  items,
  selected,
  onToggle,
  disabled,
}: {
  items: Array<{ value: string; label: string; title?: string }>;
  selected: readonly string[];
  onToggle: (value: string, on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {items.map((item) => {
        const active = selected.includes(item.value);
        return (
          <button
            key={item.value}
            type="button"
            disabled={disabled}
            title={item.title}
            onClick={() => onToggle(item.value, !active)}
            className={cn(
              "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors disabled:opacity-50",
              active
                ? "border-primary/50 bg-primary/14 font-medium text-foreground"
                : "border-border/80 bg-background/50 text-muted-foreground hover:border-border hover:text-foreground",
            )}
          >
            {active && <Check className="size-3 text-primary" />}
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/** 标签输入：回车 / 逗号确认一条，空输入时退格删掉最后一条，失焦时把残余文本收进去。 */
export function TagInput({
  values,
  onChange,
  placeholder,
  disabled,
}: {
  values: string[];
  onChange: (values: string[]) => void;
  placeholder: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState("");

  const commit = (raw: string) => {
    const parts = raw
      .split(/[\n,，]+/)
      .map((part) => part.trim())
      .filter((part) => part !== "");
    const added = parts.filter(
      (part) => !values.some((value) => value.toLowerCase() === part.toLowerCase()),
    );
    setText("");
    if (added.length > 0) onChange([...values, ...added]);
  };

  return (
    <div
      className={cn(
        fieldInputClass,
        "flex h-auto min-h-9 flex-wrap items-center gap-1.5 px-2 py-1.5 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/35",
      )}
    >
      {values.map((value, index) => (
        <span
          key={`${value}:${index}`}
          className="inline-flex items-center gap-1 rounded-md border border-border bg-background/80 py-0.5 pr-1 pl-2 font-mono text-[11px] text-foreground"
        >
          {value}
          {!disabled && (
            <button
              type="button"
              aria-label={`移除规则 ${value}`}
              onClick={() => onChange(values.filter((_, i) => i !== index))}
              className="rounded p-0.5 text-muted-foreground hover:text-destructive"
            >
              <X className="size-3" />
            </button>
          )}
        </span>
      ))}
      <input
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === "," || event.key === "，") {
            event.preventDefault();
            commit(text);
          } else if (event.key === "Backspace" && text === "" && values.length > 0) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => {
          if (text.trim() !== "") commit(text);
        }}
        placeholder={values.length === 0 ? placeholder : "回车添加"}
        className="min-w-32 flex-1 bg-transparent font-mono text-xs outline-none placeholder:font-sans placeholder:text-muted-foreground/55"
      />
    </div>
  );
}
