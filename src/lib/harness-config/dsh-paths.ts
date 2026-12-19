import "server-only";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  DSH_CREDENTIALS_FILE,
  DSH_PATCH_FILE,
  DshConfigError,
} from "@/lib/harness-config/dsh-schema";

/**
 * DSH 本地配置路径解析。
 *
 * 口径来自 @deepseek-ai/dsh-home-paths 的 resolveDshHome：
 * 非空白 DSH_HOME 优先于 ~/.dsh，只展开 ~、~/、~\，再 path.resolve。
 *
 * profile 来自 DSH 启动时注入的 DSH_PROFILE（本机 Desktop 为 desktop）；未注入时，
 * 若 $DSH_HOME/profiles/desktop 已存在则选 desktop，否则按 dsh web 的默认 profile 名 web。
 * 配置文件位置与 DSH 文档一致：$DSH_HOME/profiles/<profile>/cordis.patch.yml。
 */

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(homedir(), value.slice(2));
  }
  return value;
}

export function dshHomeRoot(): string {
  const fromEnv = process.env.DSH_HOME;
  const home =
    fromEnv !== undefined && fromEnv.trim().length > 0
      ? fromEnv
      : path.join(homedir(), ".dsh");
  return path.resolve(expandHome(home));
}

export function dshProfileName(): string {
  const fromEnv = process.env.DSH_PROFILE?.trim();
  if (fromEnv !== undefined && fromEnv.length > 0) {
    if (
      fromEnv === "." ||
      fromEnv === ".." ||
      fromEnv.includes("/") ||
      fromEnv.includes("\\") ||
      fromEnv.includes("\0")
    ) {
      throw new DshConfigError(500, "DSH_PROFILE 不是合法的 profile 名称");
    }
    return fromEnv;
  }
  if (existsSync(path.join(dshHomeRoot(), "profiles", "desktop"))) {
    return "desktop";
  }
  return "web";
}

export function dshProfileDir(profile = dshProfileName()): string {
  return path.join(dshHomeRoot(), "profiles", profile);
}

export function dshConfigPath(profile = dshProfileName()): string {
  return path.join(dshProfileDir(profile), DSH_PATCH_FILE);
}

export function dshCredentialsPath(): string {
  return path.join(dshHomeRoot(), DSH_CREDENTIALS_FILE);
}
