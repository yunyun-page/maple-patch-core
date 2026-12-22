import { describe, expect, it, vi } from "vitest";
import type {
  GeminiGenerateRequest,
  GeminiGenerateResponse,
  GeminiStreamChunk,
} from "@/pipeline/analyzer";
import {
  DEFAULT_GEMINI_FALLBACK_MODELS,
  DEFAULT_MAIN_MODEL,
  DEFAULT_OPENROUTER_FALLBACK_MODELS,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_OPENROUTER_REFINEMENT_TIMEOUT_MS,
  DEFAULT_OPENROUTER_REQUEST_TIMEOUT_MS,
  GeminiModelRateLimiter,
  OPENROUTER_API_URL,
  analyzePatch,
  analyzePatchWithGemini,
  analyzePatchWithOpenRouter,
  classifyGeminiError,
  computeGeminiOverloadRetryDelayMs,
  estimateGeminiTokens,
  extractGeminiRetryDelayMs,
  isOpenRouterFreeModel,
  parseJsonObjectFromLlmText,
  parseRetryAfterMs,
  rescorePatchWithGemini,
  selectGeminiModel,
  selectOpenRouterModel,
} from "@/pipeline/analyzer";
import { buildCompactPrevDiff } from "@/pipeline/prompt";

function makeValidOpenRouterPatchJson() {
  return {
    id: "wrong-id",
    version: "0.0.0",
    server: "live",
    title: "클라이언트 1.2.999 업데이트 안내",
    publishedAt: "2026-01-01",
    updatedAt: "2026-12-07",
    sourceUrl: "https://maplestory.nexon.com/news/update/999",
    previousVersionId: null,
    tldr: ["요약 1", "요약 2", "요약 3"],
    diff_from_prev: [],
    items: [
      {
        id: "item-1",
        baseScore: 70,
        categories: ["qol"],
        title: "테스트 개선 항목",
        subtitle: null,
        summary: "테스트 요약입니다.",
        details: ["세부 내용 1"],
        persona_impacts: [
          {
            group: "all",
            job: null,
            impact: "buff",
            reason: "전반적 편의성 향상",
          },
        ],
        warnings: [] as string[],
        balance_analysis: null,
        bm_cost_breakdown: null,
        cosmetic_meta: null,
        changeType: null,
        diff_from_prev: null,
      },
    ],
  };
}

describe("selectGeminiModel", () => {
  const fullChain = [DEFAULT_MAIN_MODEL, ...DEFAULT_GEMINI_FALLBACK_MODELS];

  it("routes short, long, and diff notices identically to the unified 4-model chain", () => {
    const shortRes = selectGeminiModel({
      rawText: "가".repeat(3_500),
      env: {},
    });
    const longRes = selectGeminiModel({
      rawText: "a".repeat(200_000),
      env: {},
    });
    const diffRes = selectGeminiModel({
      rawText: "짧은 수정 공지",
      prevRawText: "이전 버전 원문",
      env: {},
    });

    for (const res of [shortRes, longRes, diffRes]) {
      expect(res.model).toBe(DEFAULT_MAIN_MODEL);
      expect(res.models).toEqual(fullChain);
      expect(res.tier).toBe("main");
      expect(res.threshold).toBe(0);
    }
  });

  it("respects explicit modelOverride and custom env vars", () => {
    const overridden = selectGeminiModel({
      rawText: "짧은 공지",
      modelOverride: "gemini-3.8-flash",
      env: {},
    });
    expect(overridden.model).toBe("gemini-3.8-flash");
    expect(overridden.models).toEqual([
      "gemini-3.8-flash",
      DEFAULT_MAIN_MODEL,
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
    ]);
    expect(overridden.tier).toBe("override");

    const customFallbacks = selectGeminiModel({
      rawText: "a".repeat(20_000),
      env: { GEMINI_FALLBACK_MODELS: "fb-1, fb-2" },
    });
    expect(customFallbacks.models).toEqual([
      DEFAULT_MAIN_MODEL,
      "fb-1",
      "fb-2",
    ]);

    const customEnv = selectGeminiModel({
      rawText: "a".repeat(5_001),
      env: { GEMINI_MODEL: "custom-main" },
    });
    expect(customEnv.model).toBe("custom-main");
    expect(customEnv.models).toEqual([
      "custom-main",
      ...DEFAULT_GEMINI_FALLBACK_MODELS,
    ]);
  });
});

describe("GeminiModelRateLimiter & buildCompactPrevDiff", () => {
  it("enforces 5 RPM and 250K TPM rolling window per model", async () => {
    let clock = 1_000;
    const sleeps: number[] = [];
    const limiter = new GeminiModelRateLimiter({
      minIntervalMs: 13_000,
      maxRequestsPerWindow: 5,
      maxTokensPerWindow: 240_000,
      windowMs: 62_000,
      now: () => clock,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    const lease1 = await limiter.waitTurn("gemini-4-hydrogen", 150_000);
    expect(sleeps).toEqual([]);
    lease1.updateTokens(210_000);

    // 210K + 50K > 240K → 13초 간격이 아니라 62초 윈도우 만료까지 대기해야 함
    await limiter.waitTurn("gemini-4-hydrogen", 50_000);
    expect(sleeps).toEqual([62_000]);

    // 다른 모델은 독립 윈도우라 즉시 실행 가능
    await limiter.waitTurn("gemini-3.8-flash", 200_000);
    expect(sleeps).toEqual([62_000]);

    expect(estimateGeminiTokens("메이플스토리 패치 1.2.209")).toBeGreaterThan(5);
  });

  it("produces compact prev diff omitting unchanged lines and capping size", () => {
    const unchanged = Array.from(
      { length: 500 },
      (_, i) => `기존 동일 항목 라인 ${i}: 수치 변화 없음`,
    ).join("\n");
    const prev = `${unchanged}\n스킬 데미지 100%`;
    const next = `${unchanged}\n스킬 데미지 120%\n신규 마이너 패치 안내 추가`;

    const diff = buildCompactPrevDiff(prev, next, 5_000);
    expect(diff).toContain("+ 스킬 데미지 120%");
    expect(diff).toContain("+ 신규 마이너 패치 안내 추가");
    expect(diff).toContain("- 스킬 데미지 100%");
    expect(diff.length).toBeLessThan(1_000);
    expect(buildCompactPrevDiff(prev, prev)).toBe("");
  });
});

describe("classifyGeminiError", () => {
  function geminiError(status: number, code: string, message = "test error") {
    return Object.assign(new Error(message), { status, code });
  }

  it("classifies explicit 429 codes", () => {
    expect(classifyGeminiError(geminiError(429, "quota_exceeded"))).toBe(
      "quota_exceeded",
    );
    expect(
      classifyGeminiError(geminiError(429, "rate_limit_exceeded")),
    ).toBe("rate_limit_exceeded");
    expect(classifyGeminiError(geminiError(429, "too_many_requests"))).toBe(
      "too_many_requests",
    );
  });

  it("classifies SDK-style RESOURCE_EXHAUSTED bodies by quotaId", () => {
    const daily = Object.assign(new Error("429 RESOURCE_EXHAUSTED"), {
      status: 429,
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "Quota exceeded",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [
              {
                quotaId:
                  "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
              },
            ],
          },
        ],
      },
    });
    expect(classifyGeminiError(daily)).toBe("quota_exceeded");

    const perMinute = Object.assign(new Error("429 RESOURCE_EXHAUSTED"), {
      status: 429,
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "Quota exceeded",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [
              {
                quotaId:
                  "GenerateRequestsPerMinutePerProjectPerModel-FreeTier",
              },
            ],
          },
        ],
      },
    });
    expect(classifyGeminiError(perMinute)).toBe("rate_limit_exceeded");
  });

  it("classifies unknown 429, auth, unavailable, and transient errors", () => {
    expect(classifyGeminiError(new Error("429 RESOURCE_EXHAUSTED"))).toBe(
      "unknown_429",
    );
    expect(classifyGeminiError(geminiError(401, "authentication"))).toBe(
      "auth",
    );
    expect(
      classifyGeminiError(
        geminiError(
          400,
          "INVALID_ARGUMENT",
          "API key not valid. Please pass a valid API key.",
        ),
      ),
    ).toBe("auth");
    expect(classifyGeminiError(geminiError(404, "model_not_found"))).toBe(
      "unavailable",
    );
    expect(classifyGeminiError(geminiError(503, "service_unavailable"))).toBe(
      "overloaded",
    );
    expect(classifyGeminiError(geminiError(500, "internal"))).toBe("transient");
  });

  it("extracts retryDelay from error details", () => {
    const err = Object.assign(new Error("429"), {
      status: 429,
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.RetryInfo",
            retryDelay: "15s",
          },
        ],
      },
    });
    expect(extractGeminiRetryDelayMs(err)).toBe(15_000);
    expect(extractGeminiRetryDelayMs(new Error("boom"))).toBeNull();
  });

  it("computes 503 overload backoff from retryIndex 0 (15s → 30s → 60s) with jitter", () => {
    const noJitter = () => 0.5;
    expect(
      computeGeminiOverloadRetryDelayMs({
        baseDelayMs: 15_000,
        retryIndex: 0,
        random: noJitter,
      }),
    ).toBe(15_000);
    expect(
      computeGeminiOverloadRetryDelayMs({
        baseDelayMs: 15_000,
        retryIndex: 1,
        random: noJitter,
      }),
    ).toBe(30_000);
    expect(
      computeGeminiOverloadRetryDelayMs({
        baseDelayMs: 15_000,
        retryIndex: 2,
        random: noJitter,
      }),
    ).toBe(60_000);

    // ±20% 지터 경계: random 0 → 0.8배, random 1 → 1.2배
    expect(
      computeGeminiOverloadRetryDelayMs({
        baseDelayMs: 15_000,
        retryIndex: 0,
        random: () => 0,
      }),
    ).toBe(12_000);
    expect(
      computeGeminiOverloadRetryDelayMs({
        baseDelayMs: 15_000,
        retryIndex: 0,
        random: () => 1,
      }),
    ).toBe(18_000);
  });

  it("prefers the server retryDelay over exponential backoff and caps at 90s before jitter", () => {
    expect(
      computeGeminiOverloadRetryDelayMs({
        baseDelayMs: 15_000,
        retryIndex: 0,
        serverDelayMs: 45_000,
        random: () => 0.5,
      }),
    ).toBe(45_000);
    expect(
      computeGeminiOverloadRetryDelayMs({
        baseDelayMs: 15_000,
        retryIndex: 4,
        serverDelayMs: 200_000,
        random: () => 0.5,
      }),
    ).toBe(90_000);
    expect(
      computeGeminiOverloadRetryDelayMs({
        baseDelayMs: 0,
        retryIndex: 0,
        random: () => 0.5,
      }),
    ).toBe(0);
  });
});

describe("analyzePatchWithGemini", () => {
  const geminiBaseOptions = {
    rawText: "가".repeat(20_000),
    version: "1.2.999",
    server: "live" as const,
    sourceUrl: "https://maplestory.nexon.com/news/update/999",
    patchId: "1.2.999-live",
    publishedAt: "2026-12-07",
    apiKey: "test-gemini-key",
    retryDelayMs: 0,
  };

  function geminiError(status: number, code: string, message = "test error") {
    return Object.assign(new Error(message), { status, code });
  }

  function patchSuccess(
    req: GeminiGenerateRequest,
  ): GeminiGenerateResponse {
    return {
      text: JSON.stringify(makeValidOpenRouterPatchJson()),
      modelVersion: req.model,
      usageMetadata: {
        promptTokenCount: 100,
        candidatesTokenCount: 50,
        totalTokenCount: 150,
      },
    };
  }

  it("throws a clear error when GEMINI_API_KEY is missing", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      await expect(
        analyzePatchWithGemini({
          rawText: "테스트 공지",
          version: "1.2.999",
          server: "live",
          sourceUrl: "https://maplestory.nexon.com/news/update/999",
          patchId: "1.2.999-live",
          publishedAt: "2026-12-06",
        }),
      ).rejects.toThrow("GEMINI_API_KEY");
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });

  it("runs Pass1 on the chain head and Pass2 winner-first on the same Flash chain", async () => {
    const calls: Array<{ model: string; schemaName: string }> = [];
    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        calls.push({ model: req.model, schemaName: req.schemaName });
        if (req.schemaName === "maple_patch_refinement") {
          return {
            text: JSON.stringify({
              refinements: [
                {
                  id: "item-1",
                  categories: ["qol"],
                  baseScore: 72,
                  warnings: [],
                  changeType: null,
                  diff_from_prev: null,
                },
              ],
            }),
            modelVersion: req.model,
            usageMetadata: { totalTokenCount: 30 },
          };
        }
        return patchSuccess(req);
      },
    );

    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateImpl: impl,
    });

    expect(calls).toEqual([
      { model: DEFAULT_MAIN_MODEL, schemaName: "maple_patch_summary" },
      { model: DEFAULT_MAIN_MODEL, schemaName: "maple_patch_refinement" },
    ]);
    expect(result.llm.provider).toBe("gemini");
    expect(result.llm.requestedModel).toBe(DEFAULT_MAIN_MODEL);
    expect(result.llm.refinement?.applied).toBe(true);
    expect(result.llm.refinement?.refinedItemCount).toBe(1);
    expect(result.patch.items).toHaveLength(1);
  });

  it("falls through to the next model immediately on quota_exceeded without retrying the exhausted model", async () => {
    const calls: string[] = [];
    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        calls.push(req.model);
        if (req.model === DEFAULT_MAIN_MODEL) {
          throw geminiError(429, "quota_exceeded", "daily quota exceeded");
        }
        return patchSuccess(req);
      },
    );

    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateImpl: impl,
      enableSecondPassRefinement: false,
    });

    expect(calls).toEqual([DEFAULT_MAIN_MODEL, "gemini-3.8-flash"]);
    expect(result.llm.requestedModel).toBe("gemini-3.8-flash");
    expect(result.llm.attemptedModels).toEqual([
      DEFAULT_MAIN_MODEL,
      "gemini-3.8-flash",
    ]);
    expect(result.llm.quotaExhaustedModels).toEqual([DEFAULT_MAIN_MODEL]);
  });

  it("retries the same model on rate_limit_exceeded instead of falling through", async () => {
    const calls: string[] = [];
    let headAttempts = 0;
    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        calls.push(req.model);
        if (req.model === DEFAULT_MAIN_MODEL) {
          headAttempts++;
          if (headAttempts < 3) {
            throw geminiError(429, "rate_limit_exceeded", "per-minute limit");
          }
        }
        return patchSuccess(req);
      },
    );

    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateImpl: impl,
      enableSecondPassRefinement: false,
    });

    expect(calls).toEqual([
      DEFAULT_MAIN_MODEL,
      DEFAULT_MAIN_MODEL,
      DEFAULT_MAIN_MODEL,
    ]);
    expect(result.llm.requestedModel).toBe(DEFAULT_MAIN_MODEL);
    expect(result.llm.quotaExhaustedModels).toBeUndefined();
  });

  it("retries the same model on 503 overloaded instead of the short transient path", async () => {
    const calls: string[] = [];
    let headAttempts = 0;
    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        calls.push(req.model);
        if (req.model === DEFAULT_MAIN_MODEL) {
          headAttempts++;
          if (headAttempts < 3) {
            throw geminiError(
              503,
              "UNAVAILABLE",
              "This model is currently experiencing high demand",
            );
          }
        }
        return patchSuccess(req);
      },
    );

    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateImpl: impl,
      enableSecondPassRefinement: false,
    });

    expect(calls).toEqual([
      DEFAULT_MAIN_MODEL,
      DEFAULT_MAIN_MODEL,
      DEFAULT_MAIN_MODEL,
    ]);
    expect(result.llm.requestedModel).toBe(DEFAULT_MAIN_MODEL);
  });

  it("falls through to the next model after overload retries are exhausted", async () => {
    const calls: string[] = [];
    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        calls.push(req.model);
        if (req.model === DEFAULT_MAIN_MODEL) {
          throw geminiError(503, "UNAVAILABLE", "high demand");
        }
        return patchSuccess(req);
      },
    );

    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateImpl: impl,
      overloadMaxRetries: 1,
      enableSecondPassRefinement: false,
    });

    // 초기 1회 + 재시도 1회 후 다음 모델로 폴백
    expect(calls).toEqual([
      DEFAULT_MAIN_MODEL,
      DEFAULT_MAIN_MODEL,
      "gemini-3.8-flash",
    ]);
    expect(result.llm.requestedModel).toBe("gemini-3.8-flash");
  });

  it("keeps GEMINI_OVERLOAD_MAX_RETRIES=0 as 0 instead of overriding it with the default", async () => {
    const prev = process.env.GEMINI_OVERLOAD_MAX_RETRIES;
    process.env.GEMINI_OVERLOAD_MAX_RETRIES = "0";
    const calls: string[] = [];
    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        calls.push(req.model);
        if (req.model === DEFAULT_MAIN_MODEL) {
          throw geminiError(503, "UNAVAILABLE", "high demand");
        }
        return patchSuccess(req);
      },
    );

    try {
      const result = await analyzePatchWithGemini({
        ...geminiBaseOptions,
        geminiGenerateImpl: impl,
        enableSecondPassRefinement: false,
      });

      // 0이면 재시도 없이 즉시 다음 모델로 넘어가야 합니다.
      expect(calls).toEqual([DEFAULT_MAIN_MODEL, "gemini-3.8-flash"]);
      expect(result.llm.requestedModel).toBe("gemini-3.8-flash");
    } finally {
      if (prev === undefined) delete process.env.GEMINI_OVERLOAD_MAX_RETRIES;
      else process.env.GEMINI_OVERLOAD_MAX_RETRIES = prev;
    }
  });

  it("treats a repeated unknown 429 as quota exhaustion and falls through", async () => {
    const calls: string[] = [];
    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        calls.push(req.model);
        if (req.model === DEFAULT_MAIN_MODEL) {
          throw new Error("429 RESOURCE_EXHAUSTED");
        }
        return patchSuccess(req);
      },
    );

    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateImpl: impl,
      enableSecondPassRefinement: false,
    });

    expect(calls).toEqual([
      DEFAULT_MAIN_MODEL,
      DEFAULT_MAIN_MODEL,
      "gemini-3.8-flash",
    ]);
    expect(result.llm.quotaExhaustedModels).toEqual([DEFAULT_MAIN_MODEL]);
  });

  it("aborts immediately on auth errors without trying fallback models", async () => {
    const calls: string[] = [];
    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        calls.push(req.model);
        throw geminiError(401, "authentication", "invalid API key");
      },
    );

    await expect(
      analyzePatchWithGemini({
        ...geminiBaseOptions,
        geminiGenerateImpl: impl,
        enableSecondPassRefinement: false,
      }),
    ).rejects.toThrow("인증");

    expect(calls).toEqual([DEFAULT_MAIN_MODEL]);
  });

  it("keeps the Pass1 result when Pass2 refinement fails", async () => {
    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        if (req.schemaName === "maple_patch_refinement") {
          throw geminiError(403, "permission_denied", "refinement denied");
        }
        return patchSuccess(req);
      },
    );

    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateImpl: impl,
    });

    expect(result.llm.requestedModel).toBe(DEFAULT_MAIN_MODEL);
    expect(result.llm.refinement?.applied).toBe(false);
    expect(result.patch.items).toHaveLength(1);
  });

  it("rescorePatchWithGemini runs Pass 2 directly and updates baseScore and categories", async () => {
    const basePatch = {
      id: "1.2.999-test",
      version: "1.2.999",
      server: "test" as const,
      title: "테스트 패치",
      publishedAt: "2026-12-12",
      updatedAt: "2026-12-12",
      periodEnd: "2026-12-17",
      sourceUrl: "https://maplestory.nexon.com/testworld/news/all/211",
      previousVersionId: null,
      tldr: ["요약1", "요약2", "요약3"] as [string, string, string],
      diff_from_prev: [],
      items: [
        {
          id: "minor-bundle",
          baseScore: 75,
          categories: ["bugfix_impact" as const],
          title: "잡다한 오류 수정",
          summary: "오타 및 사운드 오류 수정",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    };

    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        expect(req.schemaName).toBe("maple_patch_refinement");
        return {
          text: JSON.stringify({
            refinements: [
              {
                id: "minor-bundle",
                categories: ["archive"],
                baseScore: 20,
                warnings: [],
                changeType: null,
                diff_from_prev: null,
              },
            ],
          }),
          modelVersion: req.model,
          usageMetadata: { totalTokenCount: 500 },
        };
      },
    );

    const rescored = await rescorePatchWithGemini(basePatch, {
      apiKey: "test-key",
      geminiGenerateImpl: impl,
      retryDelayMs: 0,
    });

    expect(impl).toHaveBeenCalledTimes(1);
    expect(rescored.patch.periodEnd).toBe("2026-12-17");
    expect(rescored.patch.items[0].categories).toEqual(["archive"]);
    expect(rescored.patch.items[0].baseScore).toBe(20);
    expect(rescored.meta.refinedItemCount).toBe(1);
  });

  it("streams Gemini chunks and assembles text, modelVersion, and final usageMetadata", async () => {
    const fullJson = JSON.stringify(makeValidOpenRouterPatchJson());
    const mid = Math.floor(fullJson.length / 2);

    const streamImpl = vi.fn(
      async (
        req: GeminiGenerateRequest,
      ): Promise<AsyncIterable<GeminiStreamChunk>> => {
        if (req.schemaName === "maple_patch_refinement") {
          const refineJson = JSON.stringify({
            refinements: [
              {
                id: "item-1",
                categories: ["qol"],
                baseScore: 74,
                warnings: [],
                changeType: null,
                diff_from_prev: null,
              },
            ],
          });
          async function* genRefine(): AsyncGenerator<GeminiStreamChunk> {
            yield { text: undefined, modelVersion: "gemini-4-hydrogen-001" };
            yield { text: refineJson.slice(0, 20) };
            yield {
              text: refineJson.slice(20),
              usageMetadata: {
                promptTokenCount: 40,
                candidatesTokenCount: 20,
                thoughtsTokenCount: 5,
                totalTokenCount: 65,
              },
            };
          }
          return genRefine();
        }

        async function* genPass1(): AsyncGenerator<GeminiStreamChunk> {
          // Thinking-only chunk (text is undefined) still counts as stream activity
          yield { text: undefined, modelVersion: "gemini-4-hydrogen-001" };
          yield { text: fullJson.slice(0, mid) };
          yield {
            text: fullJson.slice(mid),
            usageMetadata: {
              promptTokenCount: 1200,
              candidatesTokenCount: 300,
              thoughtsTokenCount: 150,
              totalTokenCount: 1650,
            },
          };
        }
        return genPass1();
      },
    );

    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateStreamImpl: streamImpl,
    });

    expect(streamImpl).toHaveBeenCalledTimes(2);
    expect(result.llm.modelVersion).toBe("gemini-4-hydrogen-001");
    expect(result.llm.usage).toEqual({
      promptTokenCount: 1200,
      candidatesTokenCount: 300,
      thoughtsTokenCount: 150,
      totalTokenCount: 1650,
    });
    expect(result.llm.refinement?.applied).toBe(true);
    expect(result.llm.refinement?.modelVersion).toBe("gemini-4-hydrogen-001");
    expect(result.llm.refinement?.usage.totalTokenCount).toBe(65);
    expect(result.patch.items[0].baseScore).toBe(74);
  });

  it("aborts early on first-chunk hang via firstTokenTimeoutMs and succeeds on retry", async () => {
    let attempts = 0;
    let firstAttemptSignalAborted = false;

    const streamImpl = vi.fn(
      async (
        req: GeminiGenerateRequest,
      ): Promise<AsyncIterable<GeminiStreamChunk>> => {
        attempts++;
        if (attempts === 1) {
          req.signal?.addEventListener("abort", () => {
            firstAttemptSignalAborted = true;
          });
          return new Promise<AsyncIterable<GeminiStreamChunk>>(() => {
            // Never resolves before first-chunk timeout
          });
        }
        async function* gen(): AsyncGenerator<GeminiStreamChunk> {
          yield {
            text: JSON.stringify(makeValidOpenRouterPatchJson()),
            modelVersion: req.model,
            usageMetadata: { totalTokenCount: 100 },
          };
        }
        return gen();
      },
    );

    const startedAt = Date.now();
    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateStreamImpl: streamImpl,
      firstTokenTimeoutMs: 40,
      idleTimeoutMs: 200,
      requestTimeoutMs: 5_000,
      enableSecondPassRefinement: false,
    });

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(attempts).toBe(2);
    expect(firstAttemptSignalAborted).toBe(true);
    expect(result.patch.items).toHaveLength(1);
  });

  it("aborts stalled mid-stream via idleTimeoutMs and succeeds on retry", async () => {
    let attempts = 0;
    const fullJson = JSON.stringify(makeValidOpenRouterPatchJson());

    const streamImpl = vi.fn(
      async (
        req: GeminiGenerateRequest,
      ): Promise<AsyncIterable<GeminiStreamChunk>> => {
        attempts++;
        if (attempts === 1) {
          async function* stalled(): AsyncGenerator<GeminiStreamChunk> {
            yield { text: fullJson.slice(0, 15), modelVersion: req.model };
            await new Promise(() => {
              // Stalls mid-stream after first chunk
            });
          }
          return stalled();
        }
        async function* ok(): AsyncGenerator<GeminiStreamChunk> {
          yield {
            text: fullJson,
            modelVersion: req.model,
            usageMetadata: { totalTokenCount: 110 },
          };
        }
        return ok();
      },
    );

    const startedAt = Date.now();
    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateStreamImpl: streamImpl,
      firstTokenTimeoutMs: 500,
      idleTimeoutMs: 40,
      requestTimeoutMs: 5_000,
      enableSecondPassRefinement: false,
    });

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(attempts).toBe(2);
    expect(result.patch.items).toHaveLength(1);
  });

  it("reserves Pass 2 budget from totalBudgetMs and clamps Pass 1 attempt timeouts to Pass 1 deadline", async () => {
    const startedAt = Date.now();
    const streamImpl = vi.fn(
      async (): Promise<AsyncIterable<GeminiStreamChunk>> => {
        return new Promise<AsyncIterable<GeminiStreamChunk>>(() => {
          // Hang forever so clamped Pass 1 deadline triggers
        });
      },
    );

    await expect(
      analyzePatchWithGemini({
        ...geminiBaseOptions,
        geminiGenerateStreamImpl: streamImpl,
        totalBudgetMs: 180,
        refinementTimeoutMs: 90,
        requestTimeoutMs: 10_000,
        firstTokenTimeoutMs: 0,
        idleTimeoutMs: 0,
        attemptsPerModel: 2,
        enableSecondPassRefinement: true,
      }),
    ).rejects.toThrow(/타임아웃|시간 예산/);

    // Pass 1 deadline should be ~90ms (180ms total - 90ms Pass 2 reserve),
    // well below totalBudgetMs (180ms) and requestTimeoutMs (10s).
    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs).toBeLessThan(165);
  });

  it("completes Pass 2 using the reserved budget window after a Pass 1 first-chunk timeout retry", async () => {
    let pass1Attempts = 0;
    const fullJson = JSON.stringify(makeValidOpenRouterPatchJson());

    const streamImpl = vi.fn(
      async (
        req: GeminiGenerateRequest,
      ): Promise<AsyncIterable<GeminiStreamChunk>> => {
        if (req.schemaName === "maple_patch_summary") {
          pass1Attempts++;
          if (pass1Attempts === 1) {
            return new Promise<AsyncIterable<GeminiStreamChunk>>(() => {
              // First attempt hangs until firstTokenTimeoutMs
            });
          }
          async function* okPass1(): AsyncGenerator<GeminiStreamChunk> {
            yield {
              text: fullJson,
              modelVersion: req.model,
              usageMetadata: { totalTokenCount: 200 },
            };
          }
          return okPass1();
        }

        async function* okPass2(): AsyncGenerator<GeminiStreamChunk> {
          yield {
            text: JSON.stringify({
              refinements: [
                {
                  id: "item-1",
                  categories: ["qol"],
                  baseScore: 77,
                  warnings: [],
                  changeType: null,
                  diff_from_prev: null,
                },
              ],
            }),
            modelVersion: req.model,
            usageMetadata: { totalTokenCount: 40 },
          };
        }
        return okPass2();
      },
    );

    const result = await analyzePatchWithGemini({
      ...geminiBaseOptions,
      geminiGenerateStreamImpl: streamImpl,
      totalBudgetMs: 400,
      refinementTimeoutMs: 150,
      firstTokenTimeoutMs: 40,
      idleTimeoutMs: 100,
      requestTimeoutMs: 5_000,
      enableSecondPassRefinement: true,
    });

    expect(pass1Attempts).toBe(2);
    expect(result.llm.refinement?.enabled).toBe(true);
    expect(result.llm.refinement?.applied).toBe(true);
    expect(result.patch.items[0].baseScore).toBe(77);
  });
});

describe("selectOpenRouterModel", () => {
  it("defaults to prioritized free fallback chain with openrouter/free last", () => {
    const res = selectOpenRouterModel({
      rawText: "테스트 공지",
      env: {},
    });

    expect(res.model).toBe("stealth/tinsel-alpha");
    expect(res.models).toEqual([
      "stealth/tinsel-alpha",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
      "nvidia/nemotron-3.5-super-vl:free",
      DEFAULT_OPENROUTER_MODEL,
    ]);
    expect(res.models?.[res.models.length - 1]).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(res.tier).toBe("free-auto");
    expect(isOpenRouterFreeModel("stealth/tinsel-alpha")).toBe(true);
    expect(isOpenRouterFreeModel(DEFAULT_OPENROUTER_MODEL)).toBe(true);
  });

  it("allows explicit :free model overrides as priority #1 followed by default fallbacks", () => {
    const res = selectOpenRouterModel({
      rawText: "테스트 공지",
      modelOverride: "particle-ai/particle-1:free",
      env: {},
    });

    expect(res.model).toBe("particle-ai/particle-1:free");
    expect(res.models).toEqual([
      "particle-ai/particle-1:free",
      ...DEFAULT_OPENROUTER_FALLBACK_MODELS,
    ]);
    expect(res.tier).toBe("override");
  });

  it("rejects paid models and openrouter/auto in free-only mode", () => {
    expect(() =>
      selectOpenRouterModel({
        rawText: "테스트 공지",
        modelOverride: "openrouter/auto",
        env: {},
      }),
    ).toThrow("무료 전용 모드");

    expect(() =>
      selectOpenRouterModel({
        rawText: "테스트 공지",
        modelOverride: "openai/gpt-4o",
        env: {},
      }),
    ).toThrow("무료 전용 모드");
  });
});

describe("analyzePatchWithOpenRouter & analyzePatch", () => {
  it("throws a clear error when OPENROUTER_API_KEY is missing", async () => {
    const prevKey = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    try {
      await expect(
        analyzePatchWithOpenRouter({
          rawText: "테스트 공지",
          version: "1.2.999",
          server: "live",
          sourceUrl: "https://maplestory.nexon.com/news/update/999",
          patchId: "1.2.999-live",
          publishedAt: "2026-12-07",
        }),
      ).rejects.toThrow("OPENROUTER_API_KEY");
    } finally {
      if (prevKey !== undefined) process.env.OPENROUTER_API_KEY = prevKey;
    }
  });

  it("sends free-only OpenRouter payload, strips fences/null optionals, and maps metadata", async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(OPENROUTER_API_URL);
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer test-or-key");

      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.model).toBe("stealth/tinsel-alpha");
      expect(body.reasoning).toEqual({ effort: "low" });
      expect(body.provider).toEqual({
        sort: "throughput",
        max_price: { prompt: 0, completion: 0 },
      });
      expect(body.stream).toBe(true);
      expect(body.stream_options).toEqual({ include_usage: true });
      expect(body.plugins).toBeUndefined();
      expect((body.response_format as { type: string }).type).toBe("json_schema");

      return new Response(
        JSON.stringify({
          model: "particle-ai/particle-1:free",
          provider: "Particle AI",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content:
                  "```json\n" +
                  JSON.stringify(makeValidOpenRouterPatchJson()) +
                  "\n```",
              },
            },
          ],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 80,
            total_tokens: 200,
            cost: 0,
            completion_tokens_details: { reasoning_tokens: 15 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatch({
      rawText: "테스트 패치노트 원문",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      updatedAt: "2026-12-03",
      provider: "openrouter",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      enableSecondPassRefinement: false,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.patch.id).toBe("1.2.999-live");
    expect(result.patch.version).toBe("1.2.999");
    expect(result.patch.updatedAt).toBe("2026-12-03");
    expect(result.patch.previousVersionId).toBeNull();
    expect(result.patch.items[0].subtitle).toBeUndefined();
    expect(result.patch.items[0].diff_from_prev).toBeNull();
    expect(result.llm.provider).toBe("openrouter");
    expect(result.llm.requestedModel).toBe("stealth/tinsel-alpha");
    expect(result.llm.modelVersion).toBe("particle-ai/particle-1:free");
    expect(result.llm.upstreamProvider).toBe("Particle AI");
    expect(result.llm.cost).toBe(0);
    expect(result.llm.usage).toEqual({
      promptTokenCount: 120,
      candidatesTokenCount: 80,
      thoughtsTokenCount: 15,
      totalTokenCount: 200,
    });
  });

  it("falls back to json_object when json_schema is unsupported (HTTP 404)", async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      callCount++;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (callCount === 1) {
        expect((body.response_format as { type: string }).type).toBe(
          "json_schema",
        );
        return new Response(
          JSON.stringify({
            error: { message: "No endpoints found that support structured_outputs" },
          }),
          { status: 404 },
        );
      }

      expect((body.response_format as { type: string }).type).toBe("json_object");
      expect(body.provider).toEqual({
        sort: "throughput",
        max_price: { prompt: 0, completion: 0 },
      });

      return new Response(
        JSON.stringify({
          model: "google/gemma-4-31b-it:free",
          provider: "Google",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify(makeValidOpenRouterPatchJson()),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      updatedAt: "2026-12-03",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      maxAttempts: 2,
      retryDelayMs: 0,
      enableSecondPassRefinement: false,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.llm.modelVersion).toBe("google/gemma-4-31b-it:free");
    expect(result.llm.routingReason).toContain("json_object");
  });

  it("retries on 429 rate-limit and empty content responses", async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response("rate limited", { status: 429 });
      }
      if (callCount === 2) {
        return new Response(
          JSON.stringify({
            model: "nvidia/nemotron-3.5-super-vl:free",
            choices: [{ finish_reason: "length", message: { content: "" } }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          model: "particle-ai/particle-1:free",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify(makeValidOpenRouterPatchJson()),
              },
            },
          ],
          usage: { prompt_tokens: 90, completion_tokens: 45, total_tokens: 135, cost: 0 },
        }),
        { status: 200 },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      updatedAt: "2026-12-03",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      maxAttempts: 3,
      retryDelayMs: 0,
      enableSecondPassRefinement: false,
    });

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(result.llm.modelVersion).toBe("particle-ai/particle-1:free");
  });

  it("injects revisionNotes into the OpenRouter user prompt when provided", async () => {
    let capturedUserPrompt = "";
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      capturedUserPrompt = body.messages[1]?.content ?? "";

      return new Response(
        JSON.stringify({
          model: "particle-ai/particle-1:free",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      revisionNotes: [
        "12/3(목) 손자국메달 이벤트 내용이 추가되었습니다.(2026년 12월 3일(목) 오전 10시 수정)",
      ],
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      enableSecondPassRefinement: false,
    });

    expect(capturedUserPrompt).toContain("[공지 내 감지된 사후 수정 안내");
    expect(capturedUserPrompt).toContain("손자국메달");
  });

  it("attaches AbortSignal timeout and falls back to json_object after a timeout error", async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      callCount++;
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (callCount === 1) {
        expect((body.response_format as { type: string }).type).toBe("json_schema");
        const timeoutErr = new Error("The operation was aborted due to timeout");
        timeoutErr.name = "TimeoutError";
        throw timeoutErr;
      }

      expect((body.response_format as { type: string }).type).toBe("json_object");
      return new Response(
        JSON.stringify({
          model: "google/gemma-4-31b-it:free",
          provider: "Google",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      updatedAt: "2026-12-03",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      maxAttempts: 2,
      retryDelayMs: 0,
      requestTimeoutMs: 5_000,
      enableSecondPassRefinement: false,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.llm.modelVersion).toBe("google/gemma-4-31b-it:free");
    expect(result.llm.routingReason).toContain("json_object");
  });

  it("runs second-pass AI rule refinement and merges categories/baseScore/warnings/diff while preserving factual fields", async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      callCount++;
      const body = JSON.parse(String(init?.body)) as {
        response_format?: { json_schema?: { name?: string } };
      };

      if (callCount === 1) {
        expect(body.response_format?.json_schema?.name).toBe("maple_patch_summary");
        const pass1 = makeValidOpenRouterPatchJson();
        pass1.items[0].categories = ["balance", "bugfix_impact"];
        pass1.items[0].baseScore = 70;
        pass1.items[0].warnings = [
          "이것은 카드 한 줄 요약에 들어가기엔 너무 긴 불필요한 설명 문장입니다.",
        ];
        return new Response(
          JSON.stringify({
            model: "nvidia/nemotron-3-ultra-550b-a55b:free",
            provider: "Nvidia",
            choices: [
              { finish_reason: "stop", message: { content: JSON.stringify(pass1) } },
            ],
            usage: { prompt_tokens: 1000, completion_tokens: 400, total_tokens: 1400, cost: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      expect(body.response_format?.json_schema?.name).toBe("maple_patch_refinement");
      return new Response(
        JSON.stringify({
          model: "google/gemma-4-26b-a4b-it:free",
          provider: "Google",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  refinements: [
                    {
                      id: "item-1",
                      categories: ["balance"],
                      baseScore: 84,
                      warnings: ["교환 불가"],
                      changeType: "modified",
                      diff_from_prev: "11/24 수정: 스킬 수치 재조정",
                    },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 300, completion_tokens: 80, total_tokens: 380, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      updatedAt: "2026-12-03",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      enableSecondPassRefinement: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    const item = result.patch.items[0];
    // Factual fields preserved from Pass 1
    expect(item.title).toBe("테스트 개선 항목");
    expect(item.summary).toBe("테스트 요약입니다.");
    expect(item.details).toEqual(["세부 내용 1"]);
    // Classification / scoring / warnings / diff refined by Pass 2
    expect(item.categories).toEqual(["balance"]);
    expect(item.baseScore).toBe(84);
    expect(item.warnings).toEqual(["교환 불가"]);
    expect(item.changeType).toBe("modified");
    expect(item.diff_from_prev).toBe("11/24 수정: 스킬 수치 재조정");
    // Refinement metadata recorded
    expect(result.llm.refinement).toMatchObject({
      enabled: true,
      applied: true,
      modelVersion: "google/gemma-4-26b-a4b-it:free",
      refinedItemCount: 1,
    });
  });

  it("falls back gracefully to first-pass result when second-pass AI refinement fails", async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            model: "nvidia/nemotron-3-ultra-550b-a55b:free",
            provider: "Nvidia",
            choices: [
              {
                finish_reason: "stop",
                message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
              },
            ],
            usage: { prompt_tokens: 500, completion_tokens: 200, total_tokens: 700, cost: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("upstream overloaded", { status: 503 });
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      refinementMaxAttempts: 1,
      enableSecondPassRefinement: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.patch.items[0].title).toBe("테스트 개선 항목");
    expect(result.patch.items[0].categories).toEqual(["qol"]);
    expect(result.llm.refinement?.enabled).toBe(true);
    expect(result.llm.refinement?.applied).toBe(false);
    expect(result.llm.refinement?.fallbackReason).toContain("503");
  });

  it("parses SSE streaming responses with keepalive comments, reasoning deltas, and final usage chunk", async () => {
    const fullJson = JSON.stringify(makeValidOpenRouterPatchJson());
    const mid = Math.floor(fullJson.length / 2);
    const sseFrames = [
      ": OPENROUTER PROCESSING\n\n",
      `data: ${JSON.stringify({
        model: "nvidia/nemotron-3-ultra-550b-a55b:free",
        provider: "Nvidia",
        choices: [{ delta: { reasoning: "analyzing patch..." } }],
      })}\n\n`,
      `data: ${JSON.stringify({
        model: "nvidia/nemotron-3-ultra-550b-a55b:free",
        choices: [{ delta: { content: fullJson.slice(0, mid) } }],
      })}\n\n`,
      `data: ${JSON.stringify({
        model: "nvidia/nemotron-3-ultra-550b-a55b:free",
        choices: [{ delta: { content: fullJson.slice(mid) }, finish_reason: "stop" }],
      })}\n\n`,
      `data: ${JSON.stringify({
        model: "nvidia/nemotron-3-ultra-550b-a55b:free",
        choices: [],
        usage: {
          prompt_tokens: 4000,
          completion_tokens: 1200,
          total_tokens: 5200,
          cost: 0,
          completion_tokens_details: { reasoning_tokens: 100 },
        },
      })}\n\n`,
      "data: [DONE]\n\n",
    ];

    const encoder = new TextEncoder();
    const mockFetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const frame of sseFrames) {
            controller.enqueue(encoder.encode(frame));
          }
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      enableSecondPassRefinement: false,
    });

    expect(result.patch.items).toHaveLength(1);
    expect(result.llm.modelVersion).toBe("nvidia/nemotron-3-ultra-550b-a55b:free");
    expect(result.llm.upstreamProvider).toBe("Nvidia");
    expect(result.llm.usage).toEqual({
      promptTokenCount: 4000,
      candidatesTokenCount: 1200,
      thoughtsTokenCount: 100,
      totalTokenCount: 5200,
    });
  });

  it("aborts early on initial-request hang (keepalive-only SSE) via firstTokenTimeoutMs and succeeds on retry", async () => {
    const encoder = new TextEncoder();
    let callCount = 0;

    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      callCount++;
      if (callCount === 1) {
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(": OPENROUTER PROCESSING\n\n"));
            const timer = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(": OPENROUTER PROCESSING\n\n"));
              } catch {
                clearInterval(timer);
              }
            }, 15);
            signal?.addEventListener("abort", () => {
              clearInterval(timer);
              controller.error(signal.reason ?? new Error("aborted"));
            });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      return new Response(
        JSON.stringify({
          model: "google/gemma-4-31b-it:free",
          provider: "Google",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const started = Date.now();
    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      maxAttempts: 2,
      retryDelayMs: 0,
      firstTokenTimeoutMs: 60,
      idleTimeoutMs: 60,
      requestTimeoutMs: 5_000,
      enableSecondPassRefinement: false,
    });

    expect(callCount).toBe(2);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(result.llm.modelVersion).toBe("google/gemma-4-31b-it:free");
  });

  it("allows slow healthy streaming longer than firstTokenTimeoutMs as long as tokens keep flowing within idleTimeoutMs", async () => {
    const encoder = new TextEncoder();
    const fullJson = JSON.stringify(makeValidOpenRouterPatchJson());
    const pieceCount = 5;
    const step = Math.ceil(fullJson.length / pieceCount);

    const mockFetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          for (let i = 0; i < pieceCount; i++) {
            await new Promise((r) => setTimeout(r, 25));
            const part = fullJson.slice(i * step, (i + 1) * step);
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  model: "nvidia/nemotron-3-ultra-550b-a55b:free",
                  choices: [{ delta: { content: part } }],
                })}\n\n`,
              ),
            );
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      maxAttempts: 1,
      retryDelayMs: 0,
      firstTokenTimeoutMs: 60,
      idleTimeoutMs: 120,
      requestTimeoutMs: 5_000,
      enableSecondPassRefinement: false,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.patch.items).toHaveLength(1);
  });

  it("aborts stalled mid-stream via idleTimeoutMs and retries", async () => {
    const encoder = new TextEncoder();
    let callCount = 0;

    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      callCount++;
      if (callCount === 1) {
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  model: "nvidia/nemotron-3-ultra-550b-a55b:free",
                  choices: [{ delta: { content: '{"id":"partial"' } }],
                })}\n\n`,
              ),
            );
            signal?.addEventListener("abort", () => {
              controller.error(signal.reason ?? new Error("aborted"));
            });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      return new Response(
        JSON.stringify({
          model: "google/gemma-4-31b-it:free",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      maxAttempts: 2,
      retryDelayMs: 0,
      firstTokenTimeoutMs: 200,
      idleTimeoutMs: 60,
      requestTimeoutMs: 5_000,
      enableSecondPassRefinement: false,
    });

    expect(callCount).toBe(2);
    expect(result.llm.modelVersion).toBe("google/gemma-4-31b-it:free");
  });

  it("paces outgoing requests with minRequestIntervalMs and parses Retry-After headers", async () => {
    expect(parseRetryAfterMs(new Headers({ "retry-after": "12" }))).toBe(12_000);
    expect(parseRetryAfterMs(new Headers())).toBeNull();

    const timestamps: number[] = [];
    let callCount = 0;
    const mockFetch = vi.fn(async () => {
      timestamps.push(Date.now());
      callCount++;
      if (callCount === 1) {
        return new Response("too many requests", {
          status: 429,
        });
      }
      return new Response(
        JSON.stringify({
          model: "particle-ai/particle-1:free",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      maxAttempts: 2,
      retryDelayMs: 0,
      rateLimitDelayMs: 40,
      minRequestIntervalMs: 40,
      enableSecondPassRefinement: false,
    });

    expect(timestamps).toHaveLength(2);
    expect(timestamps[1] - timestamps[0]).toBeGreaterThanOrEqual(30);
  });

  it("sends large notices (30,000+ chars) as a single full-context request with 10m/5m default ceilings", async () => {
    expect(DEFAULT_OPENROUTER_REQUEST_TIMEOUT_MS).toBe(600_000);
    expect(DEFAULT_OPENROUTER_REFINEMENT_TIMEOUT_MS).toBe(300_000);

    const largeRawText = "메이플스토리 대형 패치 본문 내용입니다.\n".repeat(1_500);
    expect(largeRawText.length).toBeGreaterThan(30_000);

    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          model: "nvidia/nemotron-3-ultra-550b-a55b:free",
          provider: "Nvidia",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 20_000, completion_tokens: 10_000, total_tokens: 30_000, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: largeRawText,
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      enableSecondPassRefinement: false,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.patch.items).toHaveLength(1);
  });

  it("skips second-pass refinement safely when totalBudgetMs is exhausted, preserving Pass 1 result", async () => {
    const mockFetch = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 40));
      return new Response(
        JSON.stringify({
          model: "nvidia/nemotron-3-ultra-550b-a55b:free",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      totalBudgetMs: 25,
      refinementTimeoutMs: 1_000,
      enableSecondPassRefinement: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.patch.items).toHaveLength(1);
    expect(result.llm.refinement?.enabled).toBe(true);
    expect(result.llm.refinement?.applied).toBe(false);
    expect(result.llm.refinement?.fallbackReason).toContain("예산 부족");
  });

  it("recovers JSON objects wrapped in prose or containing trailing commas via parseJsonObjectFromLlmText", () => {
    const wrapped = '요약 결과입니다:\n```json\n{"a": 1, "b": [1, 2,],}\n```\n감사합니다.';
    expect(parseJsonObjectFromLlmText(wrapped)).toEqual({ a: 1, b: [1, 2] });
  });

  it("immediately falls back to priority #2 when time-limited #1 model is retired/unavailable (HTTP 404)", async () => {
    const requestedModels: string[] = [];
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      requestedModels.push(body.model);

      if (body.model === "stealth/tinsel-alpha") {
        return new Response(
          JSON.stringify({
            error: { message: "No endpoints found for stealth/tinsel-alpha" },
          }),
          { status: 404 },
        );
      }

      return new Response(
        JSON.stringify({
          model: "nvidia/nemotron-3-ultra-550b-a55b:free",
          provider: "Nvidia",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      enableSecondPassRefinement: false,
    });

    expect(requestedModels).toEqual([
      "stealth/tinsel-alpha",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
    ]);
    expect(result.llm.requestedModel).toBe("nvidia/nemotron-3-ultra-550b-a55b:free");
    expect(result.llm.attemptedModels).toEqual([
      "stealth/tinsel-alpha",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
    ]);
  });

  it("falls back through all 4 priority models to openrouter/free last when earlier models keep failing", async () => {
    const requestedModels: string[] = [];
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      requestedModels.push(body.model);

      if (body.model === "stealth/tinsel-alpha") {
        return new Response("service unavailable", { status: 503 });
      }
      if (body.model === "nvidia/nemotron-3-ultra-550b-a55b:free") {
        return new Response("rate limited", { status: 429 });
      }
      if (body.model === "nvidia/nemotron-3.5-super-vl:free") {
        return new Response("bad gateway", { status: 502 });
      }

      return new Response(
        JSON.stringify({
          model: "google/gemma-4-31b-it:free",
          provider: "Google",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      attemptsPerModel: 2,
      enableSecondPassRefinement: false,
    });

    expect(requestedModels).toEqual([
      "stealth/tinsel-alpha",
      "stealth/tinsel-alpha",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "openrouter/free",
    ]);
    expect(result.llm.requestedModel).toBe("openrouter/free");
    expect(result.llm.attemptedModels).toEqual([
      "stealth/tinsel-alpha",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "openrouter/free",
    ]);
  });

  it("downgrades format mode json_schema -> json_object -> none on the same model when response_format is unsupported", async () => {
    const seenFormats: Array<string | undefined> = [];
    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        response_format?: { type?: string };
      };
      const fmt = body.response_format?.type;
      seenFormats.push(fmt);

      if (fmt === "json_schema") {
        return new Response(
          JSON.stringify({ error: { message: "structured_outputs not supported" } }),
          { status: 400 },
        );
      }
      if (fmt === "json_object") {
        return new Response(
          JSON.stringify({ error: { message: "response_format not supported" } }),
          { status: 400 },
        );
      }

      return new Response(
        JSON.stringify({
          model: "nvidia/nemotron-3-ultra-550b-a55b:free",
          provider: "Nvidia",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      enableSecondPassRefinement: false,
    });

    expect(seenFormats).toEqual(["json_schema", "json_object", undefined]);
    expect(result.patch.items).toHaveLength(1);
  });

  it("skips Pass-1 failed models in Pass 2 and starts Pass 2 with the Pass-1 winning model", async () => {
    const pass1Models: string[] = [];
    const pass2Models: string[] = [];

    const mockFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        model: string;
        response_format?: { json_schema?: { name?: string } };
      };
      const isPass2 = body.response_format?.json_schema?.name === "maple_patch_refinement";
      if (isPass2) {
        pass2Models.push(body.model);
        return new Response(
          JSON.stringify({
            model: body.model,
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    refinements: [
                      {
                        id: "item-1",
                        categories: ["qol"],
                        baseScore: 72,
                        warnings: [],
                        changeType: null,
                        diff_from_prev: null,
                      },
                    ],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 30, total_tokens: 80, cost: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      pass1Models.push(body.model);
      if (body.model === "stealth/tinsel-alpha") {
        return new Response(JSON.stringify({ error: { message: "Model not found" } }), {
          status: 404,
        });
      }

      return new Response(
        JSON.stringify({
          model: body.model,
          provider: "Nvidia",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(makeValidOpenRouterPatchJson()) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      enableSecondPassRefinement: true,
    });

    expect(pass1Models).toEqual([
      "stealth/tinsel-alpha",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
    ]);
    expect(pass2Models).toEqual(["nvidia/nemotron-3-ultra-550b-a55b:free"]);
    expect(result.llm.refinement?.applied).toBe(true);
    expect(result.llm.refinement?.requestedModel).toBe(
      "nvidia/nemotron-3-ultra-550b-a55b:free",
    );
  });
});

describe("authoritative metadata isolation in Pass 1", () => {
  const INERT_URL = "https://example.invalid/inert-notice";

  it("drops LLM-injected sourceNotices, updatedAt, and periodEnd in analyzePatchWithGemini", async () => {
    const injectedJson = {
      ...makeValidOpenRouterPatchJson(),
      updatedAt: "2099-12-31",
      periodEnd: "2099-12-31",
      sourceNotices: [
        { title: "Official Notice", url: INERT_URL },
        {
          title: "Spoofed Nexon Notice",
          url: "https://maplestory.nexon.com/news/update/999999",
        },
      ],
    };

    const result = await analyzePatchWithGemini({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-gemini-key",
      enableSecondPassRefinement: false,
      geminiGenerateImpl: async () => ({
        text: JSON.stringify(injectedJson),
        modelVersion: "gemini-4-hydrogen-001",
      }),
    });

    expect(result.patch.sourceNotices).toBeUndefined();
    expect(result.patch.updatedAt).toBe("2026-12-07");
    expect(result.patch.periodEnd).toBeUndefined();
  });

  it("drops LLM-injected sourceNotices, updatedAt, and periodEnd in analyzePatchWithOpenRouter", async () => {
    const injectedJson = {
      ...makeValidOpenRouterPatchJson(),
      updatedAt: "2099-12-31",
      periodEnd: "2099-12-31",
      sourceNotices: [{ title: "Official Notice", url: INERT_URL }],
    };

    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          model: "stealth/tinsel-alpha",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(injectedJson) },
            },
          ],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 50,
            total_tokens: 150,
            cost: 0,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await analyzePatchWithOpenRouter({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      apiKey: "test-or-key",
      fetchImpl: mockFetch as unknown as typeof fetch,
      retryDelayMs: 0,
      enableSecondPassRefinement: false,
    });

    expect(result.patch.sourceNotices).toBeUndefined();
    expect(result.patch.updatedAt).toBe("2026-12-07");
    expect(result.patch.periodEnd).toBeUndefined();
  });

  it("preserves authoritative options.sourceNotices on multi-notice ingests and overrides LLM output", async () => {
    const authoritativeNotices = [
      {
        title: "클라이언트 1.2.999 업데이트 안내 (이벤트)",
        url: "https://maplestory.nexon.com/news/update/999",
      },
      {
        title: "클라이언트 1.2.999 업데이트 안내 (컨텐츠)",
        url: "https://maplestory.nexon.com/news/update/998",
      },
    ];

    const injectedJson = {
      ...makeValidOpenRouterPatchJson(),
      sourceNotices: [{ title: "Injected", url: INERT_URL }],
    };

    const result = await analyzePatchWithGemini({
      rawText: "테스트 패치노트",
      version: "1.2.999",
      server: "live",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      sourceNotices: authoritativeNotices,
      patchId: "1.2.999-live",
      publishedAt: "2026-12-07",
      updatedAt: "2026-12-08",
      periodEnd: "2026-12-14",
      apiKey: "test-gemini-key",
      enableSecondPassRefinement: false,
      geminiGenerateImpl: async () => ({
        text: JSON.stringify(injectedJson),
        modelVersion: "gemini-4-hydrogen-001",
      }),
    });

    expect(result.patch.sourceNotices).toEqual(authoritativeNotices);
    expect(result.patch.updatedAt).toBe("2026-12-08");
    expect(result.patch.periodEnd).toBe("2026-12-14");
  });
});


describe("rescorePatchWithGemini persona impacts", () => {
  it("rescorePatchWithGemini passes persona_impacts to Pass 2 and merges refined persona_impacts through validator", async () => {
    const basePatch = {
      id: "1.2.999-live",
      version: "1.2.999",
      server: "live" as const,
      title: "테스트 패치",
      publishedAt: "2026-12-12",
      updatedAt: "2026-12-12",
      sourceUrl: "https://maplestory.nexon.com/news/update/999",
      previousVersionId: null,
      tldr: ["요약1", "요약2", "요약3"] as [string, string, string],
      diff_from_prev: [],
      items: [
        {
          id: "pcbang-event",
          baseScore: 52,
          categories: ["reward" as const, "pcbang" as const],
          title: "프리미엄 PC방 접속 보상",
          summary: "PC방 누적 접속 보상 이벤트",
          details: [],
          persona_impacts: [
            {
              group: "all" as const,
              impact: "buff" as const,
              reason: "PC방 보상 지급",
            },
          ],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    };

    const impl = vi.fn(
      async (req: GeminiGenerateRequest): Promise<GeminiGenerateResponse> => {
        expect(req.contents).toContain('"persona_impacts"');
        return {
          text: JSON.stringify({
            refinements: [
              {
                id: "pcbang-event",
                categories: ["reward", "pcbang"],
                baseScore: 52,
                persona_impacts: [
                  {
                    group: "저스펙",
                    impact: "buff",
                    reason: "자석펫 체험 지원",
                  },
                  {
                    group: "high_spec",
                    impact: "buff",
                    reason: "솔 에르다 조각 수급",
                  },
                ],
                warnings: [],
                changeType: null,
                diff_from_prev: null,
              },
            ],
          }),
          modelVersion: req.model,
          usageMetadata: { totalTokenCount: 420 },
        };
      },
    );

    const rescored = await rescorePatchWithGemini(basePatch, {
      apiKey: "test-key",
      geminiGenerateImpl: impl,
      retryDelayMs: 0,
    });

    expect(rescored.patch.items[0].persona_impacts).toEqual([
      {
        group: "low_spec",
        impact: "buff",
        reason: "자석펫 체험 지원",
      },
      {
        group: "high_spec",
        impact: "buff",
        reason: "솔 에르다 조각 수급",
      },
    ]);
    expect(
      rescored.notes.some((n) => n.includes("[페르소나 그룹 별칭 정규화]")),
    ).toBe(true);
  });
});
