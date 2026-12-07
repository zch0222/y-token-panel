import "server-only";
import { discoverStepCodeFiles } from "@/lib/stepcode";
import { parseStepCodeSession } from "@/lib/stepcode-session";
import {
  readWholeFileUsageIncremental,
  type WholeFileDiscovery,
} from "@/lib/wholefile-incremental";
import type { IncrementalUsageResult } from "@/lib/incremental-core";
import type { UsageStore } from "@/lib/usage-store";

export const STEPCODE_PARSER_MARKER = "stepcode:parser-version";
export const STEPCODE_PARSER_VERSION = 1;

/**
 * StepCode 会话是 append-only JSONL，但解析需要同文件前的 provenance/lineage，
 * 因此复用整读型增量引擎：未变化文件零读取，变化文件整文件重读；文件集变化
 * 或截断/重写时来源级重建。记录 ID 已包含 originSessionId，fork 复制条目
 * 在跨文件 first-wins 中去重。
 */
export function readStepCodeUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  return readWholeFileUsageIncremental(store, {
    harness: "stepcode",
    discover: async (): Promise<WholeFileDiscovery<{
      filePath: string;
      size: number;
      mtimeMs: number;
    }>> => {
      const discovery = await discoverStepCodeFiles();
      return {
        ...discovery,
        auxiliaries: [
          {
            filePath: STEPCODE_PARSER_MARKER,
            size: STEPCODE_PARSER_VERSION,
            mtimeMs: 0,
            fingerprint: `stepcode-parser-v${STEPCODE_PARSER_VERSION}`,
          },
        ],
      };
    },
    parseFile: (_file, content) => parseStepCodeSession(content),
  });
}
