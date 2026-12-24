"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Cloud,
  CloudOff,
  ExternalLink,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { isDesktopApp } from "@/lib/desktop";
import type { CloudLoginStatus, CloudSyncStatus } from "@/lib/cloud/types";

const OPEN_STATUS_POLL_MS = 10_000;
const CLOSED_STATUS_POLL_MS = 30_000;
const LOGIN_POLL_MS = 2_000;

async function cloudRequest<T>(path: string, method: "GET" | "POST" | "DELETE" = "GET"): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { "x-ytp-csrf": "1" },
    cache: "no-store",
  });
  const body = (await response.json().catch(() => ({}))) as {
    message?: string;
    error?: string;
  };
  if (!response.ok) {
    throw new Error(body.message ?? body.error ?? `请求失败（${response.status}）`);
  }
  return body as T;
}

function formatRelative(timestamp: number | null): string {
  if (timestamp === null) return "尚未同步";
  const delta = Date.now() - timestamp;
  if (delta < 60_000) return "刚刚";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  return `${Math.floor(delta / 86_400_000)} 天前`;
}

type Tone = "neutral" | "ok" | "warn" | "error" | "busy";

function describeStatus(status: CloudSyncStatus): { label: string; detail: string; tone: Tone } {
  if (status.login.state === "pending") {
    return {
      label: "等待浏览器确认",
      detail: `设备码 ${status.login.userCode ?? ""}，确认后会自动完成登录`,
      tone: "busy",
    };
  }
  if (!status.enabled) {
    return { label: "云同步已关闭", detail: "功能开关关闭时不会发起任何远程请求", tone: "neutral" };
  }
  switch (status.state) {
    case "signed_out":
      return {
        label: "未登录",
        detail: "登录账号后，多设备用量会汇总到云端网页",
        tone: "neutral",
      };
    case "needs_reauth":
      return { label: "凭据失效", detail: "设备授权已失效，请重新登录", tone: "error" };
    case "needs_calibration":
      return {
        label: "需要校准",
        detail: "本地与云端序号不一致；请重新校准后再继续同步",
        tone: "error",
      };
    case "paused":
      return {
        label: "同步已暂停",
        detail: status.lastError ?? "上报遇到协议错误，请检查版本",
        tone: "error",
      };
    case "calibrating":
      return {
        label: "正在校准",
        detail: `待上传 ${status.pendingCount} 条，完成后替换该设备的云端快照`,
        tone: "busy",
      };
    case "offline":
      return {
        label: "网络异常",
        detail: `待上报 ${status.pendingCount} 条；${status.lastError ?? "等待自动重试"}`,
        tone: "warn",
      };
    case "syncing":
      return {
        label: "同步中",
        detail: `待上报 ${status.pendingCount} 条`,
        tone: "busy",
      };
    default:
      return {
        label: "已同步",
        detail: `上次成功 ${formatRelative(status.lastSuccessAt)}`,
        tone: "ok",
      };
  }
}

function toneDot(tone: Tone): string {
  if (tone === "ok") return "bg-emerald-400";
  if (tone === "warn") return "bg-amber-400";
  if (tone === "error") return "bg-rose-500";
  if (tone === "busy") return "bg-sky-400";
  return "bg-zinc-500";
}

export function CloudAccountButton({ menu = false }: { menu?: boolean } = {}) {
  const [status, setStatus] = useState<CloudSyncStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await cloudRequest<CloudSyncStatus>("/api/cloud/status");
      setStatus(next);
      return next;
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : String(requestError));
      return null;
    }
  }, []);

  useEffect(() => {
    const initial = setTimeout(() => void refresh(), 0);
    const timer = setInterval(
      () => void refresh(),
      open ? OPEN_STATUS_POLL_MS : CLOSED_STATUS_POLL_MS,
    );
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, [open, refresh]);

  const loginPending = status?.login.state === "pending";

  useEffect(() => {
    if (!open || !loginPending) return;
    const timer = setInterval(async () => {
      try {
        const login = await cloudRequest<CloudLoginStatus>("/api/cloud/login/status");
        setStatus((previous) => (previous ? { ...previous, login } : previous));
        if (login.state === "connected" || login.state === "error") {
          if (login.state === "connected") {
            popupRef.current?.close();
            popupRef.current = null;
          }
          await refresh();
        }
      } catch (pollError) {
        setError(pollError instanceof Error ? pollError.message : String(pollError));
      }
    }, LOGIN_POLL_MS);
    return () => clearInterval(timer);
  }, [loginPending, open, refresh]);

  const description = useMemo(
    () =>
      status
        ? describeStatus(status)
        : { label: "云同步", detail: "正在读取云同步状态", tone: "neutral" as Tone },
    [status],
  );

  const run = async (key: string, action: () => Promise<CloudSyncStatus | CloudLoginStatus | null>) => {
    setBusy(key);
    setError(null);
    try {
      const next = await action();
      if (next && "enabled" in next) setStatus(next);
      else await refresh();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setBusy(null);
    }
  };

  const startLogin = async () => {
    setError(null);
    setBusy("login");
    // 桌面端由 Tauri 将实际确认链接交给系统浏览器，无需预开空白页。
    const popup = isDesktopApp() ? null : window.open("", "_blank");
    popupRef.current = popup;
    try {
      const login = await cloudRequest<CloudLoginStatus>("/api/cloud/login", "POST");
      setStatus((previous) => (previous ? { ...previous, login } : previous));
      if (login.verificationUri) {
        if (popup) popup.location.href = login.verificationUri;
        else window.open(login.verificationUri, "_blank", "noopener,noreferrer");
      }
      await refresh();
    } catch (loginError) {
      popup?.close();
      popupRef.current = null;
      setError(loginError instanceof Error ? loginError.message : String(loginError));
    } finally {
      setBusy(null);
    }
  };

  const signedIn = status?.signedIn ?? false;
  const buttonLabel = loginPending
    ? "授权中"
    : signedIn
      ? status?.state === "syncing" || status?.state === "calibrating"
        ? "同步中"
        : status?.state === "needs_reauth"
          ? "重新登录"
          : status?.state === "offline"
            ? `待上报 ${status.pendingCount}`
            : status?.account?.email ?? "云同步"
      : "登录账号";

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setOpen(true);
          void refresh();
        }}
        title={description.detail}
        aria-label={buttonLabel}
        className={menu ? "h-10 w-full justify-start bg-card px-3 text-xs text-muted-foreground hover:text-foreground" : "h-8 max-w-[46px] bg-card px-2.5 text-xs text-muted-foreground hover:text-foreground sm:max-w-[220px]"}
      >
        <span className={cn("size-1.5 shrink-0 rounded-full", toneDot(description.tone))} />
        <Cloud className={menu ? "block" : "hidden sm:block"} />
        <span className={menu ? "truncate" : "hidden truncate sm:inline"}>{buttonLabel}</span>
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Cloud className="size-4 text-primary" />
              云同步账号
            </DialogTitle>
            <DialogDescription>
              同一账号的多台设备用量会汇总到在线网页；本地页面始终展示本地数据。
            </DialogDescription>
          </DialogHeader>

          {status === null ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在读取状态…
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
                <div className="flex items-center gap-2 text-xs font-medium">
                  <span className={cn("size-1.5 rounded-full", toneDot(description.tone))} />
                  {description.label}
                </div>
                <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  {description.detail}
                </div>
              </div>

              {status.login.state === "pending" && status.login.userCode && (
                <div className="rounded-lg border border-border/70 bg-card p-3">
                  <div className="text-[11px] text-muted-foreground">在打开的浏览器页面确认设备码</div>
                  <div className="mt-2 text-center font-mono text-2xl tracking-[0.18em]">
                    {status.login.userCode}
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    {status.login.verificationUri && (
                      <a
                        href={status.login.verificationUri}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-primary underline underline-offset-3"
                      >
                        <ExternalLink className="size-3" />
                        打开设备确认页
                      </a>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy === "cancel"}
                      onClick={() => void run("cancel", () => cloudRequest("/api/cloud/login", "DELETE"))}
                    >
                      取消
                    </Button>
                  </div>
                </div>
              )}

              {signedIn && !loginPending && (
                <dl className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-2 text-xs">
                  <dt className="text-muted-foreground">账号</dt>
                  <dd className="truncate">{status.account?.email}</dd>
                  <dt className="text-muted-foreground">设备</dt>
                  <dd className="truncate">
                    {status.device?.name}
                    <span className="ml-1 text-[10px] text-muted-foreground">
                      {status.device?.platform}
                    </span>
                  </dd>
                  <dt className="text-muted-foreground">待上报</dt>
                  <dd>{status.pendingCount} 条</dd>
                  <dt className="text-muted-foreground">上次成功</dt>
                  <dd>{formatRelative(status.lastSuccessAt)}</dd>
                  <dt className="text-muted-foreground">本地提交</dt>
                  <dd>{formatRelative(status.lastLocalCommitAt)}</dd>
                  <dt className="text-muted-foreground">项目名称</dt>
                  <dd>{status.uploadProject ? "已授权上传显示名" : "未上传"}</dd>
                </dl>
              )}

              {status.lastError && (
                <div className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs text-warning">
                  <div className="flex items-center gap-1.5 font-medium">
                    <TriangleAlert className="size-3.5" />
                    最近错误
                  </div>
                  <div className="mt-1 break-words">{status.lastError}</div>
                </div>
              )}

              <div className="flex items-start gap-1.5 text-[10px] leading-relaxed text-muted-foreground">
                <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
                凭据保存在仅当前用户可读的本地文件（未使用系统钥匙串），不会进入用量快照、日志或导出。
              </div>

              {error && <div className="text-xs text-danger">{error}</div>}

              {!status.enabled ? (
                <div className="text-[11px] text-muted-foreground">
                  已通过 CLOUD_SYNC_ENABLED=false 关闭云同步。
                </div>
              ) : (
                !loginPending && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {(!signedIn || status.state === "needs_reauth") && !loginPending ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy === "login" || loginPending}
                      onClick={() => void startLogin()}
                    >
                      {busy === "login" ? <Loader2 className="animate-spin" /> : <Cloud />}
                      {status.state === "needs_reauth" ? "重新登录" : "登录账号"}
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy === "retry"}
                        onClick={() => void run("retry", () => cloudRequest("/api/cloud/retry", "POST"))}
                      >
                        <RefreshCw className={cn(busy === "retry" && "animate-spin")} />
                        立即重试
                      </Button>
                      {status.state === "needs_calibration" && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy === "calibrate"}
                          onClick={() =>
                            void run("calibrate", () =>
                              cloudRequest("/api/cloud/recalibrate", "POST"),
                            )
                          }
                        >
                          {busy === "calibrate" ? (
                            <Loader2 className="animate-spin" />
                          ) : (
                            <RefreshCw />
                          )}
                          重新校准
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy === "logout"}
                        onClick={() => void run("logout", () => cloudRequest("/api/cloud/logout", "POST"))}
                        className="text-muted-foreground"
                      >
                        <LogOut />
                        退出登录
                      </Button>
                    </>
                  )}
                </div>
                )
              )}

              {!signedIn && status.state !== "needs_reauth" && (
                <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                  <CloudOff className="size-3.5" />
                  未登录时不会向远程服务发起任何用量请求。
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
