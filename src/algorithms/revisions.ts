import type { DiffEntry, PatchItem, PatchSummary, RevisionKind } from "../lib/schema";
import { expandSearchSynonyms } from "./search";

export type { RevisionKind };

export interface ResolvedDiffMeta {
  kind: RevisionKind;
  dateIso: string | null;
  dateShort: string | null;
  /** Optional `YYYY-MM-DDTHH:mm` key for ordering multiple revisions on the same day. */
  timestampKey?: string | null;
}

export interface ResolvedItemRevision {
  kind: RevisionKind;
  dateIso: string | null;
  dateShort: string | null;
  text: string;
}

const KR_DATE_RE = /(20\d{2})년\s*(\d{1,2})월\s*(\d{1,2})일/g;
const ISO_DATE_RE = /(20\d{2})-(\d{1,2})-(\d{1,2})/g;
const DOT_DATE_RE = /(20\d{2})\.(\d{1,2})\.(\d{1,2})/g;
const SHORT_KR_DATE_RE = /(?:^|[^\d년])(\d{1,2})월\s*(\d{1,2})일/g;
const SHORT_SLASH_DATE_RE =
  /(?:^|[^\d])(\d{1,2})\/(\d{1,2})(?:\([월화수목금토일]\))?(?=[^\d]|$)/g;

const REVISION_PAREN_RE = /\(([^)]*(?:수정|추가|변경|보완|안내|반영)[^)]*)\)/g;
const SLASH_DATE_AFTER_RE =
  /^\s*(?:오전|오후|수정|추가|패치|점검|마이너|배포|기준|이후|부터)/;
const SLASH_DATE_BEFORE_RE = /(?:수정|추가|패치|점검|기준|배포)\s*[:：]?\s*$/;
const KR_TIME_RE = /(오전|오후)?\s*(\d{1,2})시(?:\s*(\d{1,2})분)?/;
const COLON_TIME_RE = /\b(\d{1,2}):(\d{2})\b/;

const MODIFIED_SIGNAL_RE = /수정|변경|축소|삭제|하향|상향|철회|보정/;
const COSMETIC_SIGNAL_RE =
  /코디|치장|로얄|헤어|성형|염색|컬렉션|스킨|의상|외형|모자|망토/;

const JOSA_SUFFIX_RE =
  /(?:에서|으로|에게|까지|부터|은|는|이|가|을|를|의|와|과|로|도)$/;

const DIFF_MATCH_STOPWORDS = new Set([
  "이벤트",
  "내용",
  "추가",
  "추가됨",
  "수정",
  "수정됨",
  "변경",
  "변경됨",
  "안내",
  "보상",
  "아이템",
  "오전",
  "오후",
  "월드",
  "그룹",
  "범위",
  "전체",
  "동일",
  "메이플",
  "메이플스토리",
  "스킬",
  "패치",
  "업데이트",
  "판매",
  "종료",
  "제한",
  "관련",
  "문구",
  "삭제",
  "사항",
  "기능",
  "적용",
  "개선",
  "오류",
  "기간",
  "대상",
  "지급",
  "가능",
  "불가",
  "마이너",
  "마이너버전",
]);

const MAX_FUTURE_REVISION_DAYS = 60;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toValidIsoDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function isWithinFutureGuard(
  isoDate: string,
  referenceDateIso?: string,
): boolean {
  if (!referenceDateIso || !/^20\d{2}-\d{2}-\d{2}$/.test(referenceDateIso)) {
    return true;
  }
  const refMs = Date.parse(`${referenceDateIso}T00:00:00Z`);
  const candMs = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(refMs) || !Number.isFinite(candMs)) return true;
  const diffDays = (candMs - refMs) / 86_400_000;
  return diffDays <= MAX_FUTURE_REVISION_DAYS;
}

function extractTimeHhMm(segment: string): string {
  const kr = segment.match(KR_TIME_RE);
  if (kr) {
    const meridiem = kr[1];
    let hour = Number(kr[2]);
    const minute = kr[3] ? Number(kr[3]) : 0;
    if (meridiem === "오후" && hour < 12) hour += 12;
    if (meridiem === "오전" && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return `${pad2(hour)}:${pad2(minute)}`;
    }
  }
  const col = segment.match(COLON_TIME_RE);
  if (col) {
    const hour = Number(col[1]);
    const minute = Number(col[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return `${pad2(hour)}:${pad2(minute)}`;
    }
  }
  return "00:00";
}

interface ExtractedDateCandidate {
  dateIso: string;
  timestampKey: string;
}

function collectDateCandidates(
  text: string,
  fallbackYear?: string,
  referenceDateIso?: string,
): ExtractedDateCandidate[] {
  const byKey = new Map<string, ExtractedDateCandidate>();
  const add = (iso: string | null, index: number, matchLen: number) => {
    if (!iso || !isWithinFutureGuard(iso, referenceDateIso)) return;
    const after = text.slice(index + matchLen, index + matchLen + 28);
    const hhmm = extractTimeHhMm(after);
    const key = `${iso}T${hhmm}`;
    const existing = byKey.get(iso);
    if (!existing || key > existing.timestampKey) {
      byKey.set(iso, { dateIso: iso, timestampKey: key });
    }
  };

  for (const m of text.matchAll(KR_DATE_RE)) {
    add(
      toValidIsoDate(Number(m[1]), Number(m[2]), Number(m[3])),
      m.index ?? 0,
      m[0].length,
    );
  }
  for (const m of text.matchAll(ISO_DATE_RE)) {
    add(
      toValidIsoDate(Number(m[1]), Number(m[2]), Number(m[3])),
      m.index ?? 0,
      m[0].length,
    );
  }
  for (const m of text.matchAll(DOT_DATE_RE)) {
    add(
      toValidIsoDate(Number(m[1]), Number(m[2]), Number(m[3])),
      m.index ?? 0,
      m[0].length,
    );
  }

  const effectiveYear =
    fallbackYear && /^20\d{2}$/.test(fallbackYear)
      ? Number(fallbackYear)
      : referenceDateIso && /^20\d{2}/.test(referenceDateIso)
        ? Number(referenceDateIso.slice(0, 4))
        : null;

  if (effectiveYear !== null) {
    for (const m of text.matchAll(SHORT_KR_DATE_RE)) {
      add(
        toValidIsoDate(effectiveYear, Number(m[1]), Number(m[2])),
        m.index ?? 0,
        m[0].length,
      );
    }

    for (const m of text.matchAll(SHORT_SLASH_DATE_RE)) {
      const idx = m.index ?? 0;
      const hasWeekday = /\([월화수목금토일]\)/.test(m[0]);
      const before = text.slice(Math.max(0, idx - 12), idx);
      const after = text.slice(idx + m[0].length, idx + m[0].length + 14);
      // Require weekday or directly adjacent date/revision context so fractions like "6/12 타수 변경" never match.
      if (
        !hasWeekday &&
        !SLASH_DATE_AFTER_RE.test(after) &&
        !SLASH_DATE_BEFORE_RE.test(before)
      ) {
        continue;
      }
      add(
        toValidIsoDate(effectiveYear, Number(m[1]), Number(m[2])),
        idx,
        m[0].length,
      );
    }
  }

  return [...byKey.values()].sort((a, b) =>
    a.timestampKey.localeCompare(b.timestampKey),
  );
}

function extractPrioritizedCandidates(
  text: string,
  fallbackYear?: string,
  referenceDateIso?: string,
): ExtractedDateCandidate[] {
  // 1. Prefer dates explicitly inside revision parentheses, e.g. "(2026년 12월 12일 오후 8시 27분 수정)"
  const parenSegments: string[] = [];
  for (const m of text.matchAll(REVISION_PAREN_RE)) {
    if (m[1]) parenSegments.push(m[1]);
  }
  if (parenSegments.length > 0) {
    const parenCandidates = parenSegments.flatMap((seg) =>
      collectDateCandidates(seg, fallbackYear, referenceDateIso),
    );
    if (parenCandidates.length > 0) {
      return parenCandidates.sort((a, b) =>
        a.timestampKey.localeCompare(b.timestampKey),
      );
    }
  }

  // 2. If there is a date range ("A ~ B ... C 수정"), prefer the clause after "~" if it has a revision date
  if (text.includes("~")) {
    const afterRange = text.slice(text.lastIndexOf("~") + 1);
    const rangeEndMatch = afterRange.match(
      /(?:20\d{2}년\s*\d{1,2}월\s*\d{1,2}일|20\d{2}[.-]\d{1,2}[.-]\d{1,2})(?:\([월화수목금토일]\))?/,
    );
    if (rangeEndMatch && rangeEndMatch.index !== undefined) {
      const tail = afterRange.slice(
        rangeEndMatch.index + rangeEndMatch[0].length,
      );
      const tailCandidates = collectDateCandidates(
        tail,
        fallbackYear,
        referenceDateIso,
      );
      if (tailCandidates.length > 0) {
        return tailCandidates;
      }
    }
  }

  return collectDateCandidates(text, fallbackYear, referenceDateIso);
}

export function extractAllRevisionDates(
  text: string,
  fallbackYear?: string,
  referenceDateIso?: string,
): string[] {
  const candidates = extractPrioritizedCandidates(
    text,
    fallbackYear,
    referenceDateIso,
  );
  return [...new Set(candidates.map((c) => c.dateIso))].sort();
}

export function extractRevisionDateIso(
  text: string,
  fallbackYear?: string,
  referenceDateIso?: string,
): string | null {
  const candidates = extractPrioritizedCandidates(
    text,
    fallbackYear,
    referenceDateIso,
  );
  return candidates.length > 0 ? candidates[candidates.length - 1].dateIso : null;
}

export function extractRevisionTimestampKey(
  text: string,
  fallbackYear?: string,
  referenceDateIso?: string,
): string | null {
  const candidates = extractPrioritizedCandidates(
    text,
    fallbackYear,
    referenceDateIso,
  );
  return candidates.length > 0
    ? candidates[candidates.length - 1].timestampKey
    : null;
}

export function extractLatestRevisionDate(
  texts: string[],
  fallbackYear?: string,
  referenceDateIso?: string,
): string | null {
  const all: ExtractedDateCandidate[] = [];
  for (const text of texts) {
    for (const c of extractPrioritizedCandidates(
      text,
      fallbackYear,
      referenceDateIso,
    )) {
      all.push(c);
    }
  }
  if (all.length === 0) return null;
  all.sort((a, b) => a.timestampKey.localeCompare(b.timestampKey));
  return all[all.length - 1].dateIso;
}

export function formatShortMonthDay(dateIso: string | null): string | null {
  if (!dateIso) return null;
  const m = dateIso.match(/^20\d{2}-(\d{2})-(\d{2})$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

export function inferRevisionKind(
  text: string,
  explicit?: RevisionKind,
): RevisionKind {
  if (explicit) return explicit;
  if (text.includes("추가") && !MODIFIED_SIGNAL_RE.test(text)) {
    return "added";
  }
  return "modified";
}

export function resolveDiffMeta(
  diff: DiffEntry,
  fallbackYear?: string,
  referenceDateIso?: string,
): ResolvedDiffMeta {
  const combined = `${diff.summary} ${diff.detail}`;
  const kind = inferRevisionKind(combined, diff.changeType);
  const explicitDate =
    diff.updatedAt && /^20\d{2}-\d{2}-\d{2}$/.test(diff.updatedAt)
      ? diff.updatedAt
      : null;
  const extractedKey = extractRevisionTimestampKey(
    combined,
    fallbackYear,
    referenceDateIso,
  );
  const dateIso =
    explicitDate ?? (extractedKey ? extractedKey.slice(0, 10) : null);
  const timestampKey =
    explicitDate && extractedKey?.startsWith(explicitDate)
      ? extractedKey
      : explicitDate
        ? `${explicitDate}T00:00`
        : extractedKey;

  return {
    kind,
    dateIso,
    dateShort: formatShortMonthDay(dateIso),
    timestampKey,
  };
}

function stripKoreanJosa(token: string): string {
  const stripped = token.replace(JOSA_SUFFIX_RE, "");
  return stripped.length >= 2 ? stripped : token;
}

function extractSubjectTokens(summary: string): string[] {
  const cleaned = summary
    .replace(/20\d{2}년\s*\d{1,2}월\s*\d{1,2}일(?:\([월화수목금토일]\))?/g, " ")
    .replace(/20\d{2}[.-]\d{1,2}[.-]\d{1,2}/g, " ")
    .replace(/\d{1,2}월\s*\d{1,2}일(?:\([월화수목금토일]\))?/g, " ")
    .replace(/\d{1,2}\/\d{1,2}(?:\([월화수목금토일]\))?/g, " ")
    .replace(/\d+시(?:\s*\d+분)?/g, " ")
    .replace(/[^가-힣a-zA-Z0-9\s]/g, " ");

  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const raw of cleaned.split(/\s+/)) {
    const token = stripKoreanJosa(raw.trim());
    if (token.length < 2) continue;
    if (/^\d+$/.test(token)) continue;
    if (DIFF_MATCH_STOPWORDS.has(token)) continue;
    if (!seen.has(token)) {
      seen.add(token);
      tokens.push(token);
    }
  }
  return tokens;
}

function normalizeCompact(text: string): string {
  return text.replace(/[\s·,\./\-()\[\]{}'"'‘’“”~:;!?]/g, "").toLowerCase();
}

export function doesDiffMatchItemTitle(
  diffSummary: string,
  itemTitle: string,
): boolean {
  const tokens = extractSubjectTokens(diffSummary);
  if (tokens.length === 0) return false;

  const compactTitle = normalizeCompact(itemTitle);
  let matchedCount = 0;
  let matchedLongCompound = false;

  for (const token of tokens) {
    const variants = expandSearchSynonyms(token);
    if (!variants.some((v) => compactTitle.includes(v))) continue;
    matchedCount++;
    if (token.length >= 4) {
      matchedLongCompound = true;
    }
  }

  return matchedLongCompound || matchedCount >= 2;
}

const DIFF_BEST_MATCH_THRESHOLD = 4.0;

export type DiffMatchableItem = Pick<PatchItem, "title"> &
  Partial<Pick<PatchItem, "summary" | "details" | "categories">>;

export interface PreparedDiffToken {
  variants: readonly string[];
  titleWeight: number;
  bodyWeight: number;
}

export interface PreparedDiffEntry {
  diff: DiffEntry;
  tokens: readonly PreparedDiffToken[];
  isCosmetic: boolean;
  meta?: ResolvedDiffMeta;
}

export interface CreateDiffMatcherOptions {
  fallbackYear?: string;
  referenceDateIso?: string;
  resolveMeta?: boolean;
}

export interface PreparedDiffMatcher {
  readonly diffs: readonly PreparedDiffEntry[];
  findMatch(item: DiffMatchableItem): DiffEntry | null;
  findMatchEntry(item: DiffMatchableItem): PreparedDiffEntry | null;
}

interface NormalizedDiffMatchItem {
  titleNorm: string;
  bodyNorm: string;
  hasCategories: boolean;
  isCosmetic: boolean;
}

function prepareDiffEntry(
  diff: DiffEntry,
  options?: CreateDiffMatcherOptions,
): PreparedDiffEntry {
  const rawTokens = extractSubjectTokens(diff.summary);
  const tokens: PreparedDiffToken[] = rawTokens.map((tok) => {
    const isLong = tok.length >= 4;
    return {
      variants: expandSearchSynonyms(tok),
      titleWeight: isLong ? 4 : 2.5,
      bodyWeight: isLong ? 2 : 1,
    };
  });

  const isCosmetic =
    COSMETIC_SIGNAL_RE.test(diff.summary) ||
    diff.categories.includes("cosmetic");

  const entry: PreparedDiffEntry = {
    diff,
    tokens,
    isCosmetic,
  };

  if (options?.resolveMeta) {
    entry.meta = resolveDiffMeta(
      diff,
      options.fallbackYear,
      options.referenceDateIso,
    );
  }

  return entry;
}

function normalizeItemForDiffMatch(
  item: DiffMatchableItem,
): NormalizedDiffMatchItem {
  const titleNorm = normalizeCompact(item.title);
  const rawBody =
    item.details && item.details.length > 0
      ? `${item.summary ?? ""} ${item.details.join(" ")}`
      : (item.summary ?? "");
  const bodyNorm = rawBody ? normalizeCompact(rawBody) : "";
  const hasCategories = Boolean(item.categories && item.categories.length > 0);
  const isCosmetic = hasCategories
    ? item.categories!.includes("cosmetic")
    : false;

  return {
    titleNorm,
    bodyNorm,
    hasCategories,
    isCosmetic,
  };
}

function scorePreparedDiffToNormalizedItem(
  prepared: PreparedDiffEntry,
  item: NormalizedDiffMatchItem,
): number {
  const { tokens } = prepared;
  if (tokens.length === 0) return 0;

  const { titleNorm, bodyNorm } = item;
  let score = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const variants = tok.variants;
    let matchedTitle = false;
    for (let j = 0; j < variants.length; j++) {
      if (titleNorm.includes(variants[j])) {
        matchedTitle = true;
        break;
      }
    }
    if (matchedTitle) {
      score += tok.titleWeight;
    } else if (bodyNorm) {
      for (let j = 0; j < variants.length; j++) {
        if (bodyNorm.includes(variants[j])) {
          score += tok.bodyWeight;
          break;
        }
      }
    }
  }

  if (item.hasCategories && prepared.isCosmetic !== item.isCosmetic) {
    score -= 3;
  }

  return score;
}

export function createDiffMatcher(
  rootDiffs: readonly DiffEntry[],
  options?: CreateDiffMatcherOptions,
): PreparedDiffMatcher {
  const preparedDiffs = rootDiffs.map((diff) =>
    prepareDiffEntry(diff, options),
  );
  const hasScorableDiffs = preparedDiffs.some((d) => d.tokens.length > 0);

  const findMatchEntry = (
    item: DiffMatchableItem,
  ): PreparedDiffEntry | null => {
    if (!hasScorableDiffs) return null;

    const normalizedItem = normalizeItemForDiffMatch(item);
    let bestEntry: PreparedDiffEntry | null = null;
    let bestScore = 0;

    for (let i = 0; i < preparedDiffs.length; i++) {
      const entry = preparedDiffs[i];
      if (entry.tokens.length === 0) continue;
      const score = scorePreparedDiffToNormalizedItem(entry, normalizedItem);
      if (score >= DIFF_BEST_MATCH_THRESHOLD && score > bestScore) {
        bestScore = score;
        bestEntry = entry;
      }
    }

    return bestEntry;
  };

  return {
    diffs: preparedDiffs,
    findMatchEntry,
    findMatch: (item) => findMatchEntry(item)?.diff ?? null,
  };
}

export function scoreDiffToItem(
  diff: DiffEntry,
  item: DiffMatchableItem,
): number {
  const prepared = prepareDiffEntry(diff);
  if (prepared.tokens.length === 0) return 0;
  return scorePreparedDiffToNormalizedItem(
    prepared,
    normalizeItemForDiffMatch(item),
  );
}

export function findMatchingDiffForItem(
  item: DiffMatchableItem,
  rootDiffs: DiffEntry[],
): DiffEntry | null {
  if (rootDiffs.length === 0) return null;
  const normalizedItem = normalizeItemForDiffMatch(item);
  let bestDiff: DiffEntry | null = null;
  let bestScore = 0;

  for (const diff of rootDiffs) {
    const score = scorePreparedDiffToNormalizedItem(
      prepareDiffEntry(diff),
      normalizedItem,
    );
    if (score >= DIFF_BEST_MATCH_THRESHOLD && score > bestScore) {
      bestScore = score;
      bestDiff = diff;
    }
  }

  return bestDiff;
}

export function resolveItemRevisionMap(
  patch: PatchSummary,
): Map<string, ResolvedItemRevision> {
  const fallbackYear = patch.publishedAt.slice(0, 4);
  const referenceDate = patch.publishedAt;
  const map = new Map<string, ResolvedItemRevision>();
  let diffMatcher: PreparedDiffMatcher | null = null;

  for (const item of patch.items) {
    const explicitDiffText = item.diff_from_prev?.trim();
    if (explicitDiffText) {
      const dateIso = extractRevisionDateIso(
        explicitDiffText,
        fallbackYear,
        referenceDate,
      );
      map.set(item.id, {
        kind: inferRevisionKind(explicitDiffText, item.changeType),
        dateIso,
        dateShort: formatShortMonthDay(dateIso),
        text: explicitDiffText,
      });
      continue;
    }

    if (patch.diff_from_prev.length === 0) continue;

    diffMatcher ??= createDiffMatcher(patch.diff_from_prev, {
      fallbackYear,
      referenceDateIso: referenceDate,
      resolveMeta: true,
    });
    const matchedEntry = diffMatcher.findMatchEntry(item);
    if (matchedEntry) {
      const meta =
        matchedEntry.meta ??
        resolveDiffMeta(matchedEntry.diff, fallbackYear, referenceDate);
      map.set(item.id, {
        kind: item.changeType ?? meta.kind,
        dateIso: meta.dateIso,
        dateShort: meta.dateShort,
        text: matchedEntry.diff.summary,
      });
    }
  }

  return map;
}

export function resolvePatchUpdatedAt(patch: PatchSummary): string {
  const fallbackYear = patch.publishedAt.slice(0, 4);
  const referenceDate = patch.publishedAt;
  const metas = patch.diff_from_prev
    .map((d) => resolveDiffMeta(d, fallbackYear, referenceDate))
    .filter((m): m is ResolvedDiffMeta & { dateIso: string } =>
      Boolean(m.dateIso),
    )
    .sort((a, b) =>
      (a.timestampKey ?? a.dateIso).localeCompare(b.timestampKey ?? b.dateIso),
    );

  if (metas.length > 0) {
    return metas[metas.length - 1].dateIso;
  }
  return patch.updatedAt;
}
