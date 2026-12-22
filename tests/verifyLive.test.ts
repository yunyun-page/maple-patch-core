import { describe, expect, it, vi } from "vitest";
import {
  evaluateLiveVerification,
  type LiveVerificationInput,
} from "@/lib/verifyLive";
import {
  DEFAULT_INTERVAL_SECONDS,
  DEFAULT_MAX_ATTEMPTS,
  buildIdCoversExpectedSha,
  parseBuildIdFromVersionJson,
  parseVerifyArgs,
  verifyLiveTarget,
  type GitCommandRunner,
} from "../scripts/verify-live";

const SHA = "bdbb2966e88f68f2248db8d19a9c6e6511e7b11c";
const NEWER_SHA = "9999999999999999999999999999999999999999";
const OLDER_SHA = "084ccc9cc6395802bd1680e69e785169d8b80115";

// 병렬 테스트 실행 시 타이머 지터를 감안한 넉넉한 wall-clock 상한입니다.
// 동시성 자체는 각 테스트의 maxInFlight 단언으로 검증합니다.
const MAX_ELAPSED_MS = 2_000;

const PASSING: LiveVerificationInput = {
  expectedSha: SHA,
  buildId: SHA,
  buildIdCoversExpected: true,
  server: "test",
  targetPatchId: "1.2.209-test",
  targetVersion: "1.2.209",
  targetTitle: "클라이언트 1.2.209 테스트월드 릴리즈",
  patchPageStatus: 200,
  patchPageHtml:
    "<title>v1.2.209 테섭 · 멮패치핵심</title><h1>클라이언트 1.2.209 테스트월드 릴리즈</h1>",
};

describe("evaluateLiveVerification", () => {
  it("passes when the live build is exactly the expected commit and the target page matches", () => {
    expect(evaluateLiveVerification(PASSING)).toEqual([]);
  });

  it("passes when another workflow already deployed a newer commit containing ours", () => {
    const errors = evaluateLiveVerification({
      ...PASSING,
      buildId: NEWER_SHA,
      buildIdCoversExpected: true,
    });

    expect(errors).toEqual([]);
  });

  it("passes on content checks when ancestry cannot be determined", () => {
    const errors = evaluateLiveVerification({
      ...PASSING,
      buildId: NEWER_SHA,
      buildIdCoversExpected: null,
    });

    expect(errors).toEqual([]);
  });

  it("flags a stale live build that predates the expected commit", () => {
    const errors = evaluateLiveVerification({
      ...PASSING,
      buildId: OLDER_SHA,
      buildIdCoversExpected: false,
      patchPageStatus: 404,
      patchPageHtml: "<title>404</title>",
    });

    expect(errors.some((e) => e.includes("오래된 빌드"))).toBe(true);
    expect(errors.some((e) => e.includes("404"))).toBe(true);
    expect(errors.some((e) => e.includes("제목"))).toBe(true);
  });

  it("flags a stale revision page whose title no longer matches the target patch", () => {
    const errors = evaluateLiveVerification({
      ...PASSING,
      patchPageHtml:
        "<title>v1.2.209 테섭 · 멮패치핵심</title><h1>이전 버전 제목</h1>",
    });

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("클라이언트 1.2.209 테스트월드 릴리즈");
  });

  it("flags a missing expected SHA", () => {
    const errors = evaluateLiveVerification({
      ...PASSING,
      expectedSha: "",
    });

    expect(errors).toEqual(["기대 커밋 SHA가 비어 있습니다."]);
  });
});

describe("parseBuildIdFromVersionJson", () => {
  it("returns trimmed buildId when version.json contains a non-empty string", () => {
    expect(parseBuildIdFromVersionJson(JSON.stringify({ buildId: SHA }))).toBe(
      SHA,
    );
    expect(
      parseBuildIdFromVersionJson(JSON.stringify({ buildId: `  ${SHA}  ` })),
    ).toBe(SHA);
  });

  it("returns null for non-string, empty, or malformed JSON values", () => {
    expect(parseBuildIdFromVersionJson(JSON.stringify({ buildId: "" }))).toBeNull();
    expect(parseBuildIdFromVersionJson(JSON.stringify({ buildId: "   " }))).toBeNull();
    expect(parseBuildIdFromVersionJson(JSON.stringify({ buildId: 1234567890 }))).toBeNull();
    expect(parseBuildIdFromVersionJson(JSON.stringify({ buildId: true }))).toBeNull();
    expect(parseBuildIdFromVersionJson(JSON.stringify({ buildId: null }))).toBeNull();
    expect(parseBuildIdFromVersionJson(JSON.stringify({ buildId: ["abc"] }))).toBeNull();
    expect(parseBuildIdFromVersionJson("null")).toBeNull();
    expect(parseBuildIdFromVersionJson("not-json")).toBeNull();
  });
});

function gitExitError(code: number, message = `git exited with ${code}`): Error & { code: number } {
  const err = new Error(message) as Error & { code: number };
  err.code = code;
  return err;
}

describe("buildIdCoversExpectedSha", () => {
  it("returns null without running git when expectedSha or buildId is missing", async () => {
    const runGit = vi.fn<GitCommandRunner>();

    expect(await buildIdCoversExpectedSha("", SHA, { runGit })).toBeNull();
    expect(await buildIdCoversExpectedSha(SHA, null, { runGit })).toBeNull();
    expect(runGit).not.toHaveBeenCalled();
  });

  it.each(["--help", "--all", "-a", "-1234567"])(
    "rejects leading-dash buildId (%s) without invoking git",
    async (maliciousBuildId) => {
      const runGit = vi.fn<GitCommandRunner>();

      await expect(
        buildIdCoversExpectedSha(SHA, maliciousBuildId, { runGit }),
      ).resolves.toBeNull();
      await expect(
        buildIdCoversExpectedSha(maliciousBuildId, maliciousBuildId, { runGit }),
      ).resolves.toBeNull();
      expect(runGit).not.toHaveBeenCalled();
    },
  );

  it.each(["--help", "--all", "-a"])(
    "rejects leading-dash expectedSha (%s) without invoking git",
    async (maliciousExpectedSha) => {
      const runGit = vi.fn<GitCommandRunner>();

      await expect(
        buildIdCoversExpectedSha(maliciousExpectedSha, SHA, { runGit }),
      ).resolves.toBeNull();
      expect(runGit).not.toHaveBeenCalled();
    },
  );

  it.each(["not-a-sha", "HEAD", "origin/main", "zzzzzzz", "123456", "a".repeat(41)])(
    "rejects non-hex or out-of-range buildId (%s) without invoking git",
    async (invalidBuildId) => {
      const runGit = vi.fn<GitCommandRunner>();

      await expect(
        buildIdCoversExpectedSha(SHA, invalidBuildId, { runGit }),
      ).resolves.toBeNull();
      expect(runGit).not.toHaveBeenCalled();
    },
  );

  it.each([String(Date.now()), "1712345678901", "1712345678"])(
    "returns null for numeric timestamp fallback buildId (%s) without invoking git",
    async (timestampBuildId) => {
      const runGit = vi.fn<GitCommandRunner>();

      await expect(
        buildIdCoversExpectedSha(SHA, timestampBuildId, { runGit }),
      ).resolves.toBeNull();
      expect(runGit).not.toHaveBeenCalled();
    },
  );

  it("returns true immediately without running git when buildId matches expectedSha", async () => {
    const runGit = vi.fn<GitCommandRunner>();

    expect(await buildIdCoversExpectedSha(SHA, SHA, { runGit })).toBe(true);
    expect(runGit).not.toHaveBeenCalled();
  });

  it("returns true on local exit code 0 without calling git fetch", async () => {
    const runGit = vi.fn<GitCommandRunner>().mockResolvedValue({ stdout: "", stderr: "" });

    const result = await buildIdCoversExpectedSha(SHA, NEWER_SHA, { runGit });

    expect(result).toBe(true);
    expect(runGit).toHaveBeenCalledTimes(1);
    expect(runGit).toHaveBeenCalledWith(
      ["merge-base", "--is-ancestor", "--", SHA, NEWER_SHA],
      { timeout: 15_000 },
    );
  });

  it("returns false on local exit code 1 without calling git fetch", async () => {
    const runGit = vi.fn<GitCommandRunner>().mockRejectedValue(gitExitError(1));

    const result = await buildIdCoversExpectedSha(SHA, OLDER_SHA, { runGit });

    expect(result).toBe(false);
    expect(runGit).toHaveBeenCalledTimes(1);
    expect(runGit).toHaveBeenCalledWith(
      ["merge-base", "--is-ancestor", "--", SHA, OLDER_SHA],
      { timeout: 15_000 },
    );
  });

  it("fetches once on local exit code 128 and returns true if retry merge-base succeeds", async () => {
    const runGit = vi
      .fn<GitCommandRunner>()
      .mockRejectedValueOnce(gitExitError(128))
      .mockResolvedValueOnce({ stdout: "", stderr: "" })
      .mockResolvedValueOnce({ stdout: "", stderr: "" });

    const result = await buildIdCoversExpectedSha(SHA, NEWER_SHA, { runGit });

    expect(result).toBe(true);
    expect(runGit.mock.calls.map(([args]) => args)).toEqual([
      ["merge-base", "--is-ancestor", "--", SHA, NEWER_SHA],
      ["fetch", "--no-tags", "origin", "main"],
      ["merge-base", "--is-ancestor", "--", SHA, NEWER_SHA],
    ]);
  });

  it("fetches once on local exit code 128 and returns false if retry merge-base exits 1", async () => {
    const runGit = vi
      .fn<GitCommandRunner>()
      .mockRejectedValueOnce(gitExitError(128))
      .mockResolvedValueOnce({ stdout: "", stderr: "" })
      .mockRejectedValueOnce(gitExitError(1));

    const result = await buildIdCoversExpectedSha(SHA, OLDER_SHA, { runGit });

    expect(result).toBe(false);
    expect(runGit.mock.calls.map(([args]) => args)).toEqual([
      ["merge-base", "--is-ancestor", "--", SHA, OLDER_SHA],
      ["fetch", "--no-tags", "origin", "main"],
      ["merge-base", "--is-ancestor", "--", SHA, OLDER_SHA],
    ]);
  });

  it("triggers at most one fetch per missing buildId and falls back to null when commit remains missing", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchedBuildIds = new Set<string>();
    const runGit = vi.fn<GitCommandRunner>(async (args) => {
      if (args[0] === "merge-base") {
        throw gitExitError(128);
      }
      return { stdout: "", stderr: "" };
    });

    const first = await buildIdCoversExpectedSha(SHA, NEWER_SHA, {
      runGit,
      fetchedBuildIds,
    });
    const second = await buildIdCoversExpectedSha(SHA, NEWER_SHA, {
      runGit,
      fetchedBuildIds,
    });

    expect(first).toBeNull();
    expect(second).toBeNull();
    const fetchCalls = runGit.mock.calls.filter(([args]) => args[0] === "fetch");
    expect(fetchCalls).toHaveLength(1);
    warnSpy.mockRestore();
  });

  it("falls back to null and logs a warning when git fetch fails or times out", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const runGit = vi
      .fn<GitCommandRunner>()
      .mockRejectedValueOnce(gitExitError(128))
      .mockRejectedValueOnce(gitExitError(1, "fetch timed out"));

    const result = await buildIdCoversExpectedSha(SHA, NEWER_SHA, { runGit });

    expect(result).toBeNull();
    expect(runGit).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe("verifyLiveTarget", () => {
  const TARGET = {
    id: PASSING.targetPatchId,
    version: PASSING.targetVersion,
    server: PASSING.server,
    title: PASSING.targetTitle,
  };

  it("fetches /version.json and /patches/<id>/ concurrently and skips git fetch on local hits", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const httpLatencyMs = 60;
    let inFlight = 0;
    let maxInFlight = 0;
    let fetchCalls = 0;

    const fetchText = vi.fn(async (url: string) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, httpLatencyMs));
      inFlight--;

      if (url.endsWith("/version.json")) {
        return { status: 200, text: JSON.stringify({ buildId: NEWER_SHA }) };
      }
      return { status: 200, text: PASSING.patchPageHtml };
    });

    const runGit = vi.fn<GitCommandRunner>(async (args) => {
      if (args[0] === "fetch") {
        fetchCalls++;
      }
      return { stdout: "", stderr: "" };
    });

    const start = performance.now();
    const result = await verifyLiveTarget({
      baseUrl: "https://example.test",
      expectedSha: SHA,
      target: TARGET,
      fetchText,
      runGit,
      retryDelayMs: 0,
      sleep: async () => {},
    });
    const elapsedMs = performance.now() - start;

    expect(result.errors).toEqual([]);
    expect(result.attempts).toBe(1);
    expect(maxInFlight).toBe(2);
    expect(fetchCalls).toBe(0);
    // Concurrency is asserted via maxInFlight above; keep only a generous wall-clock
    // upper bound so timer jitter under parallel test runs cannot cause flakes.
    expect(elapsedMs).toBeLessThan(MAX_ELAPSED_MS);
    logSpy.mockRestore();
  });

  it("retries stale builds without spawning git fetch and fetches each attempt concurrently", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const httpLatencyMs = 40;
    let attempt = 0;
    let gitFetchCalls = 0;
    let inFlight = 0;
    let maxInFlight = 0;

    const fetchText = vi.fn(async (url: string) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, httpLatencyMs));
      inFlight--;
      if (url.endsWith("/version.json")) {
        attempt++;
        const currentBuildId = attempt < 2 ? OLDER_SHA : NEWER_SHA;
        return { status: 200, text: JSON.stringify({ buildId: currentBuildId }) };
      }
      if (attempt < 2) {
        return { status: 404, text: "<title>404</title>" };
      }
      return { status: 200, text: PASSING.patchPageHtml };
    });

    const runGit = vi.fn<GitCommandRunner>(async (args) => {
      if (args[0] === "fetch") {
        gitFetchCalls++;
        return { stdout: "", stderr: "" };
      }
      if (args[4] === OLDER_SHA) {
        throw gitExitError(1);
      }
      return { stdout: "", stderr: "" };
    });

    const start = performance.now();
    const result = await verifyLiveTarget({
      baseUrl: "https://example.test",
      expectedSha: SHA,
      target: TARGET,
      fetchText,
      runGit,
      retryDelayMs: 0,
      sleep: async () => {},
    });
    const elapsedMs = performance.now() - start;

    expect(result.errors).toEqual([]);
    expect(result.attempts).toBe(2);
    expect(maxInFlight).toBe(2);
    expect(gitFetchCalls).toBe(0);
    // Concurrency is asserted via maxInFlight above; keep only a generous wall-clock
    // upper bound so timer jitter under parallel test runs cannot cause flakes.
    expect(elapsedMs).toBeLessThan(MAX_ELAPSED_MS);
    logSpy.mockRestore();
  });

  it("fetches at most once across retries when the same missing buildId persists", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    let gitFetchCalls = 0;
    let versionCalls = 0;

    const fetchText = vi.fn(async (url: string) => {
      if (url.endsWith("/version.json")) {
        versionCalls++;
        return { status: 200, text: JSON.stringify({ buildId: NEWER_SHA }) };
      }
      // First attempt returns 404 (retryable), second attempt returns 200 with valid HTML.
      if (versionCalls === 1) {
        return { status: 404, text: "<title>404</title>" };
      }
      return { status: 200, text: PASSING.patchPageHtml };
    });

    const runGit = vi.fn<GitCommandRunner>(async (args) => {
      if (args[0] === "fetch") {
        gitFetchCalls++;
        return { stdout: "", stderr: "" };
      }
      throw gitExitError(128);
    });

    const result = await verifyLiveTarget({
      baseUrl: "https://example.test",
      expectedSha: SHA,
      target: TARGET,
      fetchText,
      runGit,
      retryDelayMs: 0,
      sleep: async () => {},
    });

    expect(result.errors).toEqual([]);
    expect(result.attempts).toBe(2);
    expect(gitFetchCalls).toBe(1);
    logSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it("ignores non-SHA buildId values from /version.json without invoking git", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const fetchText = vi.fn(async (url: string) => {
      if (url.endsWith("/version.json")) {
        return { status: 200, text: JSON.stringify({ buildId: "--help" }) };
      }
      return { status: 200, text: PASSING.patchPageHtml };
    });
    const runGit = vi.fn<GitCommandRunner>();

    const result = await verifyLiveTarget({
      baseUrl: "https://example.test",
      expectedSha: SHA,
      target: TARGET,
      fetchText,
      runGit,
      retryDelayMs: 0,
      sleep: async () => {},
    });

    expect(result.buildId).toBe("--help");
    expect(result.errors).toEqual([]);
    expect(runGit).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });

  it("retries HTTP 200 stale HTML when buildIdCoversExpectedSha returns null and passes once updated", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let htmlCalls = 0;

    const fetchText = vi.fn(async (url: string) => {
      if (url.endsWith("/version.json")) {
        // Non-SHA buildId forces buildIdCoversExpectedSha to return null.
        return { status: 200, text: JSON.stringify({ buildId: "1712345678901" }) };
      }
      htmlCalls++;
      if (htmlCalls < 3) {
        return {
          status: 200,
          text: "<title>v1.2.209 테섭 · 멮패치핵심</title><h1>이전 버전 제목</h1>",
        };
      }
      return { status: 200, text: PASSING.patchPageHtml };
    });
    const runGit = vi.fn<GitCommandRunner>();

    const result = await verifyLiveTarget({
      baseUrl: "https://example.test",
      expectedSha: SHA,
      target: TARGET,
      maxAttempts: 4,
      retryDelayMs: 0,
      fetchText,
      runGit,
      sleep: async () => {},
    });

    expect(result.errors).toEqual([]);
    expect(result.attempts).toBe(3);
    expect(runGit).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });

  it("fails immediately on attempt 1 when covers is true and HTTP 200 serves broken HTML", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const fetchText = vi.fn(async (url: string) => {
      if (url.endsWith("/version.json")) {
        return { status: 200, text: JSON.stringify({ buildId: SHA }) };
      }
      return {
        status: 200,
        text: "<title>v1.2.209 테섭 · 멮패치핵심</title><h1>깨진 제목</h1>",
      };
    });
    const runGit = vi.fn<GitCommandRunner>();
    const sleep = vi.fn(async () => {});

    const result = await verifyLiveTarget({
      baseUrl: "https://example.test",
      expectedSha: SHA,
      target: TARGET,
      maxAttempts: 13,
      retryDelayMs: 15_000,
      fetchText,
      runGit,
      sleep,
    });

    expect(result.attempts).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });

  it("passes a simulated superseded deploy updating after 65s in extended-wait mode, fails under default 30s, and fails cleanly if it never lands", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const runScenario = async (
      maxAttempts: number,
      deployLandsAtMs: number | null,
    ) => {
      let elapsedMs = 0;
      const fetchText = vi.fn(async (url: string) => {
        const landed = deployLandsAtMs !== null && elapsedMs >= deployLandsAtMs;
        if (url.endsWith("/version.json")) {
          return {
            status: 200,
            text: JSON.stringify({ buildId: landed ? NEWER_SHA : OLDER_SHA }),
          };
        }
        return landed
          ? { status: 200, text: PASSING.patchPageHtml }
          : { status: 404, text: "<title>404</title>" };
      });
      const runGit = vi.fn<GitCommandRunner>(async (args) => {
        if (args[4] === OLDER_SHA) {
          throw gitExitError(1);
        }
        return { stdout: "", stderr: "" };
      });
      const sleep = vi.fn(async (ms: number) => {
        elapsedMs += ms;
      });

      const result = await verifyLiveTarget({
        baseUrl: "https://example.test",
        expectedSha: SHA,
        target: TARGET,
        maxAttempts,
        retryDelayMs: 15_000,
        fetchText,
        runGit,
        sleep,
      });
      return { result, elapsedMs };
    };

    // Default 30s window (3 attempts x 15s) fails when superseding deploy finishes at 65s.
    const defaultRun = await runScenario(DEFAULT_MAX_ATTEMPTS, 65_000);
    expect(defaultRun.result.attempts).toBe(3);
    expect(defaultRun.result.errors.length).toBeGreaterThan(0);
    expect(defaultRun.elapsedMs).toBe(30_000);

    // Extended 180s window (13 attempts x 15s) waits through 65s and passes on attempt 6 (t=75s).
    const extendedRun = await runScenario(13, 65_000);
    expect(extendedRun.result.errors).toEqual([]);
    expect(extendedRun.result.attempts).toBe(6);
    expect(extendedRun.elapsedMs).toBe(75_000);

    // If the superseding deploy never lands, extended mode exhausts all 13 attempts (180s) and fails cleanly.
    const neverLandsRun = await runScenario(13, null);
    expect(neverLandsRun.result.attempts).toBe(13);
    expect(neverLandsRun.result.errors.length).toBeGreaterThan(0);
    expect(neverLandsRun.elapsedMs).toBe(180_000);

    logSpy.mockRestore();
  });
});

describe("parseVerifyArgs", () => {
  it("uses short default retry budget when flags are omitted", () => {
    const args = parseVerifyArgs(["--sha", SHA, "--server", "live"]);

    expect(args.maxAttempts).toBe(DEFAULT_MAX_ATTEMPTS);
    expect(args.intervalSeconds).toBe(DEFAULT_INTERVAL_SECONDS);
    expect((args.maxAttempts - 1) * args.intervalSeconds).toBe(30);
  });

  it("parses custom --max-attempts and --interval-seconds for extended wait mode", () => {
    const args = parseVerifyArgs([
      "--sha",
      SHA,
      "--server",
      "test",
      "--patch-id",
      "",
      "--max-attempts",
      "13",
      "--interval-seconds",
      "15",
    ]);

    expect(args.expectedSha).toBe(SHA);
    expect(args.server).toBe("test");
    expect(args.patchId).toBeUndefined();
    expect(args.maxAttempts).toBe(13);
    expect(args.intervalSeconds).toBe(15);
    expect((args.maxAttempts - 1) * args.intervalSeconds).toBe(180);
  });

  it.each([
    ["--max-attempts", "0"],
    ["--max-attempts", "-1"],
    ["--max-attempts", "1.5"],
    ["--max-attempts", "abc"],
    ["--max-attempts"],
    ["--max-attempts", "--server", "live"],
  ])("rejects invalid --max-attempts args (%s %s)", (...argv) => {
    expect(() => parseVerifyArgs(argv)).toThrow("--max-attempts");
  });

  it.each([
    ["--interval-seconds", "0"],
    ["--interval-seconds", "-5"],
    ["--interval-seconds", "NaN"],
    ["--interval-seconds", "Infinity"],
    ["--interval-seconds", "abc"],
    ["--interval-seconds"],
    ["--interval-seconds", "--server", "live"],
  ])("rejects invalid --interval-seconds args (%s %s)", (...argv) => {
    expect(() => parseVerifyArgs(argv)).toThrow("--interval-seconds");
  });
});
