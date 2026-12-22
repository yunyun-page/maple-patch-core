import { GoogleGenAI, type Schema } from "@google/genai";
import {
  PATCH_REFINEMENT_JSON_SCHEMA,
  PATCH_REFINEMENT_RESPONSE_SCHEMA,
  PATCH_SUMMARY_JSON_SCHEMA,
  PATCH_SUMMARY_RESPONSE_SCHEMA,
  REFINEMENT_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
  buildRefinementUserPrompt,
  buildUserPrompt,
} from "./prompt";
import { validateAndNormalizePatch, type ValidationResult } from "./validator";
import type { PatchSummary } from "@/lib/schema";

export type LlmProvider = "openrouter" | "gemini";

export const DEFAULT_LLM_PROVIDER: LlmProvider = "gemini";

export const OPENROUTER_API_URL =
  "https://openrouter.ai/api/v1/chat/completions";
export const DEFAULT_OPENROUTER_MODEL = "openrouter/free";
export const DEFAULT_OPENROUTER_FALLBACK_MODELS = [
  "stealth/tinsel-alpha",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "nvidia/nemotron-3.5-super-vl:free",
  DEFAULT_OPENROUTER_MODEL,
] as const;
export const KNOWN_FREE_OPENROUTER_MODELS = new Set<string>([
  "stealth/tinsel-alpha",
]);
export const DEFAULT_OPENROUTER_ATTEMPTS_PER_MODEL = 2;
export const DEFAULT_OPENROUTER_MAX_ATTEMPTS =
  DEFAULT_OPENROUTER_FALLBACK_MODELS.length *
  DEFAULT_OPENROUTER_ATTEMPTS_PER_MODEL;
export const DEFAULT_OPENROUTER_RETRY_DELAY_MS = 3_000;
export const DEFAULT_OPENROUTER_RATE_LIMIT_DELAY_MS = 15_000;
export const DEFAULT_OPENROUTER_MIN_REQUEST_INTERVAL_MS = 3_500;
export const DEFAULT_OPENROUTER_FIRST_TOKEN_TIMEOUT_MS = 45_000;
export const DEFAULT_OPENROUTER_IDLE_TIMEOUT_MS = 45_000;
export const DEFAULT_OPENROUTER_REQUEST_TIMEOUT_MS = 600_000;
export const DEFAULT_OPENROUTER_REFINEMENT_ATTEMPTS_PER_MODEL = 2;
export const DEFAULT_OPENROUTER_REFINEMENT_MAX_ATTEMPTS =
  DEFAULT_OPENROUTER_FALLBACK_MODELS.length *
  DEFAULT_OPENROUTER_REFINEMENT_ATTEMPTS_PER_MODEL;
export const DEFAULT_OPENROUTER_REFINEMENT_TIMEOUT_MS = 300_000;
export const DEFAULT_OPENROUTER_TOTAL_BUDGET_MS = 1_200_000;

export const DEFAULT_MAIN_MODEL = "gemini-4-hydrogen";
export const DEFAULT_GEMINI_FALLBACK_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
] as const;
export const DEFAULT_GEMINI_REQUEST_TIMEOUT_MS = 600_000;
export const DEFAULT_GEMINI_FIRST_CHUNK_TIMEOUT_MS = 120_000;
export const DEFAULT_GEMINI_IDLE_TIMEOUT_MS = 60_000;
export const DEFAULT_GEMINI_REFINEMENT_TIMEOUT_MS = 300_000;
export const DEFAULT_GEMINI_PASS2_RESERVE_MS = 240_000;
export const DEFAULT_GEMINI_TOTAL_BUDGET_MS = 1_200_000;
export const DEFAULT_GEMINI_RETRY_DELAY_MS = 3_000;
export const DEFAULT_GEMINI_BURST_BASE_DELAY_MS = 30_000;
export const DEFAULT_GEMINI_MAX_BURST_RETRIES = 2;
export const DEFAULT_GEMINI_OVERLOAD_BASE_DELAY_MS = 15_000;
export const DEFAULT_GEMINI_OVERLOAD_MAX_RETRIES = 3;
export const DEFAULT_GEMINI_OVERLOAD_MAX_DELAY_MS = 90_000;
export const DEFAULT_GEMINI_TRANSIENT_ATTEMPTS_PER_MODEL = 2;
export const DEFAULT_GEMINI_RPM_LIMIT = 5;
export const DEFAULT_GEMINI_TPM_LIMIT = 240_000;
export const DEFAULT_GEMINI_RATE_WINDOW_MS = 62_000;
export const DEFAULT_GEMINI_FLASH_MIN_REQUEST_INTERVAL_MS = 13_000;
export const DEFAULT_GEMINI_PASS1_MAX_OUTPUT_TOKENS = 32_768;
export const DEFAULT_GEMINI_REFINEMENT_MAX_OUTPUT_TOKENS = 16_384;

export type ModelSelectionTier = "main" | "lite" | "override" | "free-auto";

export interface ModelSelectionResult {
  model: string;
  models?: string[];
  tier: ModelSelectionTier;
  reason: string;
  charCount: number;
  threshold: number;
}

export interface LlmUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
}

export interface LlmRefinementMeta {
  enabled: boolean;
  applied: boolean;
  requestedModel: string;
  attemptedModels?: string[];
  quotaExhaustedModels?: string[];
  modelVersion: string | null;
  upstreamProvider?: string | null;
  cost?: number | null;
  refinedItemCount: number;
  fallbackReason?: string;
  usage: LlmUsageMetadata;
}

export interface LlmExecutionMeta {
  provider?: LlmProvider;
  requestedModel: string;
  attemptedModels?: string[];
  quotaExhaustedModels?: string[];
  modelVersion: string | null;
  upstreamProvider?: string | null;
  cost?: number | null;
  tier: ModelSelectionTier;
  routingReason: string;
  charCount: number;
  threshold: number;
  usage: LlmUsageMetadata;
  refinement?: LlmRefinementMeta;
}

export interface AnalyzePatchResult extends ValidationResult {
  llm: LlmExecutionMeta;
}

export interface SelectGeminiModelOptions {
  rawText: string;
  prevRawText?: string | null;
  modelOverride?: string;
  mainModel?: string;
  fallbackModels?: string[];
  env?: Record<string, string | undefined>;
}

interface GeminiModelConfig {
  mainModel: string;
  fallbackModels: string[];
  fullChain: string[];
}

function dedupePreserveOrder(models: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of models) {
    const m = raw.trim();
    if (!m || seen.has(m)) continue;
    seen.add(m);
    result.push(m);
  }
  return result;
}

function resolveGeminiModelConfig(
  options: SelectGeminiModelOptions,
  env: Record<string, string | undefined>,
): GeminiModelConfig {
  const mainModel =
    (options.mainModel ?? env.GEMINI_MODEL ?? DEFAULT_MAIN_MODEL).trim() ||
    DEFAULT_MAIN_MODEL;

  let fallbackModels: string[];
  if (options.fallbackModels) {
    fallbackModels = dedupePreserveOrder(options.fallbackModels);
  } else if (env.GEMINI_FALLBACK_MODELS?.trim()) {
    fallbackModels = dedupePreserveOrder(
      env.GEMINI_FALLBACK_MODELS.split(",").map((m) => m.trim()).filter(Boolean),
    );
  } else {
    fallbackModels = [...DEFAULT_GEMINI_FALLBACK_MODELS];
  }

  const fullChain = dedupePreserveOrder([mainModel, ...fallbackModels]);

  return { mainModel, fallbackModels, fullChain };
}

export function selectGeminiModel(
  options: SelectGeminiModelOptions,
): ModelSelectionResult {
  const env = options.env ?? process.env;
  const { mainModel, fullChain } = resolveGeminiModelConfig(options, env);

  const charCount = options.rawText.trim().length;

  if (options.modelOverride?.trim()) {
    const override = options.modelOverride.trim();
    const models = dedupePreserveOrder([
      override,
      ...fullChain.filter((m) => m !== override),
    ]);
    return {
      model: override,
      models,
      tier: "override",
      reason: "CLI/옵션으로 모델 직접 지정",
      charCount,
      threshold: 0,
    };
  }

  if (options.prevRawText && options.prevRawText.trim().length > 0) {
    return {
      model: mainModel,
      models: fullChain,
      tier: "main",
      reason: "이전 버전 Diff 비교 포함 — 통합 4단계 폴백 체인",
      charCount,
      threshold: 0,
    };
  }

  return {
    model: mainModel,
    models: fullChain,
    tier: "main",
    reason: `통합 상위 폴백 체인 (${fullChain.join(" -> ")})`,
    charCount,
    threshold: 0,
  };
}

export function isOpenRouterFreeModel(model: string): boolean {
  const normalized = model.trim();
  return (
    normalized === DEFAULT_OPENROUTER_MODEL ||
    normalized.endsWith(":free") ||
    KNOWN_FREE_OPENROUTER_MODELS.has(normalized)
  );
}

export interface SelectOpenRouterModelOptions {
  rawText: string;
  modelOverride?: string;
  modelsOverride?: string[];
  defaultModel?: string;
  freeOnly?: boolean;
  env?: Record<string, string | undefined>;
}

function dedupeModelsWithAutoLast(candidates: string[]): string[] {
  const seen = new Set<string>();
  const nonAuto: string[] = [];
  let hasAuto = false;

  for (const raw of candidates) {
    const m = raw.trim();
    if (!m || seen.has(m)) continue;
    seen.add(m);
    if (m === DEFAULT_OPENROUTER_MODEL) {
      hasAuto = true;
    } else {
      nonAuto.push(m);
    }
  }

  return hasAuto ? [...nonAuto, DEFAULT_OPENROUTER_MODEL] : nonAuto;
}

export function selectOpenRouterModel(
  options: SelectOpenRouterModelOptions,
): ModelSelectionResult {
  const env = options.env ?? process.env;
  const freeOnly =
    options.freeOnly ??
    (env.OPENROUTER_FREE_ONLY?.trim().toLowerCase() !== "false");

  const override = options.modelOverride?.trim();
  const envModelsRaw = env.OPENROUTER_MODELS?.trim();
  const envModels = envModelsRaw
    ? envModelsRaw
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean)
    : [];
  const envSingleModel = env.OPENROUTER_MODEL?.trim();
  const explicitDefault = options.defaultModel?.trim();

  let models: string[];
  if (options.modelsOverride && options.modelsOverride.length > 0) {
    models = dedupeModelsWithAutoLast(options.modelsOverride);
  } else if (override) {
    models =
      override === DEFAULT_OPENROUTER_MODEL
        ? [DEFAULT_OPENROUTER_MODEL]
        : dedupeModelsWithAutoLast([
            override,
            ...DEFAULT_OPENROUTER_FALLBACK_MODELS,
          ]);
  } else if (envModels.length > 0) {
    models = dedupeModelsWithAutoLast([...envModels, DEFAULT_OPENROUTER_MODEL]);
  } else if (explicitDefault && explicitDefault !== DEFAULT_OPENROUTER_MODEL) {
    models = dedupeModelsWithAutoLast([
      explicitDefault,
      ...DEFAULT_OPENROUTER_FALLBACK_MODELS,
    ]);
  } else if (envSingleModel && envSingleModel !== DEFAULT_OPENROUTER_MODEL) {
    models = dedupeModelsWithAutoLast([
      envSingleModel,
      ...DEFAULT_OPENROUTER_FALLBACK_MODELS,
    ]);
  } else {
    models = [...DEFAULT_OPENROUTER_FALLBACK_MODELS];
  }

  if (models.length === 0) {
    models = [...DEFAULT_OPENROUTER_FALLBACK_MODELS];
  }

  if (freeOnly) {
    for (const m of models) {
      if (!isOpenRouterFreeModel(m)) {
        throw new Error(
          `무료 전용 모드에서는 무료 허용 모델(':free', 'stealth/tinsel-alpha', 'openrouter/free')만 호출할 수 있습니다. (요청 모델: ${m}; 참고: 'openrouter/auto'는 유료 모델 풀 전용입니다)`,
        );
      }
    }
  }

  const primaryModel = models[0];
  const charCount = options.rawText.trim().length;

  if (override || (options.modelsOverride && options.modelsOverride.length > 0)) {
    return {
      model: primaryModel,
      models,
      tier: "override",
      reason: freeOnly
        ? `CLI/옵션으로 무료 모델 우선순위 지정 (${models.length}단계 폴백, max_price=0)`
        : `CLI/옵션으로 OpenRouter 모델 지정 (${models.length}단계 폴백)`,
      charCount,
      threshold: 0,
    };
  }

  return {
    model: primaryModel,
    models,
    tier: "free-auto",
    reason: freeOnly
      ? `OpenRouter 무료 모델 우선순위 폴백 (${models.length}단계, 최종 openrouter/free, max_price=0)`
      : `OpenRouter 우선순위 폴백 (${models.length}단계)`,
    charCount,
    threshold: 0,
  };
}

export interface AnalyzePatchOptions {
  rawText: string;
  version: string;
  server: "live" | "test";
  sourceUrl: string;
  sourceNotices?: Array<{ title: string; url: string }>;
  patchId: string;
  publishedAt: string;
  updatedAt?: string;
  periodEnd?: string;
  prevRawText?: string | null;
  previousVersionId?: string | null;
  revisionNotes?: string[];
  apiKey?: string;
  model?: string;
  models?: string[];
  provider?: LlmProvider;
  freeOnly?: boolean;
  fetchImpl?: typeof fetch;
  geminiGenerateImpl?: GeminiGenerateImpl;
  geminiGenerateStreamImpl?: GeminiGenerateStreamImpl;
  geminiFallbackModels?: string[];
  maxAttempts?: number;
  attemptsPerModel?: number;
  retryDelayMs?: number;
  rateLimitDelayMs?: number;
  overloadBaseDelayMs?: number;
  overloadMaxRetries?: number;
  randomImpl?: () => number;
  minRequestIntervalMs?: number;
  requestTimeoutMs?: number;
  firstTokenTimeoutMs?: number;
  idleTimeoutMs?: number;
  totalBudgetMs?: number;
  enableStreaming?: boolean;
  enableSecondPassRefinement?: boolean;
  refinementMaxAttempts?: number;
  refinementAttemptsPerModel?: number;
  refinementTimeoutMs?: number;
}

interface OpenRouterUsagePayload {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cost?: number;
  completion_tokens_details?: {
    reasoning_tokens?: number;
  };
}

interface OpenRouterChatResponse {
  model?: string;
  provider?: string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?:
        | string
        | Array<{ type?: string; text?: string }>
        | null;
    };
  }>;
  usage?: OpenRouterUsagePayload;
  error?: {
    message?: string;
    code?: number | string;
  };
}

interface OpenRouterStreamChunk {
  model?: string;
  provider?: string;
  choices?: Array<{
    finish_reason?: string | null;
    delta?: {
      content?:
        | string
        | Array<{ type?: string; text?: string }>
        | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
    };
  }>;
  usage?: OpenRouterUsagePayload;
  error?: {
    message?: string;
    code?: number | string;
  };
}

type TimeoutKind = "first_token" | "idle" | "total";

class OpenRouterTimeoutError extends Error {
  readonly kind: TimeoutKind;
  readonly timeoutMs: number;

  constructor(kind: TimeoutKind, timeoutMs: number, message: string) {
    super(message);
    this.name = "TimeoutError";
    this.kind = kind;
    this.timeoutMs = timeoutMs;
  }
}

function readEnvNonNegativeInt(
  envValue: string | undefined,
  fallback: number,
): number {
  const trimmed = envValue?.trim();
  if (trimmed === undefined || trimmed === "") return fallback;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

function extractDeltaText(
  content:
    | string
    | Array<{ type?: string; text?: string }>
    | null
    | undefined,
): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

function extractOpenRouterText(
  content:
    | string
    | Array<{ type?: string; text?: string }>
    | null
    | undefined,
): string {
  return extractDeltaText(content).trim();
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * 스트리밍 응답(response-healing 미지원)에서도 코드펜스·앞뒤 잡설·trailing comma를
 * 안전하게 복구하여 JSON 객체로 파싱합니다.
 */
export function parseJsonObjectFromLlmText(raw: string): unknown {
  const cleaned = stripJsonCodeFences(raw);
  let firstError: unknown;
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    firstError = err;
  }

  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const sliced = cleaned.slice(start, end + 1);
    try {
      return JSON.parse(sliced);
    } catch {
      // Fallback: strip trailing commas before } or ]
      const withoutTrailingCommas = sliced.replace(/,\s*([}\]])/g, "$1");
      try {
        return JSON.parse(withoutTrailingCommas);
      } catch {
        // Re-throw original parse error below
      }
    }
  }

  throw firstError instanceof Error ? firstError : new Error(String(firstError));
}

function stripNullOptionalFields(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }

  const root = { ...(raw as Record<string, unknown>) };

  if (Array.isArray(root.diff_from_prev)) {
    root.diff_from_prev = root.diff_from_prev.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return entry;
      }
      const nextDiff = { ...(entry as Record<string, unknown>) };
      if (nextDiff.changeType === null) delete nextDiff.changeType;
      if (nextDiff.updatedAt === null) delete nextDiff.updatedAt;
      return nextDiff;
    });
  }

  if (Array.isArray(root.items)) {
    root.items = root.items.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return entry;
      }

      const item = { ...(entry as Record<string, unknown>) };
      const optionalItemKeys = [
        "subtitle",
        "balance_analysis",
        "bm_cost_breakdown",
        "cosmetic_meta",
        "changeType",
      ] as const;

      for (const key of optionalItemKeys) {
        if (item[key] === null) {
          delete item[key];
        }
      }

      if (Array.isArray(item.persona_impacts)) {
        item.persona_impacts = item.persona_impacts.map((impact) => {
          if (!impact || typeof impact !== "object" || Array.isArray(impact)) {
            return impact;
          }
          const nextImpact = { ...(impact as Record<string, unknown>) };
          if (nextImpact.job === null) {
            delete nextImpact.job;
          }
          return nextImpact;
        });
      }

      if (
        item.bm_cost_breakdown &&
        typeof item.bm_cost_breakdown === "object" &&
        !Array.isArray(item.bm_cost_breakdown)
      ) {
        const bm = { ...(item.bm_cost_breakdown as Record<string, unknown>) };
        if (bm.auction_note === null) {
          delete bm.auction_note;
        }
        item.bm_cost_breakdown = bm;
      }

      if (
        item.cosmetic_meta &&
        typeof item.cosmetic_meta === "object" &&
        !Array.isArray(item.cosmetic_meta)
      ) {
        const cosmetic = {
          ...(item.cosmetic_meta as Record<string, unknown>),
        };
        if (cosmetic.shared_scope === null) {
          delete cosmetic.shared_scope;
        }
        item.cosmetic_meta = cosmetic;
      }

      return item;
    });
  }

  return root;
}

type ResponseFormatMode = "json_schema" | "json_object" | "none";

function isSchemaIncompatibilityError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 404) return false;
  return /structured_outputs|json_schema|response_format/i.test(bodyText);
}

function isModelUnavailableError(status: number, bodyText: string): boolean {
  if (isSchemaIncompatibilityError(status, bodyText)) return false;
  if (status === 402 || status === 404 || status === 410) return true;
  if (status === 400) {
    return /not a valid model|unknown model|model.*not found|deprecated|unavailable|no endpoints found|max_price/i.test(
      bodyText,
    );
  }
  return false;
}

function isTimeoutError(err: unknown): boolean {
  if (err instanceof OpenRouterTimeoutError) return true;
  if (!(err instanceof Error)) return false;
  return (
    err.name === "TimeoutError" ||
    err.name === "AbortError" ||
    /timed?\s*out|aborted/i.test(err.message)
  );
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * HTTP 429 응답의 Retry-After / X-RateLimit-Reset 헤더를 밀리초로 파싱합니다.
 */
export function parseRetryAfterMs(headers: Headers): number | null {
  const retryAfter = headers.get("retry-after")?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(90_000, Math.max(1_000, Math.ceil(seconds * 1_000)));
    }
    const targetTime = Date.parse(retryAfter);
    if (Number.isFinite(targetTime)) {
      const diff = targetTime - Date.now();
      if (diff > 0) {
        return Math.min(90_000, Math.max(1_000, diff));
      }
    }
  }

  const resetRaw = headers.get("x-ratelimit-reset")?.trim();
  if (resetRaw) {
    const parsed = Number(resetRaw);
    if (Number.isFinite(parsed) && parsed > 0) {
      const resetMs = parsed > 1e12 ? parsed : parsed * 1_000;
      const diff = resetMs - Date.now();
      if (diff > 0) {
        return Math.min(90_000, Math.max(1_000, diff));
      }
    }
  }

  return null;
}

/**
 * OpenRouter 무료 티어 20 RPM 한도를 지키기 위한 중앙 직렬 페이서.
 * 동시 청크 워커들이 요청 시작 시점을 최소 간격(기본 3.5초)으로 분산하고,
 * HTTP 429 발생 시 전역 쿨다운을 공유합니다.
 */
class OpenRouterRateLimiter {
  private nextAllowedAt = 0;
  private chain: Promise<void> = Promise.resolve();
  private readonly minIntervalMs: number;

  constructor(minIntervalMs: number) {
    this.minIntervalMs = Math.max(0, Math.floor(minIntervalMs));
  }

  waitTurn(): Promise<void> {
    const run = async () => {
      const now = Date.now();
      const waitMs = Math.max(0, this.nextAllowedAt - now);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      this.nextAllowedAt = Math.max(
        this.nextAllowedAt,
        Date.now() + this.minIntervalMs,
      );
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => {});
    return next;
  }

  backoff(delayMs: number): void {
    if (delayMs <= 0) return;
    const until = Date.now() + delayMs;
    if (until > this.nextAllowedAt) {
      this.nextAllowedAt = until;
    }
  }
}

interface RawRefinementEntry {
  id?: unknown;
  categories?: unknown;
  baseScore?: unknown;
  persona_impacts?: unknown;
  warnings?: unknown;
  changeType?: unknown;
  diff_from_prev?: unknown;
}

export interface RefinementPassResult {
  patch: PatchSummary;
  notes: string[];
  meta: LlmRefinementMeta;
}

interface OpenRouterCompletionOutcome {
  ok: true;
  model: string | null;
  provider: string | null;
  content: string;
  finishReason: string | null;
  usage?: OpenRouterUsagePayload;
}

interface OpenRouterHttpFailureOutcome {
  ok: false;
  status: number;
  statusText: string;
  headers: Headers;
  errText: string;
}

type OpenRouterFetchOutcome =
  | OpenRouterCompletionOutcome
  | OpenRouterHttpFailureOutcome;

function buildUsageMetadata(
  usage: OpenRouterUsagePayload | undefined,
): LlmUsageMetadata {
  const reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens;
  return {
    ...(usage?.prompt_tokens !== undefined
      ? { promptTokenCount: usage.prompt_tokens }
      : {}),
    ...(usage?.completion_tokens !== undefined
      ? { candidatesTokenCount: usage.completion_tokens }
      : {}),
    ...(reasoningTokens !== undefined
      ? { thoughtsTokenCount: reasoningTokens }
      : {}),
    ...(usage?.total_tokens !== undefined
      ? { totalTokenCount: usage.total_tokens }
      : {}),
  };
}

async function fetchOpenRouterCompletion(params: {
  fetchFn: typeof fetch;
  apiKey: string;
  payload: Record<string, unknown>;
  requestTimeoutMs: number;
  firstTokenTimeoutMs: number;
  idleTimeoutMs: number;
  logPrefix: string;
}): Promise<OpenRouterFetchOutcome> {
  const controller = new AbortController();
  let abortError: OpenRouterTimeoutError | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;
  let firstTokenTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let receivedFirstToken = false;

  const clearTimer = (t: ReturnType<typeof setTimeout> | null) => {
    if (t !== null) clearTimeout(t);
  };

  const triggerTimeout = (kind: TimeoutKind, ms: number, label: string) => {
    if (abortError) return;
    abortError = new OpenRouterTimeoutError(
      kind,
      ms,
      `${label} (${Math.round(ms / 1000)}s 초과)`,
    );
    controller.abort(abortError);
  };

  const armIdleTimer = () => {
    clearTimer(idleTimer);
    idleTimer = null;
    if (params.idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        triggerTimeout("idle", params.idleTimeoutMs, "OpenRouter 스트림 정체 타임아웃");
      }, params.idleTimeoutMs);
    }
  };

  const onMeaningfulToken = () => {
    if (!receivedFirstToken) {
      receivedFirstToken = true;
      clearTimer(firstTokenTimer);
      firstTokenTimer = null;
    }
    armIdleTimer();
  };

  if (params.requestTimeoutMs > 0) {
    totalTimer = setTimeout(() => {
      triggerTimeout(
        "total",
        params.requestTimeoutMs,
        "OpenRouter 전체 상한 타임아웃",
      );
    }, params.requestTimeoutMs);
  }

  const effectiveFirstTokenMs =
    params.firstTokenTimeoutMs > 0 && params.requestTimeoutMs > 0
      ? Math.min(params.firstTokenTimeoutMs, params.requestTimeoutMs)
      : params.firstTokenTimeoutMs;

  if (effectiveFirstTokenMs > 0) {
    firstTokenTimer = setTimeout(() => {
      triggerTimeout(
        "first_token",
        effectiveFirstTokenMs,
        "OpenRouter 초기 응답/첫 토큰 타임아웃",
      );
    }, effectiveFirstTokenMs);
  }

  try {
    const response = await params.fetchFn(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://maplepatch.yunyun.page",
        "X-Title": "maple-patch-core",
      },
      body: JSON.stringify(params.payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return {
        ok: false,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        errText,
      };
    }

    const contentType =
      response.headers.get("content-type")?.toLowerCase() ?? "";

    if (contentType.includes("text/event-stream") && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      const contentParts: string[] = [];
      let totalContentChars = 0;
      let model: string | null = null;
      let provider: string | null = null;
      let finishReason: string | null = null;
      let usage: OpenRouterUsagePayload | undefined;
      let done = false;
      const streamStartedAt = Date.now();
      let lastProgressLogAt = streamStartedAt;

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line || line.startsWith(":")) {
          // Ignore blank lines and SSE keepalive comments (e.g. ": OPENROUTER PROCESSING")
          // Crucially, do NOT reset firstTokenTimer / idleTimer on keepalive comments.
          return;
        }
        if (!line.startsWith("data:")) {
          return;
        }
        const dataStr = line.slice(5).trim();
        if (!dataStr) return;
        if (dataStr === "[DONE]") {
          done = true;
          return;
        }

        let chunk: OpenRouterStreamChunk;
        try {
          chunk = JSON.parse(dataStr) as OpenRouterStreamChunk;
        } catch {
          return;
        }

        if (chunk.error?.message) {
          throw new Error(`OpenRouter 스트림 응답 오류: ${chunk.error.message}`);
        }
        if (typeof chunk.model === "string" && chunk.model) {
          model = chunk.model;
        }
        if (typeof chunk.provider === "string" && chunk.provider) {
          provider = chunk.provider;
        }
        if (chunk.usage) {
          usage = chunk.usage;
        }

        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }

        const contentDelta = extractDeltaText(choice?.delta?.content);
        const reasoningDelta =
          extractDeltaText(choice?.delta?.reasoning) ||
          extractDeltaText(choice?.delta?.reasoning_content);

        if (contentDelta.length > 0 || reasoningDelta.length > 0) {
          onMeaningfulToken();
          if (contentDelta.length > 0) {
            contentParts.push(contentDelta);
            totalContentChars += contentDelta.length;
          }
          const now = Date.now();
          if (now - lastProgressLogAt >= 15_000) {
            lastProgressLogAt = now;
            const elapsedSec = ((now - streamStartedAt) / 1000).toFixed(0);
            console.log(
              `[${params.logPrefix}] 스트리밍 수신 중... (${elapsedSec}s, ${totalContentChars.toLocaleString("en-US")}자)`,
            );
          }
        }
      };

      try {
        while (!done) {
          const { value, done: streamDone } = await reader.read();
          if (streamDone) break;
          buffer += decoder.decode(value, { stream: true });
          let newlineIdx = buffer.indexOf("\n");
          while (newlineIdx !== -1) {
            const line = buffer.slice(0, newlineIdx);
            buffer = buffer.slice(newlineIdx + 1);
            processLine(line);
            if (done) break;
            newlineIdx = buffer.indexOf("\n");
          }
        }
        buffer += decoder.decode();
        if (!done && buffer.trim()) {
          for (const tailLine of buffer.split("\n")) {
            processLine(tailLine);
            if (done) break;
          }
        }
      } finally {
        reader.releaseLock();
      }

      return {
        ok: true,
        model,
        provider,
        content: contentParts.join("").trim(),
        finishReason,
        usage,
      };
    }

    // Non-SSE plain JSON fallback (also used by standard JSON mock responses)
    const data = (await response.json()) as OpenRouterChatResponse;
    if (data.error?.message) {
      throw new Error(`OpenRouter 응답 오류: ${data.error.message}`);
    }
    return {
      ok: true,
      model: typeof data.model === "string" ? data.model : null,
      provider: typeof data.provider === "string" ? data.provider : null,
      content: extractOpenRouterText(data.choices?.[0]?.message?.content),
      finishReason: data.choices?.[0]?.finish_reason ?? null,
      usage: data.usage,
    };
  } catch (err) {
    if (abortError) {
      throw abortError;
    }
    throw err;
  } finally {
    clearTimer(totalTimer);
    clearTimer(firstTokenTimer);
    clearTimer(idleTimer);
  }
}

interface ExecuteOpenRouterJsonResult {
  parsedJson: unknown;
  requestedModel: string;
  model: string | null;
  provider: string | null;
  usage: LlmUsageMetadata;
  cost: number | null;
  usedStrictSchema: boolean;
  attemptedModels: string[];
  failedModels: string[];
  elapsedSec: string;
  attempt: number;
}

function nextFormatMode(mode: ResponseFormatMode): ResponseFormatMode | null {
  if (mode === "json_schema") return "json_object";
  if (mode === "json_object") return "none";
  return null;
}

async function executeOpenRouterJsonRequest(params: {
  apiKey: string;
  models: string[];
  freeOnly: boolean;
  fetchFn: typeof fetch;
  rateLimiter: OpenRouterRateLimiter;
  systemPrompt: string;
  baseUserPrompt: string;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  temperature: number;
  attemptsPerModel: number;
  maxTotalAttempts: number;
  retryDelayMs: number;
  rateLimitDelayMs: number;
  requestTimeoutMs: number;
  firstTokenTimeoutMs: number;
  idleTimeoutMs: number;
  enableStreaming: boolean;
  logPrefix: string;
  validateParsedJson?: (parsedJson: unknown) => void;
}): Promise<ExecuteOpenRouterJsonResult> {
  const attemptedModels: string[] = [];
  const failedModels: string[] = [];
  let totalAttempts = 0;
  let lastError: Error | null = null;

  for (let modelIdx = 0; modelIdx < params.models.length; modelIdx++) {
    if (totalAttempts >= params.maxTotalAttempts) break;

    const activeModel = params.models[modelIdx];
    const hasNextModel = modelIdx < params.models.length - 1;
    if (!attemptedModels.includes(activeModel)) {
      attemptedModels.push(activeModel);
    }

    let formatMode: ResponseFormatMode = "json_schema";
    let transientAttempt = 0;
    let schemaDowngrades = 0;

    while (
      transientAttempt < params.attemptsPerModel &&
      totalAttempts < params.maxTotalAttempts
    ) {
      totalAttempts++;
      await params.rateLimiter.waitTurn();

      const startedAt = Date.now();
      const modeLabel = params.enableStreaming ? "stream" : "sync";
      const displayAttempt = transientAttempt + 1;
      console.log(
        `[${params.logPrefix}] 모델 ${modelIdx + 1}/${params.models.length} (${activeModel}) 시도 ${displayAttempt}/${params.attemptsPerModel} 요청 (format=${formatMode}, mode=${modeLabel}, ttft=${Math.round(params.firstTokenTimeoutMs / 1000)}s, idle=${Math.round(params.idleTimeoutMs / 1000)}s, max=${Math.round(params.requestTimeoutMs / 1000)}s)`,
      );

      const activeUserPrompt =
        formatMode === "json_schema"
          ? params.baseUserPrompt
          : `${params.baseUserPrompt}\n\n[출력 형식]\n반드시 아래 JSON Schema를 정확히 따르는 순수 JSON 객체만 출력하세요(설명·마크다운 코드블록 금지).\n${JSON.stringify(params.jsonSchema)}`;

      const responseFormatPayload =
        formatMode === "json_schema"
          ? {
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: params.schemaName,
                  strict: true,
                  schema: params.jsonSchema,
                },
              },
            }
          : formatMode === "json_object"
            ? { response_format: { type: "json_object" } }
            : {};

      const payload: Record<string, unknown> = {
        model: activeModel,
        messages: [
          { role: "system", content: params.systemPrompt },
          { role: "user", content: activeUserPrompt },
        ],
        temperature: params.temperature,
        reasoning: { effort: "low" },
        ...responseFormatPayload,
        ...(params.enableStreaming
          ? {
              stream: true,
              stream_options: { include_usage: true },
            }
          : {
              plugins: [{ id: "response-healing" }],
            }),
        provider: params.freeOnly
          ? {
              sort: "throughput",
              max_price: { prompt: 0, completion: 0 },
            }
          : {
              sort: "throughput",
            },
      };

      try {
        const outcome = await fetchOpenRouterCompletion({
          fetchFn: params.fetchFn,
          apiKey: params.apiKey,
          payload,
          requestTimeoutMs: params.requestTimeoutMs,
          firstTokenTimeoutMs: params.firstTokenTimeoutMs,
          idleTimeoutMs: params.idleTimeoutMs,
          logPrefix: params.logPrefix,
        });

        if (!outcome.ok) {
          if (outcome.status === 401 || outcome.status === 403) {
            throw new Error(
              `OpenRouter 인증 실패 (HTTP ${outcome.status}): ${outcome.errText || outcome.statusText}`,
            );
          }

          if (isSchemaIncompatibilityError(outcome.status, outcome.errText)) {
            const downgraded = nextFormatMode(formatMode);
            lastError = new Error(
              `OpenRouter ${formatMode} 미지원 응답 (HTTP ${outcome.status}, model=${activeModel}): ${outcome.errText || outcome.statusText}`,
            );
            if (downgraded && schemaDowngrades < 2 && totalAttempts < params.maxTotalAttempts) {
              formatMode = downgraded;
              schemaDowngrades++;
              console.warn(
                `[${params.logPrefix}] ${activeModel} 포맷 폴백 (${downgraded} 전환): ${lastError.message}`,
              );
              continue;
            }
            if (!failedModels.includes(activeModel)) failedModels.push(activeModel);
            console.warn(
              `[${params.logPrefix}] ${activeModel} 스키마 포맷 모두 미지원${hasNextModel ? " → 다음 우선순위 모델로 폴백" : ""}: ${lastError.message}`,
            );
            break;
          }

          if (isModelUnavailableError(outcome.status, outcome.errText)) {
            lastError = new Error(
              `OpenRouter 모델 사용 불가 (HTTP ${outcome.status}, model=${activeModel}): ${outcome.errText || outcome.statusText}`,
            );
            if (!failedModels.includes(activeModel)) failedModels.push(activeModel);
            console.warn(
              `[${params.logPrefix}] ${activeModel} 작동 불가/만료 감지${hasNextModel ? " → 재시도 없이 다음 우선순위 모델로 즉시 폴백" : ""}: ${lastError.message}`,
            );
            break;
          }

          transientAttempt++;

          if (outcome.status === 429) {
            const headerDelay = parseRetryAfterMs(outcome.headers);
            const backoffMs =
              headerDelay ?? params.rateLimitDelayMs * transientAttempt;
            params.rateLimiter.backoff(backoffMs);
            lastError = new Error(
              `OpenRouter 레이트 리밋 (HTTP 429, model=${activeModel}): ${outcome.errText || outcome.statusText}`,
            );
            console.warn(
              `[${params.logPrefix}] ${activeModel} 시도 ${transientAttempt}/${params.attemptsPerModel} 429 백오프 (${Math.round(backoffMs / 1000)}s 대기): ${lastError.message}`,
            );
            if (
              transientAttempt < params.attemptsPerModel &&
              totalAttempts < params.maxTotalAttempts
            ) {
              await sleep(backoffMs);
              continue;
            }
            if (!failedModels.includes(activeModel)) failedModels.push(activeModel);
            if (hasNextModel && totalAttempts < params.maxTotalAttempts) {
              console.warn(
                `[${params.logPrefix}] ${activeModel} 지속 429로 다음 우선순위 모델로 폴백합니다.`,
              );
              await sleep(Math.min(backoffMs, params.retryDelayMs));
            }
            break;
          }

          lastError = new Error(
            `OpenRouter API 오류 (HTTP ${outcome.status}, model=${activeModel}): ${outcome.errText || outcome.statusText}`,
          );
          console.warn(
            `[${params.logPrefix}] ${activeModel} 시도 ${transientAttempt}/${params.attemptsPerModel} 실패: ${lastError.message}`,
          );
          if (
            transientAttempt < params.attemptsPerModel &&
            totalAttempts < params.maxTotalAttempts
          ) {
            await sleep(params.retryDelayMs * transientAttempt);
            continue;
          }
          if (!failedModels.includes(activeModel)) failedModels.push(activeModel);
          if (hasNextModel && totalAttempts < params.maxTotalAttempts) {
            console.warn(
              `[${params.logPrefix}] ${activeModel} 연속 실패 → 다음 우선순위 모델로 폴백합니다.`,
            );
          }
          break;
        }

        if (!outcome.content) {
          transientAttempt++;
          lastError = new Error(
            `OpenRouter 응답이 비어 있습니다 (model=${outcome.model ?? activeModel}, finish_reason=${outcome.finishReason ?? "unknown"}).`,
          );
          console.warn(
            `[${params.logPrefix}] ${activeModel} 시도 ${transientAttempt}/${params.attemptsPerModel} 실패: ${lastError.message}`,
          );
          if (
            transientAttempt < params.attemptsPerModel &&
            totalAttempts < params.maxTotalAttempts
          ) {
            await sleep(params.retryDelayMs * transientAttempt);
            continue;
          }
          if (!failedModels.includes(activeModel)) failedModels.push(activeModel);
          if (hasNextModel && totalAttempts < params.maxTotalAttempts) {
            console.warn(
              `[${params.logPrefix}] ${activeModel} 빈 응답 반복 → 다음 우선순위 모델로 폴백합니다.`,
            );
          }
          break;
        }

        let parsedJson: unknown;
        let failureStage: "parse" | "validation" = "parse";
        try {
          parsedJson = parseJsonObjectFromLlmText(outcome.content);
          if (params.validateParsedJson) {
            failureStage = "validation";
            params.validateParsedJson(parsedJson);
          }
        } catch (err) {
          transientAttempt++;
          const reason =
            failureStage === "validation"
              ? formatValidationError(err)
              : err instanceof Error
                ? err.message
                : String(err);
          const truncNote =
            outcome.finishReason === "length"
              ? " (출력 토큰 한도 도달로 JSON 절단)"
              : "";
          lastError = new Error(
            `OpenRouter ${failureStage === "validation" ? "응답 스키마 검증 실패" : "JSON 응답 파싱 실패"}${truncNote} (model=${outcome.model ?? activeModel}): ${reason}`,
          );
          if (formatMode === "json_schema") {
            formatMode = "json_object";
          }
          console.warn(
            `[${params.logPrefix}] ${activeModel} 시도 ${transientAttempt}/${params.attemptsPerModel} 실패: ${lastError.message}`,
          );
          if (
            transientAttempt < params.attemptsPerModel &&
            totalAttempts < params.maxTotalAttempts
          ) {
            await sleep(params.retryDelayMs * transientAttempt);
            continue;
          }
          if (!failedModels.includes(activeModel)) failedModels.push(activeModel);
          if (hasNextModel && totalAttempts < params.maxTotalAttempts) {
            console.warn(
              `[${params.logPrefix}] ${activeModel} JSON 파싱 반복 실패 → 다음 우선순위 모델로 폴백합니다.`,
            );
          }
          break;
        }

        return {
          parsedJson,
          requestedModel: activeModel,
          model: outcome.model,
          provider: outcome.provider,
          usage: buildUsageMetadata(outcome.usage),
          cost:
            typeof outcome.usage?.cost === "number" ? outcome.usage.cost : null,
          usedStrictSchema: formatMode === "json_schema",
          attemptedModels,
          failedModels,
          elapsedSec: ((Date.now() - startedAt) / 1000).toFixed(1),
          attempt: totalAttempts,
        };
      } catch (err) {
        if (
          err instanceof Error &&
          /^OpenRouter 인증 실패/.test(err.message)
        ) {
          throw err;
        }
        transientAttempt++;
        if (err instanceof OpenRouterTimeoutError) {
          lastError = new Error(
            `${err.message} (model=${activeModel}, format=${formatMode})`,
          );
          if (formatMode === "json_schema") {
            formatMode = "json_object";
          }
        } else if (isTimeoutError(err)) {
          lastError = new Error(
            `OpenRouter 요청 타임아웃 (${Math.round(params.requestTimeoutMs / 1000)}s 초과, model=${activeModel}, format=${formatMode})`,
          );
          if (formatMode === "json_schema") {
            formatMode = "json_object";
          }
        } else {
          lastError = err instanceof Error ? err : new Error(String(err));
          if (formatMode === "json_schema") {
            formatMode = "json_object";
          }
        }
        console.warn(
          `[${params.logPrefix}] ${activeModel} 시도 ${transientAttempt}/${params.attemptsPerModel} 예외: ${lastError.message}`,
        );
        if (
          transientAttempt < params.attemptsPerModel &&
          totalAttempts < params.maxTotalAttempts
        ) {
          await sleep(params.retryDelayMs * transientAttempt);
          continue;
        }
        if (!failedModels.includes(activeModel)) failedModels.push(activeModel);
        if (hasNextModel && totalAttempts < params.maxTotalAttempts) {
          console.warn(
            `[${params.logPrefix}] ${activeModel} 연속 작동 불가 → 다음 우선순위 모델로 폴백합니다.`,
          );
        }
        break;
      }
    }
  }

  throw (
    lastError ??
    new Error(`[${params.logPrefix}] OpenRouter 요청에 실패했습니다.`)
  );
}

function applyRefinementEntries(
  basePatch: PatchSummary,
  refinements: unknown[],
): { patch: PatchSummary; refinedItemCount: number; notes: string[] } {
  const refinementById = new Map<string, RawRefinementEntry>();
  for (const entry of refinements) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as RawRefinementEntry;
    if (typeof rec.id === "string" && rec.id.trim()) {
      refinementById.set(rec.id.trim(), rec);
    }
  }

  let refinedItemCount = 0;
  const mergedItems = basePatch.items.map((item) => {
    const ref = refinementById.get(item.id);
    if (!ref) return item;
    refinedItemCount++;

    const next: Record<string, unknown> = { ...item };
    if (Array.isArray(ref.categories) && ref.categories.length > 0) {
      next.categories = ref.categories;
    }
    if (
      typeof ref.baseScore === "number" ||
      typeof ref.baseScore === "string"
    ) {
      next.baseScore = ref.baseScore;
    }
    if (Array.isArray(ref.persona_impacts) && ref.persona_impacts.length > 0) {
      next.persona_impacts = ref.persona_impacts;
    }
    if (Array.isArray(ref.warnings)) {
      next.warnings = ref.warnings;
    }
    if (ref.changeType === null) {
      delete next.changeType;
    } else if (typeof ref.changeType === "string") {
      next.changeType = ref.changeType;
    }
    if (ref.diff_from_prev !== undefined) {
      next.diff_from_prev = ref.diff_from_prev;
    }
    return next;
  });

  const revalidated = validateAndNormalizePatch({
    ...basePatch,
    items: mergedItems,
  });

  return {
    patch: {
      ...revalidated.patch,
      id: basePatch.id,
      version: basePatch.version,
      server: basePatch.server,
      sourceUrl: basePatch.sourceUrl,
      publishedAt: basePatch.publishedAt,
      updatedAt: basePatch.updatedAt,
      ...(basePatch.periodEnd ? { periodEnd: basePatch.periodEnd } : {}),
      previousVersionId: basePatch.previousVersionId,
    },
    refinedItemCount,
    notes: revalidated.notes,
  };
}

/**
 * Pass1 최종본을 1회만 검증합니다: null 옵션 필드 정리 → 권위 필드(id/version/server/
 * sourceUrl/날짜/previousVersionId) 병합 → Zod·정규화. 검증 실패는 throw되며,
 * 실행 루프가 이를 transient 오류로 취급해 재시도/다음 후보 모델 폴백을 수행합니다.
 */
function validatePass1Patch(
  parsedJson: unknown,
  options: AnalyzePatchOptions,
): ValidationResult {
  const stripped = stripNullOptionalFields(parsedJson);
  let merged: unknown = stripped;
  if (stripped && typeof stripped === "object" && !Array.isArray(stripped)) {
    const {
      sourceNotices: _llmSourceNotices,
      updatedAt: _llmUpdatedAt,
      periodEnd: _llmPeriodEnd,
      ...rest
    } = stripped as Record<string, unknown>;
    merged = {
      ...rest,
      id: options.patchId,
      version: options.version,
      server: options.server,
      sourceUrl: options.sourceUrl,
      ...(options.sourceNotices?.length
        ? { sourceNotices: options.sourceNotices }
        : {}),
      publishedAt: options.publishedAt,
      updatedAt: options.updatedAt || options.publishedAt,
      ...(options.periodEnd ? { periodEnd: options.periodEnd } : {}),
      previousVersionId: options.previousVersionId ?? null,
    };
  }
  return validateAndNormalizePatch(merged);
}

function formatValidationError(err: unknown): string {
  if (
    err &&
    typeof err === "object" &&
    Array.isArray((err as { issues?: unknown }).issues)
  ) {
    const issues = (err as {
      issues: Array<{ path?: unknown; message?: unknown }>;
    }).issues;
    const parts = issues.slice(0, 5).map((issue) => {
      const path = Array.isArray(issue.path) ? issue.path.join(".") : "";
      const message =
        typeof issue.message === "string" ? issue.message : "invalid value";
      return path ? `${path}: ${message}` : message;
    });
    if (parts.length > 0) return parts.join("; ");
  }
  return err instanceof Error ? err.message : String(err);
}

async function refinePatchClassificationWithOpenRouter(params: {
  basePatch: PatchSummary;
  apiKey: string;
  models: string[];
  freeOnly: boolean;
  fetchFn: typeof fetch;
  rateLimiter: OpenRouterRateLimiter;
  attemptsPerModel: number;
  maxTotalAttempts: number;
  retryDelayMs: number;
  rateLimitDelayMs: number;
  requestTimeoutMs: number;
  firstTokenTimeoutMs: number;
  idleTimeoutMs: number;
  enableStreaming: boolean;
}): Promise<RefinementPassResult> {
  const baseUserPrompt = buildRefinementUserPrompt(params.basePatch);
  const res = await executeOpenRouterJsonRequest({
    apiKey: params.apiKey,
    models: params.models,
    freeOnly: params.freeOnly,
    fetchFn: params.fetchFn,
    rateLimiter: params.rateLimiter,
    systemPrompt: REFINEMENT_SYSTEM_PROMPT,
    baseUserPrompt,
    schemaName: "maple_patch_refinement",
    jsonSchema: PATCH_REFINEMENT_JSON_SCHEMA,
    temperature: 0.1,
    attemptsPerModel: params.attemptsPerModel,
    maxTotalAttempts: params.maxTotalAttempts,
    retryDelayMs: params.retryDelayMs,
    rateLimitDelayMs: params.rateLimitDelayMs,
    requestTimeoutMs: params.requestTimeoutMs,
    firstTokenTimeoutMs: params.firstTokenTimeoutMs,
    idleTimeoutMs: params.idleTimeoutMs,
    enableStreaming: params.enableStreaming,
    logPrefix: "openrouter:pass2",
  });

  const parsed = res.parsedJson as { refinements?: unknown };
  if (!parsed || !Array.isArray(parsed.refinements)) {
    throw new Error("2차 보정 응답에 refinements 배열이 없습니다.");
  }

  const { patch, refinedItemCount, notes } = applyRefinementEntries(
    params.basePatch,
    parsed.refinements,
  );
  console.log(
    `[openrouter:pass2] 성공 (시도 ${res.attempt}, ${res.elapsedSec}s, model=${res.model ?? res.requestedModel}, refined=${refinedItemCount}/${params.basePatch.items.length})`,
  );

  return {
    patch,
    notes,
    meta: {
      enabled: true,
      applied: true,
      requestedModel: res.requestedModel,
      ...(res.attemptedModels.length > 1
        ? { attemptedModels: res.attemptedModels }
        : {}),
      modelVersion: res.model,
      upstreamProvider: res.provider,
      cost: res.cost,
      refinedItemCount,
      usage: res.usage,
    },
  };
}

export async function analyzePatchWithOpenRouter(
  options: AnalyzePatchOptions,
): Promise<AnalyzePatchResult> {
  const apiKey = (options.apiKey ?? process.env.OPENROUTER_API_KEY ?? "").trim();
  if (!apiKey) {
    throw new Error(
      "OPENROUTER_API_KEY 환경변수가 설정되지 않았습니다. .env 파일 또는 GitHub Secrets를 확인하세요.",
    );
  }

  const pipelineStartedAt = Date.now();
  const freeOnly =
    options.freeOnly ??
    (process.env.OPENROUTER_FREE_ONLY?.trim().toLowerCase() !== "false");

  const selection = selectOpenRouterModel({
    rawText: options.rawText,
    modelOverride: options.model,
    modelsOverride: options.models,
    freeOnly,
  });
  const candidateModels =
    selection.models && selection.models.length > 0
      ? selection.models
      : [selection.model];

  const fetchFn = options.fetchImpl ?? fetch;
  const attemptsPerModel = Math.max(
    1,
    Math.floor(
      options.attemptsPerModel ??
        (options.maxAttempts !== undefined
          ? options.maxAttempts
          : DEFAULT_OPENROUTER_ATTEMPTS_PER_MODEL),
    ),
  );
  const maxTotalAttempts = Math.max(
    1,
    Math.floor(
      options.maxAttempts ?? candidateModels.length * attemptsPerModel,
    ),
  );
  const retryDelayMs = Math.max(
    0,
    options.retryDelayMs ?? DEFAULT_OPENROUTER_RETRY_DELAY_MS,
  );
  const rateLimitDelayMs = Math.max(
    0,
    options.rateLimitDelayMs ??
      (options.retryDelayMs === 0 ? 0 : DEFAULT_OPENROUTER_RATE_LIMIT_DELAY_MS),
  );
  const minRequestIntervalMs = Math.max(
    0,
    options.minRequestIntervalMs ??
      (options.retryDelayMs === 0
        ? 0
        : readEnvNonNegativeInt(
            process.env.OPENROUTER_MIN_REQUEST_INTERVAL_MS,
            DEFAULT_OPENROUTER_MIN_REQUEST_INTERVAL_MS,
          )),
  );
  const requestTimeoutMs = Math.max(
    0,
    Math.floor(
      options.requestTimeoutMs ??
        readEnvNonNegativeInt(
          process.env.OPENROUTER_TIMEOUT_MS,
          DEFAULT_OPENROUTER_REQUEST_TIMEOUT_MS,
        ),
    ),
  );
  const firstTokenTimeoutMs = Math.max(
    0,
    Math.floor(
      options.firstTokenTimeoutMs ??
        readEnvNonNegativeInt(
          process.env.OPENROUTER_FIRST_TOKEN_TIMEOUT_MS,
          DEFAULT_OPENROUTER_FIRST_TOKEN_TIMEOUT_MS,
        ),
    ),
  );
  const idleTimeoutMs = Math.max(
    0,
    Math.floor(
      options.idleTimeoutMs ??
        readEnvNonNegativeInt(
          process.env.OPENROUTER_IDLE_TIMEOUT_MS,
          DEFAULT_OPENROUTER_IDLE_TIMEOUT_MS,
        ),
    ),
  );
  const totalBudgetMs = Math.max(
    0,
    Math.floor(options.totalBudgetMs ?? DEFAULT_OPENROUTER_TOTAL_BUDGET_MS),
  );
  const enableStreaming = options.enableStreaming ?? true;
  const rateLimiter = new OpenRouterRateLimiter(minRequestIntervalMs);

  const baseUserPrompt = buildUserPrompt({
    rawText: options.rawText,
    version: options.version,
    server: options.server,
    sourceUrl: options.sourceUrl,
    patchId: options.patchId,
    publishedAt: options.publishedAt,
    updatedAt: options.updatedAt,
    prevRawText: options.prevRawText,
    previousVersionId: options.previousVersionId,
    revisionNotes: options.revisionNotes,
  });

  let pass1Validation: ValidationResult | null = null;
  const res = await executeOpenRouterJsonRequest({
    apiKey,
    models: candidateModels,
    freeOnly,
    fetchFn,
    rateLimiter,
    systemPrompt: SYSTEM_PROMPT,
    baseUserPrompt,
    schemaName: "maple_patch_summary",
    jsonSchema: PATCH_SUMMARY_JSON_SCHEMA,
    temperature: 0.2,
    attemptsPerModel,
    maxTotalAttempts,
    retryDelayMs,
    rateLimitDelayMs,
    requestTimeoutMs,
    firstTokenTimeoutMs,
    idleTimeoutMs,
    enableStreaming,
    logPrefix: "openrouter",
    validateParsedJson: (parsedJson) => {
      pass1Validation = validatePass1Patch(parsedJson, options);
    },
  });

  const validated =
    pass1Validation ?? validatePass1Patch(res.parsedJson, options);
  console.log(
    `[openrouter] 성공 (시도 ${res.attempt}, ${res.elapsedSec}s, requested=${res.requestedModel}, model=${res.model ?? res.requestedModel}, provider=${res.provider ?? "unknown"}, items=${validated.patch.items.length})`,
  );

  const authoritativePatch: PatchSummary = validated.patch;
  const pass1Notes = validated.notes;
  const llm: LlmExecutionMeta = {
    provider: "openrouter",
    requestedModel: res.requestedModel,
    ...(res.attemptedModels.length > 1
      ? { attemptedModels: res.attemptedModels }
      : {}),
    modelVersion: res.model,
    upstreamProvider: res.provider,
    cost: res.cost,
    tier: selection.tier,
    routingReason: res.usedStrictSchema
      ? selection.reason
      : `${selection.reason} (json_object 폴백)`,
    charCount: selection.charCount,
    threshold: selection.threshold,
    usage: res.usage,
  };

  const enableRefinement =
    options.enableSecondPassRefinement ??
    (process.env.OPENROUTER_ENABLE_REFINEMENT?.trim().toLowerCase() !==
      "false");

  if (enableRefinement && authoritativePatch.items.length > 0) {
    const failedSet = new Set(res.failedModels);
    const pass2Models = dedupeModelsWithAutoLast([
      res.requestedModel,
      ...candidateModels.filter(
        (m) => m !== res.requestedModel && !failedSet.has(m),
      ),
      ...(candidateModels.includes(DEFAULT_OPENROUTER_MODEL)
        ? [DEFAULT_OPENROUTER_MODEL]
        : []),
    ]);

    const refinementAttemptsPerModel = Math.max(
      1,
      Math.floor(
        options.refinementAttemptsPerModel ??
          (options.refinementMaxAttempts !== undefined
            ? options.refinementMaxAttempts
            : DEFAULT_OPENROUTER_REFINEMENT_ATTEMPTS_PER_MODEL),
      ),
    );
    const refinementMaxTotalAttempts = Math.max(
      1,
      Math.floor(
        options.refinementMaxAttempts ??
          pass2Models.length * refinementAttemptsPerModel,
      ),
    );
    const refinementTimeoutMs = Math.max(
      0,
      Math.floor(
        options.refinementTimeoutMs ??
          DEFAULT_OPENROUTER_REFINEMENT_TIMEOUT_MS,
      ),
    );

    const elapsedMs = Date.now() - pipelineStartedAt;
    const remainingBudgetMs =
      totalBudgetMs > 0
        ? totalBudgetMs - elapsedMs
        : Number.POSITIVE_INFINITY;
    const minPass2BudgetMs = Math.min(
      60_000,
      refinementTimeoutMs > 0 ? refinementTimeoutMs : 60_000,
    );

    if (totalBudgetMs > 0 && remainingBudgetMs < minPass2BudgetMs) {
      const fallbackReason = `남은 전체 시간 예산 부족(${Math.max(0, Math.round(remainingBudgetMs / 1000))}s)으로 2차 보정 생략 (1차 결과 보존)`;
      console.warn(`[openrouter:pass2] ${fallbackReason}`);
      return {
        patch: authoritativePatch,
        notes: pass1Notes,
        llm: {
          ...llm,
          refinement: {
            enabled: true,
            applied: false,
            requestedModel: pass2Models[0] ?? selection.model,
            modelVersion: null,
            refinedItemCount: 0,
            fallbackReason,
            usage: {},
          },
        },
      };
    }

    const effectiveRefinementTimeoutMs =
      totalBudgetMs > 0 && refinementTimeoutMs > 0
        ? Math.min(refinementTimeoutMs, Math.max(1_000, Math.floor(remainingBudgetMs)))
        : refinementTimeoutMs;

    try {
      const refined = await refinePatchClassificationWithOpenRouter({
        basePatch: authoritativePatch,
        apiKey,
        models: pass2Models,
        freeOnly,
        fetchFn,
        rateLimiter,
        attemptsPerModel: refinementAttemptsPerModel,
        maxTotalAttempts: refinementMaxTotalAttempts,
        retryDelayMs,
        rateLimitDelayMs,
        requestTimeoutMs: effectiveRefinementTimeoutMs,
        firstTokenTimeoutMs,
        idleTimeoutMs,
        enableStreaming,
      });
      return {
        patch: refined.patch,
        notes: [...pass1Notes, ...refined.notes],
        llm: {
          ...llm,
          refinement: refined.meta,
        },
      };
    } catch (refineErr) {
      const fallbackReason =
        refineErr instanceof Error ? refineErr.message : String(refineErr);
      console.warn(
        `[openrouter:pass2] 2차 AI 규칙 보정 실패 — 1차 결과 유지: ${fallbackReason}`,
      );
      return {
        patch: authoritativePatch,
        notes: pass1Notes,
        llm: {
          ...llm,
          refinement: {
            enabled: true,
            applied: false,
            requestedModel: pass2Models[0] ?? selection.model,
            modelVersion: null,
            refinedItemCount: 0,
            fallbackReason,
            usage: {},
          },
        },
      };
    }
  }

  return {
    patch: authoritativePatch,
    notes: pass1Notes,
    llm,
  };
}

export interface GeminiGenerateRequest {
  model: string;
  systemInstruction: string;
  contents: string;
  responseSchema: Schema;
  schemaName: string;
  temperature: number;
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export interface GeminiGenerateResponse {
  text?: string | null;
  modelVersion?: string | null;
  usageMetadata?: LlmUsageMetadata;
}

export type GeminiGenerateImpl = (
  request: GeminiGenerateRequest,
) => Promise<GeminiGenerateResponse>;

export interface GeminiStreamChunk {
  text?: string | null;
  modelVersion?: string | null;
  usageMetadata?: LlmUsageMetadata;
}

export type GeminiGenerateStreamImpl = (
  request: GeminiGenerateRequest,
) => Promise<AsyncIterable<GeminiStreamChunk>>;

class GeminiTimeoutError extends Error {
  readonly kind: TimeoutKind;
  readonly timeoutMs: number;
  readonly code = "timeout";

  constructor(kind: TimeoutKind, timeoutMs: number, message: string) {
    super(message);
    this.name = "TimeoutError";
    this.kind = kind;
    this.timeoutMs = timeoutMs;
  }
}

export type GeminiErrorKind =
  | "quota_exceeded"
  | "rate_limit_exceeded"
  | "too_many_requests"
  | "unknown_429"
  | "overloaded"
  | "auth"
  | "unavailable"
  | "transient"
  | "unknown";

function readGeminiErrorStatus(err: unknown): number | undefined {
  if (err && typeof err === "object") {
    const e = err as { status?: unknown; code?: unknown };
    if (typeof e.status === "number") return e.status;
    if (typeof e.code === "number") return e.code;
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const match =
    msg.match(/"code"\s*:\s*(\d{3})/) ?? msg.match(/^\s*(\d{3})\b/);
  return match ? Number(match[1]) : undefined;
}

function collectGeminiErrorText(err: unknown): string {
  const parts: string[] = [];
  const push = (value: unknown) => {
    if (value === undefined || value === null) return;
    try {
      parts.push(typeof value === "string" ? value : JSON.stringify(value));
    } catch {
      parts.push(String(value));
    }
  };

  if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    push(e.code);
    push(e.status);
    push(e.statusText);
    push(e.error);
    push(e.errorDetails);
    push(e.details);
    push(e.message);
  }
  parts.push(err instanceof Error ? err.message : String(err ?? ""));
  return parts.join(" ").toLowerCase();
}

/**
 * Gemini 429를 일일 할당량 소진(quota_exceeded)과 분당 제한(rate_limit_exceeded /
 * too_many_requests)으로 구분합니다. 명시 코드가 없으면 quotaId·retryDelay·메시지를
 * 방어적으로 파싱해 판정합니다.
 */
export function classifyGeminiError(err: unknown): GeminiErrorKind {
  const text = collectGeminiErrorText(err);
  const status = readGeminiErrorStatus(err);

  const explicit = text.match(
    /\b(quota_exceeded|rate_limit_exceeded|too_many_requests)\b/,
  )?.[1];
  if (explicit === "quota_exceeded") return "quota_exceeded";
  if (explicit === "rate_limit_exceeded") return "rate_limit_exceeded";
  if (explicit === "too_many_requests") return "too_many_requests";

  if (
    status === 401 ||
    status === 402 ||
    status === 403 ||
    /\b(authentication|permission_denied|payment_required|unauthenticated)\b/.test(
      text,
    ) ||
    /api_key_invalid|api key not valid|invalid api key/.test(text)
  ) {
    return "auth";
  }

  if (
    status === 404 ||
    /\bmodel_not_found\b/.test(text) ||
    /model[^.]{0,40}not found|not found[^.]{0,40}model|deprecated|no longer available/.test(
      text,
    )
  ) {
    return "unavailable";
  }

  if (status === 429) {
    if (/perday|per_day|per-day|daily[_\s-]?quota|requestsperday/.test(text)) {
      return "quota_exceeded";
    }
    if (
      /perminute|per_minute|per-minute|requestsperminute|tokensperminute/.test(
        text,
      )
    ) {
      return "rate_limit_exceeded";
    }
    return "unknown_429";
  }

  // 503(모델 과부하)은 일반 transient(3초 대기)와 분리해 전용 백오프로 보냅니다.
  if (
    status === 503 ||
    /\b503\b/.test(text) ||
    text.includes("service_unavailable")
  ) {
    return "overloaded";
  }

  if (status !== undefined && status >= 500) return "transient";

  if (
    /timed?\s*out|timeout|타임아웃|aborted|fetch failed|network|econnreset|socket|service_unavailable/.test(
      text,
    )
  ) {
    return "transient";
  }

  return "unknown";
}

export function extractGeminiRetryDelayMs(err: unknown): number | null {
  if (err && typeof err === "object") {
    const headers = (err as { headers?: unknown }).headers;
    if (
      headers &&
      typeof (headers as Headers).get === "function"
    ) {
      const fromHeaders = parseRetryAfterMs(headers as Headers);
      if (fromHeaders !== null) return fromHeaders;
    }
  }

  const text = collectGeminiErrorText(err);
  const match = text.match(/"retrydelay"\s*:\s*"([\d.]+)s"/);
  if (match) {
    const seconds = Number(match[1]);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.round(seconds * 1000);
    }
  }
  return null;
}

/**
 * 503 과부하 전용 백오프: retryIndex는 0부터 시작합니다 (0→15초, 1→30초, 2→60초).
 * 서버 지시값(Retry-After/retryDelay)이 더 크면 그 값을 우선하되 90초로 상한을 걸고,
 * 마지막에 ±20% 랜덤 지터를 곱합니다 (동시 재시도 몰림 방지).
 */
export function computeGeminiOverloadRetryDelayMs(params: {
  baseDelayMs: number;
  retryIndex: number;
  serverDelayMs?: number | null;
  random?: () => number;
}): number {
  const baseDelayMs = Math.max(0, Math.floor(params.baseDelayMs));
  const retryIndex = Math.max(0, Math.floor(params.retryIndex));
  const exponentialMs = baseDelayMs * 2 ** retryIndex;
  const serverDelayMs = Math.max(0, params.serverDelayMs ?? 0);
  const cappedMs = Math.min(
    DEFAULT_GEMINI_OVERLOAD_MAX_DELAY_MS,
    Math.max(exponentialMs, serverDelayMs),
  );
  const rawRandom = params.random ? params.random() : Math.random();
  const clampedRandom = Math.min(1, Math.max(0, rawRandom));
  const jitterFactor = 0.8 + clampedRandom * 0.4;
  return Math.round(cappedMs * jitterFactor);
}

/**
 * 한국어/ASCII 혼합 패치노트의 Gemini 토큰 수를 보수적으로 추정합니다.
 * (비ASCII 1.15 토큰/자, ASCII 0.35 토큰/자)
 */
export function estimateGeminiTokens(text: string): number {
  if (!text) return 0;
  let nonAscii = 0;
  let ascii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) {
      nonAscii++;
    } else {
      ascii++;
    }
  }
  return Math.ceil(nonAscii * 1.15 + ascii * 0.35);
}

export interface GeminiModelRateLimiterOptions {
  minIntervalMs: number;
  maxRequestsPerWindow?: number;
  maxTokensPerWindow?: number;
  windowMs?: number;
  now?: () => number;
  sleepImpl?: (ms: number) => Promise<void>;
}

export interface GeminiRateLimitLease {
  updateTokens: (actualTokens: number) => void;
}

/**
 * Gemini 모델별 5 RPM + 250K TPM 롤링 윈도우 제한기.
 * 최소 요청 간격, 분당 요청 수(RPM), 분당 토큰 수(TPM)를 모두 만족할 때까지 대기합니다.
 */
export class GeminiModelRateLimiter {
  private readonly entriesByModel = new Map<
    string,
    Array<{ timestamp: number; tokens: number }>
  >();
  private readonly lastRequestAtByModel = new Map<string, number>();
  private chain: Promise<unknown> = Promise.resolve();

  private readonly minIntervalMs: number;
  private readonly maxRequestsPerWindow: number;
  private readonly maxTokensPerWindow: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly sleepImpl: (ms: number) => Promise<void>;

  constructor(options: GeminiModelRateLimiterOptions) {
    this.minIntervalMs = Math.max(0, Math.floor(options.minIntervalMs));
    this.maxRequestsPerWindow = Math.max(
      0,
      Math.floor(options.maxRequestsPerWindow ?? 0),
    );
    this.maxTokensPerWindow = Math.max(
      0,
      Math.floor(options.maxTokensPerWindow ?? 0),
    );
    this.windowMs = Math.max(
      1_000,
      Math.floor(options.windowMs ?? DEFAULT_GEMINI_RATE_WINDOW_MS),
    );
    this.now = options.now ?? (() => Date.now());
    this.sleepImpl = options.sleepImpl ?? sleep;
  }

  waitTurn(
    model: string,
    estimatedTokens = 0,
  ): Promise<GeminiRateLimitLease> {
    const safeTokens = Math.max(0, Math.ceil(estimatedTokens));
    const run = async (): Promise<GeminiRateLimitLease> => {
      const entries = this.entriesByModel.get(model) ?? [];
      this.entriesByModel.set(model, entries);

      while (true) {
        const currentNow = this.now();
        while (
          entries.length > 0 &&
          currentNow - entries[0].timestamp >= this.windowMs
        ) {
          entries.shift();
        }

        const lastRequestAt = this.lastRequestAtByModel.get(model) ?? -Infinity;
        const intervalWaitMs =
          this.minIntervalMs > 0 && Number.isFinite(lastRequestAt)
            ? Math.max(0, lastRequestAt + this.minIntervalMs - currentNow)
            : 0;

        let rpmWaitMs = 0;
        if (
          this.maxRequestsPerWindow > 0 &&
          entries.length >= this.maxRequestsPerWindow
        ) {
          rpmWaitMs = Math.max(
            0,
            entries[0].timestamp + this.windowMs - currentNow,
          );
        }

        let tpmWaitMs = 0;
        if (this.maxTokensPerWindow > 0 && entries.length > 0) {
          let usedTokens = 0;
          for (const entry of entries) {
            usedTokens += entry.tokens;
          }
          if (usedTokens + safeTokens > this.maxTokensPerWindow) {
            let remaining = usedTokens;
            let expireIdx = entries.length - 1;
            for (let i = 0; i < entries.length; i++) {
              remaining -= entries[i].tokens;
              expireIdx = i;
              if (remaining + safeTokens <= this.maxTokensPerWindow) {
                break;
              }
            }
            tpmWaitMs = Math.max(
              0,
              entries[expireIdx].timestamp + this.windowMs - currentNow,
            );
          }
        }

        const waitMs = Math.max(intervalWaitMs, rpmWaitMs, tpmWaitMs);
        if (waitMs > 0) {
          await this.sleepImpl(waitMs);
          continue;
        }
        break;
      }

      const startedAt = this.now();
      const entry = { timestamp: startedAt, tokens: safeTokens };
      entries.push(entry);
      this.lastRequestAtByModel.set(model, startedAt);

      return {
        updateTokens: (actualTokens: number) => {
          if (Number.isFinite(actualTokens) && actualTokens > 0) {
            entry.tokens = Math.ceil(actualTokens);
          }
        },
      };
    };

    const next = this.chain.then(run, run);
    this.chain = next.catch(() => {});
    return next;
  }
}

interface GeminiExecuteResult {
  parsedJson: unknown;
  requestedModel: string;
  modelVersion: string | null;
  usage: LlmUsageMetadata;
  attemptedModels: string[];
  failedModels: string[];
  quotaExhaustedModels: string[];
  attempt: number;
}

function buildGeminiUsageMetadata(
  usage: LlmUsageMetadata | undefined,
): LlmUsageMetadata {
  return {
    ...(usage?.promptTokenCount !== undefined
      ? { promptTokenCount: usage.promptTokenCount }
      : {}),
    ...(usage?.candidatesTokenCount !== undefined
      ? { candidatesTokenCount: usage.candidatesTokenCount }
      : {}),
    ...(usage?.thoughtsTokenCount !== undefined
      ? { thoughtsTokenCount: usage.thoughtsTokenCount }
      : {}),
    ...(usage?.totalTokenCount !== undefined
      ? { totalTokenCount: usage.totalTokenCount }
      : {}),
  };
}

async function executeGeminiJsonRequest(params: {
  apiKey: string;
  generateImpl?: GeminiGenerateImpl;
  generateStreamImpl?: GeminiGenerateStreamImpl;
  models: string[];
  exhaustedModels: Set<string>;
  systemPrompt: string;
  userPrompt: string;
  schemaName: string;
  responseSchema: Schema;
  temperature: number;
  maxOutputTokens: number;
  requestTimeoutMs: number;
  firstChunkTimeoutMs?: number;
  idleTimeoutMs?: number;
  retryDelayMs: number;
  burstBaseDelayMs: number;
  overloadBaseDelayMs: number;
  maxOverloadRetries: number;
  randomImpl?: () => number;
  rateLimiter: GeminiModelRateLimiter;
  transientAttemptsPerModel: number;
  maxBurstRetries: number;
  maxTotalAttempts: number;
  deadlineAt: number | null;
  logPrefix: string;
  validateParsedJson?: (parsedJson: unknown) => void;
}): Promise<GeminiExecuteResult> {
  const attemptedModels: string[] = [];
  const failedModels: string[] = [];
  const quotaExhaustedModels: string[] = [];
  let totalAttempts = 0;
  let lastError: Error | null = null;
  let stopAll = false;

  const firstChunkTimeoutMs = Math.max(
    0,
    Math.floor(
      params.firstChunkTimeoutMs ?? DEFAULT_GEMINI_FIRST_CHUNK_TIMEOUT_MS,
    ),
  );
  const idleTimeoutMs = Math.max(
    0,
    Math.floor(params.idleTimeoutMs ?? DEFAULT_GEMINI_IDLE_TIMEOUT_MS),
  );

  let client: GoogleGenAI | null = null;

  const callWithTimeout = async (
    model: string,
  ): Promise<GeminiGenerateResponse> => {
    let effectiveTotalTimeoutMs = params.requestTimeoutMs;
    if (params.deadlineAt !== null) {
      const remainingMs = params.deadlineAt - Date.now();
      if (remainingMs <= 0) {
        throw new GeminiTimeoutError(
          "total",
          0,
          `[${params.logPrefix}] 전체 시간 예산 초과로 중단 (model=${model})`,
        );
      }
      effectiveTotalTimeoutMs =
        params.requestTimeoutMs > 0
          ? Math.min(params.requestTimeoutMs, Math.max(1, remainingMs))
          : Math.max(1, remainingMs);
    }

    const controller = new AbortController();
    let abortError: GeminiTimeoutError | null = null;
    let totalTimer: ReturnType<typeof setTimeout> | null = null;
    let firstChunkTimer: ReturnType<typeof setTimeout> | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let receivedFirstChunk = false;

    const clearTimer = (t: ReturnType<typeof setTimeout> | null) => {
      if (t !== null) clearTimeout(t);
    };

    let rejectOnAbort: ((err: Error) => void) | null = null;
    const abortPromise = new Promise<never>((_, reject) => {
      rejectOnAbort = reject;
    });
    // Prevent unhandledRejection if abort fires after main promise settles
    abortPromise.catch(() => {});

    const triggerTimeout = (kind: TimeoutKind, ms: number, label: string) => {
      if (abortError) return;
      abortError = new GeminiTimeoutError(
        kind,
        ms,
        `${label} (${Math.round(ms / 1000)}s 초과, model=${model})`,
      );
      controller.abort(abortError);
      rejectOnAbort?.(abortError);
    };

    const armIdleTimer = () => {
      clearTimer(idleTimer);
      idleTimer = null;
      if (idleTimeoutMs > 0) {
        idleTimer = setTimeout(() => {
          triggerTimeout(
            "idle",
            idleTimeoutMs,
            "Gemini 스트림 정체 타임아웃",
          );
        }, idleTimeoutMs);
      }
    };

    const onChunkReceived = () => {
      if (!receivedFirstChunk) {
        receivedFirstChunk = true;
        clearTimer(firstChunkTimer);
        firstChunkTimer = null;
      }
      armIdleTimer();
    };

    if (effectiveTotalTimeoutMs > 0) {
      totalTimer = setTimeout(() => {
        triggerTimeout(
          "total",
          effectiveTotalTimeoutMs,
          "Gemini 전체 상한 타임아웃",
        );
      }, effectiveTotalTimeoutMs);
    }

    const effectiveFirstChunkMs =
      firstChunkTimeoutMs > 0 && effectiveTotalTimeoutMs > 0
        ? Math.min(firstChunkTimeoutMs, effectiveTotalTimeoutMs)
        : firstChunkTimeoutMs;

    if (
      effectiveFirstChunkMs > 0 &&
      (effectiveTotalTimeoutMs === 0 ||
        effectiveFirstChunkMs < effectiveTotalTimeoutMs)
    ) {
      firstChunkTimer = setTimeout(() => {
        triggerTimeout(
          "first_token",
          effectiveFirstChunkMs,
          "Gemini 초기 응답/첫 청크 타임아웃",
        );
      }, effectiveFirstChunkMs);
    }

    const request: GeminiGenerateRequest = {
      model,
      systemInstruction: params.systemPrompt,
      contents: params.userPrompt,
      responseSchema: params.responseSchema,
      schemaName: params.schemaName,
      temperature: params.temperature,
      maxOutputTokens: params.maxOutputTokens,
      signal: controller.signal,
    };

    try {
      if (params.generateImpl && !params.generateStreamImpl) {
        return await Promise.race([params.generateImpl(request), abortPromise]);
      }

      const streamPromise: Promise<AsyncIterable<GeminiStreamChunk>> =
        params.generateStreamImpl
          ? params.generateStreamImpl(request)
          : (async () => {
              client ??= new GoogleGenAI({ apiKey: params.apiKey });
              return client.models.generateContentStream({
                model,
                contents: params.userPrompt,
                config: {
                  systemInstruction: params.systemPrompt,
                  responseMimeType: "application/json",
                  responseSchema: params.responseSchema,
                  temperature: params.temperature,
                  maxOutputTokens: params.maxOutputTokens,
                  abortSignal: controller.signal,
                },
              });
            })();

      const stream = await Promise.race([streamPromise, abortPromise]);
      const iterator = stream[Symbol.asyncIterator]();
      const textParts: string[] = [];
      let totalTextChars = 0;
      let modelVersion: string | null = null;
      let usageMetadata: LlmUsageMetadata | undefined;
      const streamStartedAt = Date.now();
      let lastProgressLogAt = streamStartedAt;

      try {
        while (true) {
          const step = await Promise.race([iterator.next(), abortPromise]);
          if (step.done) break;
          const chunk = step.value;
          onChunkReceived();

          if (typeof chunk?.text === "string" && chunk.text.length > 0) {
            textParts.push(chunk.text);
            totalTextChars += chunk.text.length;
          }
          if (typeof chunk?.modelVersion === "string" && chunk.modelVersion) {
            modelVersion = chunk.modelVersion;
          }
          if (chunk?.usageMetadata) {
            usageMetadata = chunk.usageMetadata as LlmUsageMetadata;
          }

          const now = Date.now();
          if (now - lastProgressLogAt >= 15_000) {
            lastProgressLogAt = now;
            const elapsedSec = ((now - streamStartedAt) / 1000).toFixed(0);
            console.log(
              `[${params.logPrefix}] 스트리밍 수신 중... (${elapsedSec}s, ${totalTextChars.toLocaleString("en-US")}자)`,
            );
          }
        }
      } finally {
        if (abortError && typeof iterator.return === "function") {
          void Promise.resolve(iterator.return()).catch(() => {});
        }
      }

      return {
        text: textParts.join(""),
        modelVersion,
        usageMetadata,
      };
    } catch (err) {
      if (abortError) throw abortError;
      throw err;
    } finally {
      clearTimer(totalTimer);
      clearTimer(firstChunkTimer);
      clearTimer(idleTimer);
    }
  };

  const sleepWithinBudget = async (ms: number): Promise<boolean> => {
    if (ms <= 0) return true;
    if (params.deadlineAt !== null) {
      const remainingMs = params.deadlineAt - Date.now();
      if (ms > remainingMs) return false;
    }
    await sleep(ms);
    return true;
  };

  const markFailed = (model: string) => {
    if (!failedModels.includes(model)) failedModels.push(model);
  };
  const estimatedPromptTokens =
    estimateGeminiTokens(params.systemPrompt) +
    estimateGeminiTokens(params.userPrompt);

  for (
    let modelIdx = 0;
    modelIdx < params.models.length && !stopAll;
    modelIdx++
  ) {
    const activeModel = params.models[modelIdx];
    if (params.exhaustedModels.has(activeModel)) {
      continue;
    }
    if (!attemptedModels.includes(activeModel)) {
      attemptedModels.push(activeModel);
    }

    let transientAttempt = 0;
    let burstRetries = 0;
    let unknown429Retries = 0;
    let overloadRetries = 0;

    while (true) {
      if (totalAttempts >= params.maxTotalAttempts) {
        stopAll = true;
        break;
      }
      if (params.deadlineAt !== null && Date.now() >= params.deadlineAt) {
        lastError = new Error(
          `[${params.logPrefix}] 전체 시간 예산 초과로 중단 (model=${activeModel})`,
        );
        stopAll = true;
        break;
      }

      totalAttempts++;
      const lease = await params.rateLimiter.waitTurn(
        activeModel,
        estimatedPromptTokens,
      );
      console.log(
        `[${params.logPrefix}] 모델 ${modelIdx + 1}/${params.models.length} (${activeModel}) 시도 ${totalAttempts} 요청`,
      );

      try {
        const outcome = await callWithTimeout(activeModel);
        const actualTokens =
          outcome.usageMetadata?.totalTokenCount ??
          ((outcome.usageMetadata?.promptTokenCount ?? 0) +
            (outcome.usageMetadata?.candidatesTokenCount ?? 0));
        if (actualTokens > 0) {
          lease.updateTokens(actualTokens);
        }
        const text = (outcome.text ?? "").trim();
        if (!text) {
          transientAttempt++;
          lastError = new Error(
            `Gemini 응답이 비어 있습니다 (model=${activeModel}).`,
          );
          console.warn(
            `[${params.logPrefix}] ${activeModel} 빈 응답 (transient ${transientAttempt}/${params.transientAttemptsPerModel})`,
          );
          if (transientAttempt < params.transientAttemptsPerModel) {
            if (
              await sleepWithinBudget(
                params.retryDelayMs * transientAttempt,
              )
            ) {
              continue;
            }
          }
          markFailed(activeModel);
          break;
        }

        let parsedJson: unknown;
        let failureStage: "parse" | "validation" = "parse";
        try {
          parsedJson = parseJsonObjectFromLlmText(text);
          if (params.validateParsedJson) {
            failureStage = "validation";
            params.validateParsedJson(parsedJson);
          }
        } catch (err) {
          transientAttempt++;
          const reason =
            failureStage === "validation"
              ? formatValidationError(err)
              : err instanceof Error
                ? err.message
                : String(err);
          const failureLabel =
            failureStage === "validation" ? "스키마 검증 실패" : "JSON 파싱 실패";
          lastError = new Error(
            `Gemini ${failureStage === "validation" ? "응답 스키마 검증 실패" : "JSON 응답 파싱 실패"} (model=${activeModel}): ${reason}`,
          );
          console.warn(
            `[${params.logPrefix}] ${activeModel} ${failureLabel} (transient ${transientAttempt}/${params.transientAttemptsPerModel}): ${reason}`,
          );
          if (transientAttempt < params.transientAttemptsPerModel) {
            if (
              await sleepWithinBudget(
                params.retryDelayMs * transientAttempt,
              )
            ) {
              continue;
            }
          }
          markFailed(activeModel);
          break;
        }

        return {
          parsedJson,
          requestedModel: activeModel,
          modelVersion: outcome.modelVersion ?? null,
          usage: buildGeminiUsageMetadata(outcome.usageMetadata),
          attemptedModels,
          failedModels,
          quotaExhaustedModels,
          attempt: totalAttempts,
        };
      } catch (err) {
        const kind = classifyGeminiError(err);
        const errMessage =
          err instanceof Error ? err.message : String(err);

        if (kind === "auth") {
          throw new Error(
            `Gemini 인증/결제 실패 (HTTP ${readGeminiErrorStatus(err) ?? "unknown"}, model=${activeModel}): ${errMessage}`,
          );
        }

        if (kind === "quota_exceeded") {
          params.exhaustedModels.add(activeModel);
          if (!quotaExhaustedModels.includes(activeModel)) {
            quotaExhaustedModels.push(activeModel);
          }
          markFailed(activeModel);
          lastError = new Error(
            `Gemini 일일 할당량 소진 (quota_exceeded, model=${activeModel}): ${errMessage}`,
          );
          console.warn(
            `[${params.logPrefix}] ${activeModel} 일일 할당량 소진 → 재시도 없이 다음 모델로 폴백`,
          );
          break;
        }

        if (kind === "rate_limit_exceeded" || kind === "too_many_requests") {
          lastError = new Error(
            `Gemini ${kind} (model=${activeModel}): ${errMessage}`,
          );
          if (burstRetries < params.maxBurstRetries) {
            const exponentialMs =
              params.burstBaseDelayMs * 2 ** burstRetries;
            const serverMs = extractGeminiRetryDelayMs(err) ?? 0;
            const waitMs = Math.min(90_000, Math.max(exponentialMs, serverMs));
            burstRetries++;
            console.warn(
              `[${params.logPrefix}] ${activeModel} ${kind} → ${Math.round(waitMs / 1000)}s 백오프 후 재시도 (${burstRetries}/${params.maxBurstRetries})`,
            );
            if (await sleepWithinBudget(waitMs)) {
              continue;
            }
          }
          markFailed(activeModel);
          break;
        }

        if (kind === "unknown_429") {
          lastError = new Error(
            `Gemini 429 (미분류, model=${activeModel}): ${errMessage}`,
          );
          if (unknown429Retries < 1) {
            unknown429Retries++;
            const exponentialMs =
              params.burstBaseDelayMs * 2 ** (unknown429Retries - 1);
            const serverMs = extractGeminiRetryDelayMs(err) ?? 0;
            const waitMs = Math.min(90_000, Math.max(exponentialMs, serverMs));
            console.warn(
              `[${params.logPrefix}] ${activeModel} 미분류 429 → ${Math.round(waitMs / 1000)}s 백오프 후 1회 재시도`,
            );
            if (await sleepWithinBudget(waitMs)) {
              continue;
            }
          }
          params.exhaustedModels.add(activeModel);
          if (!quotaExhaustedModels.includes(activeModel)) {
            quotaExhaustedModels.push(activeModel);
          }
          markFailed(activeModel);
          break;
        }

        if (kind === "overloaded") {
          lastError = new Error(
            `Gemini overloaded (503, model=${activeModel}): ${errMessage}`,
          );
          if (overloadRetries < params.maxOverloadRetries) {
            const serverMs = extractGeminiRetryDelayMs(err) ?? 0;
            const waitMs = computeGeminiOverloadRetryDelayMs({
              baseDelayMs: params.overloadBaseDelayMs,
              retryIndex: overloadRetries,
              serverDelayMs: serverMs,
              random: params.randomImpl,
            });
            overloadRetries++;
            console.warn(
              `[${params.logPrefix}] ${activeModel} overloaded (503) → ${Math.round(waitMs / 1000)}s 백오프 후 재시도 (${overloadRetries}/${params.maxOverloadRetries})`,
            );
            if (await sleepWithinBudget(waitMs)) {
              continue;
            }
          }
          markFailed(activeModel);
          break;
        }

        if (kind === "unavailable") {
          markFailed(activeModel);
          lastError = new Error(
            `Gemini 모델 사용 불가 (model=${activeModel}): ${errMessage}`,
          );
          console.warn(
            `[${params.logPrefix}] ${activeModel} 사용 불가 → 다음 모델로 폴백`,
          );
          break;
        }

        transientAttempt++;
        lastError =
          err instanceof Error ? err : new Error(String(err));
        console.warn(
          `[${params.logPrefix}] ${activeModel} transient 오류 (kind=${kind}, ${transientAttempt}/${params.transientAttemptsPerModel}): ${errMessage}`,
        );
        if (transientAttempt < params.transientAttemptsPerModel) {
          if (await sleepWithinBudget(params.retryDelayMs * transientAttempt)) {
            continue;
          }
        }
        markFailed(activeModel);
        break;
      }
    }
  }

  throw (
    lastError ??
    new Error(`[${params.logPrefix}] Gemini 요청에 실패했습니다.`)
  );
}

async function refinePatchClassificationWithGemini(params: {
  basePatch: PatchSummary;
  apiKey: string;
  generateImpl?: GeminiGenerateImpl;
  generateStreamImpl?: GeminiGenerateStreamImpl;
  models: string[];
  exhaustedModels: Set<string>;
  requestTimeoutMs: number;
  firstChunkTimeoutMs?: number;
  idleTimeoutMs?: number;
  retryDelayMs: number;
  burstBaseDelayMs: number;
  overloadBaseDelayMs: number;
  maxOverloadRetries: number;
  randomImpl?: () => number;
  rateLimiter: GeminiModelRateLimiter;
  transientAttemptsPerModel: number;
  maxTotalAttempts: number;
  deadlineAt: number | null;
}): Promise<RefinementPassResult> {
  const baseUserPrompt = buildRefinementUserPrompt(params.basePatch);
  const res = await executeGeminiJsonRequest({
    apiKey: params.apiKey,
    generateImpl: params.generateImpl,
    generateStreamImpl: params.generateStreamImpl,
    models: params.models,
    exhaustedModels: params.exhaustedModels,
    systemPrompt: REFINEMENT_SYSTEM_PROMPT,
    userPrompt: baseUserPrompt,
    schemaName: "maple_patch_refinement",
    responseSchema: PATCH_REFINEMENT_RESPONSE_SCHEMA,
    temperature: 0.1,
    maxOutputTokens: DEFAULT_GEMINI_REFINEMENT_MAX_OUTPUT_TOKENS,
    requestTimeoutMs: params.requestTimeoutMs,
    firstChunkTimeoutMs: params.firstChunkTimeoutMs,
    idleTimeoutMs: params.idleTimeoutMs,
    retryDelayMs: params.retryDelayMs,
    burstBaseDelayMs: params.burstBaseDelayMs,
    overloadBaseDelayMs: params.overloadBaseDelayMs,
    maxOverloadRetries: params.maxOverloadRetries,
    randomImpl: params.randomImpl,
    rateLimiter: params.rateLimiter,
    transientAttemptsPerModel: params.transientAttemptsPerModel,
    maxBurstRetries: DEFAULT_GEMINI_MAX_BURST_RETRIES,
    maxTotalAttempts: params.maxTotalAttempts,
    deadlineAt: params.deadlineAt,
    logPrefix: "gemini:pass2",
  });

  const parsed = res.parsedJson as { refinements?: unknown };
  if (!parsed || !Array.isArray(parsed.refinements)) {
    throw new Error("2차 보정 응답에 refinements 배열이 없습니다.");
  }

  const { patch, refinedItemCount, notes } = applyRefinementEntries(
    params.basePatch,
    parsed.refinements,
  );
  console.log(
    `[gemini:pass2] 성공 (시도 ${res.attempt}, model=${res.modelVersion ?? res.requestedModel}, refined=${refinedItemCount}/${params.basePatch.items.length})`,
  );

  return {
    patch,
    notes,
    meta: {
      enabled: true,
      applied: true,
      requestedModel: res.requestedModel,
      ...(res.attemptedModels.length > 1
        ? { attemptedModels: res.attemptedModels }
        : {}),
      ...(res.quotaExhaustedModels.length > 0
        ? { quotaExhaustedModels: res.quotaExhaustedModels }
        : {}),
      modelVersion: res.modelVersion,
      refinedItemCount,
      usage: res.usage,
    },
  };
}

export async function analyzePatchWithGemini(
  options: AnalyzePatchOptions,
): Promise<AnalyzePatchResult> {
  const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY ?? "").trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY 환경변수가 설정되지 않았습니다. .env 파일 또는 GitHub Secrets를 확인하세요.",
    );
  }

  const pipelineStartedAt = Date.now();
  const modelConfig = resolveGeminiModelConfig(
    { rawText: options.rawText, fallbackModels: options.geminiFallbackModels },
    process.env,
  );
  const selection = selectGeminiModel({
    rawText: options.rawText,
    prevRawText: options.prevRawText,
    modelOverride: options.model,
    fallbackModels: options.geminiFallbackModels,
  });
  const candidateModels =
    selection.models && selection.models.length > 0
      ? selection.models
      : [selection.model];

  const retryDelayMs = Math.max(
    0,
    Math.floor(
      options.retryDelayMs ??
        readEnvNonNegativeInt(
          process.env.GEMINI_RETRY_DELAY_MS,
          DEFAULT_GEMINI_RETRY_DELAY_MS,
        ),
    ),
  );
  const instantDelays = retryDelayMs === 0;
  const burstBaseDelayMs = instantDelays
    ? 0
    : Math.max(
        0,
        Math.floor(
          options.rateLimitDelayMs ?? DEFAULT_GEMINI_BURST_BASE_DELAY_MS,
        ),
      );
  // 0도 유효한 설정(비활성화)이므로 `||` 기본값 병합 대신 `??`와
  // Number.isFinite(v) && v >= 0 검사를 갖춘 readEnvNonNegativeInt를 사용합니다.
  const overloadBaseDelayMs = instantDelays
    ? 0
    : Math.max(
        0,
        Math.floor(
          options.overloadBaseDelayMs ??
            readEnvNonNegativeInt(
              process.env.GEMINI_OVERLOAD_BASE_DELAY_MS,
              DEFAULT_GEMINI_OVERLOAD_BASE_DELAY_MS,
            ),
        ),
      );
  const maxOverloadRetries = Math.max(
    0,
    Math.floor(
      options.overloadMaxRetries ??
        readEnvNonNegativeInt(
          process.env.GEMINI_OVERLOAD_MAX_RETRIES,
          DEFAULT_GEMINI_OVERLOAD_MAX_RETRIES,
        ),
    ),
  );
  const rateLimiter = new GeminiModelRateLimiter({
    minIntervalMs: instantDelays
      ? 0
      : DEFAULT_GEMINI_FLASH_MIN_REQUEST_INTERVAL_MS,
    maxRequestsPerWindow: instantDelays ? 0 : DEFAULT_GEMINI_RPM_LIMIT,
    maxTokensPerWindow: instantDelays ? 0 : DEFAULT_GEMINI_TPM_LIMIT,
    windowMs: DEFAULT_GEMINI_RATE_WINDOW_MS,
  });
  const requestTimeoutMs = Math.max(
    0,
    Math.floor(
      options.requestTimeoutMs ??
        readEnvNonNegativeInt(
          process.env.GEMINI_TIMEOUT_MS,
          DEFAULT_GEMINI_REQUEST_TIMEOUT_MS,
        ),
    ),
  );
  const firstChunkTimeoutMs = Math.max(
    0,
    Math.floor(
      options.firstTokenTimeoutMs ??
        readEnvNonNegativeInt(
          process.env.GEMINI_FIRST_CHUNK_TIMEOUT_MS,
          DEFAULT_GEMINI_FIRST_CHUNK_TIMEOUT_MS,
        ),
    ),
  );
  const idleTimeoutMs = Math.max(
    0,
    Math.floor(
      options.idleTimeoutMs ??
        readEnvNonNegativeInt(
          process.env.GEMINI_IDLE_TIMEOUT_MS,
          DEFAULT_GEMINI_IDLE_TIMEOUT_MS,
        ),
    ),
  );
  const enableRefinement =
    options.enableSecondPassRefinement ??
    (process.env.GEMINI_ENABLE_REFINEMENT?.trim().toLowerCase() !== "false");
  const refinementTimeoutMs = Math.max(
    0,
    Math.floor(
      options.refinementTimeoutMs ??
        readEnvNonNegativeInt(
          process.env.GEMINI_REFINEMENT_TIMEOUT_MS,
          DEFAULT_GEMINI_REFINEMENT_TIMEOUT_MS,
        ),
    ),
  );
  const totalBudgetMs = Math.max(
    0,
    Math.floor(options.totalBudgetMs ?? DEFAULT_GEMINI_TOTAL_BUDGET_MS),
  );
  const deadlineAt =
    totalBudgetMs > 0 ? pipelineStartedAt + totalBudgetMs : null;
  // Pass 2가 활성화된 경우 Pass 1 재시도가 전체 예산을 고갈시켜 Pass 2를 생략하지 않도록
  // Pass 2 전용 시간 창(기본 최대 240s, 전체 예산의 최대 50%)을 사전 확보합니다.
  const desiredPass2ReserveMs =
    refinementTimeoutMs > 0
      ? Math.min(refinementTimeoutMs, DEFAULT_GEMINI_PASS2_RESERVE_MS)
      : DEFAULT_GEMINI_PASS2_RESERVE_MS;
  const pass2ReserveMs =
    enableRefinement && totalBudgetMs > 0
      ? Math.min(desiredPass2ReserveMs, Math.floor(totalBudgetMs * 0.5))
      : 0;
  const pass1DeadlineAt =
    deadlineAt !== null
      ? pipelineStartedAt + Math.max(1, totalBudgetMs - pass2ReserveMs)
      : null;
  const transientAttemptsPerModel = Math.max(
    1,
    Math.floor(
      options.attemptsPerModel ??
        DEFAULT_GEMINI_TRANSIENT_ATTEMPTS_PER_MODEL,
    ),
  );

  const exhaustedModels = new Set<string>();

  const baseUserPrompt = buildUserPrompt({
    rawText: options.rawText,
    version: options.version,
    server: options.server,
    sourceUrl: options.sourceUrl,
    patchId: options.patchId,
    publishedAt: options.publishedAt,
    updatedAt: options.updatedAt,
    prevRawText: options.prevRawText,
    previousVersionId: options.previousVersionId,
    revisionNotes: options.revisionNotes,
  });

  let pass1Validation: ValidationResult | null = null;
  const res = await executeGeminiJsonRequest({
    apiKey,
    generateImpl: options.geminiGenerateImpl,
    generateStreamImpl: options.geminiGenerateStreamImpl,
    models: candidateModels,
    exhaustedModels,
    systemPrompt: SYSTEM_PROMPT,
    userPrompt: baseUserPrompt,
    schemaName: "maple_patch_summary",
    responseSchema: PATCH_SUMMARY_RESPONSE_SCHEMA,
    temperature: 0.2,
    maxOutputTokens: DEFAULT_GEMINI_PASS1_MAX_OUTPUT_TOKENS,
    requestTimeoutMs,
    firstChunkTimeoutMs,
    idleTimeoutMs,
    retryDelayMs,
    burstBaseDelayMs,
    overloadBaseDelayMs,
    maxOverloadRetries,
    randomImpl: options.randomImpl,
    rateLimiter,
    transientAttemptsPerModel,
    maxBurstRetries: DEFAULT_GEMINI_MAX_BURST_RETRIES,
    maxTotalAttempts: Math.max(
      1,
      Math.floor(options.maxAttempts ?? candidateModels.length * 5),
    ),
    deadlineAt: pass1DeadlineAt,
    logPrefix: "gemini",
    validateParsedJson: (parsedJson) => {
      pass1Validation = validatePass1Patch(parsedJson, options);
    },
  });

  const validated =
    pass1Validation ?? validatePass1Patch(res.parsedJson, options);
  console.log(
    `[gemini] 성공 (시도 ${res.attempt}, requested=${res.requestedModel}, model=${res.modelVersion ?? res.requestedModel}, items=${validated.patch.items.length})`,
  );

  const authoritativePatch: PatchSummary = validated.patch;
  const pass1Notes = validated.notes;
  const llm: LlmExecutionMeta = {
    provider: "gemini",
    requestedModel: res.requestedModel,
    ...(res.attemptedModels.length > 1
      ? { attemptedModels: res.attemptedModels }
      : {}),
    ...(res.quotaExhaustedModels.length > 0
      ? { quotaExhaustedModels: res.quotaExhaustedModels }
      : {}),
    modelVersion: res.modelVersion,
    tier: selection.tier,
    routingReason:
      res.attemptedModels.length > 1
        ? `${selection.reason} (폴백 체인 ${res.attemptedModels.join("->")})`
        : selection.reason,
    charCount: selection.charCount,
    threshold: selection.threshold,
    usage: res.usage,
  };

  if (enableRefinement && authoritativePatch.items.length > 0) {
    const failedSet = new Set(res.failedModels);
    const pass2Models = dedupePreserveOrder([
      res.requestedModel,
      ...modelConfig.fullChain.filter(
        (m) =>
          m !== res.requestedModel &&
          !failedSet.has(m) &&
          !exhaustedModels.has(m),
      ),
    ]);

    const refinementTransientAttempts = Math.max(
      1,
      Math.floor(
        options.refinementAttemptsPerModel ??
          DEFAULT_GEMINI_TRANSIENT_ATTEMPTS_PER_MODEL,
      ),
    );
    const refinementMaxTotalAttempts = Math.max(
      1,
      Math.floor(
        options.refinementMaxAttempts ?? pass2Models.length * 5,
      ),
    );

    const elapsedMs = Date.now() - pipelineStartedAt;
    const remainingBudgetMs =
      totalBudgetMs > 0
        ? totalBudgetMs - elapsedMs
        : Number.POSITIVE_INFINITY;
    const minPass2BudgetMs = Math.min(
      60_000,
      refinementTimeoutMs > 0 ? refinementTimeoutMs : 60_000,
    );

    if (totalBudgetMs > 0 && remainingBudgetMs < minPass2BudgetMs) {
      const fallbackReason = `남은 전체 시간 예산 부족(${Math.max(0, Math.round(remainingBudgetMs / 1000))}s)으로 2차 보정 생략 (1차 결과 보존)`;
      console.warn(`[gemini:pass2] ${fallbackReason}`);
      return {
        patch: authoritativePatch,
        notes: pass1Notes,
        llm: {
          ...llm,
          refinement: {
            enabled: true,
            applied: false,
            requestedModel: pass2Models[0] ?? selection.model,
            modelVersion: null,
            refinedItemCount: 0,
            fallbackReason,
            usage: {},
          },
        },
      };
    }

    const effectiveRefinementTimeoutMs =
      totalBudgetMs > 0 && refinementTimeoutMs > 0
        ? Math.min(
            refinementTimeoutMs,
            Math.max(1_000, Math.floor(remainingBudgetMs)),
          )
        : refinementTimeoutMs;

    const exhaustedBeforePass2 = new Set(exhaustedModels);
    try {
      const refined = await refinePatchClassificationWithGemini({
        basePatch: authoritativePatch,
        apiKey,
        generateImpl: options.geminiGenerateImpl,
        generateStreamImpl: options.geminiGenerateStreamImpl,
        models: pass2Models,
        exhaustedModels,
        requestTimeoutMs: effectiveRefinementTimeoutMs,
        firstChunkTimeoutMs,
        idleTimeoutMs,
        retryDelayMs,
        burstBaseDelayMs,
        overloadBaseDelayMs,
        maxOverloadRetries,
        randomImpl: options.randomImpl,
        rateLimiter,
        transientAttemptsPerModel: refinementTransientAttempts,
        maxTotalAttempts: refinementMaxTotalAttempts,
        deadlineAt,
      });
      return {
        patch: refined.patch,
        notes: [...pass1Notes, ...refined.notes],
        llm: {
          ...llm,
          refinement: refined.meta,
        },
      };
    } catch (refineErr) {
      const fallbackReason =
        refineErr instanceof Error ? refineErr.message : String(refineErr);
      const newlyExhausted = [...exhaustedModels].filter(
        (m) => !exhaustedBeforePass2.has(m),
      );
      console.warn(
        `[gemini:pass2] 2차 AI 규칙 보정 실패 — 1차 결과 유지: ${fallbackReason}`,
      );
      return {
        patch: authoritativePatch,
        notes: pass1Notes,
        llm: {
          ...llm,
          refinement: {
            enabled: true,
            applied: false,
            requestedModel: pass2Models[0] ?? selection.model,
            modelVersion: null,
            refinedItemCount: 0,
            ...(newlyExhausted.length > 0
              ? { quotaExhaustedModels: newlyExhausted }
              : {}),
            fallbackReason,
            usage: {},
          },
        },
      };
    }
  }

  return {
    patch: authoritativePatch,
    notes: pass1Notes,
    llm,
  };
}

/**
 * 이미 추출된 패치 JSON에 대해 1차(20만 자 원문) 없이 2차 분류·채점·규칙 보정(Pass 2)만
 * 단독 재실행합니다. 채점 알고리즘/프롬프트 개편 시 최신 메인 패치를 저비용으로 재정렬할 때 사용합니다.
 */
export async function rescorePatchWithGemini(
  patch: PatchSummary,
  options: {
    apiKey?: string;
    model?: string;
    geminiGenerateImpl?: GeminiGenerateImpl;
    geminiGenerateStreamImpl?: GeminiGenerateStreamImpl;
    retryDelayMs?: number;
    firstTokenTimeoutMs?: number;
    idleTimeoutMs?: number;
  } = {},
): Promise<RefinementPassResult> {
  const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY ?? "").trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY 환경변수가 설정되지 않았습니다. .env 파일 또는 GitHub Secrets를 확인하세요.",
    );
  }

  const selection = selectGeminiModel({
    rawText: patch.title,
    modelOverride: options.model,
  });
  const models =
    selection.models && selection.models.length > 0
      ? selection.models
      : [selection.model];

  const retryDelayMs = Math.max(
    0,
    Math.floor(
      options.retryDelayMs ??
        readEnvNonNegativeInt(
          process.env.GEMINI_RETRY_DELAY_MS,
          DEFAULT_GEMINI_RETRY_DELAY_MS,
        ),
    ),
  );
  const instantDelays = retryDelayMs === 0;
  const burstBaseDelayMs = instantDelays
    ? 0
    : DEFAULT_GEMINI_BURST_BASE_DELAY_MS;
  const overloadBaseDelayMs = instantDelays
    ? 0
    : readEnvNonNegativeInt(
        process.env.GEMINI_OVERLOAD_BASE_DELAY_MS,
        DEFAULT_GEMINI_OVERLOAD_BASE_DELAY_MS,
      );
  const maxOverloadRetries = readEnvNonNegativeInt(
    process.env.GEMINI_OVERLOAD_MAX_RETRIES,
    DEFAULT_GEMINI_OVERLOAD_MAX_RETRIES,
  );
  const rateLimiter = new GeminiModelRateLimiter({
    minIntervalMs: instantDelays
      ? 0
      : DEFAULT_GEMINI_FLASH_MIN_REQUEST_INTERVAL_MS,
    maxRequestsPerWindow: instantDelays ? 0 : DEFAULT_GEMINI_RPM_LIMIT,
    maxTokensPerWindow: instantDelays ? 0 : DEFAULT_GEMINI_TPM_LIMIT,
    windowMs: DEFAULT_GEMINI_RATE_WINDOW_MS,
  });
  const refinementTimeoutMs = readEnvNonNegativeInt(
    process.env.GEMINI_REFINEMENT_TIMEOUT_MS,
    DEFAULT_GEMINI_REFINEMENT_TIMEOUT_MS,
  );
  const firstChunkTimeoutMs = Math.max(
    0,
    Math.floor(
      options.firstTokenTimeoutMs ??
        readEnvNonNegativeInt(
          process.env.GEMINI_FIRST_CHUNK_TIMEOUT_MS,
          DEFAULT_GEMINI_FIRST_CHUNK_TIMEOUT_MS,
        ),
    ),
  );
  const idleTimeoutMs = Math.max(
    0,
    Math.floor(
      options.idleTimeoutMs ??
        readEnvNonNegativeInt(
          process.env.GEMINI_IDLE_TIMEOUT_MS,
          DEFAULT_GEMINI_IDLE_TIMEOUT_MS,
        ),
    ),
  );

  return refinePatchClassificationWithGemini({
    basePatch: patch,
    apiKey,
    generateImpl: options.geminiGenerateImpl,
    generateStreamImpl: options.geminiGenerateStreamImpl,
    models,
    exhaustedModels: new Set<string>(),
    requestTimeoutMs: refinementTimeoutMs,
    firstChunkTimeoutMs,
    idleTimeoutMs,
    retryDelayMs,
    burstBaseDelayMs,
    overloadBaseDelayMs,
    maxOverloadRetries,
    rateLimiter,
    transientAttemptsPerModel: DEFAULT_GEMINI_TRANSIENT_ATTEMPTS_PER_MODEL,
    maxTotalAttempts: models.length * 5,
    deadlineAt: Date.now() + DEFAULT_GEMINI_TOTAL_BUDGET_MS,
  });
}

export async function analyzePatch(
  options: AnalyzePatchOptions,
): Promise<AnalyzePatchResult> {
  const providerRaw =
    options.provider ??
    process.env.LLM_PROVIDER?.trim().toLowerCase() ??
    DEFAULT_LLM_PROVIDER;

  if (providerRaw === "openrouter") {
    return analyzePatchWithOpenRouter(options);
  }
  if (providerRaw === "gemini") {
    return analyzePatchWithGemini(options);
  }

  throw new Error(
    `지원하지 않는 LLM_PROVIDER 값입니다: ${String(providerRaw)} ("openrouter" 또는 "gemini"만 허용)`,
  );
}
