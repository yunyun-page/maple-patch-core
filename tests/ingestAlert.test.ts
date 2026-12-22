import { describe, expect, it, vi } from "vitest";
import {
  ALERT_LABEL,
  getServerMarker,
  runIngestAlert,
} from "../scripts/ingest-alert";

describe("ingest-alert GitHub Issue lifecycle and webhook", () => {
  it("opens one new ingest-alert issue on cap breach and sends optional webhook with redacted secrets", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ url, method, body });

      if (method === "GET" && url.includes("/issues?")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/issues")) {
        return new Response(
          JSON.stringify({
            number: 42,
            title: (body as { title: string }).title,
            html_url: "https://github.com/yunyun-page/maple-patch-core/issues/42",
          }),
          { status: 201 },
        );
      }
      if (url === "https://hooks.example.com/alerts") {
        return new Response("ok", { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    const result = await runIngestAlert({
      ingestStatus: "failed",
      alertNeeded: true,
      server: "test",
      errorType: "cloudflare_403",
      reason: "elapsed_cap",
      consecutiveCount: 2,
      firstAt: "2026-12-20T00:00:00.000Z",
      elapsedMinutes: 300,
      message: "failed via http://user:secretpass@proxy.example.com:8080 (403)",
      repo: "yunyun-page/maple-patch-core",
      token: "ghs_test_token",
      runId: "49894416537",
      webhookUrl: "https://hooks.example.com/alerts",
      fetchImpl: mockFetch,
    });

    expect(result).toEqual({
      action: "created",
      issueNumbers: [42],
      webhookSent: true,
    });

    const createReq = requests.find(
      (r) => r.method === "POST" && r.url.endsWith("/issues"),
    );
    expect(createReq).toBeDefined();
    const createBody = createReq!.body as {
      title: string;
      body: string;
      labels: string[];
    };
    expect(createBody.labels).toEqual([ALERT_LABEL]);
    expect(createBody.title).toContain("[ingest-alert][test]");
    expect(createBody.body).toContain(getServerMarker("test"));
    expect(createBody.body).toContain("49894416537");
    expect(createBody.body).not.toContain("secretpass");
    expect(createBody.body).toContain("[redacted-proxy]");

    const webhookReq = requests.find(
      (r) => r.url === "https://hooks.example.com/alerts",
    );
    expect(webhookReq).toBeDefined();
    expect(JSON.stringify(webhookReq!.body)).not.toContain("secretpass");
  });

  it("deduplicates by commenting on an existing open ingest-alert issue for the same server", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ url, method, body });

      if (method === "GET" && url.includes("/issues?")) {
        return new Response(
          JSON.stringify([
            {
              number: 10,
              title: "[ingest-alert][live] 본섭(live) 게임 점검/폴백 장기 지연",
              body: `${getServerMarker("live")}\nprevious body`,
              html_url: "https://github.com/yunyun-page/maple-patch-core/issues/10",
            },
            {
              number: 11,
              title: "[ingest-alert][test] 테섭(test) Cloudflare 403 크롤링 차단 지속",
              body: `${getServerMarker("test")}\nother server`,
              html_url: "https://github.com/yunyun-page/maple-patch-core/issues/11",
            },
          ]),
          { status: 200 },
        );
      }
      if (method === "POST" && url.endsWith("/issues/10/comments")) {
        return new Response(JSON.stringify({ id: 999 }), { status: 201 });
      }
      return new Response("unexpected", { status: 500 });
    });

    const result = await runIngestAlert({
      ingestStatus: "failed",
      alertNeeded: true,
      server: "live",
      errorType: "game_maintenance",
      reason: "maintenance_elapsed_cap",
      consecutiveCount: 3,
      elapsedMinutes: 365,
      message: "OPENAPI00010 maintenance",
      repo: "yunyun-page/maple-patch-core",
      token: "ghs_test_token",
      runId: "49929990828",
      fetchImpl: mockFetch,
    });

    expect(result).toEqual({
      action: "updated",
      issueNumbers: [10],
      webhookSent: false,
    });
    expect(requests.some((r) => r.method === "POST" && r.url.endsWith("/issues"))).toBe(
      false,
    );
    expect(
      requests.some((r) => r.method === "POST" && r.url.endsWith("/issues/10/comments")),
    ).toBe(true);
  });

  it("auto-closes only the recovered server's open ingest-alert issue when ingest_status is ok", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ url, method, body });

      if (method === "GET" && url.includes("/issues?")) {
        return new Response(
          JSON.stringify([
            {
              number: 10,
              title: "[ingest-alert][live] 본섭(live) 게임 점검/폴백 장기 지연",
              body: getServerMarker("live"),
            },
            {
              number: 11,
              title: "[ingest-alert][test] 테섭(test) Cloudflare 403 크롤링 차단 지속",
              body: getServerMarker("test"),
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const result = await runIngestAlert({
      ingestStatus: "ok",
      alertNeeded: false,
      server: "test",
      repo: "yunyun-page/maple-patch-core",
      token: "ghs_test_token",
      runId: "50000000001",
      fetchImpl: mockFetch,
    });

    expect(result).toEqual({
      action: "closed",
      issueNumbers: [11],
      webhookSent: false,
    });
    expect(
      requests.some((r) => r.method === "POST" && r.url.endsWith("/issues/11/comments")),
    ).toBe(true);
    const patchReq = requests.find(
      (r) => r.method === "PATCH" && r.url.endsWith("/issues/11"),
    );
    expect(patchReq?.body).toEqual({ state: "closed", state_reason: "completed" });
    // Live issue #10 must remain untouched
    expect(requests.some((r) => r.url.includes("/issues/10"))).toBe(false);
  });

  it("is a no-op when deferred without alert", async () => {
    const mockFetch = vi.fn<typeof fetch>();
    const result = await runIngestAlert({
      ingestStatus: "deferred",
      alertNeeded: false,
      server: "test",
      repo: "yunyun-page/maple-patch-core",
      token: "ghs_test_token",
      fetchImpl: mockFetch,
    });
    expect(result).toEqual({ action: "noop", issueNumbers: [], webhookSent: false });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
