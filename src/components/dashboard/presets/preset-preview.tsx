"use client";

import { FileCode2 } from "lucide-react";
import { listPresetAdapters } from "@/lib/harness-config/preset-adapters";
import type { ModelPresetInput } from "@/lib/harness-config/model-presets";

/**
 * 生成结果预览：把通用预设经各 harness 适配器翻译出来的模型配置摆给用户看。
 * 各 harness 的渲染方式注册在 preset-adapters.ts，这里只负责铺开。
 */
export function PresetPreview({ preset }: { preset: ModelPresetInput }) {
  return (
    <div className="space-y-3">
      {listPresetAdapters().map((adapter) => {
        const preview = adapter.renderPreview(preset);
        return (
          <div
            key={adapter.harness}
            className="overflow-hidden rounded-xl border border-border/75 bg-background/35"
          >
            <div className="flex items-center gap-2 border-b border-border/60 px-3.5 py-2 text-[11px]">
              <FileCode2 className="size-3.5 shrink-0 text-primary/80" />
              <span className="shrink-0 font-medium text-foreground">
                {adapter.label}
              </span>
              <code className="truncate font-mono text-muted-foreground">
                {preview.title}
              </code>
            </div>
            <pre className="scrollbar-subtle max-h-80 overflow-auto px-3.5 py-3 font-mono text-[11px] leading-5 text-foreground/85">
              {preview.content}
            </pre>
          </div>
        );
      })}
      <p className="text-[11px] leading-5 text-muted-foreground">
        预览即所得：写入 harness 时用的是同一段翻译代码。别名与供应商只是占位，
        实际值在写入时指定。
      </p>
    </div>
  );
}
