import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseStepCodeSession } from "@/lib/stepcode-session";
import type { HarnessUsage, UsageRecord } from "@/lib/usage";

/**
 * StepCode 会话目录解析对齐本机 0.1.9 的 step/environment.ts 与 step/session.ts：
 * STEP_CODING_AGENT_DIR → STEPCODE_CONFIG_DIR → ~/.stepcode/agent；
 * STEP_CODING_AGENT_SESSION_DIR 直接覆盖 sessions 根目录。空白值忽略，
 * 路径支持 ~、~/、~\ 与相对路径。
 */
export interface StepCodePathOptions {
  env?: Record<string, string | undefined>;
  homeDir?: string;
  cwd?: string;
}

export interface StepCodeFile {
  filePath: string;
  size: number;
  mtimeMs: number;
}

export interface StepCodeDiscovery {
  source: string;
  files: StepCodeFile[];
  scannedFiles: number;
  skippedFiles: number;
}

function expandStepCodePath(value: string, homeDir: string): string {
  if (value === "~") return homeDir;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(homeDir, value.slice(2));
  }
  return value;
}

function resolveStepCodePath(value: string, options: StepCodePathOptions, homeDir: string): string {
  const expanded = expandStepCodePath(value.trim(), homeDir);
  const normalized = /^file:\/\//u.test(expanded) ? fileURLToPath(expanded) : expanded;
  return path.isAbsolute(normalized)
    ? path.resolve(normalized)
    : path.resolve(options.cwd ?? process.cwd(), normalized);
}

function stepCodeHome(options: StepCodePathOptions): string {
  if (options.homeDir !== undefined) return options.homeDir;
  const env = options.env ?? process.env;
  return env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
}

export function stepCodeAgentDir(options: StepCodePathOptions = {}): string {
  const env = options.env ?? process.env;
  const homeDir = stepCodeHome(options);
  const override = env.STEP_CODING_AGENT_DIR?.trim();
  if (override) return resolveStepCodePath(override, options, homeDir);
  const configDir = env.STEPCODE_CONFIG_DIR?.trim() || ".stepcode";
  return path.join(homeDir, configDir, "agent");
}

export function stepCodeSessionRoot(options: StepCodePathOptions = {}): string {
  const env = options.env ?? process.env;
  const override = env.STEP_CODING_AGENT_SESSION_DIR?.trim();
  if (override) return resolveStepCodePath(override, options, stepCodeHome(options));
  return path.join(stepCodeAgentDir(options), "sessions");
}

/** 与 Overview inventory 一致：递归扫描 JSONL，跳过符号链接，深度上限 8。 */
export async function discoverStepCodeFiles(
  options: StepCodePathOptions = {},
): Promise<StepCodeDiscovery> {
  const source = stepCodeSessionRoot(options);
  const files: StepCodeFile[] = [];
  let scannedFiles = 0;
  let skippedFiles = 0;

  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > 8) return;
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(filePath, depth + 1);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      scannedFiles += 1;
      try {
        const metadata = await stat(filePath);
        files.push({ filePath, size: metadata.size, mtimeMs: metadata.mtimeMs });
      } catch {
        skippedFiles += 1;
      }
    }
  };

  await visit(source, 0);
  files.sort((a, b) => a.filePath.localeCompare(b.filePath));
  return { source, files, scannedFiles, skippedFiles };
}

export async function readStepCodeUsage(
  options: StepCodePathOptions = {},
): Promise<HarnessUsage> {
  const discovery = await discoverStepCodeFiles(options);
  let sourceAvailable = true;
  try {
    await stat(discovery.source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    sourceAvailable = false;
  }

  const records: UsageRecord[] = [];
  const seen = new Set<string>();
  let skippedFiles = discovery.skippedFiles;
  if (sourceAvailable) {
    for (const file of discovery.files) {
      try {
        const content = await readFile(file.filePath, "utf8");
        for (const record of parseStepCodeSession(content)) {
          if (seen.has(record.id)) continue;
          seen.add(record.id);
          records.push(record);
        }
      } catch {
        skippedFiles += 1;
      }
    }
  }

  records.sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id));
  return {
    harness: "stepcode",
    records,
    scannedFiles: discovery.scannedFiles,
    skippedFiles,
    source: discovery.source,
    sourceAvailable,
  };
}
