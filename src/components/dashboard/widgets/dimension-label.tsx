"use client";

import { HarnessIcon } from "@/components/dashboard/harness-brand-icon";
import { getHarnessLabel, type GroupDimension, type HarnessId } from "@/lib/usage";
import { cn } from "@/lib/utils";

export function DimensionLabel({ dimension, value, className }: { dimension: GroupDimension; value: string; className?: string }) {
  if (dimension === "harness") {
    return <span className={cn("flex min-w-0 items-center gap-2", className)}><HarnessIcon id={value as HarnessId} size={24} /><span className="truncate text-xs font-medium" title={getHarnessLabel(value as HarnessId)}>{getHarnessLabel(value as HarnessId)}</span></span>;
  }
  if (dimension === "model") return <span className={cn("block truncate font-mono text-xs font-medium", className)} title={value}>{value}</span>;
  return <span className={cn("block truncate text-xs font-medium", className)} title={value}>{value}</span>;
}
