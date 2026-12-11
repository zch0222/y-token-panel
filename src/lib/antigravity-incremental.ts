import "server-only";
import { discoverAntigravityTranscripts } from "@/lib/antigravity";
import { parseAntigravityTranscript } from "@/lib/antigravity-session";
import { readGenerationTimings } from "@/lib/antigravity-timing";
import {
  materializeIncrementalResult,
  type IncrementalDeltaResult,
  type IncrementalUsageResult,
} from "@/lib/incremental-core";
import type { UsageStore } from "@/lib/usage-store";
import { readWholeFileUsageDelta } from "@/lib/wholefile-incremental";

/**
 * Antigravity 转录会被整体重写（RUNNING 行改写成 DONE、压缩后重排），且解析
 * 依赖同一文件里更早的 Model Selection 事件，所以走整读型增量：未变化文件
 * 零读取，变化文件整文件重读；新增文件只解析新文件；安全来源的单文件删改
 * 局部生效；项目名变更按受影响会话局部重贴标签。
 */
export function readAntigravityUsageDelta(store: UsageStore): Promise<IncrementalDeltaResult> {
  return readWholeFileUsageDelta(store, {
    harness: "antigravity",
    discover: discoverAntigravityTranscripts,
    parseFile: (file, content) =>
      parseAntigravityTranscript(content, file.conversationId, file.project, {
        timings: readGenerationTimings(file.conversationDbPath),
      }),
    sessionProjectOf: (file) => ({
      sessionId: file.conversationId,
      project: file.project,
    }),
  });
}

export async function readAntigravityUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(store, await readAntigravityUsageDelta(store));
}
