import { describe, expect, it } from "vitest";
import { GameMaintenanceError } from "@/pipeline/fetcher";
import {
  assertNoItemCountRegression,
  evaluateCloudflareBlockFailure,
  evaluateCloudflareRecovery,
  evaluateMaintenanceFailure,
  normalizeCloudflareBlockState,
  normalizeMaintenanceState,
  parseArgs,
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
