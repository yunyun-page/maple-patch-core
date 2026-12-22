import type { Category, PersonaGroup, PersonaImpact, RevisionKind } from "./schema";

export const CATEGORY_LABEL: Record<Category, string> = {
  economy: "경제",
  meso: "메소",
  balance: "밸런스",
  bugfix_impact: "오류 수정",
  qol: "편의성",
  reward: "보상",
  cash: "캐시",
  bm: "BM",
  event_routine: "이벤트",
  cosmetic: "코디",
  pcbang: "PC방",
  archive: "기타",
};

export const CATEGORY_FILTER_ORDER: Array<{ id: Category | "all"; label: string }> = [
  { id: "all", label: "전체" },
  { id: "economy", label: "경제" },
  { id: "meso", label: "메소" },
  { id: "balance", label: "밸런스" },
  { id: "bugfix_impact", label: "오류 수정" },
  { id: "qol", label: "편의성" },
  { id: "reward", label: "보상" },
  { id: "cash", label: "캐시" },
  { id: "bm", label: "BM" },
  { id: "event_routine", label: "이벤트" },
  { id: "cosmetic", label: "코디" },
  { id: "pcbang", label: "PC방" },
  { id: "archive", label: "기타" },
];

export const PERSONA_GROUP_LABEL: Record<PersonaGroup, string> = {
  all: "전체",
  single_world: "단일월드",
  multi_world_boss: "멀티월드 보돌",
  low_spec: "저스펙·메린이",
  mid_spec: "중간스펙",
  high_spec: "고스펙",
  cosmetic: "코디 유저",
  job_specific: "직업",
};

export const IMPACT_LABEL: Record<
  "buff" | "nerf" | "neutral" | "mixed",
  { label: string; toneClass: string }
> = {
  buff: {
    label: "상향",
    toneClass: "text-[var(--tone-positive)]",
  },
  nerf: {
    label: "하향",
    toneClass: "text-[var(--tone-negative)]",
  },
  mixed: {
    label: "복합",
    toneClass: "text-[var(--tone-warning)]",
  },
  neutral: {
    label: "변동없음",
    toneClass: "ui-ink-muted",
  },
};

export function formatKrw(amount: number): string {
  return `${amount.toLocaleString("ko-KR")}원`;
}

/** 페르소나 영향의 대상 표기: 직업별 영향이면 직업명을, 아니면 그룹 라벨을 반환합니다. */
export function personaWhoLabel(
  pi: Pick<PersonaImpact, "group" | "job">,
): string {
  return pi.group === "job_specific" && pi.job
    ? pi.job
    : PERSONA_GROUP_LABEL[pi.group];
}

const IMPACT_SEVERITY_RANK: Record<PersonaImpact["impact"], number> = {
  nerf: 0,
  mixed: 1,
  buff: 2,
  neutral: 3,
};

export type PersonaBadgeInput = Pick<PersonaImpact, "group" | "job" | "impact">;

export interface SlimPersonaBadgeSummary<
  T extends PersonaBadgeInput = PersonaImpact,
> {
  primary: T | null;
  extraCount: number;
  hiddenHasNerf: boolean;
  hiddenHasMixed: boolean;
  overflowToneClass: string;
  summaryText: string;
  orderedImpacts: T[];
}

export interface PersonaBadgeSelection<
  T extends PersonaBadgeInput = PersonaImpact,
> {
  visible: T[];
  extraCount: number;
  hiddenHasNerf: boolean;
  hiddenHasMixed: boolean;
  overflowToneClass: string;
  summaryText: string;
  orderedImpacts: T[];
}

/** 페르소나 영향 1건을 `[영향] 대상` 형식의 평문 배지 문자열로 변환합니다. */
export function formatPersonaBadgeText(pi: PersonaBadgeInput): string {
  return `[${IMPACT_LABEL[pi.impact].label}] ${personaWhoLabel(pi)}`;
}

function orderPersonaImpacts<T extends PersonaBadgeInput>(
  impacts: readonly T[],
  preferredGroup?: PersonaGroup | null,
): T[] {
  return impacts
    .map((impact, index) => ({ impact, index }))
    .sort((a, b) => {
      if (preferredGroup) {
        const aPref = a.impact.group === preferredGroup ? 0 : 1;
        const bPref = b.impact.group === preferredGroup ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
      }
      const severityDiff =
        IMPACT_SEVERITY_RANK[a.impact.impact] -
        IMPACT_SEVERITY_RANK[b.impact.impact];
      if (severityDiff !== 0) return severityDiff;
      return a.index - b.index;
    })
    .map((entry) => entry.impact);
}

/**
 * 최대 maxVisible개의 페르소나 배지와 +N 오버플로우 톤을 선택합니다.
 * 심각도 순(nerf > mixed > buff > neutral)으로 정렬하되 동률은 원본 순서를 유지합니다.
 */
export function selectPersonaBadges<T extends PersonaBadgeInput = PersonaImpact>(
  impacts: readonly T[],
  maxVisible = 2,
  preferredGroup?: PersonaGroup | null,
): PersonaBadgeSelection<T> {
  if (impacts.length === 0) {
    return {
      visible: [],
      extraCount: 0,
      hiddenHasNerf: false,
      hiddenHasMixed: false,
      overflowToneClass: IMPACT_LABEL.neutral.toneClass,
      summaryText: "",
      orderedImpacts: [],
    };
  }

  const limit = Math.max(0, maxVisible);
  const orderedImpacts = orderPersonaImpacts(impacts, preferredGroup);
  const visible = orderedImpacts.slice(0, limit);
  const hidden = orderedImpacts.slice(limit);
  const hiddenHasNerf = hidden.some((pi) => pi.impact === "nerf");
  const hiddenHasMixed = hidden.some((pi) => pi.impact === "mixed");
  const overflowToneClass = hiddenHasNerf
    ? IMPACT_LABEL.nerf.toneClass
    : hiddenHasMixed
      ? IMPACT_LABEL.mixed.toneClass
      : IMPACT_LABEL.neutral.toneClass;

  return {
    visible,
    extraCount: hidden.length,
    hiddenHasNerf,
    hiddenHasMixed,
    overflowToneClass,
    summaryText: orderedImpacts.map(formatPersonaBadgeText).join(" · "),
    orderedImpacts,
  };
}

/**
 * 슬림 레일 카드용 페르소나 배지를 선택합니다.
 * 심각도 순(nerf > mixed > buff > neutral)으로 정렬하되 동률은 원본 순서를 유지합니다.
 * preferredGroup이 주어지면 해당 그룹을 우선 배치합니다.
 */
export function selectSlimPersonaBadge<
  T extends PersonaBadgeInput = PersonaImpact,
>(
  impacts: readonly T[],
  preferredGroup?: PersonaGroup | null,
): SlimPersonaBadgeSummary<T> {
  const selection = selectPersonaBadges(impacts, 1, preferredGroup);
  return {
    primary: selection.visible[0] ?? null,
    extraCount: selection.extraCount,
    hiddenHasNerf: selection.hiddenHasNerf,
    hiddenHasMixed: selection.hiddenHasMixed,
    overflowToneClass: selection.overflowToneClass,
    summaryText: selection.summaryText,
    orderedImpacts: selection.orderedImpacts,
  };
}

/** 수정 공지 변경점 카테고리 키(예: "bm")를 한글 라벨로 변환합니다. 매핑이 없으면 원문 반환. */
export function formatDiffCategoryLabel(raw: string): string {
  return Object.hasOwn(CATEGORY_LABEL, raw)
    ? CATEGORY_LABEL[raw as Category]
    : raw;
}

/** 밸런스 구조 태그의 언더스코어(예: "패시브_공격력_감소")를 공백으로 읽기 좋게 정리합니다. */
export function formatStructuralTag(tag: string): string {
  return tag.replaceAll("_", " ");
}

export function revisionKindLabel(kind: RevisionKind): string {
  return kind === "added" ? "추가" : "수정";
}

/** 추가(positive)/수정(warning) 배지 톤 클래스 단일 출처. */
export function revisionToneClass(kind: RevisionKind): string {
  return kind === "added"
    ? "text-[var(--tone-positive)]"
    : "text-[var(--tone-warning)]";
}
