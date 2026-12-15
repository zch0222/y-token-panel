"use client";

import type { ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function KpiCard({ label, hint, value, detail, className }: { label: string; hint?: string; value: ReactNode; detail?: ReactNode; className?: string }) {
  return (
    <section className={cn("panel min-h-[112px] min-w-0 p-4 sm:p-5", className)} aria-label={label}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {label}
        {hint && <Tooltip><TooltipTrigger render={<button type="button" aria-label={`${label}口径说明`} className="inline-flex size-5 items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />}><CircleHelp className="size-3.5 opacity-70" /></TooltipTrigger><TooltipContent className="max-w-72 leading-5">{hint}</TooltipContent></Tooltip>}
      </div>
      <div className="mt-2 break-words font-mono text-2xl font-semibold leading-[1.25] tracking-[-0.025em] tabular-nums sm:text-[30px] sm:leading-9">{value}</div>
      {detail && <div className="mt-1.5 text-[11px] leading-4 text-muted-foreground">{detail}</div>}
    </section>
  );
}
