import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  evaluateLiveVerification,
  type LiveVerificationInput,
} from "@/lib/verifyLive";

const { execFileMock } = vi.hoisted(() => ({
  execFileMock: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  execFile: execFileMock,
}));

import {
  buildIdCoversExpectedSha,
  parseBuildIdFromVersionJson,
} from "../scripts/verify-live";

const SHA = "bdbb2966e88f68f2248db8d19a9c6e6511e7b11c";
const NEWER_SHA = "9999999999999999999999999999999999999999";
const OLDER_SHA = "084ccc9cc6395802bd1680e69e785169d8b80115";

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

describe("buildIdCoversExpectedSha", () => {
  beforeEach(() => {
    execFileMock.mockReset();
    execFileMock.mockImplementation(
      (
        _file: string,
        _args: string[],
        _options: unknown,
        callback: (err: Error | null, stdout?: string, stderr?: string) => void,
      ) => {
        callback(null, "", "");
      },
    );
  });

  it.each(["--help", "--all", "-a", "-1234567"])(
    "rejects leading-dash buildId (%s) without invoking git",
    async (maliciousBuildId) => {
      await expect(
        buildIdCoversExpectedSha(SHA, maliciousBuildId),
      ).resolves.toBeNull();
      await expect(
        buildIdCoversExpectedSha(maliciousBuildId, maliciousBuildId),
      ).resolves.toBeNull();
      expect(execFileMock).not.toHaveBeenCalled();
    },
  );

  it.each(["--help", "--all", "-a"])(
    "rejects leading-dash expectedSha (%s) without invoking git",
    async (maliciousExpectedSha) => {
      await expect(
        buildIdCoversExpectedSha(maliciousExpectedSha, SHA),
      ).resolves.toBeNull();
      expect(execFileMock).not.toHaveBeenCalled();
    },
  );

  it.each(["not-a-sha", "HEAD", "origin/main", "zzzzzzz", "123456", "a".repeat(41)])(
    "rejects non-hex or out-of-range buildId (%s) without invoking git",
    async (invalidBuildId) => {
      await expect(
        buildIdCoversExpectedSha(SHA, invalidBuildId),
      ).resolves.toBeNull();
      expect(execFileMock).not.toHaveBeenCalled();
    },
  );

  it.each([String(Date.now()), "1712345678901", "1712345678"])(
    "returns null for numeric timestamp fallback buildId (%s) without invoking git",
    async (timestampBuildId) => {
      await expect(
        buildIdCoversExpectedSha(SHA, timestampBuildId),
      ).resolves.toBeNull();
      expect(execFileMock).not.toHaveBeenCalled();
    },
  );

  it("returns true immediately when valid SHAs match exactly", async () => {
    await expect(buildIdCoversExpectedSha(SHA, SHA)).resolves.toBe(true);
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("passes -- before positional commit arguments when checking ancestry", async () => {
    await expect(buildIdCoversExpectedSha(SHA, NEWER_SHA)).resolves.toBe(true);

    expect(execFileMock).toHaveBeenCalledTimes(2);
    expect(execFileMock.mock.calls[0]?.slice(0, 2)).toEqual([
      "git",
      ["fetch", "--no-tags", "origin", "main"],
    ]);
    expect(execFileMock.mock.calls[1]?.slice(0, 2)).toEqual([
      "git",
      ["merge-base", "--is-ancestor", "--", SHA, NEWER_SHA],
    ]);
  });

  it("returns false when git merge-base exits with code 1", async () => {
    execFileMock.mockImplementation(
      (
        _file: string,
        args: string[],
        _options: unknown,
        callback: (
          err: (Error & { code?: number }) | null,
          stdout?: string,
          stderr?: string,
        ) => void,
      ) => {
        if (args[0] === "merge-base") {
          const err = new Error("not ancestor") as Error & { code?: number };
          err.code = 1;
          callback(err);
          return;
        }
        callback(null, "", "");
      },
    );

    await expect(buildIdCoversExpectedSha(SHA, OLDER_SHA)).resolves.toBe(false);
  });
});
