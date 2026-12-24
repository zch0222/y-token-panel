"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { HARNESS_OPTIONS, type UsageSource } from "@/lib/usage";

export const HARNESS_SOURCE_HINTS: Record<string, { source: string; envHint: string }> = {
  codebuddy: { source: "~/.codebuddy/projects", envHint: "CODEBUDDY_DATA_DIR 或 CODEBUDDY_CONFIG_DIR" },
  workbuddy: { source: "~/.workbuddy/projects", envHint: "WORKBUDDY_DATA_DIR 或 WORKBUDDY_CONFIG_DIR" },
  qoder: { source: "~/.qoder-cn/projects", envHint: "QODER_DATA_DIR 或 QODERCN_CONFIG_DIR" },
  zcode: { source: "~/.zcode/cli/db/db.sqlite", envHint: "ZCODE_DATA_DIR 或 ZCODE_SESSION_DB_PATH" },
  kcode: { source: "~/.kimi-code/sessions", envHint: "KIMI_CODE_HOME" },
  claude: { source: "~/.claude/projects", envHint: "CLAUDE_CONFIG_DIR" },
  codex: { source: "~/.codex/sessions", envHint: "CODEX_HOME" },
  antigravity: { source: "~/.gemini/antigravity/brain", envHint: "ANTIGRAVITY_DATA_DIR" },
  dsh: { source: "~/.dsh/sessions", envHint: "DSH_HOME" },
  pidesktop: { source: "~/.pi-desktop/sessions", envHint: "PI_DESKTOP_DATA_DIR" },
  devin: { source: "Windows: %APPDATA%/devin/cli/sessions.db；macOS/Linux: ~/.local/share/devin/cli/sessions.db", envHint: "DEVIN_DATA_DIR 或 DEVIN_SESSIONS_DIR" },
  opencode: { source: "~/.local/share/opencode/opencode.db", envHint: "OPENCODE_DB 或 OPENCODE_DATA_DIR" },
  stepcode: { source: "~/.stepcode/agent/sessions", envHint: "STEP_CODING_AGENT_DIR 或 STEP_CODING_AGENT_SESSION_DIR" },
};

export function SettingsDialog({
  open,
  onOpenChange,
  autoRefresh,
  onAutoRefreshChange,
  sources,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  autoRefresh: number;
  onAutoRefreshChange: (milliseconds: number) => void;
  sources: UsageSource[];
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader><DialogTitle>用量设置</DialogTitle><DialogDescription>配置本地日志扫描方式与查看统计口径。</DialogDescription></DialogHeader>
        <div className="space-y-5 py-1">
          <div className="flex items-center justify-between gap-4">
            <div><div className="text-sm font-medium">日志扫描间隔</div><div className="mt-1 text-xs text-muted-foreground">后台增量导入会话，数据变化后刷新视图</div></div>
            <Select value={String(autoRefresh)} onValueChange={(value) => onAutoRefreshChange(Number(value))}>
              <SelectTrigger className="w-[130px]" aria-label="日志扫描间隔"><SelectValue>{autoRefresh === 0 ? "关闭" : autoRefresh === 30000 ? "每 30 秒" : autoRefresh === 60000 ? "每 1 分钟" : "每 5 分钟"}</SelectValue></SelectTrigger>
              <SelectContent><SelectItem value="0">关闭</SelectItem><SelectItem value="30000">每 30 秒</SelectItem><SelectItem value="60000">每 1 分钟</SelectItem><SelectItem value="300000">每 5 分钟</SelectItem></SelectContent>
            </Select>
          </div>
          <div className="space-y-2.5"><div className="text-xs font-medium text-muted-foreground">本地数据源</div>{HARNESS_OPTIONS.map((option) => { const source = sources.find((candidate) => candidate.harness === option.id); return <div key={option.id} className="rounded-lg border border-border/70 bg-muted/20 p-3.5"><div className="flex items-center justify-between gap-3 text-xs"><span className="font-medium">{option.label}</span><span className={source?.sourceAvailable ? "text-success" : "text-muted-foreground"}>{source ? source.sourceAvailable ? `${source.recordCount} 条请求` : "目录不可用" : "等待扫描"}</span></div><code className="mt-2 block break-all text-xs leading-5">{source?.source ?? HARNESS_SOURCE_HINTS[option.id]?.source}</code><p className="mt-2 text-[11px] leading-5 text-muted-foreground">可通过 {HARNESS_SOURCE_HINTS[option.id]?.envHint} 指定数据目录。</p></div>; })}</div>
          <div className="rounded-lg border border-border/70 p-3.5 text-xs leading-5 text-muted-foreground"><div className="mb-1 font-medium text-foreground">统计说明</div>≈ 表示估算值，— 表示未上报或不可用，* 表示已定价部分下限。Credits 采用各 Harness 原始字段，不跨单位合计。请求按上游 ID 去重；输入、缓存、耗时和首字时间的具体口径以请求详情中的说明为准。</div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
