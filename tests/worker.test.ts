import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CONTENT_SECURITY_POLICY } from "@/lib/csp";
import worker from "@/worker";

function createMockEnv() {
  const assetsFetch = vi.fn(async (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname === "/version.json") {
      return new Response(JSON.stringify({ buildId: "abc123" }), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
    return new Response("<html>ok</html>", {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  });

  return {
    env: {
      ASSETS: { fetch: assetsFetch },
    },
    assetsFetch,
  };
}

describe("Cloudflare Worker (/version.json, asset caching, security headers)", () => {
  it("sets no-store and HSTS security headers on /version.json", async () => {
    const { env } = createMockEnv();

    const verRes = await worker.fetch(
      new Request("https://maplepatch.yunyun.page/version.json"),
      env,
    );
    expect(verRes.status).toBe(200);
    expect(verRes.headers.get("Cache-Control")).toBe(
      "no-store, no-cache, must-revalidate",
    );
    expect(verRes.headers.get("Strict-Transport-Security")).toBe(
      "max-age=15552000; includeSubDomains",
    );
    expect(verRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("serves a full CSP (not frame-ancestors only) synced with public/_headers and disables HTML caching", async () => {
    const { env } = createMockEnv();
    const res = await worker.fetch(
      new Request("https://maplepatch.yunyun.page/"),
      env,
    );
    expect(res.headers.get("Cache-Control")).toBe(
      "no-store, no-cache, must-revalidate",
    );
    const csp = res.headers.get("Content-Security-Policy");
    expect(csp).toBe(CONTENT_SECURITY_POLICY);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("https://static.cloudflareinsights.com");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("https://cloudflareinsights.com");
    expect(csp).toContain("frame-ancestors 'self'");

    const headersFile = await readFile(
      path.resolve(process.cwd(), "public/_headers"),
      "utf-8",
    );
    expect(headersFile).toContain(
      `Content-Security-Policy: ${CONTENT_SECURITY_POLICY}`,
    );
  });

  it("caches hashed /_astro/ assets immutably for one year", async () => {
    const { env } = createMockEnv();
    const res = await worker.fetch(
      new Request("https://maplepatch.yunyun.page/_astro/client.abc123.js"),
      env,
    );
    expect(res.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(res.headers.get("Content-Security-Policy")).toBe(
      CONTENT_SECURITY_POLICY,
    );
  });

  it("caches build-scoped /patch-data/ JSON assets immutably for one year", async () => {
    const { env } = createMockEnv();
    const res = await worker.fetch(
      new Request(
        "https://maplepatch.yunyun.page/patch-data/abc123/1.2.421-live.json",
      ),
      env,
    );
    expect(res.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(res.headers.get("Content-Security-Policy")).toBe(
      CONTENT_SECURITY_POLICY,
    );
  });
});
