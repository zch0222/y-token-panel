import "server-only";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function allowedHosts(): Set<string> {
  const hosts = new Set(LOOPBACK_HOSTS);
  for (const entry of (process.env.LOCAL_ALLOWED_HOSTS ?? "").split(",")) {
    const trimmed = entry.trim().toLowerCase();
    if (trimmed !== "") hosts.add(trimmed);
  }
  return hosts;
}

function hostnameOf(hostHeader: string | null): string {
  if (!hostHeader) return "";
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end < 0 ? value : value.slice(0, end + 1);
  }
  return value.split(":")[0];
}

function forbidden(message: string): Response {
  return Response.json(
    { error: "forbidden", message },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * 本地回环接口防护：即使只监听 127.0.0.1，也要防止恶意网页诱导浏览器发起请求。
 * 变更操作额外要求同源标记和自定义请求头（会触发跨域预检，普通表单无法伪造）。
 */
export function assertLocalRequest(
  request: Request,
  options: { mutating?: boolean } = {},
): Response | null {
  const host = request.headers.get("host");
  const hostname = hostnameOf(host);
  if (!allowedHosts().has(hostname)) {
    return forbidden("只允许从本机回环地址访问云同步接口");
  }
  if (!options.mutating) return null;

  if (request.headers.get("x-ytp-csrf") !== "1") {
    return forbidden("缺少本地同源请求标记");
  }
  const origin = request.headers.get("origin");
  if (origin !== null) {
    let originUrl: URL;
    try {
      originUrl = new URL(origin);
    } catch {
      return forbidden("Origin 不合法");
    }
    // 精确比较 host:port，避免同机其他端口的页面伪造同源请求。
    if (originUrl.host.toLowerCase() !== (host ?? "").trim().toLowerCase()) {
      return forbidden("拒绝跨站请求");
    }
    if (!allowedHosts().has(originUrl.hostname.toLowerCase())) {
      return forbidden("拒绝跨站请求");
    }
  }
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") {
    return forbidden("拒绝跨站请求");
  }
  return null;
}
