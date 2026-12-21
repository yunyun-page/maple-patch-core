import { CONTENT_SECURITY_POLICY } from "./lib/csp";

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  headers.set(
    "Strict-Transport-Security",
    "max-age=15552000; includeSubDomains",
  );
  headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonError(message: string, status: number): Response {
  return Response.json(
    { error: message },
    {
      status,
      headers: { "Cache-Control": "no-store" },
    },
  );
}

async function handleWorkerFetch(
  request: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/version.json" && request.method === "GET") {
    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    return withSecurityHeaders(
      new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers,
      }),
    );
  }

  const assetRes = await env.ASSETS.fetch(request);
  // 해시 파일명(_astro/*)과 빌드 버전 경로(patch-data/*)는 배포 시 URL이 바뀌므로 장기 불변 캐시 적용
  if (
    url.pathname.startsWith("/_astro/") ||
    url.pathname.startsWith("/patch-data/")
  ) {
    const headers = new Headers(assetRes.headers);
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    return withSecurityHeaders(
      new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      }),
    );
  }
  // HTML 문서는 배포 직후 최신 패치 내용을 즉시 반영하도록 캐시 금지
  if ((assetRes.headers.get("Content-Type") ?? "").includes("text/html")) {
    const headers = new Headers(assetRes.headers);
    headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    return withSecurityHeaders(
      new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      }),
    );
  }
  return withSecurityHeaders(assetRes);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleWorkerFetch(request, env);
    } catch (err) {
      console.error("[worker] unhandled fetch error:", err);
      const errorResponse = jsonError("service unavailable", 503);
      try {
        return withSecurityHeaders(errorResponse);
      } catch {
        return errorResponse;
      }
    }
  },
};
