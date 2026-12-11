import "server-only";
import { discoverStepCodeFiles } from "@/lib/stepcode";
import { parseStepCodeSession } from "@/lib/stepcode-session";
import {
  materializeIncrementalResult,
  type IncrementalDeltaResult,
  type IncrementalUsageResult,
} from "@/lib/incremental-core";
import type { UsageStore } from "@/lib/usage-store";
import {
  readWholeFileUsageDelta,
  type WholeFileDiscovery,
} from "@/lib/wholefile-incremental";

export const STEPCODE_PARSER_MARKER = "stepcode:parser-version";
export const STEPCODE_PARSER_VERSION = 1;

/**
 * StepCode 会话是 append-only JSONL，但解析需要同文件前的 provenance/lineage，
 * 且存在跨文件 originSessionId fork 副本：新增文件增量解析，单文件删除/截断
 * 安全回退单来源 replace_source（不误删跨文件副本）。
 */
export function readStepCodeUsageDelta(store: UsageStore): Promise<IncrementalDeltaResult> {
  return readWholeFileUsageDelta(store, {
    harness: "stepcode",
    crossFile: true,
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

export async function readStepCodeUsageIncremental(
  store: UsageStore,
): Promise<IncrementalUsageResult> {
  return materializeIncrementalResult(store, await readStepCodeUsageDelta(store));
}
