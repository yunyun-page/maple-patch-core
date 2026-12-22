import {
  CATEGORY_ALIASES,
  CATEGORY_PRIORITY_ORDER,
  SCORE_GUARDRAILS,
  sortPatchItemsByBaseScore,
} from "../algorithms/patchScoring";
import {
  createDiffMatcher,
  inferRevisionKind,
  resolveDiffMeta,
  type PreparedDiffMatcher,
} from "@/algorithms/revisions";
import { sanitizeSafeId } from "@/lib/safeId";
import {
  PatchSummarySchema,
  type Category,
  type PatchItem,
  type PatchSummary,
  type PersonaGroup,
  type PersonaImpact,
  type RevisionKind,
} from "@/lib/schema";

export interface ValidationResult {
  patch: PatchSummary;
  notes: string[];
}

const CATEGORY_PRIORITY_INDEX = new Map<Category, number>(
  CATEGORY_PRIORITY_ORDER.map((cat, idx) => [cat, idx]),
);

const CATEGORY_ALIAS_MAP = new Map<string, Category>(
  Object.entries(CATEGORY_ALIASES),
);

function resolveCategoryAlias(raw: unknown): Category | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  return (
    CATEGORY_ALIAS_MAP.get(trimmed) ?? CATEGORY_ALIAS_MAP.get(lower) ?? null
  );
}

function normalizeWarnings(warnings: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const w of warnings) {
    const trimmed = w.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

function normalizeCategories(categories: Category[]): Category[] {
  const unique = new Set<Category>();
  for (const c of categories) {
    unique.add(c);
  }
  if (unique.size > 1 && unique.has("archive")) {
    unique.delete("archive");
  }
  return [...unique].sort(
    (a, b) =>
      (CATEGORY_PRIORITY_INDEX.get(a) ?? 999) -
      (CATEGORY_PRIORITY_INDEX.get(b) ?? 999),
  );
}

function normalizeDiffCategories(categories: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const c of categories) {
    const trimmed = c.trim();
    if (!trimmed) continue;
    const mapped = resolveCategoryAlias(trimmed) ?? trimmed;
    if (!seen.has(mapped)) {
      seen.add(mapped);
      result.push(mapped);
    }
  }
  return result.length > 0 ? result : categories;
}

const IMPACT_ALIASES = new Map<string, "buff" | "nerf" | "neutral" | "mixed">([
  ["buff", "buff"],
  ["상향", "buff"],
  ["개선", "buff"],
  ["nerf", "nerf"],
  ["하향", "nerf"],
  ["축소", "nerf"],
  ["mixed", "mixed"],
  ["복합", "mixed"],
  ["neutral", "neutral"],
  ["변동없음", "neutral"],
  ["중립", "neutral"],
]);

const PERSONA_GROUP_ALIASES: Record<string, PersonaGroup> = {
  all: "all",
  전체: "all",
  전유저: "all",
  "전 유저": "all",
  공통: "all",
  모두: "all",
  일반: "all",
  universal: "all",
  everyone: "all",
  single_world: "single_world",
  singleworld: "single_world",
  "single-world": "single_world",
  "single world": "single_world",
  단일월드: "single_world",
  "단일 월드": "single_world",
  단일서버: "single_world",
  본섭: "single_world",
  챌린저스: "single_world",
  챌린저스월드: "single_world",
  "챌린저스 월드": "single_world",
  challengers: "single_world",
  multi_world_boss: "multi_world_boss",
  multiworldboss: "multi_world_boss",
  "multi-world-boss": "multi_world_boss",
  "multi world boss": "multi_world_boss",
  multi_world: "multi_world_boss",
  multiworld: "multi_world_boss",
  "multi-world": "multi_world_boss",
  멀티월드: "multi_world_boss",
  "멀티 월드": "multi_world_boss",
  멀티월드보돌: "multi_world_boss",
  "멀티월드 보돌": "multi_world_boss",
  보돌: "multi_world_boss",
  다계정: "multi_world_boss",
  다중월드: "multi_world_boss",
  주보돌이: "multi_world_boss",
  low_spec: "low_spec",
  lowspec: "low_spec",
  "low-spec": "low_spec",
  "low spec": "low_spec",
  저스펙: "low_spec",
  메린이: "low_spec",
  "저스펙·메린이": "low_spec",
  "저스펙/메린이": "low_spec",
  뉴비: "low_spec",
  신규: "low_spec",
  신규유저: "low_spec",
  "신규 유저": "low_spec",
  복귀: "low_spec",
  복귀유저: "low_spec",
  "복귀 유저": "low_spec",
  초보: "low_spec",
  beginner: "low_spec",
  newbie: "low_spec",
  mid_spec: "mid_spec",
  midspec: "mid_spec",
  "mid-spec": "mid_spec",
  "mid spec": "mid_spec",
  중스펙: "mid_spec",
  중간스펙: "mid_spec",
  "중간 스펙": "mid_spec",
  중견: "mid_spec",
  중간: "mid_spec",
  mid: "mid_spec",
  high_spec: "high_spec",
  highspec: "high_spec",
  "high-spec": "high_spec",
  "high spec": "high_spec",
  고스펙: "high_spec",
  고스펙유저: "high_spec",
  "고스펙 유저": "high_spec",
  엔드스펙: "high_spec",
  엔드: "high_spec",
  엔드게임: "high_spec",
  상위스펙: "high_spec",
  선발대: "high_spec",
  초고스펙: "high_spec",
  endgame: "high_spec",
  high: "high_spec",
  cosmetic: "cosmetic",
  코디: "cosmetic",
  코디유저: "cosmetic",
  "코디 유저": "cosmetic",
  치장: "cosmetic",
  치장유저: "cosmetic",
  "치장 유저": "cosmetic",
  룩덕: "cosmetic",
  패션: "cosmetic",
  외형: "cosmetic",
  fashion: "cosmetic",
  job_specific: "job_specific",
  jobspecific: "job_specific",
  "job-specific": "job_specific",
  "job specific": "job_specific",
  직업: "job_specific",
  직업별: "job_specific",
  특정직업: "job_specific",
  "특정 직업": "job_specific",
  직업군: "job_specific",
  job: "job_specific",
};

function resolvePersonaGroupAlias(raw: unknown): PersonaGroup | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  const compact = lower.replace(/[\s_-]+/g, "");
  return (
    PERSONA_GROUP_ALIASES[trimmed] ??
    PERSONA_GROUP_ALIASES[lower] ??
    PERSONA_GROUP_ALIASES[compact] ??
    null
  );
}

const VALID_DIFF_SEVERITIES = new Set(["critical", "major", "minor"]);

const REVISION_KIND_ALIASES = new Map<string, RevisionKind>([
  ["added", "added"],
  ["add", "added"],
  ["추가", "added"],
  ["신규", "added"],
  ["modified", "modified"],
  ["modify", "modified"],
  ["changed", "modified"],
  ["수정", "modified"],
  ["변경", "modified"],
]);

function resolveRevisionKindAlias(raw: unknown): RevisionKind | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return (
    REVISION_KIND_ALIASES.get(trimmed) ??
    REVISION_KIND_ALIASES.get(trimmed.toLowerCase())
  );
}

function coerceItemDiffFromPrev(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(raw)) {
    const parts = raw
      .map((el) => coerceItemDiffFromPrev(el))
      .filter((s): s is string => Boolean(s));
    return parts.length > 0 ? parts.join(" · ") : null;
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
    const detail = typeof obj.detail === "string" ? obj.detail.trim() : "";
    if (summary && detail && summary !== detail) {
      return `${summary} (${detail})`;
    }
    if (summary) return summary;
    if (detail) return detail;
    const text = typeof obj.text === "string" ? obj.text.trim() : "";
    if (text) return text;
    const message = typeof obj.message === "string" ? obj.message.trim() : "";
    if (message) return message;

    const fallbackValues = Object.values(obj)
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    return fallbackValues.length > 0 ? fallbackValues.join(" · ") : null;
  }
  return null;
}

function coerceStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  if (typeof raw === "string" && raw.trim()) {
    return [raw.trim()];
  }
  return [];
}

// 과도하게 긴 LLM 출력이 저장소/정적 HTML을 비대화하지 않도록 사전 정규화 단계에서
// 절단하는 상한(스키마 max보다 타이트하게 잡아 최종본이 항상 스키마를 통과하게 합니다).
const MAX_PATCH_TITLE_CHARS = 200;
const MAX_TLDR_LINE_CHARS = 300;
const MAX_DIFF_TEXT_CHARS = 300;
const MAX_ITEM_TITLE_CHARS = 120;
const MAX_ITEM_SUBTITLE_CHARS = 200;
const MAX_SUMMARY_CHARS = 400;
const MAX_DETAIL_CHARS = 500;
const MAX_DETAILS_COUNT = 12;
const MAX_WARNING_CHARS = 100;
const MAX_WARNINGS_COUNT = 12;
const MAX_REASON_CHARS = 300;
const MAX_VERDICT_CHARS = 500;
const MAX_SHORT_LABEL_CHARS = 200;

function truncateText(value: string, maxChars: number): string {
  const chars = Array.from(value);
  return chars.length <= maxChars
    ? value
    : `${chars.slice(0, Math.max(0, maxChars - 1)).join("")}…`;
}

function truncateWithNote(
  value: string,
  maxChars: number,
  label: string,
  notes: string[],
): string {
  const truncated = truncateText(value, maxChars);
  if (truncated !== value) {
    notes.push(
      `[텍스트 길이 절단] ${label}: ${Array.from(value).length}자 → ${maxChars}자`,
    );
  }
  return truncated;
}

/**
 * Zod 파싱 전 사전 정규화: OpenRouter 무료 모델 폴백 등에서 발생할 수 있는
 * 한글/별칭 카테고리, 점수 범위 이탈, 빈 job_specific, tldr 길이 이탈, 객체형 diff_from_prev 등을 안전하게 보정합니다.
 */
function preNormalizeRawPatch(raw: unknown, notes: string[]): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }

  const root = { ...(raw as Record<string, unknown>) };

  if (typeof root.title === "string") {
    root.title = truncateWithNote(
      root.title,
      MAX_PATCH_TITLE_CHARS,
      "title",
      notes,
    );
  }

  // tldr 각 줄 길이 절단 (3줄 정상 케이스에도 적용)
  if (Array.isArray(root.tldr)) {
    root.tldr = root.tldr.map((line) =>
      typeof line === "string"
        ? truncateWithNote(line, MAX_TLDR_LINE_CHARS, "tldr", notes)
        : line,
    );
  }

  // tldr 3-tuple 안전 보정 (0개는 그대로 두어 Zod 실패)
  if (Array.isArray(root.tldr) && root.tldr.length > 0 && root.tldr.length !== 3) {
    const clean = root.tldr
      .map((line) =>
        typeof line === "string"
          ? truncateWithNote(line.trim(), MAX_TLDR_LINE_CHARS, "tldr", notes)
          : "",
      )
      .filter(Boolean);
    if (clean.length >= 3) {
      notes.push(`[TL;DR 길이 보정] ${clean.length}줄 → 3줄로 절단`);
      root.tldr = clean.slice(0, 3);
    } else if (clean.length > 0) {
      const fallback =
        clean[clean.length - 1] ||
        (typeof root.title === "string" && root.title.trim()
          ? root.title.trim()
          : "주요 업데이트 요약");
      const padded = [...clean];
      while (padded.length < 3) {
        padded.push(fallback);
      }
      notes.push(`[TL;DR 길이 보정] ${clean.length}줄 → 3줄로 보완`);
      root.tldr = padded;
    }
  }

  // diff_from_prev 누락 방어 및 카테고리·심각도 정규화
  if (root.diff_from_prev === undefined || root.diff_from_prev === null) {
    root.diff_from_prev = [];
  } else if (Array.isArray(root.diff_from_prev)) {
    root.diff_from_prev = root.diff_from_prev.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return entry;
      }
      const nextDiff = { ...(entry as Record<string, unknown>) };
      if (Array.isArray(nextDiff.categories)) {
        const cleanedCats = nextDiff.categories
          .map((c) => {
            if (typeof c !== "string") return "";
            return resolveCategoryAlias(c) ?? c.trim();
          })
          .filter(Boolean);
        nextDiff.categories = cleanedCats.length > 0 ? cleanedCats : ["archive"];
      } else {
        nextDiff.categories = ["archive"];
      }
      if (
        typeof nextDiff.severity !== "string" ||
        !VALID_DIFF_SEVERITIES.has(nextDiff.severity)
      ) {
        nextDiff.severity = "minor";
      }
      if (typeof nextDiff.summary === "string") {
        nextDiff.summary = truncateWithNote(
          nextDiff.summary,
          MAX_DIFF_TEXT_CHARS,
          "diff_from_prev.summary",
          notes,
        );
      }
      if (typeof nextDiff.detail === "string") {
        nextDiff.detail = truncateWithNote(
          nextDiff.detail,
          MAX_DIFF_TEXT_CHARS,
          "diff_from_prev.detail",
          notes,
        );
      }
      if (nextDiff.changeType !== undefined) {
        const mappedKind = resolveRevisionKindAlias(nextDiff.changeType);
        if (mappedKind) {
          nextDiff.changeType = mappedKind;
        } else {
          delete nextDiff.changeType;
        }
      }
      if (
        typeof nextDiff.updatedAt !== "string" ||
        !nextDiff.updatedAt.trim()
      ) {
        delete nextDiff.updatedAt;
      } else {
        // "2026-12-3" 같은 비패딩 날짜를 YYYY-MM-DD로 보정하고, 형식이 아니면 삭제
        const trimmed = nextDiff.updatedAt.trim();
        const parts = trimmed.match(/^(20\d{2})-(\d{1,2})-(\d{1,2})$/);
        if (parts) {
          nextDiff.updatedAt = `${parts[1]}-${parts[2].padStart(2, "0")}-${parts[3].padStart(2, "0")}`;
        } else {
          delete nextDiff.updatedAt;
        }
      }
      return nextDiff;
    });
  }

  // items 사전 정규화
  if (Array.isArray(root.items)) {
    root.items = root.items.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return entry;
      }
      const item = { ...(entry as Record<string, unknown>) };

      // id를 SAFE_ID 형식으로 보정 (공백·슬래시·한글 등 LLM 자유 형식 대응)
      if (typeof item.id === "string") {
        const sanitizedId = sanitizeSafeId(item.id, "item");
        if (sanitizedId !== item.id) {
          notes.push(
            `[항목 ID 형식 보정] ${JSON.stringify(item.id)} → ${JSON.stringify(sanitizedId)}`,
          );
          item.id = sanitizedId;
        }
      }
      const itemId = typeof item.id === "string" ? item.id : "unknown";

      // 핵심 텍스트 길이 상한 절단 (프롬프트 계약 위반 출력의 병원성 팽창 차단)
      if (typeof item.title === "string") {
        item.title = truncateWithNote(
          item.title,
          MAX_ITEM_TITLE_CHARS,
          `${itemId}.title`,
          notes,
        );
      }
      if (typeof item.summary === "string") {
        item.summary = truncateWithNote(
          item.summary,
          MAX_SUMMARY_CHARS,
          `${itemId}.summary`,
          notes,
        );
      }
      if (typeof item.subtitle === "string") {
        item.subtitle = truncateWithNote(
          item.subtitle,
          MAX_ITEM_SUBTITLE_CHARS,
          `${itemId}.subtitle`,
          notes,
        );
      }

      // categories 한글/별칭 정규화
      if (Array.isArray(item.categories)) {
        const mapped: Category[] = [];
        let changed = false;
        for (const rawCat of item.categories) {
          const resolved = resolveCategoryAlias(rawCat);
          if (resolved) {
            if (resolved !== rawCat) changed = true;
            mapped.push(resolved);
          } else {
            changed = true;
          }
        }
        if (mapped.length === 0) {
          mapped.push("archive");
          notes.push(`[카테고리 폴백] ${itemId}: 유효 카테고리 없음 → archive`);
        } else if (changed) {
          notes.push(
            `[카테고리 별칭 정규화] ${itemId}: ${JSON.stringify(item.categories)} → ${JSON.stringify(mapped)}`,
          );
        }
        item.categories = mapped;
      }

      // baseScore 숫자 변환 · 정수 반올림 · 0~100 클램핑
      if (item.baseScore !== undefined) {
        const numeric =
          typeof item.baseScore === "string"
            ? Number(item.baseScore.trim())
            : item.baseScore;
        if (typeof numeric === "number" && Number.isFinite(numeric)) {
          const clamped = Math.min(
            SCORE_GUARDRAILS.maxScore,
            Math.max(SCORE_GUARDRAILS.minScore, Math.round(numeric)),
          );
          if (clamped !== item.baseScore) {
            notes.push(
              `[점수 범위 보정] ${itemId}: ${String(item.baseScore)} → ${clamped}`,
            );
          }
          item.baseScore = clamped;
        }
      }

      // details / warnings 누락·단일 문자열 보정
      if (!Array.isArray(item.details)) {
        item.details = coerceStringArray(item.details);
      }
      if (!Array.isArray(item.warnings)) {
        item.warnings = coerceStringArray(item.warnings);
      }

      // details / warnings 개수·길이 상한 절단
      if (Array.isArray(item.details)) {
        if (item.details.length > MAX_DETAILS_COUNT) {
          notes.push(
            `[details 개수 절단] ${itemId}: ${item.details.length}개 → ${MAX_DETAILS_COUNT}개`,
          );
        }
        item.details = item.details
          .slice(0, MAX_DETAILS_COUNT)
          .map((d) =>
            typeof d === "string"
              ? truncateWithNote(d, MAX_DETAIL_CHARS, `${itemId}.details`, notes)
              : d,
          );
      }
      if (Array.isArray(item.warnings)) {
        if (item.warnings.length > MAX_WARNINGS_COUNT) {
          notes.push(
            `[warnings 개수 절단] ${itemId}: ${item.warnings.length}개 → ${MAX_WARNINGS_COUNT}개`,
          );
        }
        item.warnings = item.warnings
          .slice(0, MAX_WARNINGS_COUNT)
          .map((w) =>
            typeof w === "string"
              ? truncateWithNote(w, MAX_WARNING_CHARS, `${itemId}.warnings`, notes)
              : w,
          );
      }

      // item.changeType 한글/별칭 보정
      if (item.changeType !== undefined) {
        const mappedKind = resolveRevisionKindAlias(item.changeType);
        if (mappedKind) {
          item.changeType = mappedKind;
        } else {
          delete item.changeType;
        }
      }

      // item.diff_from_prev 객체·배열·누락 보정
      if (
        item.diff_from_prev === undefined ||
        (item.diff_from_prev !== null && typeof item.diff_from_prev !== "string")
      ) {
        const coerced = coerceItemDiffFromPrev(item.diff_from_prev);
        if (item.diff_from_prev !== undefined) {
          notes.push(
            `[항목 변경내역 형식 보정] ${itemId}: 비문자열 diff_from_prev → ${coerced ? `"${coerced}"` : "null"}`,
          );
        }
        item.diff_from_prev = coerced;
      }

      // persona_impacts 누락·한글 impact·빈 job_specific 보정
      if (item.persona_impacts === undefined || item.persona_impacts === null) {
        item.persona_impacts = [];
      } else if (Array.isArray(item.persona_impacts)) {
        item.persona_impacts = item.persona_impacts.map((pi) => {
          if (!pi || typeof pi !== "object" || Array.isArray(pi)) return pi;
          const nextPi = { ...(pi as Record<string, unknown>) };
          const rawGroup = nextPi.group;
          const resolvedGroup = resolvePersonaGroupAlias(rawGroup);
          if (resolvedGroup) {
            if (resolvedGroup !== rawGroup) {
              notes.push(
                `[페르소나 그룹 별칭 정규화] ${itemId}: ${JSON.stringify(rawGroup)} → ${resolvedGroup}`,
              );
            }
            nextPi.group = resolvedGroup;
          } else {
            notes.push(
              `[페르소나 그룹 폴백] ${itemId}: 알 수 없는 그룹(${JSON.stringify(rawGroup)}) → all`,
            );
            nextPi.group = "all";
            delete nextPi.job;
          }
          if (typeof nextPi.impact === "string") {
            const trimmedImpact = nextPi.impact.trim();
            const mappedImpact =
              IMPACT_ALIASES.get(trimmedImpact) ??
              IMPACT_ALIASES.get(trimmedImpact.toLowerCase());
            if (mappedImpact) {
              nextPi.impact = mappedImpact;
            }
          }
          if (nextPi.group === "job_specific") {
            const jobText =
              typeof nextPi.job === "string" ? nextPi.job.trim() : "";
            if (!jobText) {
              nextPi.group = "all";
              delete nextPi.job;
              notes.push(
                `[페르소나 직업 누락 폴백] ${itemId}: job_specific(빈 job) → all`,
              );
            } else {
              nextPi.job = jobText;
            }
          } else if (nextPi.job !== undefined) {
            delete nextPi.job;
          }
          if (typeof nextPi.reason === "string") {
            nextPi.reason = truncateWithNote(
              nextPi.reason,
              MAX_REASON_CHARS,
              `${itemId}.persona_impacts.reason`,
              notes,
            );
          }
          return nextPi;
        });
      }

      // balance_analysis.structural_tags 누락 보정
      if (
        item.balance_analysis &&
        typeof item.balance_analysis === "object" &&
        !Array.isArray(item.balance_analysis)
      ) {
        const ba = { ...(item.balance_analysis as Record<string, unknown>) };
        if (!Array.isArray(ba.structural_tags)) {
          ba.structural_tags = coerceStringArray(ba.structural_tags);
        }
        if (typeof ba.job === "string") {
          ba.job = truncateWithNote(ba.job, MAX_SHORT_LABEL_CHARS, `${itemId}.balance_analysis.job`, notes);
        }
        if (typeof ba.skill === "string") {
          ba.skill = truncateWithNote(ba.skill, MAX_SHORT_LABEL_CHARS, `${itemId}.balance_analysis.skill`, notes);
        }
        if (typeof ba.verdict === "string") {
          ba.verdict = truncateWithNote(ba.verdict, MAX_VERDICT_CHARS, `${itemId}.balance_analysis.verdict`, notes);
        }
        item.balance_analysis = ba;
      }

      // cosmetic_meta.image_urls 누락 보정
      if (
        item.cosmetic_meta &&
        typeof item.cosmetic_meta === "object" &&
        !Array.isArray(item.cosmetic_meta)
      ) {
        const cm = { ...(item.cosmetic_meta as Record<string, unknown>) };
        if (!Array.isArray(cm.image_urls)) {
          cm.image_urls = coerceStringArray(cm.image_urls);
        }
        if (typeof cm.shared_scope === "string") {
          cm.shared_scope = truncateWithNote(cm.shared_scope, MAX_WARNING_CHARS, `${itemId}.cosmetic_meta.shared_scope`, notes);
        }
        item.cosmetic_meta = cm;
      }

      // bm_cost_breakdown 숫자·양의 정수 보정
      if (
        item.bm_cost_breakdown &&
        typeof item.bm_cost_breakdown === "object" &&
        !Array.isArray(item.bm_cost_breakdown)
      ) {
        const bm = { ...(item.bm_cost_breakdown as Record<string, unknown>) };
        for (const key of [
          "unit_price",
          "max_milestone_count",
          "max_milestone_total",
        ] as const) {
          if (typeof bm[key] === "string" && bm[key].trim() !== "") {
            const n = Number(bm[key].replace(/,/g, "").trim());
            if (Number.isFinite(n)) bm[key] = n;
          }
        }
        if (typeof bm.max_milestone_count === "number" && Number.isFinite(bm.max_milestone_count)) {
          bm.max_milestone_count = Math.max(1, Math.round(bm.max_milestone_count));
        }
        if (typeof bm.item_name === "string") {
          bm.item_name = truncateWithNote(bm.item_name, MAX_SHORT_LABEL_CHARS, `${itemId}.bm_cost_breakdown.item_name`, notes);
        }
        if (typeof bm.auction_note === "string") {
          bm.auction_note = truncateWithNote(bm.auction_note, MAX_REASON_CHARS, `${itemId}.bm_cost_breakdown.auction_note`, notes);
        }
        item.bm_cost_breakdown = bm;
      }

      return item;
    });
  }

  return root;
}

const TRAILING_PAREN_RE = /^(.+?)\s*\(([^()]+)\)\s*$/;
const PRICE_SUBTITLE_RE = /원|캐시|메포|천장|누적\s*보상|풀수령/;
const PROSE_SUBTITLE_RE = /(?:입니다|됩니다|합니다|필요합니다|[다요])\.?\s*$/;
const MAX_SUBTITLE_LENGTH = 60;

function normalizeItemTitle(
  item: PatchItem,
  notes: string[],
): { title: string; subtitle?: string } {
  let title = item.title.trim();
  let subtitle = item.subtitle?.trim() || undefined;

  const match = title.match(TRAILING_PAREN_RE);
  if (match) {
    const cleanTitle = match[1].trim();
    const parenText = match[2].trim();
    if (cleanTitle && parenText) {
      if (PRICE_SUBTITLE_RE.test(parenText)) {
        title = cleanTitle;
        if (!subtitle) {
          subtitle = parenText.replace(/\s*\/\s*/g, " · ");
        }
        notes.push(
          `[제목 가격 부제 분리] ${item.id}: "${item.title}" → "${title}" / "${subtitle}"`,
        );
      } else {
        title = cleanTitle;
        notes.push(
          `[제목 괄호 상세 제거] ${item.id}: "${item.title}" → "${title}"`,
        );
      }
    }
  }

  return subtitle ? { title, subtitle } : { title };
}

function sanitizeSubtitle(
  itemId: string,
  subtitle: string,
  notes: string[],
): string | undefined {
  const trimmed = subtitle.trim();
  if (!trimmed) return undefined;

  if (!PROSE_SUBTITLE_RE.test(trimmed) && trimmed.length <= MAX_SUBTITLE_LENGTH) {
    return trimmed;
  }

  const conciseSegments = trimmed
    .split(/\s*·\s*/)
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && !PROSE_SUBTITLE_RE.test(seg));

  const kept: string[] = [];
  let length = 0;
  for (const seg of conciseSegments) {
    const nextLen = length === 0 ? seg.length : length + 3 + seg.length;
    if (nextLen > MAX_SUBTITLE_LENGTH) break;
    kept.push(seg);
    length = nextLen;
  }

  const cleaned = kept.join(" · ");
  if (cleaned) {
    notes.push(`[부제 개조식 정리] ${itemId}: "${trimmed}" → "${cleaned}"`);
    return cleaned;
  }

  notes.push(`[서술형 부제 제거] ${itemId}: "${trimmed}"`);
  return undefined;
}

export function validateAndNormalizePatch(raw: unknown): ValidationResult {
  const notes: string[] = [];
  const preNormalized = preNormalizeRawPatch(raw, notes);
  const parsed = PatchSummarySchema.parse(preNormalized);

  const seenIds = new Set<string>();

  const normalizedItems = parsed.items.map((item) => {
    // 중복 item.id 고유화
    let uniqueId = item.id.trim() || "item";
    if (seenIds.has(uniqueId)) {
      let suffix = 2;
      while (seenIds.has(`${uniqueId}-${suffix}`)) {
        suffix++;
      }
      const nextId = `${uniqueId}-${suffix}`;
      notes.push(`[중복 ID 보정] ${uniqueId} → ${nextId}`);
      uniqueId = nextId;
    }
    seenIds.add(uniqueId);

    const titleFields = normalizeItemTitle({ ...item, id: uniqueId }, notes);
    const syncedCategories: Category[] = [...item.categories];

    // 구조화 필드 ↔ 카테고리 자동 동기화
    if (item.balance_analysis && !syncedCategories.includes("balance")) {
      syncedCategories.push("balance");
      notes.push(`[카테고리 동기화] ${uniqueId}: balance_analysis 존재 → balance 추가`);
    }
    if (item.bm_cost_breakdown) {
      const added: Category[] = [];
      if (!syncedCategories.includes("cash")) {
        syncedCategories.push("cash");
        added.push("cash");
      }
      if (!syncedCategories.includes("bm")) {
        syncedCategories.push("bm");
        added.push("bm");
      }
      if (added.length > 0) {
        notes.push(
          `[카테고리 동기화] ${uniqueId}: bm_cost_breakdown 존재 → ${added.join(", ")} 추가`,
        );
      }
    }
    if (item.cosmetic_meta && !syncedCategories.includes("cosmetic")) {
      syncedCategories.push("cosmetic");
      notes.push(`[카테고리 동기화] ${uniqueId}: cosmetic_meta 존재 → cosmetic 추가`);
    }

    const normalizedCategories = normalizeCategories(syncedCategories);
    let syncedPersonaImpacts: PersonaImpact[] = [...item.persona_impacts];
    const isCosmeticItem =
      normalizedCategories.includes("cosmetic") || Boolean(item.cosmetic_meta);
    if (
      isCosmeticItem &&
      !syncedPersonaImpacts.some((pi) => pi.group === "cosmetic")
    ) {
      const isAllOnly =
        syncedPersonaImpacts.length > 0 &&
        syncedPersonaImpacts.every((pi) => pi.group === "all");
      if (isAllOnly) {
        const firstAll = syncedPersonaImpacts[0];
        syncedPersonaImpacts = [
          {
            group: "cosmetic",
            impact: firstAll.impact,
            reason:
              firstAll.reason.trim() || "코디·치장 요소가 포함된 업데이트",
          },
        ];
        notes.push(
          `[페르소나 동기화] ${uniqueId}: cosmetic 항목의 all 단독 태그를 cosmetic으로 보정`,
        );
      } else {
        const fallbackImpact = syncedPersonaImpacts[0]?.impact ?? "neutral";
        syncedPersonaImpacts = [
          ...syncedPersonaImpacts,
          {
            group: "cosmetic",
            impact: fallbackImpact,
            reason: "코디·치장 요소가 포함된 업데이트",
          },
        ];
        notes.push(
          `[페르소나 동기화] ${uniqueId}: cosmetic 항목 → cosmetic 페르소나 추가`,
        );
      }
    }

    const next: PatchItem = {
      ...item,
      id: uniqueId,
      ...titleFields,
      categories: normalizedCategories,
      persona_impacts: syncedPersonaImpacts,
      warnings: normalizeWarnings(item.warnings),
    };
    if (!titleFields.subtitle) {
      delete next.subtitle;
    }

    // BM 검산 보정 및 bm_cost_breakdown ↔ subtitle 상호배타 정리
    if (next.bm_cost_breakdown) {
      const expected =
        next.bm_cost_breakdown.unit_price *
        next.bm_cost_breakdown.max_milestone_count;
      if (
        expected > 0 &&
        next.bm_cost_breakdown.max_milestone_total !== expected
      ) {
        notes.push(
          `[BM 검산 보정] ${next.id}: ${next.bm_cost_breakdown.max_milestone_total} → ${expected}`,
        );
        next.bm_cost_breakdown = {
          ...next.bm_cost_breakdown,
          max_milestone_total: expected,
        };
      }
      if (next.subtitle) {
        notes.push(
          `[BM 중복 부제 제거] ${next.id}: bm_cost_breakdown 존재로 subtitle("${next.subtitle}") 제거`,
        );
        delete next.subtitle;
      }
    } else if (next.subtitle) {
      const cleanedSubtitle = sanitizeSubtitle(next.id, next.subtitle, notes);
      if (cleanedSubtitle) {
        next.subtitle = cleanedSubtitle;
      } else {
        delete next.subtitle;
      }
    }

    return next;
  });

  const fallbackYear = parsed.publishedAt.slice(0, 4);
  const referenceDate = parsed.publishedAt;
  const normalizedDiffs = parsed.diff_from_prev.map((d) => {
    const meta = resolveDiffMeta(d, fallbackYear, referenceDate);
    return {
      ...d,
      categories: normalizeDiffCategories(d.categories),
      changeType: d.changeType ?? meta.kind,
      ...(d.updatedAt ?? meta.dateIso
        ? { updatedAt: d.updatedAt ?? meta.dateIso! }
        : {}),
    };
  });

  // LLM이 root.diff_from_prev만 채우고 해당 카드의 item.diff_from_prev를 누락한 경우 자동 연결
  let diffMatcher: PreparedDiffMatcher | null = null;
  const linkedItems = normalizedItems.map((item) => {
    if (item.diff_from_prev) {
      return item.changeType
        ? item
        : {
            ...item,
            changeType: inferRevisionKind(item.diff_from_prev),
          };
    }
    if (normalizedDiffs.length === 0) return item;
    diffMatcher ??= createDiffMatcher(normalizedDiffs, {
      fallbackYear,
      referenceDateIso: referenceDate,
      resolveMeta: true,
    });
    const matchedEntry = diffMatcher.findMatchEntry(item);
    if (!matchedEntry) return item;
    const matched = matchedEntry.diff;
    const meta =
      matchedEntry.meta ??
      resolveDiffMeta(matched, fallbackYear, referenceDate);
    notes.push(
      `[사후 수정 항목 연결] ${item.id}: "${matched.summary}" (${meta.kind})`,
    );
    return {
      ...item,
      changeType: item.changeType ?? meta.kind,
      diff_from_prev: matched.summary,
    };
  });

  const sortedItems = sortPatchItemsByBaseScore(linkedItems);

  return {
    patch: {
      ...parsed,
      diff_from_prev: normalizedDiffs,
      items: sortedItems,
    },
    notes,
  };
}
