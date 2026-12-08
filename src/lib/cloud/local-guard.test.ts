import { describe, expect, it } from "vitest";
import { assertLocalRequest } from "@/lib/cloud/local-guard";

function request(
  host: string,
  options: { mutating?: boolean; origin?: string; csrf?: string; site?: string } = {},
): Request {
  const headers: Record<string, string> = { host };
  if (options.csrf !== undefined) headers["x-ytp-csrf"] = options.csrf;
  if (options.origin !== undefined) headers.origin = options.origin;
  if (options.site !== undefined) headers["sec-fetch-site"] = options.site;
  return new Request("http://127.0.0.1:5000/api/cloud/status", {
    method: options.mutating ? "POST" : "GET",
    headers,
  });
}

describe("本地回环接口防护", () => {
  it("允许回环地址的读取请求", () => {
    expect(assertLocalRequest(request("127.0.0.1:5000"))).toBeNull();
    expect(assertLocalRequest(request("localhost:5000"))).toBeNull();
    expect(assertLocalRequest(request("[::1]:5000"))).toBeNull();
  });

  it("拒绝非回环 Host", () => {
    const response = assertLocalRequest(request("evil.example.com"));
    expect(response?.status).toBe(403);
  });

  it("变更操作要求本地同源标记", () => {
    const missing = assertLocalRequest(request("127.0.0.1:5000", { mutating: true }), {
      mutating: true,
    });
    expect(missing?.status).toBe(403);
    const allowed = assertLocalRequest(
      request("127.0.0.1:5000", {
        mutating: true,
        csrf: "1",
        origin: "http://127.0.0.1:5000",
        site: "same-origin",
      }),
      { mutating: true },
    );
    expect(allowed).toBeNull();
  });

  it("拒绝跨站 Origin 与跨站请求上下文", () => {
    const crossOrigin = assertLocalRequest(
      request("127.0.0.1:5000", {
        mutating: true,
        csrf: "1",
        origin: "https://evil.example.com",
      }),
      { mutating: true },
    );
    expect(crossOrigin?.status).toBe(403);
    const crossSite = assertLocalRequest(
      request("127.0.0.1:5000", { mutating: true, csrf: "1", site: "cross-site" }),
      { mutating: true },
    );
    expect(crossSite?.status).toBe(403);
    const crossPort = assertLocalRequest(
      request("127.0.0.1:5000", {
        mutating: true,
        csrf: "1",
        origin: "http://127.0.0.1:6000",
      }),
      { mutating: true },
    );
    expect(crossPort?.status).toBe(403);
  });
});
