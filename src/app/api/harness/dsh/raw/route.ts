import { connection, NextResponse } from "next/server";
import {
  DshConfigError,
  readDshRawConfig,
} from "@/lib/harness-config/dsh";

/**
 * $DSH_HOME/profiles/<profile>/cordis.patch.yml 的磁盘原文，逐字节返回、不做任何替换。
 * 供 DeepSeek Harness 页的「原始配置」面板实时轮询；解析失败时也照常返回原文。
 * 凭据库 .credentials.yaml 不在原始配置范围内，任何密钥都不会经由本接口回传。
 */
export async function GET() {
  await connection();
  try {
    return NextResponse.json(await readDshRawConfig(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof DshConfigError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error("Failed to read raw DSH config", error);
    return NextResponse.json(
      { error: "无法读取 DeepSeek Harness 原始配置" },
      { status: 500 },
    );
  }
}
