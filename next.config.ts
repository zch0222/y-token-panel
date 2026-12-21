import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: process.env.Y_TOKEN_PANEL_DESKTOP_BUILD === "1" ? "standalone" : undefined,
  // 允许并行启动第二个开发/验收实例，避免与已运行实例争用同一个 .next 目录。
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          {
            key: "Content-Type",
            value: "application/javascript; charset=utf-8",
          },
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Service-Worker-Allowed",
            value: "/",
          },
        ],
      },
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
