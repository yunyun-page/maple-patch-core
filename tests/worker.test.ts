import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CONTENT_SECURITY_POLICY } from "@/lib/csp";
import worker from "@/worker";
import {
  collectInlineScriptHashes,
  extractInlineScriptHashesFromHtml,
  isExecutableScriptType,
  updateHeadersCsp,
} from "../scripts/sync-csp";

function parseCspDirectives(csp: string): Map<string, string> {
  const directives = new Map<string, string>();
  for (const part of csp.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const spaceIdx = trimmed.indexOf(" ");
    if (spaceIdx === -1) {
      directives.set(trimmed.toLowerCase(), "");
    } else {
      directives.set(
        trimmed.slice(0, spaceIdx).toLowerCase(),
        trimmed.slice(spaceIdx + 1).trim(),
      );
    }
  }
  return directives;
}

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

  it("serves a strict hash-based CSP without unsafe-inline in script-src, synced with headers", async () => {
    const { env } = createMockEnv();
    for (const pathname of ["/", "/privacy/", "/terms/"]) {
      const res = await worker.fetch(
        new Request(`https://maplepatch.yunyun.page${pathname}`),
        env,
      );
      expect(res.headers.get("Cache-Control")).toBe(
        "no-store, no-cache, must-revalidate",
      );
      const csp = res.headers.get("Content-Security-Policy");
      expect(csp).toBe(CONTENT_SECURITY_POLICY);

      const directives = parseCspDirectives(csp ?? "");
      const scriptSrc =
        directives.get("script-src") ?? directives.get("default-src") ?? "";
      const tokens = scriptSrc.split(/\s+/).filter(Boolean);
      const hasUnsafeInline = tokens.includes("'unsafe-inline'");
      const hasSha256Hash = tokens.some((t) =>
        /^'sha256-[A-Za-z0-9+/]+=*'$/.test(t),
      );

      expect(hasUnsafeInline).toBe(false);
      expect(hasSha256Hash).toBe(true);
      expect(tokens).toContain("'self'");
      expect(tokens).toContain("https://static.cloudflareinsights.com");
      expect(directives.get("default-src")).toBe("'self'");
      expect(directives.get("object-src")).toBe("'none'");
      expect(directives.get("connect-src")).toContain("'self'");
      expect(directives.get("connect-src")).toContain(
        "https://cloudflareinsights.com",
      );
      expect(directives.get("frame-ancestors")).toBe("'self'");
    }

    const publicHeaders = await readFile(
      path.resolve(process.cwd(), "public/_headers"),
      "utf-8",
    );
    expect(publicHeaders).toContain(
      `Content-Security-Policy: ${CONTENT_SECURITY_POLICY}`,
    );

    const distHeadersPath = path.resolve(process.cwd(), "dist/_headers");
    if (existsSync(distHeadersPath)) {
      const distHeaders = await readFile(distHeadersPath, "utf-8");
      expect(distHeaders).toContain(
        `Content-Security-Policy: ${CONTENT_SECURITY_POLICY}`,
      );

      const distHashes = await collectInlineScriptHashes(
        path.resolve(process.cwd(), "dist"),
      );
      const directives = parseCspDirectives(CONTENT_SECURITY_POLICY);
      const scriptTokens = (directives.get("script-src") ?? "")
        .split(/\s+/)
        .filter(Boolean);
      for (const hash of distHashes) {
        expect(scriptTokens).toContain(hash);
      }
    }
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

describe("build-time CSP hash synchronization helpers", () => {
  it("hashes executable inline scripts and ignores external and ld+json scripts", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <script type="application/ld+json">{"@type":"WebSite"}</script>
          <script src="/theme-init.js"></script>
          <script>console.log("ok")</script>
        </head>
      </html>
    `;
    const hashes = extractInlineScriptHashesFromHtml(html);
    expect(hashes).toHaveLength(1);
    expect(hashes[0]).toMatch(/^'sha256-[A-Za-z0-9+/]+=*'$/);
    expect(isExecutableScriptType(undefined)).toBe(true);
    expect(isExecutableScriptType("module")).toBe(true);
    expect(isExecutableScriptType("application/ld+json")).toBe(false);
  });

  it("replaces only the Content-Security-Policy line in _headers", () => {
    const input = "/*\n  X-Frame-Options: SAMEORIGIN\n  Content-Security-Policy: default-src 'none'\n";
    const updated = updateHeadersCsp(input, "default-src 'self'");
    expect(updated).toBe(
      "/*\n  X-Frame-Options: SAMEORIGIN\n  Content-Security-Policy: default-src 'self'\n",
    );
  });
});
