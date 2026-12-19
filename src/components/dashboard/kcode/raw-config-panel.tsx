"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  FileCode2,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  kcodeApi,
  type KcodeRawView,
} from "@/components/dashboard/kcode/types";

/**
 * 通用「原始配置」面板（Kimi Code 与 DeepSeek Harness 共用）：默认折叠，
 * 展开后按固定间隔轮询对应 raw 接口，实时展示磁盘原文。
 * 原文逐字节返回、不做任何替换（审计审查用），解析失败的文件也能在这里排查。
 */

const POLL_INTERVAL_MS = 2000;

interface RawConfigPanelProps {
  /** 顶部状态条已经读到的路径；首帧未取到原文时先用它占位。 */
  path?: string;
  /** 父级保存/刷新后递增，展开时立即重读一次。 */
  refreshKey?: number;
  /** 读取磁盘原文的接口。 */
  endpoint?: string;
  /** 标题旁展示的文件名。 */
  fileName?: string;
  /** 文件尚未创建时的提示。 */
  emptyHint?: string;
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("zh-CN", { hour12: false });
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function RawConfigPanel({
  path,
  refreshKey = 0,
  endpoint = "/api/harness/kcode/raw",
  fileName = "config.toml",
  emptyHint = "配置文件尚未创建；保存任意供应商后，这里会实时出现内容。",
}: RawConfigPanelProps) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<KcodeRawView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);

  const inFlight = useRef(false);
  const copyTimerRef = useRef<number | null>(null);

  const load = useCallback(async (isCancelled?: () => boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const next = await kcodeApi<KcodeRawView>(endpoint);
      if (isCancelled?.()) return;
      setData(next);
      setError(null);
    } catch (cause) {
      if (isCancelled?.()) return;
      setError(cause instanceof Error ? cause.message : "读取失败");
    } finally {
      inFlight.current = false;
    }
  }, [endpoint]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const initial = window.setTimeout(() => void load(() => cancelled), 0);
    const timer = window.setInterval(
      () => void load(() => cancelled),
      POLL_INTERVAL_MS,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [open, refreshKey, load]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    if (data?.exists !== true || data.content === "") return;
    try {
      await navigator.clipboard.writeText(data.content);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // 忽略剪贴板权限拒绝
    }
  };

  const handleManualRefresh = async () => {
    setManualRefreshing(true);
    try {
      await load();
    } finally {
      setManualRefreshing(false);
    }
  };

  const lineCount =
    data?.exists === true && data.content !== ""
      ? data.content.replace(/\r?\n$/, "").split(/\r?\n/).length
      : 0;

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="group flex min-w-0 items-center gap-2 text-left"
        >
          {open ? (
            <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          ) : (
            <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          )}
          <FileCode2 className="size-4 shrink-0 text-primary" />
          <span className="shrink-0 text-xs font-semibold text-foreground">
            原始配置
          </span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {fileName}
          </span>
          {open ? (
            <Badge
              variant="outline"
              className="h-4 shrink-0 gap-1 border-emerald-500/40 bg-emerald-500/10 px-1.5 text-[10px] text-emerald-600 dark:text-emerald-400"
            >
              <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
              实时
            </Badge>
          ) : (
            <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
              展开实时查看磁盘原文
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {open && data?.mtimeMs !== undefined && (
            <span className="font-mono text-[11px] text-muted-foreground">
              文件更新于 {formatClock(data.mtimeMs)}
            </span>
          )}
          {open && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                title="立即刷新"
                aria-label="立即刷新原始配置"
                disabled={manualRefreshing}
                onClick={() => void handleManualRefresh()}
                className="text-muted-foreground"
              >
                <RefreshCw
                  className={cn("size-3.5", manualRefreshing && "animate-spin")}
                />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                title="复制原始配置"
                aria-label="复制原始配置"
                disabled={data?.exists !== true || data.content === ""}
                onClick={() => void handleCopy()}
                className="text-muted-foreground"
              >
                {copied ? (
                  <Check className="size-3.5 text-emerald-500" />
                ) : (
                  <Copy className="size-3.5" />
                )}
              </Button>
            </>
          )}
        </div>
      </div>

      {open && (
        <div className="border-t border-border/70">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-4 py-2">
            <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
              <span className="truncate font-mono">
                {data?.path ?? path ?? fileName}
              </span>
            </div>
            {data?.exists === true && (
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                {lineCount} 行 · {formatBytes(data.size ?? 0)}
              </span>
            )}
          </div>

          {error !== null && (
            <div className="flex items-start gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {data === null ? (
            error === null && (
              <div className="flex items-center gap-2 px-4 py-6 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                正在读取 {fileName}…
              </div>
            )
          ) : !data.exists ? (
            <div className="px-4 py-6 text-xs text-muted-foreground">
              {emptyHint}
            </div>
          ) : (
            <pre className="scrollbar-subtle max-h-[420px] overflow-auto px-4 py-3 font-mono text-[11px] leading-5 text-foreground/85">
              {data.content}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
