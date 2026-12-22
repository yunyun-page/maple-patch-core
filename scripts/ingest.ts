import {
  appendFile,
  mkdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ISO_DATE_RE, VERSION_RE, isSafeId } from "@/lib/safeId";
import {
  fetchLiveNoticeDetails,
  fetchLivePatchNoticeWithFallback,
  fetchLatestTestworldNotice,
  fetchPatchNotice,
  inspectLatestLiveNoticeWithFallback,
  isCloudflareBlockError,
  isGameMaintenanceError,
  loadRawNotice,
  redactProxySecrets,
  type FetchedPatchNotice,
} from "@/pipeline/fetcher";
import { extractVersionFromTitle } from "@/pipeline/nexonApi";
import { analyzePatch, type LlmRefinementMeta } from "@/pipeline/analyzer";
import { rebuildPatchIndexFile } from "@/lib/patchIndex";
import {
  findPrecedingTestworldPatch,
  shouldPauseLiveSyncDuringTestWeek,
} from "@/lib/patchCycle";
import {
  PatchIndexSchema,
  isAllowedNexonNoticeUrl,
  type PatchIndexEntry,
} from "@/lib/schema";

export interface CliArgs {
  url?: string;
  file?: string;
  version?: string;
  server: "live" | "test";
  prev?: string;
  noAutoPrev: boolean;
  publishedAt: string;
  dateExplicit: boolean;
  latest: boolean;
  noticeId?: number;
  crawl: boolean;
  model?: string;
  force: boolean;
  dryRun: boolean;
}

export function parseArgs(argv: string[]): CliArgs {
  const map = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      map.set(key, true);
    } else {
      map.set(key, next);
      i++;
    }
  }

  const version =
    typeof map.get("version") === "string" && String(map.get("version")).trim()
      ? String(map.get("version")).trim()
      : undefined;
  const server = (map.get("server") === "test" ? "test" : "live") as
    | "live"
    | "test";
  const latest = Boolean(map.get("latest"));
  const crawl = Boolean(map.get("crawl"));

  let noticeId: number | undefined;
  if (typeof map.get("notice-id") === "string") {
    const parsed = Number(map.get("notice-id"));
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error("--notice-id는 양의 정수여야 합니다.");
    }
    noticeId = parsed;
  }

  const dateExplicit = typeof map.get("date") === "string";
  const prev =
    typeof map.get("prev") === "string" ? String(map.get("prev")) : undefined;

  // 경로 조작·깨진 데이터 방지: 버전/이전 패치 ID/날짜 형식을 조기 검증합니다.
  if (version !== undefined && !VERSION_RE.test(version)) {
    throw new Error(`--version 형식이 올바르지 않습니다: ${JSON.stringify(version)}`);
  }
  if (prev !== undefined && !isSafeId(prev)) {
    throw new Error(`--prev 패치 ID 형식이 올바르지 않습니다: ${JSON.stringify(prev)}`);
  }
  if (dateExplicit && !ISO_DATE_RE.test(String(map.get("date")))) {
    throw new Error(
      `--date는 YYYY-MM-DD 형식이어야 합니다: ${JSON.stringify(String(map.get("date")))}`,
    );
  }

  const file =
    typeof map.get("file") === "string" ? String(map.get("file")) : undefined;
  const url =
    typeof map.get("url") === "string" ? String(map.get("url")) : undefined;

  // --file 단독 수집은 저장될 sourceUrl이 로컬 플레이스홀더가 되므로,
  // 유효한 https:// 원문 URL을 fail-fast로 강제합니다.
  if (file !== undefined && file.trim() !== "") {
    let isHttpsUrl = false;
    try {
      isHttpsUrl = url !== undefined && new URL(url).protocol === "https:";
    } catch {
      isHttpsUrl = false;
    }
    if (!isHttpsUrl) {
      throw new Error(
        "--file로 수집할 때는 유효한 https:// --url(공지 원문 URL)이 필요합니다. (로컬 파일만으로는 패치의 sourceUrl을 확정할 수 없습니다)",
      );
    }
  }

  return {
    url,
    file,
    version,
    server,
    prev,
    noAutoPrev: Boolean(map.get("no-auto-prev")),
    publishedAt: dateExplicit
      ? String(map.get("date"))
      : new Date().toISOString().slice(0, 10),
    dateExplicit,
    latest,
    noticeId,
    crawl,
    model:
      typeof map.get("model") === "string" && String(map.get("model")).trim()
        ? String(map.get("model")).trim()
        : undefined,
    force: Boolean(map.get("force")),
    dryRun: Boolean(map.get("dry-run")),
  };
}

export function validateNoticeUrlForServer(
  url: string,
  server: "live" | "test",
): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`공지 URL 형식이 올바르지 않습니다: ${url}`);
  }
  if (!isAllowedNexonNoticeUrl(url)) {
    throw new Error("공지 URL은 maplestory.nexon.com의 HTTPS 주소여야 합니다.");
  }

  const pathname = parsed.pathname.toLowerCase();
  const belongsToServer =
    server === "test"
      ? /^\/testworld\/(?:news\/all\/\d+|update\/[^/]+)\/?$/.test(pathname)
      : /^\/news\/update\/\d+\/?$/.test(pathname);
  if (!belongsToServer) {
    const expected =
      server === "test"
        ? "/testworld/news/all/{공지 ID}"
        : "/news/update/{공지 ID}";
    throw new Error(
      `--server ${server}와 공지 URL 경로가 일치하지 않습니다. ${expected} 형식의 URL을 사용하세요.`,
    );
  }
}

export interface MaintenanceDeferralState {
  count: number;
  firstAt?: string;
  lastAt?: string;
}

export interface CloudflareBlockState {
  count: number;
  firstAt?: string;
  lastAt?: string;
  maintenance?: MaintenanceDeferralState;
}

export const DEFAULT_CF_MAX_CONSECUTIVE_BLOCKS = 3;
export const DEFAULT_CF_STREAK_TTL_HOURS = 12;
export const DEFAULT_CF_MAX_DEFERRAL_HOURS = 2;
export const DEFAULT_MAINTENANCE_MAX_DEFERRAL_HOURS = 6;
export const DEFAULT_MAINTENANCE_STREAK_TTL_HOURS = 12;

export function normalizeMaintenanceState(
  raw: unknown,
  nowMs = Date.now(),
  ttlHours = DEFAULT_MAINTENANCE_STREAK_TTL_HOURS,
): MaintenanceDeferralState {
  if (!raw || typeof raw !== "object") return { count: 0 };
  const record = raw as { count?: unknown; firstAt?: unknown; lastAt?: unknown };
  const count =
    typeof record.count === "number" &&
    Number.isInteger(record.count) &&
    record.count > 0
      ? record.count
      : 0;
  if (count === 0) return { count: 0 };
  if (typeof record.lastAt !== "string") return { count: 0 };
  const lastMs = Date.parse(record.lastAt);
  if (!Number.isFinite(lastMs)) return { count: 0 };
  const ttlMs = Math.max(1, ttlHours) * 3_600_000;
  if (nowMs - lastMs > ttlMs) return { count: 0 };
  const firstAt =
    typeof record.firstAt === "string" && Number.isFinite(Date.parse(record.firstAt))
      ? record.firstAt
      : undefined;
  return {
    count,
    ...(firstAt ? { firstAt } : {}),
    lastAt: record.lastAt,
  };
}

export function normalizeCloudflareBlockState(
  raw: unknown,
  nowMs = Date.now(),
  ttlHours = DEFAULT_CF_STREAK_TTL_HOURS,
): CloudflareBlockState {
  if (!raw || typeof raw !== "object") return { count: 0 };
  const record = raw as {
    count?: unknown;
    firstAt?: unknown;
    lastAt?: unknown;
    maintenance?: unknown;
  };
  const maintenance = normalizeMaintenanceState(
    record.maintenance,
    nowMs,
    DEFAULT_MAINTENANCE_STREAK_TTL_HOURS,
  );
  const maintenanceField = maintenance.count > 0 ? { maintenance } : {};

  const count =
    typeof record.count === "number" &&
    Number.isInteger(record.count) &&
    record.count > 0
      ? record.count
      : 0;
  if (count === 0) return { count: 0, ...maintenanceField };
  if (typeof record.lastAt !== "string") return { count: 0, ...maintenanceField };
  const lastMs = Date.parse(record.lastAt);
  if (!Number.isFinite(lastMs)) return { count: 0, ...maintenanceField };
  const ttlMs = Math.max(1, ttlHours) * 3_600_000;
  if (nowMs - lastMs > ttlMs) return { count: 0, ...maintenanceField };
  const firstAt =
    typeof record.firstAt === "string" && Number.isFinite(Date.parse(record.firstAt))
      ? record.firstAt
      : undefined;
  return {
    count,
    ...(firstAt ? { firstAt } : {}),
    lastAt: record.lastAt,
    ...maintenanceField,
  };
}

export function evaluateCloudflareBlockFailure(params: {
  args: Pick<CliArgs, "latest" | "force">;
  stateFile?: string;
  prevState: CloudflareBlockState;
  maxConsecutiveBlocks?: number;
  maxDeferralHours?: number;
  nowIso?: string;
}): {
  shouldDefer: boolean;
  nextState: CloudflareBlockState;
  dirty: boolean;
  threshold: number;
  maxDeferralHours: number;
  elapsedMs: number;
  breachReason?: "count" | "elapsed" | "immediate";
} {
  const threshold = Math.max(
    1,
    Math.floor(params.maxConsecutiveBlocks ?? DEFAULT_CF_MAX_CONSECUTIVE_BLOCKS),
  );
  const maxDeferralHours = Math.max(
    0,
    params.maxDeferralHours ?? DEFAULT_CF_MAX_DEFERRAL_HOURS,
  );
  if (!params.stateFile || !params.args.latest || params.args.force) {
    return {
      shouldDefer: false,
      nextState: params.prevState,
      dirty: false,
      threshold,
      maxDeferralHours,
      elapsedMs: 0,
      breachReason: "immediate",
    };
  }
  const nowIso = params.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const nextCount = params.prevState.count + 1;
  const firstAt =
    params.prevState.count > 0
      ? (params.prevState.firstAt ?? params.prevState.lastAt ?? nowIso)
      : nowIso;
  const firstMs = Date.parse(firstAt);
  const elapsedMs =
    Number.isFinite(firstMs) && Number.isFinite(nowMs)
      ? Math.max(0, nowMs - firstMs)
      : 0;
  const maxElapsedMs = maxDeferralHours * 3_600_000;
  const elapsedBreached = maxElapsedMs > 0 && elapsedMs >= maxElapsedMs;
  const countBreached = nextCount >= threshold;
  const shouldDefer = !elapsedBreached && !countBreached;
  const breachReason = elapsedBreached
    ? "elapsed"
    : countBreached
      ? "count"
      : undefined;

  return {
    shouldDefer,
    nextState: {
      count: nextCount,
      firstAt,
      lastAt: nowIso,
      ...(params.prevState.maintenance?.count
        ? { maintenance: params.prevState.maintenance }
        : {}),
    },
    dirty: true,
    threshold,
    maxDeferralHours,
    elapsedMs,
    ...(breachReason ? { breachReason } : {}),
  };
}

export function evaluateCloudflareRecovery(params: {
  stateFile?: string;
  prevState: CloudflareBlockState;
  nowIso?: string;
}): {
  nextState: CloudflareBlockState;
  dirty: boolean;
} {
  const hasActiveMaintenance = Boolean(
    params.prevState.maintenance && params.prevState.maintenance.count > 0,
  );
  if (!params.stateFile || (params.prevState.count <= 0 && !hasActiveMaintenance)) {
    return { nextState: { count: 0 }, dirty: false };
  }
  return {
    nextState: {
      count: 0,
      lastAt: params.nowIso ?? new Date().toISOString(),
    },
    dirty: true,
  };
}

/** 본섭 자동 수집(--latest, 비강제) 중 게임 점검(OPENAPI00010)과 폴백 실패가 겹치면 오류 대신 다음 스케줄로 넘깁니다. */
export function shouldDeferForMaintenance(
  args: Pick<CliArgs, "server" | "latest" | "force">,
  err: unknown,
): boolean {
  return (
    args.server === "live" &&
    args.latest &&
    !args.force &&
    isGameMaintenanceError(err)
  );
}

/**
 * 본섭 게임 점검(OPENAPI00010 + HTML 폴백 실패)을 최대 유예 시간(기본 6시간)까지만 유예하고,
 * 벽시계 경과 시간이 상한에 도달하면 실패 처리해 알림이 발송되도록 합니다.
 */
export function evaluateMaintenanceFailure(params: {
  args: Pick<CliArgs, "server" | "latest" | "force">;
  err: unknown;
  stateFile?: string;
  prevState?: MaintenanceDeferralState;
  maxDeferralHours?: number;
  nowIso?: string;
}): {
  shouldDefer: boolean;
  nextState: MaintenanceDeferralState;
  dirty: boolean;
  maxDeferralHours: number;
  elapsedMs: number;
  breachReason?: "elapsed" | "immediate";
} {
  const maxDeferralHours = Math.max(
    0,
    params.maxDeferralHours ?? DEFAULT_MAINTENANCE_MAX_DEFERRAL_HOURS,
  );
  const prev = params.prevState ?? { count: 0 };
  if (!shouldDeferForMaintenance(params.args, params.err) || !params.stateFile) {
    return {
      shouldDefer: false,
      nextState: prev,
      dirty: false,
      maxDeferralHours,
      elapsedMs: 0,
      breachReason: "immediate",
    };
  }

  const nowIso = params.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const nextCount = prev.count + 1;
  const firstAt =
    prev.count > 0 ? (prev.firstAt ?? prev.lastAt ?? nowIso) : nowIso;
  const firstMs = Date.parse(firstAt);
  const elapsedMs =
    Number.isFinite(firstMs) && Number.isFinite(nowMs)
      ? Math.max(0, nowMs - firstMs)
      : 0;
  const maxElapsedMs = maxDeferralHours * 3_600_000;
  const elapsedBreached = maxElapsedMs > 0 && elapsedMs >= maxElapsedMs;

  return {
    shouldDefer: !elapsedBreached,
    nextState: {
      count: nextCount,
      firstAt,
      lastAt: nowIso,
    },
    dirty: true,
    maxDeferralHours,
    elapsedMs,
    ...(elapsedBreached ? { breachReason: "elapsed" } : {}),
  };
}

export const NEW_LARGE_PATCH_CHAR_THRESHOLD = 100_000;
export const REFERENCE_PATCH_MAX_AGE_DAYS = 30;
export const REFERENCE_PATCH_SIZE_TOLERANCE = 0.35;

export interface RecentReferencePatch {
  id: string;
  charCount: number;
  itemCount: number;
}

export interface ItemCountRegressionContext {
  rawCharCount?: number;
  referencePatch?: RecentReferencePatch | null;
}

/** Pass 2 AI 보정이 활성화되어 있고 항목이 추출되었는데 미적용이면 저장을 차단합니다. */
export function assertRefinementApplied(
  refinement: LlmRefinementMeta | undefined,
  itemCount: number,
  force = false,
): void {
  if (force || itemCount === 0) return;
  if (refinement?.enabled && !refinement.applied) {
    throw new Error(
      `2차 AI 규칙 보정(Pass 2)이 미적용되어 패치 저장을 중단합니다 (reason=${refinement.fallbackReason ?? "unknown"}). --force로 강제 저장할 수 있습니다.`,
    );
  }
}

/** 본섭 신규 패치와 비슷한 시기·규모의 최근 테섭 패치를 찾아 항목 수 기준선으로 반환합니다. */
export function findMatchingReferencePatch(params: {
  targetServer: "live" | "test";
  targetPublishedAt: string;
  rawCharCount: number;
  candidates: Array<{
    id: string;
    server: "live" | "test";
    publishedAt: string;
    itemCount: number;
    charCount: number;
  }>;
}): RecentReferencePatch | null {
  if (params.targetServer !== "live" || params.rawCharCount <= 0) {
    return null;
  }
  const targetMs = Date.parse(params.targetPublishedAt);
  if (!Number.isFinite(targetMs)) {
    return null;
  }
  const maxAgeMs = REFERENCE_PATCH_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  const maxLeadMs = 7 * 24 * 60 * 60 * 1000;

  const matching = params.candidates
    .filter((candidate) => {
      if (candidate.server !== "test") return false;
      if (candidate.itemCount < 10 || candidate.charCount <= 0) return false;
      const candMs = Date.parse(candidate.publishedAt);
      if (!Number.isFinite(candMs)) return false;
      const ageMs = targetMs - candMs;
      if (ageMs < -maxLeadMs || ageMs > maxAgeMs) return false;
      const maxChars = Math.max(params.rawCharCount, candidate.charCount);
      const sizeDiffRatio =
        Math.abs(params.rawCharCount - candidate.charCount) / maxChars;
      return sizeDiffRatio <= REFERENCE_PATCH_SIZE_TOLERANCE;
    })
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  const best = matching[0];
  if (!best) return null;
  return {
    id: best.id,
    charCount: best.charCount,
    itemCount: best.itemCount,
  };
}

/** 기존 패치보다 항목 수가 비정상적으로 급감(50% 미만)하거나 대형 신규 패치가 과소 추출되면 저장을 차단합니다. */
export function assertNoItemCountRegression(
  existingItemCount: number,
  nextItemCount: number,
  force = false,
  context?: ItemCountRegressionContext,
): void {
  if (force) return;
  if (existingItemCount >= 10) {
    const minExpected = Math.ceil(existingItemCount * 0.5);
    if (nextItemCount < minExpected) {
      throw new Error(
        `항목 수 급감 감지: 기존 ${existingItemCount}개 → 새 결과 ${nextItemCount}개 (최소 ${minExpected}개 필요). 저성능 폴백 모델 또는 공지 누락 가능성이 있어 덮어쓰기를 중단합니다 (--force로 강제 가능).`,
      );
    }
    return;
  }

  if (existingItemCount === 0 && context) {
    const ref = context.referencePatch;
    if (ref && ref.itemCount >= 10) {
      const minExpected = Math.ceil(ref.itemCount * 0.5);
      if (nextItemCount < minExpected) {
        throw new Error(
          `신규 패치 항목 수 과소 추출 감지: 유사 규모 테섭 패치 ${ref.id}(${ref.itemCount}개, ${ref.charCount.toLocaleString("en-US")}자) 대비 새 결과 ${nextItemCount}개 (최소 ${minExpected}개 필요). 저성능 폴백 모델 또는 추출 누락 가능성이 있어 저장을 중단합니다 (--force로 강제 가능).`,
        );
      }
      return;
    }

    if (
      typeof context.rawCharCount === "number" &&
      context.rawCharCount >= NEW_LARGE_PATCH_CHAR_THRESHOLD
    ) {
      const minExpected = Math.max(10, Math.floor(context.rawCharCount / 10_000));
      if (nextItemCount < minExpected) {
        throw new Error(
          `대형 신규 패치 항목 수 과소 추출 감지: 원문 ${context.rawCharCount.toLocaleString("en-US")}자 대비 새 결과 ${nextItemCount}개 (최소 ${minExpected}개 필요). 저성능 폴백 모델 또는 추출 누락 가능성이 있어 저장을 중단합니다 (--force로 강제 가능).`,
        );
      }
    }
  }
}

async function loadRecentMatchingTestPatch(params: {
  patchesDir: string;
  rawDir: string;
  targetServer: "live" | "test";
  targetPublishedAt: string;
  rawCharCount: number;
}): Promise<RecentReferencePatch | null> {
  if (params.targetServer !== "live") return null;
  const indexRaw = await readIfExists(path.join(params.patchesDir, "index.json"));
  if (!indexRaw) return null;

  let entries: PatchIndexEntry[] = [];
  try {
    entries = PatchIndexSchema.parse(JSON.parse(indexRaw));
  } catch {
    return null;
  }

  const testEntries = entries.filter(
    (entry) => entry.server === "test" && entry.totalItems >= 10,
  );
  if (testEntries.length === 0) return null;

  const candidates: Array<{
    id: string;
    server: "live" | "test";
    publishedAt: string;
    itemCount: number;
    charCount: number;
  }> = [];

  for (const entry of testEntries) {
    let charCount = 0;
    const refMetaRaw = await readIfExists(
      path.join(params.rawDir, `${entry.id}.meta.json`),
    );
    if (refMetaRaw) {
      try {
        const parsed = JSON.parse(refMetaRaw) as {
          llm?: { charCount?: unknown };
        };
        if (
          typeof parsed.llm?.charCount === "number" &&
          Number.isFinite(parsed.llm.charCount) &&
          parsed.llm.charCount > 0
        ) {
          charCount = parsed.llm.charCount;
        }
      } catch {
        // Ignore malformed meta and fall back to raw txt length
      }
    }
    if (charCount <= 0) {
      const refRawText = await readIfExists(
        path.join(params.rawDir, `${entry.id}.txt`),
      );
      if (refRawText) {
        charCount = refRawText.trim().length;
      }
    }
    if (charCount > 0) {
      candidates.push({
        id: entry.id,
        server: entry.server,
        publishedAt: entry.publishedAt,
        itemCount: entry.totalItems,
        charCount,
      });
    }
  }

  return findMatchingReferencePatch({
    targetServer: params.targetServer,
    targetPublishedAt: params.targetPublishedAt,
    rawCharCount: params.rawCharCount,
    candidates,
  });
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf-8");
  } catch {
    return null;
  }
}

export type PrevComparisonSource =
  | "explicit"
  | "auto-testworld"
  | "self-revision"
  | "none";

export interface ResolvedPrevComparison {
  prevRawText: string | null;
  previousVersionId: string | null;
  targetId: string | null;
  source: PrevComparisonSource;
}

/**
 * 이전 버전 비교 대상을 결정합니다.
 * 우선순위:
 * 1) 명시적 --prev
 * 2) 사후 수정 공지(기존 메타 해시와 다른 경우) → 자기 자신의 직전 원문(data/raw/<patchId>.txt)
 * 3) 본섭(--server live) 자동 테섭 매칭(--no-auto-prev 미지정 시) → data/raw/<testId>.txt 존재 확인 후 사용
 * 4) 그 외 → 비교 없음(none)
 */
export async function resolvePrevComparison(params: {
  server: "live" | "test";
  patchId: string;
  publishedAt: string;
  explicitPrev?: string;
  noAutoPrev: boolean;
  isSelfRevision: boolean;
  existingEntries: PatchIndexEntry[];
  rawDir: string;
  rawPath: string;
}): Promise<ResolvedPrevComparison> {
  if (params.explicitPrev) {
    const prevRawText = await readIfExists(
      path.join(params.rawDir, `${params.explicitPrev}.txt`),
    );
    return {
      prevRawText,
      previousVersionId: params.explicitPrev,
      targetId: params.explicitPrev,
      source: "explicit",
    };
  }

  if (params.isSelfRevision) {
    const prevRawText = await readIfExists(params.rawPath);
    if (prevRawText !== null) {
      return {
        prevRawText,
        previousVersionId: null,
        targetId: params.patchId,
        source: "self-revision",
      };
    }
    return {
      prevRawText: null,
      previousVersionId: null,
      targetId: null,
      source: "none",
    };
  }

  if (params.server === "live" && !params.noAutoPrev) {
    const precedingTest = findPrecedingTestworldPatch({
      targetLivePatchId: params.patchId,
      targetLivePublishedAt: params.publishedAt,
      existingEntries: params.existingEntries,
    });
    if (precedingTest && isSafeId(precedingTest.id)) {
      const prevRawText = await readIfExists(
        path.join(params.rawDir, `${precedingTest.id}.txt`),
      );
      if (prevRawText !== null) {
        return {
          prevRawText,
          previousVersionId: precedingTest.id,
          targetId: precedingTest.id,
          source: "auto-testworld",
        };
      }
    }
  }

  return {
    prevRawText: null,
    previousVersionId: null,
    targetId: null,
    source: "none",
  };
}

/** 임시 파일에 쓴 뒤 rename해 중간에 깨진 JSON이 남지 않게 합니다. */
async function writeFileAtomic(
  targetPath: string,
  content: string,
): Promise<void> {
  const tmpPath = `${targetPath}.tmp-${process.pid}`;
  await writeFile(tmpPath, content, "utf-8");
  await rename(tmpPath, targetPath);
}

async function appendStepSummary(markdown: string): Promise<void> {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (!summaryPath) return;
  try {
    await appendFile(summaryPath, `${markdown.trim()}\n\n`, "utf-8");
  } catch {
    // Non-fatal: ignore summary write errors
  }
}

function sanitizeGithubOutputValue(value: string, maxLen = 500): string {
  return redactProxySecrets(value)
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

async function appendGithubOutput(key: string, value: string): Promise<void> {
  const outputPath = process.env.GITHUB_OUTPUT?.trim();
  if (!outputPath) return;
  try {
    await appendFile(
      outputPath,
      `${key}=${sanitizeGithubOutputValue(value)}\n`,
      "utf-8",
    );
  } catch {
    // Non-fatal: ignore output write errors
  }
}

async function emitIngestOutputs(
  outputs: Record<string, string | number | boolean | undefined>,
): Promise<void> {
  for (const [key, value] of Object.entries(outputs)) {
    if (value === undefined) continue;
    await appendGithubOutput(key, String(value));
  }
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function formatElapsedMinutes(elapsedMs: number): string {
  const minutes = Math.round(elapsedMs / 60_000);
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem > 0 ? `${hours}시간 ${rem}분` : `${hours}시간`;
}

async function readCloudflareBlockState(
  stateFile: string | undefined,
  ttlHours: number,
): Promise<CloudflareBlockState> {
  if (!stateFile) return { count: 0 };
  const raw = await readIfExists(stateFile);
  if (!raw) return { count: 0 };
  try {
    return normalizeCloudflareBlockState(JSON.parse(raw), Date.now(), ttlHours);
  } catch {
    return { count: 0 };
  }
}

async function writeCloudflareBlockState(
  stateFile: string,
  state: CloudflareBlockState,
): Promise<void> {
  await mkdir(path.dirname(stateFile), { recursive: true });
  await writeFile(stateFile, JSON.stringify(state), "utf-8");
}

function formatSummaryTable(rows: Array<[string, string]>): string {
  const lines = [
    "### 🍁 패치 수집 결과 요약",
    "",
    "| 항목 | 내용 |",
    "|---|---|",
    ...rows.map(([k, v]) => `| **${k}** | ${v.replace(/\|/g, "\\|").replace(/\n/g, " ")} |`),
  ];
  return lines.join("\n");
}

async function loadPatchIndexEntries(
  patchesDir: string,
): Promise<PatchIndexEntry[]> {
  const indexRaw = await readIfExists(path.join(patchesDir, "index.json"));
  if (!indexRaw) return [];
  try {
    return PatchIndexSchema.parse(JSON.parse(indexRaw));
  } catch {
    return [];
  }
}

async function readRawMetaPublishedAt(
  rawDir: string,
  patchId: string,
): Promise<string | undefined> {
  const metaRaw = await readIfExists(path.join(rawDir, `${patchId}.meta.json`));
  if (!metaRaw) return undefined;
  try {
    const parsed = JSON.parse(metaRaw) as { publishedAt?: unknown };
    return typeof parsed.publishedAt === "string" && parsed.publishedAt.trim()
      ? parsed.publishedAt.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

async function reportPausedLiveSync(params: {
  patchId: string;
  publishedAt: string;
  activeTestPatch: PatchIndexEntry | null;
  reason?: string;
  server: CliArgs["server"];
}): Promise<void> {
  console.log(`[ingest] ${params.reason}`);
  await appendStepSummary(
    formatSummaryTable([
      ["상태", "본섭 자동 갱신 정지 (테섭 메인 패치 주간 · 비용 0원)"],
      ["대상 패치", `\`${params.patchId}\` (${params.publishedAt})`],
      [
        "진행 중 테섭",
        params.activeTestPatch
          ? `\`${params.activeTestPatch.id}\` (${params.activeTestPatch.publishedAt})`
          : "-",
      ],
    ]),
  );
  await emitIngestOutputs({
    ingest_status: "ok",
    alert_needed: "false",
    alert_server: params.server,
  });
}

/**
 * 기존 메타(`data/raw/<version>-<server>.meta.json`)에 저장된 동일 버전 `sourceNotices`를 불러와
 * 목록 1페이지/위젯에서 밀려난 분리 공지가 누락되지 않도록 보존합니다.
 */
async function loadPreservedSourceNotices(
  rawDir: string,
  version: string,
  server: "live" | "test",
): Promise<Array<{ title: string; url: string }>> {
  const prevMetaRaw = await readIfExists(
    path.join(rawDir, `${version}-${server}.meta.json`),
  );
  if (!prevMetaRaw) return [];
  try {
    const parsed = JSON.parse(prevMetaRaw) as {
      sourceNotices?: unknown;
    };
    if (!Array.isArray(parsed.sourceNotices)) return [];
    return parsed.sourceNotices.filter(
      (item): item is { title: string; url: string } =>
        Boolean(
          item &&
            typeof item === "object" &&
            typeof (item as { title?: unknown }).title === "string" &&
            typeof (item as { url?: unknown }).url === "string",
        ),
    );
  } catch {
    return [];
  }
}

/**
 * 수집 계층만 서버(본섭 API / 테섭 크롤링 / 로컬 파일)별로 분기하고,
 * 이후 본문·해시·Diff·분석·회귀 가드·저장 로직은 본섭/테섭 동일하게 처리합니다.
 */
async function fetchNoticeForServer(
  args: CliArgs,
  rawDir: string,
  options?: { apiKey?: string; fetchImpl?: typeof fetch },
) {
  const fetchImpl = options?.fetchImpl ?? fetch;
  if (args.file) {
    return loadRawNotice(args.file, args.url);
  }
  if (args.server === "test") {
    return args.latest
      ? fetchLatestTestworldNotice(fetchImpl, {
          loadPreservedNotices: (detectedVersion) =>
            loadPreservedSourceNotices(rawDir, detectedVersion, "test"),
        })
      : fetchPatchNotice(args.url!, fetchImpl);
  }
  return fetchLivePatchNoticeWithFallback({
    url: args.url,
    noticeId: args.noticeId,
    latest: args.latest,
    preferCrawl: args.crawl,
    apiKey: options?.apiKey,
    fetchImpl,
    loadPreservedNotices: (detectedVersion) =>
      loadPreservedSourceNotices(rawDir, detectedVersion, "live"),
  });
}

export type AcquireNoticeResult =
  | {
      paused: true;
      patchId: string;
      publishedAt: string;
      activeTestPatch: PatchIndexEntry | null;
      reason?: string;
    }
  | {
      paused: false;
      fetched: FetchedPatchNotice;
    };

/**
 * 본섭 자동 수집(--server live --latest, --file/--url/--notice-id 미지정)은
 * 1단계 목록 메타데이터만 먼저 확인해 테섭 메인 패치 주간 정지 여부를 판정한 뒤,
 * 정지가 아닐 때만 2단계 상세 본문을 내려받습니다.
 */
export async function acquireNoticeForIngest(params: {
  args: CliArgs;
  rawDir: string;
  patchesDir: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  todayIso?: string;
}): Promise<AcquireNoticeResult> {
  const { args, rawDir, patchesDir, apiKey, fetchImpl, todayIso } = params;

  if (
    args.server === "live" &&
    args.latest &&
    !args.file &&
    !args.url &&
    args.noticeId === undefined
  ) {
    const candidate = await inspectLatestLiveNoticeWithFallback({
      preferCrawl: args.crawl,
      apiKey,
      fetchImpl,
    });

    const candidateVersion =
      args.version ??
      candidate.version ??
      extractVersionFromTitle(candidate.primaryTitle) ??
      undefined;

    if (candidateVersion) {
      const candidatePatchId = `${candidateVersion}-${args.server}`;
      const localPublishedAt = await readRawMetaPublishedAt(
        rawDir,
        candidatePatchId,
      );
      const candidatePublishedAt = args.dateExplicit
        ? args.publishedAt
        : (localPublishedAt ?? candidate.publishedAt);

      if (candidatePublishedAt) {
        const existingEntries = await loadPatchIndexEntries(patchesDir);
        const pauseCheck = shouldPauseLiveSyncDuringTestWeek({
          fetchedLivePatchId: candidatePatchId,
          fetchedLivePublishedAt: candidatePublishedAt,
          existingEntries,
          force: args.force,
          todayIso,
        });
        if (pauseCheck.paused) {
          return {
            paused: true,
            patchId: candidatePatchId,
            publishedAt: candidatePublishedAt,
            activeTestPatch: pauseCheck.activeTestPatch,
            reason: pauseCheck.reason,
          };
        }
      }
    }

    const fetched = await fetchLiveNoticeDetails(candidate, {
      apiKey,
      fetchImpl,
      loadPreservedNotices: (detectedVersion) =>
        loadPreservedSourceNotices(rawDir, detectedVersion, "live"),
    });
    return { paused: false, fetched };
  }

  const fetched = await fetchNoticeForServer(args, rawDir, {
    apiKey,
    fetchImpl,
  });
  return { paused: false, fetched };
}

async function main() {
  try {
    process.loadEnvFile?.(".env");
  } catch {
    // .env not present; rely on process.env
  }

  const args = parseArgs(process.argv.slice(2));
  if (args.url) validateNoticeUrlForServer(args.url, args.server);
  if (!args.url && !args.file && !args.latest && args.noticeId === undefined) {
    throw new Error(
      "사용법: npm run ingest -- (--latest | --notice-id <ID> | --url <URL> | --file <PATH>) [--version <1.2.421>] [--server live|test] [--prev <id>] [--no-auto-prev] [--crawl] [--force] [--dry-run]",
    );
  }

  if (args.server === "test" && args.noticeId !== undefined) {
    throw new Error(
      "Nexon Open API는 본섭 업데이트 공지만 제공합니다. 테섭(--server test)은 --latest, --url 또는 --file로 수집하세요.",
    );
  }

  if (args.server === "test" && !args.url && !args.file && !args.latest) {
    throw new Error("테섭(--server test)은 --latest, --url 또는 --file 중 하나를 지정해야 합니다.");
  }

  const rawDir = path.resolve(process.cwd(), "data/raw");
  const patchesDir = path.resolve(process.cwd(), "data/patches");
  await mkdir(rawDir, { recursive: true });
  await mkdir(patchesDir, { recursive: true });

  const cfStateFile = process.env.INGEST_CF_STATE_FILE?.trim() || undefined;
  const cfMaxBlocks = parsePositiveNumber(
    process.env.INGEST_CF_MAX_CONSECUTIVE_BLOCKS,
    DEFAULT_CF_MAX_CONSECUTIVE_BLOCKS,
  );
  const cfTtlHours = parsePositiveNumber(
    process.env.INGEST_CF_STREAK_TTL_HOURS,
    DEFAULT_CF_STREAK_TTL_HOURS,
  );
  const cfMaxDeferralHours = parsePositiveNumber(
    process.env.INGEST_CF_MAX_DEFERRAL_HOURS,
    DEFAULT_CF_MAX_DEFERRAL_HOURS,
  );
  const maintenanceMaxDeferralHours = parsePositiveNumber(
    process.env.INGEST_MAINTENANCE_MAX_DEFERRAL_HOURS,
    DEFAULT_MAINTENANCE_MAX_DEFERRAL_HOURS,
  );
  const prevCfState = await readCloudflareBlockState(cfStateFile, cfTtlHours);

  console.log(`[ingest] 패치 원문 수집 시작 (server=${args.server})`);
  let acquired: AcquireNoticeResult;
  try {
    acquired = await acquireNoticeForIngest({ args, rawDir, patchesDir });
    const recovery = evaluateCloudflareRecovery({
      stateFile: cfStateFile,
      prevState: prevCfState,
    });
    if (recovery.dirty && cfStateFile) {
      await writeCloudflareBlockState(cfStateFile, recovery.nextState);
      await appendGithubOutput("cf_state_dirty", "true");
    }
  } catch (err) {
    if (shouldDeferForMaintenance(args, err)) {
      const safeMessage = redactProxySecrets(
        err instanceof Error ? err.message : String(err),
      );
      const decision = evaluateMaintenanceFailure({
        args,
        err,
        stateFile: cfStateFile,
        prevState: prevCfState.maintenance,
        maxDeferralHours: maintenanceMaxDeferralHours,
      });
      if (decision.dirty && cfStateFile) {
        await writeCloudflareBlockState(cfStateFile, {
          ...prevCfState,
          maintenance: decision.nextState,
        });
        await appendGithubOutput("cf_state_dirty", "true");
      }
      const elapsedMinutes = Math.round(decision.elapsedMs / 60_000);
      if (decision.shouldDefer) {
        await emitIngestOutputs({
          ingest_status: "deferred",
          alert_needed: "false",
          alert_error_type: "game_maintenance",
          alert_server: args.server,
          alert_reason: "maintenance_deferred",
          alert_consecutive_count: decision.nextState.count,
          alert_first_at: decision.nextState.firstAt ?? "",
          alert_elapsed_minutes: elapsedMinutes,
          alert_message: safeMessage,
        });
        console.log(
          `[ingest] ${safeMessage} — 게임 점검 유예 중 (경과 ${formatElapsedMinutes(decision.elapsedMs)} / 상한 ${decision.maxDeferralHours}시간, ${decision.nextState.count}회차). 다음 스케줄에서 자동 재시도합니다.`,
        );
        await appendStepSummary(
          formatSummaryTable([
            [
              "상태",
              `⏸️ 게임 점검 중 대기 (경과 ${formatElapsedMinutes(decision.elapsedMs)} / 상한 ${decision.maxDeferralHours}시간 · 비용 0원)`,
            ],
            ["원인", safeMessage],
          ]),
        );
        return;
      }
      if (decision.dirty) {
        await emitIngestOutputs({
          ingest_status: "failed",
          alert_needed: "true",
          alert_error_type: "game_maintenance",
          alert_server: args.server,
          alert_reason: "maintenance_elapsed_cap",
          alert_consecutive_count: decision.nextState.count,
          alert_first_at: decision.nextState.firstAt ?? "",
          alert_elapsed_minutes: elapsedMinutes,
          alert_message: safeMessage,
        });
        throw new Error(
          `게임 점검/폴백 차단이 ${formatElapsedMinutes(decision.elapsedMs)}(상한 ${decision.maxDeferralHours}시간, 연속 ${decision.nextState.count}회) 지속되어 실패 처리합니다: ${safeMessage}`,
        );
      }
    }
    if (isCloudflareBlockError(err)) {
      const safeMessage = redactProxySecrets(err.message);
      const decision = evaluateCloudflareBlockFailure({
        args,
        stateFile: cfStateFile,
        prevState: prevCfState,
        maxConsecutiveBlocks: cfMaxBlocks,
        maxDeferralHours: cfMaxDeferralHours,
      });
      if (decision.dirty && cfStateFile) {
        await writeCloudflareBlockState(cfStateFile, decision.nextState);
        await appendGithubOutput("cf_state_dirty", "true");
      }
      const elapsedMinutes = Math.round(decision.elapsedMs / 60_000);
      if (decision.shouldDefer) {
        await emitIngestOutputs({
          ingest_status: "deferred",
          alert_needed: "false",
          alert_error_type: "cloudflare_403",
          alert_server: args.server,
          alert_reason: "cloudflare_deferred",
          alert_consecutive_count: decision.nextState.count,
          alert_first_at: decision.nextState.firstAt ?? "",
          alert_elapsed_minutes: elapsedMinutes,
          alert_message: safeMessage,
        });
        console.log(
          `::warning::Cloudflare 일시 차단 감지 (연속 ${decision.nextState.count}/${decision.threshold}회, 경과 ${formatElapsedMinutes(decision.elapsedMs)}/${decision.maxDeferralHours}시간 — 다음 스케줄에서 자동 재시도): ${safeMessage}`,
        );
        await appendStepSummary(
          formatSummaryTable([
            [
              "상태",
              `⏸️ Cloudflare 일시 차단 대기 (연속 ${decision.nextState.count}/${decision.threshold}회 · 경과 ${formatElapsedMinutes(decision.elapsedMs)}/${decision.maxDeferralHours}시간)`,
            ],
            ["원인", safeMessage],
          ]),
        );
        return;
      }
      if (decision.dirty) {
        const reasonCode =
          decision.breachReason === "elapsed" ? "elapsed_cap" : "count_cap";
        await emitIngestOutputs({
          ingest_status: "failed",
          alert_needed: "true",
          alert_error_type: "cloudflare_403",
          alert_server: args.server,
          alert_reason: reasonCode,
          alert_consecutive_count: decision.nextState.count,
          alert_first_at: decision.nextState.firstAt ?? "",
          alert_elapsed_minutes: elapsedMinutes,
          alert_message: safeMessage,
        });
        const breachDetail =
          decision.breachReason === "elapsed"
            ? `경과 ${formatElapsedMinutes(decision.elapsedMs)}(상한 ${decision.maxDeferralHours}시간, 연속 ${decision.nextState.count}회)`
            : `연속 ${decision.nextState.count}회(임계치 ${decision.threshold}회, 경과 ${formatElapsedMinutes(decision.elapsedMs)})`;
        throw new Error(
          `Cloudflare 403 차단이 ${breachDetail} 지속되어 실패 처리합니다: ${safeMessage}`,
        );
      }
    }
    throw err;
  }

  if (acquired.paused) {
    await reportPausedLiveSync({
      ...acquired,
      server: args.server,
    });
    return;
  }

  const fetched = acquired.fetched;

  const version = args.version ?? extractVersionFromTitle(fetched.title) ?? undefined;
  if (!version) {
    throw new Error(
      `공지 제목("${fetched.title}")에서 버전을 자동 추출하지 못했습니다. --version <1.2.xxx>를 명시해 주세요.`,
    );
  }

  const patchId = `${version}-${args.server}`;
  const metaPath = path.join(rawDir, `${patchId}.meta.json`);
  const rawPath = path.join(rawDir, `${patchId}.txt`);
  const existingMetaRaw = await readIfExists(metaPath);
  const existingMeta = existingMetaRaw
    ? (JSON.parse(existingMetaRaw) as {
        sha256?: string;
        publishedAt?: string;
        periodEnd?: string;
        revisionNotes?: string[];
      })
    : null;
  const publishedAt = args.dateExplicit
    ? args.publishedAt
    : (existingMeta?.publishedAt ?? fetched.publishedAt ?? args.publishedAt);
  const periodEnd = fetched.periodEnd ?? existingMeta?.periodEnd;
  const updatedAt =
    [fetched.latestRevisionDate, fetched.publishedAt, publishedAt]
      .filter((d): d is string => Boolean(d))
      .sort()
      .at(-1) ?? publishedAt;

  console.log(
    `[ingest] 수집 완료: ${patchId} (source=${fetched.source ?? "unknown"}, publishedAt=${publishedAt}, updatedAt=${updatedAt})`,
  );

  const existingEntries =
    args.server === "live" ? await loadPatchIndexEntries(patchesDir) : [];

  // 테섭 메인 패치 주간이 진행 중일 때는 이전 본섭 패치의 자동 갱신을 정지합니다.
  // (새 본섭 정식 패치가 올라오거나 --force / --url / --file 지정 시에는 정상 진행)
  if (args.server === "live" && !args.file && !args.url) {
    const pauseCheck = shouldPauseLiveSyncDuringTestWeek({
      fetchedLivePatchId: patchId,
      fetchedLivePublishedAt: publishedAt,
      existingEntries,
      force: args.force,
    });
    if (pauseCheck.paused) {
      await reportPausedLiveSync({
        patchId,
        publishedAt,
        activeTestPatch: pauseCheck.activeTestPatch,
        reason: pauseCheck.reason,
        server: args.server,
      });
      return;
    }
  }
  const existingSha256 = existingMeta?.sha256 ?? null;
  const existingRevisionNotes = Array.isArray(existingMeta?.revisionNotes)
    ? existingMeta.revisionNotes
    : [];
  let reanalysisWarning: string | null = null;

  const patchJsonPath = path.join(patchesDir, `${patchId}.json`);
  const existingPatchRaw = await readIfExists(patchJsonPath);
  const patchJsonExists = existingPatchRaw !== null;
  let existingItemCount = 0;
  if (existingPatchRaw) {
    try {
      const parsedPatch = JSON.parse(existingPatchRaw) as { items?: unknown[] };
      existingItemCount = Array.isArray(parsedPatch.items)
        ? parsedPatch.items.length
        : 0;
    } catch {
      existingItemCount = 0;
    }
  }

  if (existingMetaRaw && !args.force) {
    if (existingSha256 === fetched.sha256 && patchJsonExists) {
      console.log(
        `[ingest] 원문 해시 동일 (${fetched.sha256.slice(0, 10)}). 변경 없음 — 분석 생략 (--force로 강제 재실행 가능).`,
      );
      await appendStepSummary(
        formatSummaryTable([
          ["상태", "변경 없음 (LLM 미호출 · 비용 0원)"],
          ["패치 ID", `\`${patchId}\``],
          [
            "수집 방식",
            `\`${fetched.source ?? "unknown"}\`${fetched.noticeId ? ` (notice_id: \`${fetched.noticeId}\`)` : ""}`,
          ],
          ["원문 링크", fetched.sourceUrl],
          ["SHA-256", `\`${fetched.sha256.slice(0, 12)}\``],
        ]),
      );
      await emitIngestOutputs({
        ingest_status: "ok",
        alert_needed: "false",
        alert_server: args.server,
      });
      return;
    }
    if (existingSha256 === fetched.sha256) {
      console.log(
        "[ingest] 원문 해시는 동일하지만 패치 JSON이 없어 재분석을 진행합니다.",
      );
    } else {
      console.log(`[ingest] 사후 수정 공지 감지! 기존 해시와 달라 재분석을 진행합니다.`);
      const notesUnchanged =
        existingRevisionNotes.length === fetched.revisionNotes.length &&
        existingRevisionNotes.every((note) =>
          fetched.revisionNotes.includes(note),
        );
      if (notesUnchanged) {
        // 조회수 같은 휘발성 메타가 해시를 흔든 전례가 있어, 수정 이력이 늘지 않은
        // 재분석은 경고로 남겨 원인 확인을 강제합니다 (재분석 자체는 진행).
        reanalysisWarning =
          "revision note 변경 없음에도 본문 해시가 달라 재분석합니다. 휘발성 메타(조회수·상대시간)가 섞였는지 확인하세요.";
        console.warn(`[ingest] 경고: ${reanalysisWarning}`);
      }
    }
  }

  const isSelfRevision = Boolean(
    existingMetaRaw && existingSha256 && existingSha256 !== fetched.sha256,
  );
  const prevComparison = await resolvePrevComparison({
    server: args.server,
    patchId,
    publishedAt,
    explicitPrev: args.prev,
    noAutoPrev: args.noAutoPrev,
    isSelfRevision,
    existingEntries,
    rawDir,
    rawPath,
  });
  const prevComparisonSummary = prevComparison.targetId
    ? `\`${prevComparison.targetId}\` (\`${prevComparison.source}\`)`
    : `없음 (\`${prevComparison.source}\`)`;
  console.log(
    `[ingest] 이전 버전 비교 대상: ${prevComparison.targetId ?? "없음"} (source=${prevComparison.source})`,
  );

  const metaPayload: Record<string, unknown> = {
    patchId,
    source: fetched.source ?? "unknown",
    noticeId: fetched.noticeId ?? null,
    sourceUrl: fetched.sourceUrl,
    sourceNotices: fetched.sourceNotices,
    title: fetched.title,
    publishedAt,
    ...(periodEnd ? { periodEnd } : {}),
    sha256: fetched.sha256,
    fetchedAt: fetched.fetchedAt,
    revisionNotes: fetched.revisionNotes,
    imageCount: fetched.imageUrls.length,
  };

  if (args.dryRun) {
    // 메타 해시를 기록하면 다음 실수집이 "변경 없음"으로 오판하므로 기록하지 않고,
    // 원문 스냅샷과 기존 raw는 건드리지 않는 별도 dry-run 파일에만 남깁니다.
    const dryRunRawPath = path.join(rawDir, `${patchId}.dry-run.txt`);
    await writeFileAtomic(dryRunRawPath, fetched.bodyText);
    console.log(
      `[ingest] --dry-run 완료. 원문 스냅샷 저장됨: ${dryRunRawPath} (메타 해시 미기록 — 실수집 시 정상 분석)`,
    );
    await appendStepSummary(
      formatSummaryTable([
        ["상태", "드라이런 완료 (LLM 분석 생략)"],
        ["패치 ID", `\`${patchId}\``],
        [
          "수집 방식",
          `\`${fetched.source ?? "unknown"}\`${fetched.noticeId ? ` (notice_id: \`${fetched.noticeId}\`)` : ""}`,
        ],
        ["본문 길이", `${fetched.bodyText.length.toLocaleString("en-US")}자`],
        ["이전 버전 비교", prevComparisonSummary],
        ["SHA-256", `\`${fetched.sha256.slice(0, 12)}\``],
      ]),
    );
    await emitIngestOutputs({
      ingest_status: "ok",
      alert_needed: "false",
      alert_server: args.server,
    });
    return;
  }

  console.log(
    `[ingest] LLM 분석 요청 중... (provider=${process.env.LLM_PROVIDER?.trim().toLowerCase() || "gemini"})`,
  );
  const { patch, notes, llm } = await analyzePatch({
    rawText: fetched.bodyText,
    version,
    server: args.server,
    sourceUrl: fetched.sourceUrl,
    ...(fetched.sourceNotices ? { sourceNotices: fetched.sourceNotices } : {}),
    patchId,
    publishedAt,
    updatedAt,
    ...(periodEnd ? { periodEnd } : {}),
    prevRawText: prevComparison.prevRawText,
    previousVersionId: prevComparison.previousVersionId,
    revisionNotes: fetched.revisionNotes,
    model: args.model,
  });

  const attemptedSuffix =
    llm.attemptedModels && llm.attemptedModels.length > 1
      ? `, attempted=${llm.attemptedModels.join("->")}`
      : "";
  console.log(
    `[ingest] LLM 완료: provider=${llm.provider ?? "gemini"}, requested=${llm.requestedModel}${attemptedSuffix}, modelVersion=${llm.modelVersion ?? "unknown"}, tier=${llm.tier} (${llm.routingReason}), tokens=${llm.usage.totalTokenCount ?? "?"} (in=${llm.usage.promptTokenCount ?? "?"}, out=${llm.usage.candidatesTokenCount ?? "?"}, thought=${llm.usage.thoughtsTokenCount ?? "?"})`,
  );
  if (llm.refinement?.enabled) {
    if (llm.refinement.applied) {
      console.log(
        `[ingest] 2차 AI 규칙 보정 완료: model=${llm.refinement.modelVersion ?? "unknown"}, refined=${llm.refinement.refinedItemCount}/${patch.items.length}, tokens=${llm.refinement.usage.totalTokenCount ?? "?"}`,
      );
    } else {
      console.warn(
        `[ingest] 2차 AI 규칙 보정 미적용 (1차 결과 유지): ${llm.refinement.fallbackReason ?? "unknown"}`,
      );
    }
  }

  for (const note of notes) {
    console.log(`  ${note}`);
  }

  assertRefinementApplied(llm.refinement, patch.items.length, args.force);

  const referencePatch =
    existingItemCount === 0 && !args.force
      ? await loadRecentMatchingTestPatch({
          patchesDir,
          rawDir,
          targetServer: args.server,
          targetPublishedAt: publishedAt,
          rawCharCount: fetched.bodyText.length,
        })
      : null;

  assertNoItemCountRegression(existingItemCount, patch.items.length, args.force, {
    rawCharCount: fetched.bodyText.length,
    referencePatch,
  });

  // 패치 JSON과 인덱스를 먼저 기록하고, 원본 해시 메타는 마지막에 기록합니다.
  // (중간 중단 시 재실행이 "변경 없음"으로 오판해 낡은 패치를 남기지 않기 위함)
  const outPath = path.join(patchesDir, `${patch.id}.json`);
  await writeFileAtomic(outPath, JSON.stringify(patch, null, 2));

  // 인덱스는 기존 파일을 읽어 병합하지 않고 개별 패치 JSON 전체에서 재생성합니다.
  // (병렬 워크플로가 같은 인덱스를 덮어쓰는 lost-update 방지)
  await rebuildPatchIndexFile(patchesDir);

  await writeFileAtomic(rawPath, fetched.bodyText);
  await writeFileAtomic(
    metaPath,
    JSON.stringify({ ...metaPayload, llm }, null, 2),
  );

  console.log(`[ingest] 완료! 저장됨: ${outPath} (총 ${patch.items.length}개 항목)`);

  const statusLabel = existingMetaRaw
    ? existingSha256 === fetched.sha256
      ? "강제 재분석 완료 (--force)"
      : "사후 수정 공지 재분석 완료"
    : "새 패치 반영 완료";
  const tokenSummary = `총 \`${llm.usage.totalTokenCount?.toLocaleString("en-US") ?? "?"}\` (입력 \`${llm.usage.promptTokenCount?.toLocaleString("en-US") ?? "?"}\` / 출력 \`${llm.usage.candidatesTokenCount?.toLocaleString("en-US") ?? "?"}\` / thinking \`${llm.usage.thoughtsTokenCount?.toLocaleString("en-US") ?? "?"}\`)`;
  const refinementSummary = llm.refinement?.enabled
    ? llm.refinement.applied
      ? `적용 완료 (\`${llm.refinement.modelVersion ?? "unknown"}\`, ${llm.refinement.refinedItemCount}개 보정, 토큰 \`${llm.refinement.usage.totalTokenCount?.toLocaleString("en-US") ?? "?"}\`)`
      : `미적용 (1차 결과 유지 — ${llm.refinement.fallbackReason ?? "unknown"})`
    : "비활성화";
  await appendStepSummary(
    formatSummaryTable([
      ["상태", statusLabel],
      ["패치 ID", `\`${patch.id}\` (${publishedAt})`],
      ["제목", patch.title],
      [
        "수집 방식",
        `\`${fetched.source ?? "unknown"}\`${fetched.noticeId ? ` (notice_id: \`${fetched.noticeId}\`)` : ""}`,
      ],
      ["원문 링크", fetched.sourceUrl],
      ["이전 버전 비교", prevComparisonSummary],
      [
        "사용 모델",
        `\`${llm.provider ?? "gemini"}\` / \`${llm.requestedModel}\` (응답: \`${llm.modelVersion ?? "unknown"}\`, \`${llm.tier}\` — ${llm.routingReason})`,
      ],
      ["토큰 사용량", tokenSummary],
      ["2차 AI 보정", refinementSummary],
      ["추출 항목", `${patch.items.length}개`],
      ...(reanalysisWarning ? [["주의", reanalysisWarning]] as Array<[string, string]> : []),
    ]),
  );
  await emitIngestOutputs({
    ingest_status: "ok",
    alert_needed: "false",
    alert_server: args.server,
  });
}

// 직접 실행(tsx scripts/ingest.ts)일 때만 main을 실행합니다 (테스트 import 대응).
const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch(async (err) => {
    const message = redactProxySecrets(
      err instanceof Error ? err.message : String(err),
    );
    console.error("[ingest] 오류:", message);
    await appendStepSummary(
      formatSummaryTable([
        ["상태", "❌ 실패"],
        ["오류 내용", message],
      ]),
    );
    process.exit(1);
  });
}
