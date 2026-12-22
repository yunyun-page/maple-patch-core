import { INLINE_SCRIPT_HASHES } from "./csp-hashes";

// CSP: 빌드 시 산출된 Astro 인라인 런타임 스크립트 SHA-256 해시, 동일 출처 스크립트(/theme-init.js, /_astro/*),
// Pretendard CDN(jsdelivr), Cloudflare Web Analytics(RUM) 비콘, 동일 출처 API만 허용하고 나머지는 차단합니다.
// 헤더의 윤윤 허브 로고(https://yunyun.page/*.svg)는 img-src의 https:로 허용됩니다.
// public/_headers 및 dist/_headers의 CSP와 반드시 동일하게 유지하세요 (scripts/sync-csp.ts + tests/worker.test.ts).
// 주의: 이 상수는 Worker 엔트리(worker.ts)에서 export하면 안 됩니다.
// workerd는 엔트리 모듈의 모든 export를 핸들러로 취급해 문자열 export에서 기동에 실패합니다.
export function buildContentSecurityPolicy(
  scriptHashes: readonly string[] = INLINE_SCRIPT_HASHES,
): string {
  const scriptSrc = [
    "'self'",
    ...scriptHashes,
    "https://static.cloudflareinsights.com",
  ].join(" ");
  return (
    "default-src 'self'; " +
    `script-src ${scriptSrc}; ` +
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; " +
    "font-src 'self' https://cdn.jsdelivr.net data:; " +
    "img-src 'self' data: blob: https:; " +
    "connect-src 'self' https://cloudflareinsights.com; " +
    "media-src 'self' data:; " +
    "object-src 'none'; " +
    "base-uri 'self'; " +
    "form-action 'self'; " +
    "frame-ancestors 'self'; " +
    "worker-src 'self'"
  );
}

export const CONTENT_SECURITY_POLICY = buildContentSecurityPolicy();
