import { expandSearchSynonyms, normalizeSearchText } from "./search";
import { hasActiveProfile, type PlayerProfile } from "../lib/playerProfile";
import type { PatchItem, PersonaGroup, PersonaImpact } from "../lib/schema";

const JOB_MATCH_BOOST = 52;
const JOB_WITH_GROUP_BONUS = 4;
const GROUP_MATCH_BOOST = 45;
const EXTRA_GROUP_MATCH_BOOST = 3;
const MAX_EXTRA_GROUP_MATCHES = 2;
const MAX_GROUP_BOOST = 52;
const MAX_JOB_BOOST = 58;
const UNIVERSAL_CRITICAL_MIN_BASE_SCORE = 85;
const UNIVERSAL_CRITICAL_BOOST = 8;

function impactSeverityBonus(impact: PersonaImpact["impact"]): number {
  if (impact === "nerf") return 4;
  if (impact === "mixed") return 2;
  return 0;
}

/**
 * Split multi-job strings such as "보우마스터/신궁/패스파인더" into individual
 * job tokens while preserving parenthesized names like "아크메이지(불,독)".
 */
function splitJobNames(raw: string): string[] {
  const segments: string[] = [];
  let current = "";
  let parenDepth = 0;

  for (const ch of raw) {
    if (ch === "(") {
      parenDepth += 1;
      current += ch;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
    } else if (parenDepth === 0 && (ch === "/" || ch === "·" || ch === "|" || ch === ",")) {
      const trimmed = current.trim();
      if (trimmed) segments.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail) segments.push(tail);
  return segments;
}

/**
 * Match a player's main job input (including Korean abbreviations via
 * SEARCH_SYNONYMS) against a persona_impacts[].job string.
 */
export function matchesProfileJob(
  profileJob: string,
  impactJob: string | undefined,
): boolean {
  const trimmedProfile = profileJob.trim();
  if (!trimmedProfile || !impactJob?.trim()) return false;

  const profileTerms = new Set(expandSearchSynonyms(trimmedProfile));
  if (profileTerms.size === 0) return false;

  const wholeNormalized = normalizeSearchText(impactJob);
  if (wholeNormalized && profileTerms.has(wholeNormalized)) {
    return true;
  }

  for (const segment of splitJobNames(impactJob)) {
    const impactTerms = expandSearchSynonyms(segment);
    if (impactTerms.some((term) => profileTerms.has(term))) {
      return true;
    }
  }

  return false;
}

function getProfileGroups(profile: PlayerProfile): Set<PersonaGroup> {
  const groups = new Set<PersonaGroup>();
  if (profile.tier) groups.add(profile.tier);
  for (const style of profile.playStyles) {
    groups.add(style);
  }
  return groups;
}

export interface PersonaImpactLike {
  group: PersonaGroup;
  job?: string;
  impact: PersonaImpact["impact"];
}

export interface RankablePatchItem {
  baseScore: number;
  persona_impacts?: readonly PersonaImpactLike[];
}

export interface PrioritizedPersonaImpact<
  T extends PersonaImpactLike = PersonaImpact,
> {
  impact: T;
  matched: boolean;
  matchKind: "job" | "group" | null;
}

/**
 * Order an item's persona_impacts so entries matching the active player profile
 * appear first (job_specific matches first, then matching groups), preserving
 * original relative order within each priority tier.
 */
export function orderPersonaImpactsForProfile<
  T extends PersonaImpactLike = PersonaImpact,
>(
  impacts: readonly T[],
  profile?: PlayerProfile | null,
): PrioritizedPersonaImpact<T>[] {
  if (!profile || !hasActiveProfile(profile)) {
    return impacts.map((impact) => ({
      impact,
      matched: false,
      matchKind: null,
    }));
  }

  const profileGroups = getProfileGroups(profile);
  const mainJob = profile.mainJob.trim();

  return impacts
    .map((impact, idx) => {
      if (
        impact.group === "job_specific" &&
        mainJob &&
        matchesProfileJob(mainJob, impact.job)
      ) {
        return {
          impact,
          matched: true,
          matchKind: "job" as const,
          priority: 2,
          idx,
        };
      }
      if (profileGroups.has(impact.group)) {
        return {
          impact,
          matched: true,
          matchKind: "group" as const,
          priority: 1,
          idx,
        };
      }
      return {
        impact,
        matched: false,
        matchKind: null,
        priority: 0,
        idx,
      };
    })
    .sort((a, b) => b.priority - a.priority || a.idx - b.idx)
    .map(({ impact, matched, matchKind }) => ({
      impact,
      matched,
      matchKind,
    }));
}

/**
 * Compute a pure, deterministic composite ranking score from baseScore and
 * bounded additive persona_impacts boosts for the active player profile.
 */
export function computeItemRankingScore(
  item: RankablePatchItem,
  profile?: PlayerProfile | null,
): number {
  if (!profile || !hasActiveProfile(profile)) {
    return item.baseScore;
  }

  const profileGroups = getProfileGroups(profile);
  const mainJob = profile.mainJob.trim();

  const matchedGroups = new Set<PersonaGroup>();
  let jobMatched = false;
  let hasUniversalCritical = false;
  let maxMatchedSeverity = 0;
  let maxAllCriticalSeverity = 0;

  for (const pi of item.persona_impacts ?? []) {
    const severity = impactSeverityBonus(pi.impact);
    if (
      pi.group === "job_specific" &&
      mainJob &&
      matchesProfileJob(mainJob, pi.job)
    ) {
      jobMatched = true;
      if (severity > maxMatchedSeverity) maxMatchedSeverity = severity;
    } else if (profileGroups.has(pi.group)) {
      matchedGroups.add(pi.group);
      if (severity > maxMatchedSeverity) maxMatchedSeverity = severity;
    } else if (
      pi.group === "all" &&
      item.baseScore >= UNIVERSAL_CRITICAL_MIN_BASE_SCORE
    ) {
      hasUniversalCritical = true;
      if (severity > maxAllCriticalSeverity) maxAllCriticalSeverity = severity;
    }
  }

  let boost = 0;
  if (jobMatched) {
    boost =
      JOB_MATCH_BOOST +
      (matchedGroups.size > 0 ? JOB_WITH_GROUP_BONUS : 0) +
      maxMatchedSeverity;
    boost = Math.min(boost, MAX_JOB_BOOST);
  } else if (matchedGroups.size > 0) {
    const extraGroups = Math.min(
      matchedGroups.size - 1,
      MAX_EXTRA_GROUP_MATCHES,
    );
    boost =
      GROUP_MATCH_BOOST +
      extraGroups * EXTRA_GROUP_MATCH_BOOST +
      maxMatchedSeverity;
    boost = Math.min(boost, MAX_GROUP_BOOST);
  } else if (hasUniversalCritical) {
    boost = UNIVERSAL_CRITICAL_BOOST + maxAllCriticalSeverity;
  }

  return item.baseScore + boost;
}

/**
 * 패치 항목을 기본 중요도(baseScore) 또는 플레이어 프로필 기반 가산 점수로 정렬합니다.
 * 프로필이 비어 있으면 순수 baseScore 내림차순을 유지하며, 동률이면 baseScore 내림차순과
 * 원래 입력 순서를 보존하고 입력 배열을 변조하지 않습니다.
 */
export function rankPatchItems<T extends RankablePatchItem = PatchItem>(
  items: readonly T[],
  profile?: PlayerProfile | null,
): T[] {
  const useProfile = Boolean(profile && hasActiveProfile(profile));
  return items
    .map((item, idx) => ({
      item,
      idx,
      score: useProfile ? computeItemRankingScore(item, profile) : item.baseScore,
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.item.baseScore - a.item.baseScore ||
        a.idx - b.idx,
    )
    .map(({ item }) => item);
}
