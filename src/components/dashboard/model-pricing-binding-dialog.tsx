"use client";

import { useMemo, useState } from "react";
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { deleteModelPricingBinding, saveModelPricingBinding } from "@/lib/usage-api";
import type { ModelPricingInfo } from "@/lib/model-pricing";

interface BindingEditor {
  modelId: string;
  targetModelId?: string;
}

export function ModelPricingBindingDialog({
  editor,
  models,
  onClose,
  onSaved,
}: {
  editor: BindingEditor;
  models: ModelPricingInfo[];
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const [targetModelId, setTargetModelId] = useState(editor.targetModelId ?? "");
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selected = models.find((model) => model.modelId === targetModelId);
  const visibleModels = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const filtered = keyword
      ? models.filter((model) =>
        model.modelId.toLowerCase().includes(keyword) || model.displayName.toLowerCase().includes(keyword)
      )
      : models;
    const visible = filtered.slice(0, 100);
    if (selected && !visible.some((model) => model.modelId === selected.modelId)) {
      visible.unshift(selected);
    }
    return visible;
  }, [models, search, selected]);

  const finish = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
      await onSaved();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(null);
    }
  };

  const save = () => {
    if (!targetModelId) return;
    setSaving("save");
    void finish(() => saveModelPricingBinding(editor.modelId, targetModelId));
  };

  const remove = () => {
    setSaving("delete");
    void finish(() => deleteModelPricingBinding(editor.modelId));
  };

  return (
    <Dialog open onOpenChange={(open) => !open && saving === null && onClose()}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{editor.targetModelId ? "修改模型价格绑定" : "绑定模型价格"}</DialogTitle>
          <DialogDescription>
            将 <span className="font-mono text-foreground">{editor.modelId}</span> 绑定到价格目录中的已有模型。更换绑定会重算该模型的历史请求成本。
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <label className="text-xs text-muted-foreground">搜索价格模型
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="输入模型 ID / 名称"
              className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-primary"
            />
          </label>
          <label className="text-xs text-muted-foreground">目标价格模型
            <select
              aria-label="目标价格模型"
              value={targetModelId}
              onChange={(event) => setTargetModelId(event.target.value)}
              className="mt-1 h-10 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-primary"
            >
              <option value="">请选择已有价格的模型</option>
              {targetModelId && !selected && <option value={targetModelId}>{targetModelId}（目录中不存在）</option>}
              {visibleModels.map((model) => (
                <option key={model.modelId} value={model.modelId}>{model.displayName}（{model.modelId}）</option>
              ))}
            </select>
          </label>
          {selected && (
            <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
              输入 ${selected.inputCostPerMillion} / 1M · 输出 ${selected.outputCostPerMillion} / 1M · 缓存读 ${selected.cacheReadCostPerMillion} / 1M · 缓存写 ${selected.cacheCreationCostPerMillion} / 1M
            </div>
          )}
          {!selected && models.length === 0 && <div className="text-xs text-warning">价格目录为空，请先新增或同步模型价格。</div>}
          {error && <div role="alert" className="flex items-center gap-2 rounded-lg border border-danger/25 bg-danger-surface px-3 py-2 text-xs text-danger"><CircleAlert className="size-3.5" />{error}</div>}
          <p className="text-[11px] leading-5 text-muted-foreground">解除绑定仅影响后续请求；已经计算的历史成本会保留。</p>
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {editor.targetModelId && (
              <Button type="button" variant="destructive" disabled={saving !== null} onClick={remove} className="mr-auto">
                {saving === "delete" ? "解除中…" : "解除绑定"}
              </Button>
            )}
            <Button type="button" variant="ghost" disabled={saving !== null} onClick={onClose}>取消</Button>
            <Button type="button" disabled={!targetModelId || !selected || saving !== null} onClick={save}>
              {saving === "save" ? "保存中…" : "保存绑定"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
