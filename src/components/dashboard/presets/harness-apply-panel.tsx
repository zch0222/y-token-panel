"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, CircleAlert, Loader2, RefreshCw } from "lucide-react";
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
  KCODE_PRESET_FIELD_LABELS,
  kcodeModelFieldsFromPreset,
} from "@/lib/harness-config/kcode-preset-adapter";
import {
  modelPresetSampleModelId,
  type ModelPreset,
} from "@/lib/harness-config/model-presets";
import {
  defaultKcodeModelAlias,
  extractHost,
  fieldInputClass,
  kcodeApi,
  str,
  type KcodeView,
  type TomlValue,
} from "@/components/dashboard/kcode/types";

const DIFF_IGNORED_KEYS = new Set(["provider", "has_api_key", "api_key_masked"]);

function shortValue(value: unknown): string {
  if (value === undefined) return "（未设置）";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

/**
 * 把一条已保存的预设直接写进 Kimi Code：选供应商、给出模型 ID 与别名键，
 * 提交到「供应商名下新增 / 覆盖模型」接口。写入的字段由适配器现场翻译，
 * 供应商的连接字段（含凭证）不动。
 */
export function HarnessApplyPanel({ preset }: { preset: ModelPreset }) {
  const [view, setView] = useState<KcodeView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [providerId, setProviderId] = useState("");
  const [modelId, setModelId] = useState(() => modelPresetSampleModelId(preset));
  // 用户手动改过别名后不再跟随自动生成；改回与自动值相同则恢复跟随。
  const [aliasOverride, setAliasOverride] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadView = useCallback(async () => {
    try {
      const data = await kcodeApi<KcodeView>("/api/harness/kcode");
      setView(data);
      setLoadError(null);
      setProviderId(
        (current) =>
          current ||
          data.currentProvider ||
          data.providers[0]?.id ||
          "",
      );
    } catch (cause) {
      setLoadError(
        cause instanceof Error ? cause.message : "读取 Kimi Code 配置失败",
      );
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadView(), 0);
    return () => window.clearTimeout(timer);
  }, [loadView]);

  const providers = view?.providers ?? [];
  const activeProvider = providers.some((provider) => provider.id === providerId)
    ? providerId
    : "";
  const trimmedModelId = modelId.trim();
  const autoAlias =
    activeProvider === "" || trimmedModelId === ""
      ? ""
      : defaultKcodeModelAlias(activeProvider, trimmedModelId);
  const alias = aliasOverride ?? autoAlias;
  const trimmedAlias = alias.trim();
  const aliasOwner = view?.providers.find(
    (provider) => provider.models[trimmedAlias] !== undefined,
  );
  const overwriting =
    aliasOwner !== undefined && aliasOwner.id === activeProvider;

  let blockedReason: string | null = null;
  if (view === null && loadError === null) blockedReason = "正在读取 Kimi Code 配置…";
  else if (loadError !== null) blockedReason = "Kimi Code 配置读取失败";
  else if (view?.readError !== undefined) blockedReason = "Kimi Code 配置解析失败，请先修复 config.toml";
  else if (providers.length === 0) blockedReason = "Kimi Code 里还没有供应商";
  else if (activeProvider === "") blockedReason = "请选择供应商";
  else if (trimmedModelId === "") blockedReason = "请填写模型 ID";
  else if (trimmedAlias === "" || /\s/.test(trimmedAlias)) blockedReason = "别名键不能为空或含空白";
  else if (aliasOwner !== undefined && aliasOwner.id !== activeProvider) {
    blockedReason = `别名键「${trimmedAlias}」已被供应商 ${aliasOwner.id} 占用`;
  }

  // model 放在预设字段之后：预设里的专属字段不能改写真实模型 ID。
  const nextModel: TomlValue = {
    ...kcodeModelFieldsFromPreset(preset, trimmedModelId),
    model: trimmedModelId,
  };
  const existingModel = overwriting
    ? aliasOwner.models[trimmedAlias]
    : undefined;
  const targetSignature = `${activeProvider}\n${trimmedAlias}\n${trimmedModelId}\n${preset.id}`;
  const confirmingOverwrite = confirmTarget === targetSignature && overwriting;

  const overwriteDiff: { key: string; label: string; before: string; after: string; removed: boolean }[] = [];
  if (existingModel) {
    const keys = new Set([...Object.keys(existingModel), ...Object.keys(nextModel)]);
    for (const key of keys) {
      if (DIFF_IGNORED_KEYS.has(key)) continue;
      const before = existingModel[key];
      const after = nextModel[key];
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      overwriteDiff.push({
        key,
        label: (KCODE_PRESET_FIELD_LABELS as Record<string, string>)[key] ?? key,
        before: shortValue(before),
        after: after === undefined ? "（删除）" : shortValue(after),
        removed: after === undefined,
      });
    }
  }

  const write = async () => {
    if (blockedReason !== null) return;
    setWriting(true);
    setError(null);
    setNotice(null);
    try {
      await kcodeApi(
        `/api/harness/kcode/providers/${encodeURIComponent(activeProvider)}/models`,
        {
          method: "PUT",
          body: JSON.stringify({
            key: trimmedAlias,
            model: nextModel,
          }),
        },
      );
      setConfirmTarget(null);
      setNotice(
        `已写入 Kimi Code：${trimmedAlias}（${overwriting ? "覆盖原有配置" : "新增模型"}）`,
      );
      await loadView();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "写入失败");
    } finally {
      setWriting(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-border/75 bg-background/35 p-4">
      <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto] xl:items-end">
        <div>
          <div className="mb-1 text-[11px] font-medium text-muted-foreground">
            供应商
          </div>
          <Select
            value={activeProvider}
            onValueChange={(value) => {
              if (value) setProviderId(value);
            }}
            disabled={writing || loadError !== null}
          >
            <SelectTrigger className="h-9 w-full bg-background/70 text-xs">
              <SelectValue>
                {activeProvider === "" ? (
                  <span className="text-muted-foreground">选择供应商…</span>
                ) : (
                  <span className="truncate font-mono">{activeProvider}</span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {providers.map((provider) => (
                <SelectItem key={provider.id} value={provider.id}>
                  <span className="font-mono text-xs">{provider.id}</span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {[str(provider.provider.type), extractHost(str(provider.provider.base_url))]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <div className="mb-1 text-[11px] font-medium text-muted-foreground">
            模型 ID
          </div>
          <input
            value={modelId}
            onChange={(event) => setModelId(event.target.value)}
            placeholder="这条模型在供应商那边的真实 ID"
            disabled={writing}
            className={cn(fieldInputClass, "font-mono text-xs")}
          />
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
            <span>别名键</span>
            <span className="font-mono text-[10px] font-normal opacity-75">
              models.&lt;alias&gt;
            </span>
          </div>
          <input
            value={alias}
            onChange={(event) =>
              setAliasOverride(
                event.target.value === autoAlias ? null : event.target.value,
              )
            }
            placeholder="默认 <供应商>/<模型 ID>"
            disabled={writing}
            className={cn(
              fieldInputClass,
              "font-mono text-xs",
              aliasOwner !== undefined &&
                aliasOwner.id !== activeProvider &&
                "border-destructive",
            )}
          />
        </div>

        <Button
          type="button"
          size="lg"
          disabled={writing || blockedReason !== null}
          title={blockedReason ?? `把预设写进 ${activeProvider} 名下的 ${trimmedAlias}`}
          onClick={() => {
            if (overwriting) setConfirmTarget(targetSignature);
            else void write();
          }}
          className="w-full xl:w-auto"
        >
          {writing ? <Loader2 className="animate-spin" /> : <Check />}
          {overwriting ? "覆盖已有模型…" : "写入 Kimi Code 配置"}
        </Button>
      </div>

      {confirmingOverwrite && (
        <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
          <div className="text-xs font-medium text-destructive">
            确认用预设覆盖 models.&quot;{trimmedAlias}&quot;？整条替换，以下字段会被修改或删除：
          </div>
          {overwriteDiff.length > 0 ? (
            <ul className="space-y-1 text-xs">
              {overwriteDiff.map((item) => (
                <li key={item.key} className="flex flex-wrap items-baseline gap-x-1.5 break-all">
                  <span className="font-medium">{item.label}</span>
                  <code className="text-muted-foreground">({item.key})</code>
                  <span className="text-muted-foreground">：</span>
                  <code className={cn(item.removed && "line-through text-muted-foreground")}>{item.before}</code>
                  <span className="text-muted-foreground">→</span>
                  <code className={cn("font-medium", item.removed ? "text-destructive" : "text-foreground")}>{item.after}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">预设字段与现有配置一致，不会改动任何字段。</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={writing}
              onClick={() => void write()}
            >
              {writing ? <Loader2 className="animate-spin" /> : <Check />}
              确认覆盖
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={writing}
              onClick={() => setConfirmTarget(null)}
            >
              取消
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        {blockedReason !== null && view !== null ? (
          <span className="text-amber-600 dark:text-amber-400">{blockedReason}</span>
        ) : (
          <>
            <span>
              目标：<code className="font-mono">{trimmedAlias || "…"}</code>
              {overwriting ? "（已存在，将整条覆盖）" : "（新增模型）"}
            </span>
            <span>供应商的接口地址与凭证不会被改动</span>
          </>
        )}
      </div>

      {notice !== null && (
        <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400">
          <Check className="size-3.5" />
          {notice}
        </div>
      )}
      {error !== null && (
        <div className="flex items-start gap-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span className="flex-1">{error}</span>
        </div>
      )}
      {loadError !== null && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <CircleAlert className="size-4 shrink-0" />
          <span className="flex-1">{loadError}</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void loadView()}
          >
            <RefreshCw />
            重试
          </Button>
        </div>
      )}
    </div>
  );
}
