import { cn } from "@/lib/utils";
import { HARNESS_GLYPHS } from "@/components/dashboard/harness-glyphs";
import type { HarnessFilter, HarnessId } from "@/lib/usage";

/**
 * Harness 品牌标识：低饱和底 + 单色图形（@lobehub/icons-static-svg MIT 单色版）。
 * 状态只用右下角角标表达（语义色），不给图标换色；名称始终与图标同时出现。
 * StepCode → 母品牌阶跃星辰（stepfun），ZCode → 母品牌智谱 Z.ai（zai）。
 */

export type HarnessIconSize = 16 | 24 | 32 | 40;
export type HarnessIconStatus = "connected" | "syncing" | "failed" | "missing";

const statusColors: Record<HarnessIconStatus, string> = {
  connected: "bg-[var(--success)]",
  syncing: "bg-[var(--chart-1)]",
  failed: "bg-[var(--danger)]",
  missing: "bg-muted-foreground/45",
};

const sizeStyles: Record<HarnessIconSize, { tile: number; glyph: number; radius: number }> = {
  16: { tile: 16, glyph: 12, radius: 4 },
  24: { tile: 24, glyph: 16, radius: 6 },
  32: { tile: 32, glyph: 20, radius: 8 },
  40: { tile: 40, glyph: 24, radius: 10 },
};

/** 「全部」来源的兜底几何标：层叠图形，非品牌资产。 */
const ALL_GLYPH =
  '<path d="M8.5 8.5h12v12h-12z" opacity=".42"/><path d="M3.5 3.5h12v12h-12z"/>';

const brandStyles: Record<"all" | HarnessId, string> = {
  all: "bg-[#e8f4fa] text-[#0e7fb3] dark:bg-[#35b8ef]/15 dark:text-[#35b8ef]",
  codebuddy: "bg-[#e3f4ee] text-[#17a58b] dark:bg-[#17a58b]/20 dark:text-[#3ecbad]",
  workbuddy: "bg-[#e8f5ea] text-[#3e9c4f] dark:bg-[#3e9c4f]/20 dark:text-[#63be74]",
  qoder: "bg-[#e6f6ee] text-[#16a058] dark:bg-[#16a058]/20 dark:text-[#43c47f]",
  zcode: "bg-[#eff1f4] text-[#20242a] dark:bg-white/10 dark:text-[#eceff1]",
  opencode: "bg-[#eff1f4] text-[#20242a] dark:bg-white/10 dark:text-[#eceff1]",
  kcode: "bg-[#e8f0fe] text-[#316bf5] dark:bg-[#316bf5]/20 dark:text-[#6b98f8]",
  claude: "bg-[#fbede6] text-[#d97757] dark:bg-[#d97757]/20 dark:text-[#e89b80]",
  codex: "bg-[#edeafd] text-[#6a5ae0] dark:bg-[#6a5ae0]/20 dark:text-[#9b91f0]",
  dsh: "bg-[#e9edfe] text-[#4d6bfe] dark:bg-[#4d6bfe]/20 dark:text-[#7e93ff]",
  antigravity: "bg-[#e7f5ec] text-[#189a4b] dark:bg-[#189a4b]/20 dark:text-[#4cc17c]",
  pidesktop: "bg-[#eff1f4] text-[#20242a] dark:bg-white/10 dark:text-[#eceff1]",
  devin: "bg-[#e9f1fc] text-[#2f7fe0] dark:bg-[#2f7fe0]/20 dark:text-[#6ba9ee]",
  stepcode: "bg-[#eaf1fe] text-[#2e7cf6] dark:bg-[#2e7cf6]/20 dark:text-[#6ba2f9]",
};

export function HarnessIcon({
  id,
  size = 32,
  status,
  className,
}: {
  id: "all" | HarnessFilter;
  size?: HarnessIconSize;
  /** 状态用右下角角标表达；「未发现数据目录」配合降饱和。 */
  status?: HarnessIconStatus;
  className?: string;
}) {
  const spec = sizeStyles[size];
  const glyph = id === "all" ? ALL_GLYPH : (HARNESS_GLYPHS[id] ?? ALL_GLYPH);
  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center",
        brandStyles[id] ?? brandStyles.all,
        status === "missing" && "saturate-[0.35]",
        className,
      )}
      style={{ width: spec.tile, height: spec.tile, borderRadius: spec.radius }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        fillRule="evenodd"
        style={{ width: spec.glyph, height: spec.glyph }}
        dangerouslySetInnerHTML={{ __html: glyph }}
      />
      {status && (
        <span
          className={cn(
            "absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-card",
            statusColors[status],
          )}
          style={{ width: Math.max(8, size * 0.3), height: Math.max(8, size * 0.3) }}
        />
      )}
    </span>
  );
}
