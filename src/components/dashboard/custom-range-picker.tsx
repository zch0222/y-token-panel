"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { cn } from "@/lib/utils";

type Precision = "hour" | "minute";

interface CustomRangePickerProps {
  value: { start: number; end: number };
  onChange?: (range: { start: number; end: number } | null) => void;
  onApply?: (range: { start: number; end: number }) => void;
  onCancel?: () => void;
  className?: string;
}

interface DraftRange {
  startDay: string;
  startHour: number;
  startMinute: number;
  endDay: string;
  endHour: number;
  endMinute: number;
}

const pad = (value: number) => String(value).padStart(2, "0");
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = Array.from({ length: 60 }, (_, minute) => minute);

function dayString(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseDay(day: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const [year, month, date] = match.slice(1).map(Number);
  const parsed = new Date(year, month - 1, date);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== date
  ) {
    return null;
  }
  return parsed;
}

function draftFromRange(range: { start: number; end: number }): DraftRange {
  const startDate = new Date(range.start);
  const endDate = new Date(range.end);
  return {
    startDay: dayString(range.start),
    startHour: startDate.getHours(),
    startMinute: startDate.getMinutes(),
    endDay: dayString(range.end),
    endHour: endDate.getHours(),
    endMinute: endDate.getMinutes(),
  };
}

function draftToTimestamp(day: string, hour: number, minute: number, end: boolean): number | null {
  const parsed = parseDay(day);
  if (parsed === null) return null;
  parsed.setHours(hour, minute, end ? 59 : 0, end ? 999 : 0);
  return parsed.getTime();
}

function rangeFromDraft(draft: DraftRange, precision: Precision): { start: number; end: number } | null {
  const start = draftToTimestamp(draft.startDay, draft.startHour, draft.startMinute, false);
  const endMinute = precision === "hour" ? 59 : draft.endMinute;
  const end = draftToTimestamp(draft.endDay, draft.endHour, endMinute, true);
  if (start === null || end === null || start >= end) return null;
  return { start, end };
}

export function CustomRangePicker({ value, onChange, onApply, onCancel, className }: CustomRangePickerProps) {
  const [draft, setDraft] = useState<DraftRange>(() => draftFromRange(value));
  const [precision, setPrecision] = useState<Precision>(() => {
    const startMinute = new Date(value.start).getMinutes();
    const endMinute = new Date(value.end).getMinutes();
    return startMinute !== 0 || (endMinute !== 0 && endMinute !== 59) ? "minute" : "hour";
  });

  const start = draftToTimestamp(draft.startDay, draft.startHour, draft.startMinute, false);
  const end = draftToTimestamp(draft.endDay, draft.endHour, precision === "hour" ? 59 : draft.endMinute, true);
  const missingDate = start === null || end === null;
  const invalidSpan = !missingDate && start !== null && end !== null && start >= end;

  const updateDraft = (next: DraftRange, nextPrecision: Precision = precision) => {
    setDraft(next);
    onChange?.(rangeFromDraft(next, nextPrecision));
  };

  const changePrecision = (next: Precision) => {
    setPrecision(next);
    if (next === "hour") {
      const nextDraft = { ...draft, startMinute: 0, endMinute: 0 };
      setDraft(nextDraft);
      onChange?.(rangeFromDraft(nextDraft, next));
    } else {
      onChange?.(rangeFromDraft(draft, next));
    }
  };

  const timeSelect = (label: string, value: number, options: number[], onChange: (value: number) => void, unit: string) => (
    <Select value={value} onValueChange={(next) => onChange(typeof next === "number" ? next : Number(next ?? 0))}>
      <SelectTrigger className="h-9 min-w-[82px] flex-1 border-border bg-card text-xs" aria-label={label}>
        <SelectValue>{`${pad(value)} ${unit}`}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option} value={option}>{`${pad(option)} ${unit}`}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <div className={cn("space-y-4", className)}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground">时间精度</span>
        <div className="flex rounded-lg bg-muted p-1" role="group" aria-label="时间精度">
          {(["hour", "minute"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={precision === option}
              onClick={() => changePrecision(option)}
              className={cn(
                "h-7 rounded-md px-3 text-xs",
                precision === option ? "bg-card font-medium text-foreground shadow-sm" : "text-muted-foreground",
              )}
            >
              {option === "hour" ? "小时" : "分钟"}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {(["start", "end"] as const).map((side) => (
          <div key={side} className="space-y-3 rounded-lg border border-border/70 p-3">
            <div className="text-xs font-medium">{side === "start" ? "开始时间" : "结束时间（含所选时段）"}</div>
            <input
              type="date"
              aria-label={side === "start" ? "开始日期" : "结束日期"}
              value={side === "start" ? draft.startDay : draft.endDay}
              onChange={(event) => updateDraft({
                ...draft,
                [side === "start" ? "startDay" : "endDay"]: event.target.value,
              })}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs outline-none focus-visible:border-ring"
            />
            <div className="flex gap-2">
              {timeSelect(
                side === "start" ? "开始小时" : "结束小时",
                side === "start" ? draft.startHour : draft.endHour,
                HOURS,
                (hour) => updateDraft({
                  ...draft,
                  [side === "start" ? "startHour" : "endHour"]: hour,
                }),
                "时",
              )}
              {precision === "minute" && timeSelect(
                side === "start" ? "开始分钟" : "结束分钟",
                side === "start" ? draft.startMinute : draft.endMinute,
                MINUTES,
                (minute) => updateDraft({
                  ...draft,
                  [side === "start" ? "startMinute" : "endMinute"]: minute,
                }),
                "分",
              )}
            </div>
          </div>
        ))}
      </div>
      <p className="rounded-lg bg-accent/60 px-3 py-2 text-xs leading-5 text-accent-foreground">
        {precision === "hour" ? "小时精度包含整个结束小时，例如 18:00 将统计至 18:59:59.999。" : "分钟精度包含整个结束分钟，例如 18:30 将统计至 18:30:59.999。"}
      </p>
      {(missingDate || invalidSpan) && (
        <p role="alert" className="text-xs text-danger">
          {missingDate ? "请选择有效的开始和结束日期" : "结束时间需晚于开始时间"}
        </p>
      )}
      {(onCancel || onApply) && (
        <div className="flex justify-end gap-2 border-t border-border/70 pt-4">
          {onCancel && <Button type="button" variant="outline" onClick={onCancel}>取消</Button>}
          {onApply && (
            <Button
              type="button"
              disabled={missingDate || invalidSpan}
              onClick={() => {
                if (start === null || end === null || start >= end) return;
                onApply({ start, end });
              }}
            >
              应用时间
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
