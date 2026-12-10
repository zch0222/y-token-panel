import { connection, NextResponse } from "next/server";
import {
  KcodeConfigError,
  readKcodeRawConfig,
} from "@/lib/harness-config/kcode";

/**
 * ~/.kimi-code/config.toml 的磁盘原文，逐字节返回、不做任何替换。
 * 供 Kimi Code 页的「原始配置」面板实时轮询（审计审查用）；文件解析失败时也照常返回原文。
 */
export async function GET() {
  await connection();
  try {
    return NextResponse.json(await readKcodeRawConfig(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof KcodeConfigError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("Failed to read raw kcode config", error);
    return NextResponse.json(
      { error: "无法读取 Kimi Code 原始配置" },
      { status: 500 },
    );
  }
}
