import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONTENT_SECURITY_POLICY } from "@/lib/csp";
import worker, { type ScheduledController } from "@/worker";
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

function createMockEnv(overrides?: { GITHUB_DISPATCH_TOKEN?: string }) {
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
      ...overrides,
    },
    assetsFetch,
  };
}

function createScheduledController(cron: string): ScheduledController {
  return {
    cron,
    scheduledTime: Date.parse("2026-12-20T00:17:00Z"),
    noRetry: vi.fn(),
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

  it("defines Cache-Control rules in public/_headers matching worker policy while preserving security headers", async () => {
    const headersFile = await readFile(
      path.resolve(process.cwd(), "public/_headers"),
      "utf-8",
    );

    const sections = new Map<string, Map<string, string>>();
    let currentPath: string | null = null;

    for (const rawLine of headersFile.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;

      if (!/^\s/.test(rawLine)) {
        currentPath = trimmed;
        if (!sections.has(currentPath)) {
          sections.set(currentPath, new Map());
        }
        continue;
      }

      if (!currentPath) {
        throw new Error(`Header line without path rule: ${rawLine}`);
      }
      const colonIdx = trimmed.indexOf(":");
      expect(colonIdx).toBeGreaterThan(0);
      const name = trimmed.slice(0, colonIdx).trim();
      const value = trimmed.slice(colonIdx + 1).trim();
      sections.get(currentPath)!.set(name, value);
    }

    const globalHeaders = sections.get("/*");
    expect(globalHeaders).toBeDefined();
    expect(globalHeaders?.get("X-Content-Type-Options")).toBe("nosniff");
    expect(globalHeaders?.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(globalHeaders?.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(globalHeaders?.get("Permissions-Policy")).toBe(
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    );
    expect(globalHeaders?.get("Strict-Transport-Security")).toBe(
      "max-age=15552000; includeSubDomains",
    );
    expect(globalHeaders?.get("Content-Security-Policy")).toBe(
      CONTENT_SECURITY_POLICY,
    );
    expect(globalHeaders?.has("Cache-Control")).toBe(false);

    expect(sections.get("/_astro/*")?.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );

    const noStoreRoutes = [
      "/version.json",
      "/",
      "/index.html",
      "/404.html",
      "/404",
      "/privacy/*",
      "/terms/*",
      "/patches/*",
    ];
    for (const route of noStoreRoutes) {
      expect(sections.get(route)?.get("Cache-Control")).toBe(
        "no-store, no-cache, must-revalidate",
      );
    }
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

  it("does not cache non-OK /patch-data/ responses as immutable", async () => {
    const assetsFetch = vi.fn(async () =>
      new Response("<html>not found</html>", {
        status: 404,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
    );
    const env = { ASSETS: { fetch: assetsFetch } } as unknown as Parameters<
      typeof worker.fetch
    >[1];
    const res = await worker.fetch(
      new Request(
        "https://maplepatch.yunyun.page/patch-data/abc123/missing.json",
      ),
      env,
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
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

describe("Cloudflare Worker scheduled cron dispatch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("dispatches sync-live.yml on main for the 17,47 cron when no active runs exist", async () => {
    const fetchMock = vi.fn(
      async (input: string | URL | Request, _init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({ total_count: 0, workflow_runs: [] }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
        if (url.endsWith("/dispatches")) {
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const { env } = createMockEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test_live" });
    await worker.scheduled(createScheduledController("17,47 * * * *"), env);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.github.com/repos/yunyun-page/maple-patch-core/actions/workflows/sync-live.yml/runs?status=in_progress&per_page=1",
    );
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://api.github.com/repos/yunyun-page/maple-patch-core/actions/workflows/sync-live.yml/runs?status=queued&per_page=1",
    );
    expect(fetchMock.mock.calls[2][0]).toBe(
      "https://api.github.com/repos/yunyun-page/maple-patch-core/actions/workflows/sync-live.yml/dispatches",
    );
    const dispatchInit = fetchMock.mock.calls[2][1];
    expect(dispatchInit?.method).toBe("POST");
    expect(dispatchInit?.body).toBe(JSON.stringify({ ref: "main" }));
    expect(dispatchInit?.headers).toMatchObject({
      Authorization: "Bearer ghp_test_live",
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(logSpy.mock.calls[0][0]));
    expect(parsed).toMatchObject({
      event: "cron_dispatch",
      cron: "17,47 * * * *",
      workflow: "sync-live.yml",
      activeRunCheck: "none",
      activeRunStatus: 200,
      dispatchStatus: 204,
      outcome: "dispatched",
    });
  });

  it("dispatches sync-test.yml on main for the 7,37 cron when no active runs exist", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/runs?")) {
        return new Response(
          JSON.stringify({ total_count: 0, workflow_runs: [] }),
          { status: 200 },
        );
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const { env } = createMockEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test_token" });
    await worker.scheduled(createScheduledController("7,37 * * * *"), env);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2][0]).toBe(
      "https://api.github.com/repos/yunyun-page/maple-patch-core/actions/workflows/sync-test.yml/dispatches",
    );
    const parsed = JSON.parse(String(logSpy.mock.calls[0][0]));
    expect(parsed).toMatchObject({
      cron: "7,37 * * * *",
      workflow: "sync-test.yml",
      activeRunCheck: "none",
      dispatchStatus: 204,
      outcome: "dispatched",
    });
  });

  it("skips dispatch when an in_progress run already exists", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({ total_count: 1, workflow_runs: [{ id: 101 }] }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const { env } = createMockEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test_token" });
    await worker.scheduled(createScheduledController("17,47 * * * *"), env);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(logSpy.mock.calls[0][0]));
    expect(parsed).toMatchObject({
      cron: "17,47 * * * *",
      workflow: "sync-live.yml",
      activeRunCheck: "active_in_progress",
      activeRunStatus: 200,
      dispatchStatus: null,
      outcome: "skipped_active_run",
    });
  });

  it("skips dispatch when a queued run already exists", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("status=in_progress")) {
        return new Response(
          JSON.stringify({ total_count: 0, workflow_runs: [] }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ total_count: 1, workflow_runs: [{ id: 202 }] }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const { env } = createMockEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test_token" });
    await worker.scheduled(createScheduledController("7,37 * * * *"), env);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const parsed = JSON.parse(String(logSpy.mock.calls[0][0]));
    expect(parsed).toMatchObject({
      cron: "7,37 * * * *",
      workflow: "sync-test.yml",
      activeRunCheck: "active_queued",
      activeRunStatus: 200,
      dispatchStatus: null,
      outcome: "skipped_active_run",
    });
  });

  it("fails loudly with noRetry when GITHUB_DISPATCH_TOKEN is missing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const controller = createScheduledController("17,47 * * * *");

    const { env } = createMockEnv();
    await expect(worker.scheduled(controller, env)).rejects.toThrow(
      "GITHUB_DISPATCH_TOKEN",
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(controller.noRetry).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(errorSpy.mock.calls[0][0]));
    expect(parsed).toMatchObject({
      cron: "17,47 * * * *",
      workflow: "sync-live.yml",
      activeRunCheck: "skipped",
      dispatchStatus: null,
      outcome: "missing_token",
    });
  });

  it("logs warning and skips unknown cron expressions", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { env } = createMockEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test_token" });
    await expect(
      worker.scheduled(createScheduledController("0 * * * *"), env),
    ).resolves.toBeUndefined();

    expect(fetchMock).not.toHaveBeenCalled();
    const parsed = JSON.parse(String(warnSpy.mock.calls[0][0]));
    expect(parsed).toMatchObject({
      cron: "0 * * * *",
      workflow: null,
      activeRunCheck: "skipped",
      outcome: "unknown_cron",
    });
  });

  it("handles non-2xx GitHub active-run check responses without throwing or dispatching", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response("Bad credentials", { status: 401 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { env } = createMockEnv({ GITHUB_DISPATCH_TOKEN: "ghp_expired" });
    await expect(
      worker.scheduled(createScheduledController("17,47 * * * *"), env),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(errorSpy.mock.calls[0][0]));
    expect(parsed).toMatchObject({
      cron: "17,47 * * * *",
      workflow: "sync-live.yml",
      activeRunCheck: "error",
      activeRunStatus: 401,
      dispatchStatus: null,
      outcome: "active_check_failed",
    });
  });

  it("handles GitHub 5xx dispatch responses without throwing", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/runs?")) {
        return new Response(
          JSON.stringify({ total_count: 0, workflow_runs: [] }),
          { status: 200 },
        );
      }
      return new Response("Service Unavailable", { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { env } = createMockEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test_token" });
    await expect(
      worker.scheduled(createScheduledController("17,47 * * * *"), env),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const parsed = JSON.parse(String(errorSpy.mock.calls[0][0]));
    expect(parsed).toMatchObject({
      cron: "17,47 * * * *",
      workflow: "sync-live.yml",
      activeRunCheck: "none",
      activeRunStatus: 200,
      dispatchStatus: 503,
      outcome: "dispatch_failed",
    });
  });

  it("catches unexpected network errors without unhandled rejections", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("network down");
    });
    vi.stubGlobal("fetch", fetchMock);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { env } = createMockEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test_token" });
    await expect(
      worker.scheduled(createScheduledController("7,37 * * * *"), env),
    ).resolves.toBeUndefined();

    const parsed = JSON.parse(String(errorSpy.mock.calls[0][0]));
    expect(parsed).toMatchObject({
      cron: "7,37 * * * *",
      workflow: "sync-test.yml",
      activeRunCheck: "error",
      dispatchStatus: null,
      outcome: "error",
      error: "network down",
    });
  });
});
