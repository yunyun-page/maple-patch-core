import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  comparePatchRecency,
  resolvePatchLifecycle,
} from "@/lib/patchCycle";
import type { PatchIndexEntry } from "@/lib/schema";
import {
  GameMaintenanceError,
  fetchLivePatchNoticeWithFallback,
} from "@/pipeline/fetcher";
import { extractVersionFromTitle } from "@/pipeline/nexonApi";
import {
  acquireNoticeForIngest,
  assertNoItemCountRegression,
  assertRefinementApplied,
  evaluateCloudflareBlockFailure,
  evaluateCloudflareRecovery,
  evaluateMaintenanceFailure,
  findMatchingReferencePatch,
  normalizeCloudflareBlockState,
  normalizeMaintenanceState,
  parseArgs,
  resolvePrevComparison,
  shouldDeferForMaintenance,
  validateNoticeUrlForServer,
} from "../scripts/ingest";

describe("ingest CLI argument validation", () => {
  it("accepts well-formed version/prev/date arguments", () => {
    const args = parseArgs([
      "--latest",
      "--version",
      "1.2.421",
      "--prev",
      "1.2.420-live",
      "--date",
      "2026-11-19",
      "--server",
      "live",
    ]);
    expect(args.version).toBe("1.2.421");
    expect(args.prev).toBe("1.2.420-live");
    expect(args.publishedAt).toBe("2026-11-19");
    expect(args.dateExplicit).toBe(true);
    expect(args.noAutoPrev).toBe(false);
  });

  it("parses --no-auto-prev flag", () => {
    const args = parseArgs(["--latest", "--server", "live", "--no-auto-prev"]);
    expect(args.noAutoPrev).toBe(true);
    expect(args.prev).toBeUndefined();
  });

  it("rejects path-traversal prev ids and malformed versions/dates", () => {
    expect(() => parseArgs(["--latest", "--prev", "../secret"])).toThrow(
      /--prev/,
    );
    expect(() => parseArgs(["--latest", "--version", "1.2.421/../evil"])).toThrow(
      /--version/,
    );
    expect(() => parseArgs(["--latest", "--date", "2026-13-40"])).toThrow(
      /--date/,
    );
  });

  it("keeps manual live and test notice URLs on their matching server", () => {
    expect(() =>
      validateNoticeUrlForServer(
        "https://maplestory.nexon.com/news/update/816",
        "live",
      ),
    ).not.toThrow();
    expect(() =>
      validateNoticeUrlForServer(
        "https://maplestory.nexon.com/testworld/news/all/211",
        "test",
      ),
    ).not.toThrow();
    expect(() =>
      validateNoticeUrlForServer(
        "https://maplestory.nexon.com/news/update/816",
        "test",
      ),
    ).toThrow(/일치하지 않습니다/);
    expect(() =>
      validateNoticeUrlForServer(
        "https://maplestory.nexon.com/testworld/news/all/211",
        "live",
      ),
    ).toThrow(/일치하지 않습니다/);
    expect(() =>
      validateNoticeUrlForServer("https://example.com/news/update/816", "live"),
    ).toThrow(/maplestory\.nexon\.com/);
  });

  it("blocks severe item count regressions unless --force is set", () => {
    expect(() => assertNoItemCountRegression(34, 5, false)).toThrow(
      /항목 수 급감 감지/,
    );
    expect(() => assertNoItemCountRegression(34, 5, true)).not.toThrow();
    expect(() => assertNoItemCountRegression(34, 20, false)).not.toThrow();
    expect(() => assertNoItemCountRegression(6, 2, false)).not.toThrow();
  });

  it("blocks unrefined patches when Pass 2 is enabled unless --force is set or items is empty", () => {
    const unrefined = {
      enabled: true,
      applied: false,
      requestedModel: "gemini-3.8-flash",
      modelVersion: null,
      refinedItemCount: 0,
      fallbackReason: "남은 전체 시간 예산 부족(8s)으로 2차 보정 생략",
      usage: {},
    };
    const refined = {
      ...unrefined,
      applied: true,
      modelVersion: "gemini-3.8-flash",
      refinedItemCount: 25,
    };

    expect(() => assertRefinementApplied(unrefined, 25, false)).toThrow(
      /2차 AI 규칙 보정\(Pass 2\)이 미적용/,
    );
    expect(() => assertRefinementApplied(unrefined, 25, true)).not.toThrow();
    expect(() => assertRefinementApplied(unrefined, 0, false)).not.toThrow();
    expect(() => assertRefinementApplied(refined, 25, false)).not.toThrow();
    expect(() => assertRefinementApplied(undefined, 25, false)).not.toThrow();
  });

  it("guards large new patches against under-extraction using a matching test patch or char-count floor", () => {
    // 1.2.422-live (205,483 chars, 25 items) vs 1.2.209-test (202,135 chars, 51 items) -> 25 < ceil(51*0.5)=26
    const refTest = {
      id: "1.2.209-test",
      charCount: 202_135,
      itemCount: 51,
    };
    expect(() =>
      assertNoItemCountRegression(0, 25, false, {
        rawCharCount: 205_483,
        referencePatch: refTest,
      }),
    ).toThrow(/신규 패치 항목 수 과소 추출 감지/);
    expect(() =>
      assertNoItemCountRegression(0, 25, true, {
        rawCharCount: 205_483,
        referencePatch: refTest,
      }),
    ).not.toThrow();
    expect(() =>
      assertNoItemCountRegression(0, 26, false, {
        rawCharCount: 205_483,
        referencePatch: refTest,
      }),
    ).not.toThrow();

    // Large new patch without a matching test reference uses char-count floor (200k -> min 20)
    expect(() =>
      assertNoItemCountRegression(0, 12, false, {
        rawCharCount: 200_000,
        referencePatch: null,
      }),
    ).toThrow(/대형 신규 패치 항목 수 과소 추출 감지/);
    expect(() =>
      assertNoItemCountRegression(0, 12, true, {
        rawCharCount: 200_000,
        referencePatch: null,
      }),
    ).not.toThrow();
    expect(() =>
      assertNoItemCountRegression(0, 20, false, {
        rawCharCount: 200_000,
        referencePatch: null,
      }),
    ).not.toThrow();

    // Small new patch with zero or few items is allowed
    expect(() =>
      assertNoItemCountRegression(0, 0, false, {
        rawCharCount: 5_000,
        referencePatch: null,
      }),
    ).not.toThrow();
  });

  it("matches recent same-scale test patches for live ingestion reference checks", () => {
    const match = findMatchingReferencePatch({
      targetServer: "live",
      targetPublishedAt: "2026-12-17",
      rawCharCount: 205_483,
      candidates: [
        {
          id: "1.2.208-test",
          server: "test",
          publishedAt: "2026-10-01",
          itemCount: 40,
          charCount: 190_000,
        },
        {
          id: "1.2.209-test",
          server: "test",
          publishedAt: "2026-12-13",
          itemCount: 51,
          charCount: 202_135,
        },
        {
          id: "1.2.421-live",
          server: "live",
          publishedAt: "2026-12-15",
          itemCount: 35,
          charCount: 200_000,
        },
      ],
    });
    expect(match).toEqual({
      id: "1.2.209-test",
      charCount: 202_135,
      itemCount: 51,
    });

    // Does not match when size differs by > 35%
    expect(
      findMatchingReferencePatch({
        targetServer: "live",
        targetPublishedAt: "2026-12-17",
        rawCharCount: 50_000,
        candidates: [
          {
            id: "1.2.209-test",
            server: "test",
            publishedAt: "2026-12-13",
            itemCount: 51,
            charCount: 202_135,
          },
        ],
      }),
    ).toBeNull();

    // Does not apply to test server targets
    expect(
      findMatchingReferencePatch({
        targetServer: "test",
        targetPublishedAt: "2026-12-17",
        rawCharCount: 202_135,
        candidates: [
          {
            id: "1.2.209-test",
            server: "test",
            publishedAt: "2026-12-13",
            itemCount: 51,
            charCount: 202_135,
          },
        ],
      }),
    ).toBeNull();
  });

  it("defers only non-forced live --latest runs when GameMaintenanceError occurs", () => {
    const maintErr = new GameMaintenanceError(
      new Error("OPENAPI00010"),
      new Error("403"),
    );

    expect(
      shouldDeferForMaintenance(
        { server: "live", latest: true, force: false },
        maintErr,
      ),
    ).toBe(true);
    expect(
      shouldDeferForMaintenance(
        { server: "live", latest: true, force: true },
        maintErr,
      ),
    ).toBe(false);
    expect(
      shouldDeferForMaintenance(
        { server: "test", latest: true, force: false },
        maintErr,
      ),
    ).toBe(false);
    expect(
      shouldDeferForMaintenance(
        { server: "live", latest: true, force: false },
        new Error("generic failure"),
      ),
    ).toBe(false);
  });

  it("defers transient Cloudflare 403 blocks for 1st & 2nd runs, fails on 3rd, and resets on recovery", () => {
    const now = "2026-12-17T03:00:00.000Z";
    const nowMs = Date.parse(now);

    expect(normalizeCloudflareBlockState(null, nowMs)).toEqual({ count: 0 });
    expect(
      normalizeCloudflareBlockState(
        { count: 2, lastAt: "2026-12-17T01:00:00.000Z" },
        nowMs,
        12,
      ),
    ).toEqual({ count: 2, lastAt: "2026-12-17T01:00:00.000Z" });
    // 12시간 초과한 오래된 차단 이력은 만료 처리
    expect(
      normalizeCloudflareBlockState(
        { count: 2, lastAt: "2026-12-16T10:00:00.000Z" },
        nowMs,
        12,
      ),
    ).toEqual({ count: 0 });

    const autoArgs = { latest: true, force: false };
    const step1 = evaluateCloudflareBlockFailure({
      args: autoArgs,
      stateFile: "/tmp/cf.json",
      prevState: { count: 0 },
      maxConsecutiveBlocks: 3,
      nowIso: now,
    });
    expect(step1.shouldDefer).toBe(true);
    expect(step1.dirty).toBe(true);
    expect(step1.nextState.count).toBe(1);

    const step2 = evaluateCloudflareBlockFailure({
      args: autoArgs,
      stateFile: "/tmp/cf.json",
      prevState: step1.nextState,
      maxConsecutiveBlocks: 3,
      nowIso: now,
    });
    expect(step2.shouldDefer).toBe(true);
    expect(step2.nextState.count).toBe(2);

    const step3 = evaluateCloudflareBlockFailure({
      args: autoArgs,
      stateFile: "/tmp/cf.json",
      prevState: step2.nextState,
      maxConsecutiveBlocks: 3,
      nowIso: now,
    });
    expect(step3.shouldDefer).toBe(false);
    expect(step3.dirty).toBe(true);
    expect(step3.nextState.count).toBe(3);

    // --force, 비 --latest, stateFile 미설정 시 즉시 실패(유예 안 함)
    expect(
      evaluateCloudflareBlockFailure({
        args: { latest: true, force: true },
        stateFile: "/tmp/cf.json",
        prevState: { count: 0 },
      }).shouldDefer,
    ).toBe(false);
    expect(
      evaluateCloudflareBlockFailure({
        args: { latest: false, force: false },
        stateFile: "/tmp/cf.json",
        prevState: { count: 0 },
      }).shouldDefer,
    ).toBe(false);
    expect(
      evaluateCloudflareBlockFailure({
        args: autoArgs,
        stateFile: undefined,
        prevState: { count: 0 },
      }).shouldDefer,
    ).toBe(false);

    // 정상 복구 시 이전 차단 이력이 있으면 0으로 리셋(dirty=true), 원래 0이면 dirty=false
    expect(
      evaluateCloudflareRecovery({
        stateFile: "/tmp/cf.json",
        prevState: { count: 2, lastAt: now },
        nowIso: now,
      }),
    ).toEqual({ nextState: { count: 0, lastAt: now }, dirty: true });
    expect(
      evaluateCloudflareRecovery({
        stateFile: "/tmp/cf.json",
        prevState: { count: 0 },
        nowIso: now,
      }),
    ).toEqual({ nextState: { count: 0 }, dirty: false });
  });

  it("fails CloudflareBlockError once wall-clock elapsed time since firstAt reaches the cap even with fewer than 3 runs", () => {
    const autoArgs = { latest: true, force: false };
    const t0 = "2026-12-20T00:00:00.000Z";
    const t1h = "2026-12-20T01:00:00.000Z";
    const t5h = "2026-12-20T05:00:00.000Z";

    // Run 1 at T+0h -> defers and records firstAt
    const run1 = evaluateCloudflareBlockFailure({
      args: autoArgs,
      stateFile: "/tmp/cf.json",
      prevState: { count: 0 },
      maxConsecutiveBlocks: 3,
      maxDeferralHours: 2,
      nowIso: t0,
    });
    expect(run1.shouldDefer).toBe(true);
    expect(run1.nextState.count).toBe(1);
    expect(run1.nextState.firstAt).toBe(t0);
    expect(run1.elapsedMs).toBe(0);

    // Within 2-hour cap (T+1h, run 2 of 3) -> still defers
    const run2Early = evaluateCloudflareBlockFailure({
      args: autoArgs,
      stateFile: "/tmp/cf.json",
      prevState: run1.nextState,
      maxConsecutiveBlocks: 3,
      maxDeferralHours: 2,
      nowIso: t1h,
    });
    expect(run2Early.shouldDefer).toBe(true);
    expect(run2Early.nextState.firstAt).toBe(t0);
    expect(run2Early.elapsedMs).toBe(3_600_000);

    // 5-hour cron gap (T+5h, still only run 2 of 3!) -> fails immediately on elapsed cap
    const run2Late = evaluateCloudflareBlockFailure({
      args: autoArgs,
      stateFile: "/tmp/cf.json",
      prevState: run1.nextState,
      maxConsecutiveBlocks: 3,
      maxDeferralHours: 2,
      nowIso: t5h,
    });
    expect(run2Late.shouldDefer).toBe(false);
    expect(run2Late.dirty).toBe(true);
    expect(run2Late.nextState.count).toBe(2);
    expect(run2Late.nextState.firstAt).toBe(t0);
    expect(run2Late.elapsedMs).toBe(5 * 3_600_000);
    expect(run2Late.breachReason).toBe("elapsed");
  });

  it("defers live GameMaintenanceError within its 6-hour wall-clock window and fails once the cap elapses", () => {
    const maintErr = new GameMaintenanceError(
      new Error("OPENAPI00010"),
      new Error("403"),
    );
    const liveArgs = { server: "live" as const, latest: true, force: false };
    const t0 = "2026-12-20T00:00:00.000Z";
    const t3h = "2026-12-20T03:00:00.000Z";
    const t6h = "2026-12-20T06:00:00.000Z";

    // Run 1 at T+0h -> defers
    const m1 = evaluateMaintenanceFailure({
      args: liveArgs,
      err: maintErr,
      stateFile: "/tmp/cf.json",
      prevState: { count: 0 },
      maxDeferralHours: 6,
      nowIso: t0,
    });
    expect(m1.shouldDefer).toBe(true);
    expect(m1.dirty).toBe(true);
    expect(m1.nextState).toEqual({ count: 1, firstAt: t0, lastAt: t0 });

    // Run 2 at T+3h -> still defers
    const m2 = evaluateMaintenanceFailure({
      args: liveArgs,
      err: maintErr,
      stateFile: "/tmp/cf.json",
      prevState: m1.nextState,
      maxDeferralHours: 6,
      nowIso: t3h,
    });
    expect(m2.shouldDefer).toBe(true);
    expect(m2.nextState.count).toBe(2);
    expect(m2.nextState.firstAt).toBe(t0);

    // Run 3 at T+6h -> cap reached, fails!
    const m3 = evaluateMaintenanceFailure({
      args: liveArgs,
      err: maintErr,
      stateFile: "/tmp/cf.json",
      prevState: m2.nextState,
      maxDeferralHours: 6,
      nowIso: t6h,
    });
    expect(m3.shouldDefer).toBe(false);
    expect(m3.dirty).toBe(true);
    expect(m3.breachReason).toBe("elapsed");
    expect(m3.elapsedMs).toBe(6 * 3_600_000);

    // Persisted maintenance state normalizes cleanly alongside CF state and clears on recovery
    const normalized = normalizeCloudflareBlockState(
      { count: 0, maintenance: m2.nextState },
      Date.parse(t3h),
    );
    expect(normalized).toEqual({ count: 0, maintenance: m2.nextState });
    expect(
      normalizeMaintenanceState(m2.nextState, Date.parse("2026-12-21T00:00:00.000Z"), 12),
    ).toEqual({ count: 0 });

    const recovered = evaluateCloudflareRecovery({
      stateFile: "/tmp/cf.json",
      prevState: normalized,
      nowIso: t6h,
    });
    expect(recovered).toEqual({ nextState: { count: 0, lastAt: t6h }, dirty: true });
  });
});

describe("acquireNoticeForIngest two-stage live pause gate", () => {
  const activeTestWeekIndex = [
    {
      id: "1.2.210-test",
      version: "1.2.210",
      server: "test",
      title: "클라이언트 1.2.210 테스트월드 릴리즈",
      publishedAt: "2026-12-24",
      updatedAt: "2026-12-24",
      periodEnd: "2026-12-30",
      totalItems: 20,
    },
    {
      id: "1.2.422-live",
      version: "1.2.422",
      server: "live",
      title: "클라이언트 1.2.422 업데이트 안내",
      publishedAt: "2026-12-17",
      updatedAt: "2026-12-17",
      totalItems: 30,
    },
  ];

  const splitLiveNotices = [
    {
      title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
      url: "https://maplestory.nexon.com/news/update/819",
      notice_id: 819,
      date: "2026-12-17T10:00+09:00",
    },
    {
      title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠, 개선사항 및 오류 수정)",
      url: "https://maplestory.nexon.com/news/update/818",
      notice_id: 818,
      date: "2026-12-17T09:50+09:00",
    },
    {
      title: "클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)",
      url: "https://maplestory.nexon.com/news/update/817",
      notice_id: 817,
      date: "2026-12-17T09:40+09:00",
    },
  ];

  async function withTempDirs(
    fn: (dirs: { rawDir: string; patchesDir: string }) => Promise<void>,
  ) {
    const base = await mkdtemp(path.join(os.tmpdir(), "maple-ingest-test-"));
    const rawDir = path.join(base, "raw");
    const patchesDir = path.join(base, "patches");
    await import("node:fs/promises").then(async ({ mkdir }) => {
      await mkdir(rawDir, { recursive: true });
      await mkdir(patchesDir, { recursive: true });
    });
    try {
      await fn({ rawDir, patchesDir });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }

  it("drops detail requests from 3 to 0 for a 3-notice split live patch during an active testworld week", async () => {
    await withTempDirs(async ({ rawDir, patchesDir }) => {
      await writeFile(
        path.join(patchesDir, "index.json"),
        JSON.stringify(activeTestWeekIndex),
        "utf-8",
      );

      let pausedListCalls = 0;
      let pausedDetailCalls = 0;
      const pausedFetch = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith("/notice-update")) {
          pausedListCalls++;
          return new Response(
            JSON.stringify({ update_notice: splitLiveNotices }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/notice-update/detail")) {
          pausedDetailCalls++;
          throw new Error(`Regression: detail fetch ran while paused (${url})`);
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const pausedResult = await acquireNoticeForIngest({
        args: parseArgs(["--server", "live", "--latest"]),
        rawDir,
        patchesDir,
        apiKey: "valid_key",
        fetchImpl: pausedFetch,
        todayIso: "2026-12-26",
      });

      expect(pausedResult.paused).toBe(true);
      if (pausedResult.paused) {
        expect(pausedResult.patchId).toBe("1.2.422-live");
        expect(pausedResult.publishedAt).toBe("2026-12-17");
        expect(pausedResult.activeTestPatch?.id).toBe("1.2.210-test");
      }
      expect(pausedListCalls).toBe(1);
      expect(pausedDetailCalls).toBe(0);

      // Compare with forced (unpaused) run on the same 3-notice split patch: 1 list + 3 details
      let forcedListCalls = 0;
      let forcedDetailCalls = 0;
      const forcedFetch = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith("/notice-update")) {
          forcedListCalls++;
          return new Response(
            JSON.stringify({ update_notice: splitLiveNotices }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        forcedDetailCalls++;
        const id = Number(new URL(url).searchParams.get("notice_id"));
        const item = splitLiveNotices.find((n) => n.notice_id === id)!;
        return new Response(
          JSON.stringify({
            title: item.title,
            url: item.url,
            contents: `<div class="se-contents"><p>본문 ${id}</p></div>`,
            date: item.date,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const forcedResult = await acquireNoticeForIngest({
        args: parseArgs(["--server", "live", "--latest", "--force"]),
        rawDir,
        patchesDir,
        apiKey: "valid_key",
        fetchImpl: forcedFetch,
        todayIso: "2026-12-26",
      });

      expect(forcedResult.paused).toBe(false);
      expect(forcedListCalls).toBe(1);
      expect(forcedDetailCalls).toBe(3);
    });
  });

  it("pauses with 0 detail requests during API-to-crawl fallback when local meta provides publishedAt", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await withTempDirs(async ({ rawDir, patchesDir }) => {
        await writeFile(
          path.join(patchesDir, "index.json"),
          JSON.stringify(activeTestWeekIndex),
          "utf-8",
        );
        await writeFile(
          path.join(rawDir, "1.2.422-live.meta.json"),
          JSON.stringify({ patchId: "1.2.422-live", publishedAt: "2026-12-17" }),
          "utf-8",
        );

        const listHtml = `
          <ul>
            <li><a href="/news/update/819">클라이언트 1.2.422 업데이트 안내 (이벤트)</a></li>
            <li><a href="/news/update/818">클라이언트 1.2.422 업데이트 안내 (컨텐츠)</a></li>
            <li><a href="/news/update/817">클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)</a></li>
          </ul>
        `;
        let crawlListCalls = 0;
        let detailCalls = 0;
        const mockFetch = vi.fn<typeof fetch>(async (input) => {
          const url = String(input);
          if (url.includes("open.api.nexon.com")) {
            return new Response("Too Many Requests", { status: 429 });
          }
          if (url.endsWith("/News/Update")) {
            crawlListCalls++;
            return new Response(listHtml, { status: 200 });
          }
          detailCalls++;
          throw new Error(`Regression: detail page crawled while paused (${url})`);
        });

        const result = await acquireNoticeForIngest({
          args: parseArgs(["--server", "live", "--latest"]),
          rawDir,
          patchesDir,
          apiKey: "rate_limited_key",
          fetchImpl: mockFetch,
          todayIso: "2026-12-26",
        });

        expect(result.paused).toBe(true);
        if (result.paused) {
          expect(result.patchId).toBe("1.2.422-live");
          expect(result.publishedAt).toBe("2026-12-17");
        }
        expect(crawlListCalls).toBe(1);
        expect(detailCalls).toBe(0);
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("falls through to detail loading when HTML crawl fallback encounters an unseen patch without list date or local meta", async () => {
    await withTempDirs(async ({ rawDir, patchesDir }) => {
      await writeFile(
        path.join(patchesDir, "index.json"),
        JSON.stringify(activeTestWeekIndex),
        "utf-8",
      );

      const listHtml = `
        <ul>
          <li><a href="/news/update/820">클라이언트 1.2.423 업데이트 안내</a></li>
        </ul>
      `;
      let detailCalls = 0;
      const mockFetch = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith("/News/Update")) {
          return new Response(listHtml, { status: 200 });
        }
        detailCalls++;
        return new Response(
          `<div class="contents_wrap"><div class="qs_info_wrap"><p>2026.12.31</p></div><h1 class="qs_title">클라이언트 1.2.423 업데이트 안내</h1><div class="new_board_con"><p>신규 본섭 본문</p></div></div>`,
          { status: 200 },
        );
      });

      const result = await acquireNoticeForIngest({
        args: parseArgs(["--server", "live", "--latest", "--crawl"]),
        rawDir,
        patchesDir,
        fetchImpl: mockFetch,
        todayIso: "2026-12-26",
      });

      expect(result.paused).toBe(false);
      expect(detailCalls).toBe(1);
      if (!result.paused) {
        expect(result.fetched.publishedAt).toBe("2026-12-31");
        expect(result.fetched.bodyText).toContain("신규 본섭 본문");
      }
    });
  });

  it("loads all split details in 1 list + N detail requests when a new live patch has publishedAt >= activeTest.publishedAt", async () => {
    await withTempDirs(async ({ rawDir, patchesDir }) => {
      await writeFile(
        path.join(patchesDir, "index.json"),
        JSON.stringify(activeTestWeekIndex),
        "utf-8",
      );

      const newLiveNotices = [
        {
          title: "클라이언트 1.2.423 업데이트 안내 (이벤트)",
          url: "https://maplestory.nexon.com/news/update/822",
          notice_id: 822,
          date: "2026-12-31T10:00+09:00",
        },
        {
          title: "클라이언트 1.2.423 업데이트 안내 (컨텐츠)",
          url: "https://maplestory.nexon.com/news/update/821",
          notice_id: 821,
          date: "2026-12-31T09:50+09:00",
        },
        {
          title: "클라이언트 1.2.423 업데이트 안내 (직업)",
          url: "https://maplestory.nexon.com/news/update/820",
          notice_id: 820,
          date: "2026-12-31T09:40+09:00",
        },
      ];

      const makeFetch = () => {
        const urls: string[] = [];
        const fn = vi.fn<typeof fetch>(async (input) => {
          const url = String(input);
          urls.push(url);
          if (url.endsWith("/notice-update")) {
            return new Response(
              JSON.stringify({ update_notice: newLiveNotices }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          const id = Number(new URL(url).searchParams.get("notice_id"));
          const item = newLiveNotices.find((n) => n.notice_id === id)!;
          return new Response(
            JSON.stringify({
              title: item.title,
              url: item.url,
              contents: `<div class="se-contents"><p>신규 본문 ${id}</p></div>`,
              date: item.date,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        });
        return { fn, urls };
      };

      const staged = makeFetch();
      const result = await acquireNoticeForIngest({
        args: parseArgs(["--server", "live", "--latest"]),
        rawDir,
        patchesDir,
        apiKey: "valid_key",
        fetchImpl: staged.fn,
        todayIso: "2026-12-31",
      });

      expect(result.paused).toBe(false);
      expect(staged.urls.filter((u) => u.endsWith("/notice-update"))).toHaveLength(1);
      expect(staged.urls.filter((u) => u.includes("/notice-update/detail"))).toHaveLength(3);

      const baseline = makeFetch();
      const expected = await fetchLivePatchNoticeWithFallback({
        latest: true,
        apiKey: "valid_key",
        fetchImpl: baseline.fn,
      });

      if (!result.paused) {
        expect({ ...result.fetched, fetchedAt: "" }).toEqual({
          ...expected,
          fetchedAt: "",
        });
      }
    });
  });
});

describe("ingest previous-version comparison resolution", () => {
  const makeEntry = (
    id: string,
    server: "live" | "test",
    publishedAt: string,
    periodEnd?: string,
  ): PatchIndexEntry => ({
    id,
    version: id.replace(/-(live|test)$/, ""),
    server,
    title: id,
    publishedAt,
    updatedAt: publishedAt,
    ...(periodEnd ? { periodEnd } : {}),
    totalItems: 10,
  });

  it("auto-resolves preceding testworld patch for live runs when raw snapshot exists", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "maple-ingest-prev-"));
    try {
      await writeFile(
        path.join(tmpDir, "1.2.209-test.txt"),
        "testworld raw snapshot",
        "utf-8",
      );
      const entries = [
        makeEntry("1.2.421-live", "live", "2026-11-19"),
        makeEntry("1.2.209-test", "test", "2026-12-13", "2026-12-17"),
      ];

      const resolved = await resolvePrevComparison({
        server: "live",
        patchId: "1.2.422-live",
        publishedAt: "2026-12-17",
        noAutoPrev: false,
        isSelfRevision: false,
        existingEntries: entries,
        rawDir: tmpDir,
        rawPath: path.join(tmpDir, "1.2.422-live.txt"),
      });

      expect(resolved).toEqual({
        prevRawText: "testworld raw snapshot",
        previousVersionId: "1.2.209-test",
        targetId: "1.2.209-test",
        source: "auto-testworld",
      });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("prioritizes explicit --prev over auto-testworld and self-revision", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "maple-ingest-prev-"));
    try {
      await writeFile(
        path.join(tmpDir, "1.2.208-test.txt"),
        "explicit prev raw",
        "utf-8",
      );
      await writeFile(
        path.join(tmpDir, "1.2.209-test.txt"),
        "auto test raw",
        "utf-8",
      );
      await writeFile(
        path.join(tmpDir, "1.2.422-live.txt"),
        "self live raw",
        "utf-8",
      );
      const entries = [
        makeEntry("1.2.421-live", "live", "2026-11-19"),
        makeEntry("1.2.209-test", "test", "2026-12-13"),
      ];

      const resolved = await resolvePrevComparison({
        server: "live",
        patchId: "1.2.422-live",
        publishedAt: "2026-12-17",
        explicitPrev: "1.2.208-test",
        noAutoPrev: true,
        isSelfRevision: true,
        existingEntries: entries,
        rawDir: tmpDir,
        rawPath: path.join(tmpDir, "1.2.422-live.txt"),
      });

      expect(resolved).toEqual({
        prevRawText: "explicit prev raw",
        previousVersionId: "1.2.208-test",
        targetId: "1.2.208-test",
        source: "explicit",
      });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves self-revision diffing against data/raw/<patchId>.txt when an existing live patch changes hash", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "maple-ingest-prev-"));
    try {
      await writeFile(
        path.join(tmpDir, "1.2.209-test.txt"),
        "testworld raw",
        "utf-8",
      );
      await writeFile(
        path.join(tmpDir, "1.2.422-live.txt"),
        "prior live raw",
        "utf-8",
      );
      const entries = [
        makeEntry("1.2.422-live", "live", "2026-12-17"),
        makeEntry("1.2.209-test", "test", "2026-12-13"),
        makeEntry("1.2.421-live", "live", "2026-11-19"),
      ];

      const resolved = await resolvePrevComparison({
        server: "live",
        patchId: "1.2.422-live",
        publishedAt: "2026-12-17",
        noAutoPrev: false,
        isSelfRevision: true,
        existingEntries: entries,
        rawDir: tmpDir,
        rawPath: path.join(tmpDir, "1.2.422-live.txt"),
      });

      expect(resolved).toEqual({
        prevRawText: "prior live raw",
        previousVersionId: null,
        targetId: "1.2.422-live",
        source: "self-revision",
      });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("falls back safely to none when the preceding testworld raw file is missing", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "maple-ingest-prev-"));
    try {
      const entries = [
        makeEntry("1.2.421-live", "live", "2026-11-19"),
        makeEntry("1.2.209-test", "test", "2026-12-13"),
      ];

      const resolved = await resolvePrevComparison({
        server: "live",
        patchId: "1.2.422-live",
        publishedAt: "2026-12-17",
        noAutoPrev: false,
        isSelfRevision: false,
        existingEntries: entries,
        rawDir: tmpDir,
        rawPath: path.join(tmpDir, "1.2.422-live.txt"),
      });

      expect(resolved).toEqual({
        prevRawText: null,
        previousVersionId: null,
        targetId: null,
        source: "none",
      });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("skips automatic testworld pairing when --no-auto-prev is set or server is test", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "maple-ingest-prev-"));
    try {
      await writeFile(
        path.join(tmpDir, "1.2.209-test.txt"),
        "testworld raw",
        "utf-8",
      );
      const entries = [
        makeEntry("1.2.421-live", "live", "2026-11-19"),
        makeEntry("1.2.209-test", "test", "2026-12-13"),
      ];

      const optOut = await resolvePrevComparison({
        server: "live",
        patchId: "1.2.422-live",
        publishedAt: "2026-12-17",
        noAutoPrev: true,
        isSelfRevision: false,
        existingEntries: entries,
        rawDir: tmpDir,
        rawPath: path.join(tmpDir, "1.2.422-live.txt"),
      });
      expect(optOut).toEqual({
        prevRawText: null,
        previousVersionId: null,
        targetId: null,
        source: "none",
      });

      const testRun = await resolvePrevComparison({
        server: "test",
        patchId: "1.2.210-test",
        publishedAt: "2026-12-20",
        noAutoPrev: false,
        isSelfRevision: false,
        existingEntries: entries,
        rawDir: tmpDir,
        rawPath: path.join(tmpDir, "1.2.210-test.txt"),
      });
      expect(testRun).toEqual({
        prevRawText: null,
        previousVersionId: null,
        targetId: null,
        source: "none",
      });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("base-version unification for minor hotfix ingestion", () => {
  async function withTempDirs(
    fn: (dirs: { rawDir: string; patchesDir: string }) => Promise<void>,
  ) {
    const base = await mkdtemp(path.join(os.tmpdir(), "maple-ingest-minor-"));
    const rawDir = path.join(base, "raw");
    const patchesDir = path.join(base, "patches");
    await import("node:fs/promises").then(async ({ mkdir }) => {
      await mkdir(rawDir, { recursive: true });
      await mkdir(patchesDir, { recursive: true });
    });
    try {
      await fn({ rawDir, patchesDir });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }

  it("loads preserved 1.2.209 sibling notices from 1.2.209-test.meta.json when a 1.2.209(2) hotfix arrives on testworld", async () => {
    await withTempDirs(async ({ rawDir, patchesDir }) => {
      await writeFile(
        path.join(rawDir, "1.2.209-test.meta.json"),
        JSON.stringify({
          patchId: "1.2.209-test",
          publishedAt: "2026-12-12",
          sourceNotices: [
            {
              title: "수정 클라이언트 1.2.209 릴리즈(이벤트)",
              url: "https://maplestory.nexon.com/testworld/news/all/211",
            },
            {
              title: "클라이언트 1.2.209 릴리즈(메카닉 리마스터)",
              url: "https://maplestory.nexon.com/testworld/news/all/209",
            },
          ],
        }),
        "utf-8",
      );

      const listHtml = `
        <div class="test_world_list01">
          <ul>
            <li><a href="/testworld/news/all/214">[패치완료] 12/15(화) ver1.2.209(2) 패치</a></li>
            <li><a href="/testworld/news/all/211">수정 클라이언트 1.2.209 릴리즈(이벤트)</a></li>
          </ul>
        </div>
      `;
      const mockFetch = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith("/testworld/main")) {
          return new Response(listHtml, { status: 200 });
        }
        const id = url.split("/").at(-1);
        const dateStr = id === "214" ? "2026.12.15" : "2026.12.12";
        return new Response(
          `<div class="contents_wrap"><div class="qs_info_wrap"><p class="last">${dateStr}</p></div><div class="new_board_con"><h1>클라이언트 1.2.209</h1><p>본문 ${id}</p></div></div>`,
          { status: 200 },
        );
      });

      const acquired = await acquireNoticeForIngest({
        args: parseArgs(["--server", "test", "--latest"]),
        rawDir,
        patchesDir,
        fetchImpl: mockFetch,
      });

      expect(acquired.paused).toBe(false);
      if (!acquired.paused) {
        const resolvedVersion = extractVersionFromTitle(acquired.fetched.title);
        expect(resolvedVersion).toBe("1.2.209");
        expect(`${resolvedVersion}-test`).toBe("1.2.209-test");
        expect(acquired.fetched.sourceNotices?.map((n) => n.url)).toEqual([
          "https://maplestory.nexon.com/testworld/news/all/214",
          "https://maplestory.nexon.com/testworld/news/all/211",
          "https://maplestory.nexon.com/testworld/news/all/209",
        ]);
        expect(acquired.fetched.bodyText).toContain("본문 214");
        expect(acquired.fetched.bodyText).toContain("본문 209");
      }
    });
  });

  it("resolves live 1.2.422(2) hotfix notices to 1.2.422-live for pause gating, self-revision diffing, and lifecycle ordering", async () => {
    await withTempDirs(async ({ rawDir, patchesDir }) => {
      const entries: PatchIndexEntry[] = [
        {
          id: "1.2.422-live",
          version: "1.2.422",
          server: "live",
          title: "클라이언트 1.2.422 업데이트 안내",
          publishedAt: "2026-12-17",
          updatedAt: "2026-12-17",
          totalItems: 30,
        },
        {
          id: "1.2.209-test",
          version: "1.2.209",
          server: "test",
          title: "클라이언트 1.2.209 테스트월드 릴리즈",
          publishedAt: "2026-12-12",
          updatedAt: "2026-12-15",
          periodEnd: "2026-12-17",
          totalItems: 25,
        },
      ];
      await writeFile(
        path.join(patchesDir, "index.json"),
        JSON.stringify(entries),
        "utf-8",
      );
      await writeFile(
        path.join(rawDir, "1.2.422-live.txt"),
        "prior 1.2.422 raw snapshot",
        "utf-8",
      );

      const liveNoticesWithHotfix = [
        {
          title: "클라이언트 1.2.422(2) 업데이트 안내",
          url: "https://maplestory.nexon.com/news/update/820",
          notice_id: 820,
          date: "2026-12-20T15:00+09:00",
        },
        {
          title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
          url: "https://maplestory.nexon.com/news/update/819",
          notice_id: 819,
          date: "2026-12-17T10:00+09:00",
        },
      ];
      const mockFetch = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith("/notice-update")) {
          return new Response(
            JSON.stringify({ update_notice: liveNoticesWithHotfix }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const id = Number(new URL(url).searchParams.get("notice_id"));
        const item = liveNoticesWithHotfix.find((n) => n.notice_id === id)!;
        return new Response(
          JSON.stringify({
            title: item.title,
            url: item.url,
            contents: `<div class="se-contents"><p>본문 ${id}</p></div>`,
            date: item.date,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const acquired = await acquireNoticeForIngest({
        args: parseArgs(["--server", "live", "--latest"]),
        rawDir,
        patchesDir,
        apiKey: "valid_key",
        fetchImpl: mockFetch,
        todayIso: "2026-12-20",
      });

      expect(acquired.paused).toBe(false);
      if (!acquired.paused) {
        const version = extractVersionFromTitle(acquired.fetched.title);
        expect(version).toBe("1.2.422");
        const patchId = `${version}-live`;
        expect(patchId).toBe("1.2.422-live");

        const prevComparison = await resolvePrevComparison({
          server: "live",
          patchId,
          publishedAt: "2026-12-17",
          noAutoPrev: false,
          isSelfRevision: true,
          existingEntries: entries,
          rawDir,
          rawPath: path.join(rawDir, `${patchId}.txt`),
        });
        expect(prevComparison).toEqual({
          prevRawText: "prior 1.2.422 raw snapshot",
          previousVersionId: null,
          targetId: "1.2.422-live",
          source: "self-revision",
        });

        expect(() => assertNoItemCountRegression(30, 5, false)).toThrow(
          /항목 수 급감 감지/,
        );

        const updatedEntries: PatchIndexEntry[] = entries.map((e) =>
          e.id === patchId ? { ...e, updatedAt: "2026-12-20" } : e,
        );
        const sorted = [...updatedEntries].sort(comparePatchRecency);
        expect(sorted[0].id).toBe("1.2.422-live");
        const lifecycle = resolvePatchLifecycle(
          sorted[0],
          updatedEntries,
          "2026-12-20",
        );
        expect(lifecycle.status).toBe("active");
        expect(lifecycle.isCurrentMainWeek).toBe(true);
      }
    });
  });

  it("preserves explicit manual --version CLI overrides without stripping them", () => {
    const manualArgs = parseArgs([
      "--url",
      "https://maplestory.nexon.com/news/update/820",
      "--version",
      "1.2.422.2",
      "--server",
      "live",
    ]);
    expect(manualArgs.version).toBe("1.2.422.2");

    // Without --version, single-notice minor patch titles resolve to the 3-segment base version
    expect(
      extractVersionFromTitle("클라이언트 1.2.422(2) 업데이트 안내"),
    ).toBe("1.2.422");
    expect(
      extractVersionFromTitle("[패치완료] 12/15(화) ver1.2.209(2) 패치"),
    ).toBe("1.2.209");
  });
});
