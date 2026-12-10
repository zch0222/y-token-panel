import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * 原子写文件：先写同目录的临时文件再 rename，读的一方不会读到写了一半的内容。
 * 权限收到 0600 —— 这些文件里可能带凭证（如 Kimi Code 的 api_key）。
 */
export async function writeFileAtomic(
  filePath: string,
  content: string,
): Promise<void> {
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(temp, content, { encoding: "utf8", mode: 0o600 });
    await rename(temp, filePath);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
