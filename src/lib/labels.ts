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

/** 수정 공지 변경점 카테고리 키(예: "bm")를 한글 라벨로 변환합니다. 매핑이 없으면 원문 반환. */
export function formatDiffCategoryLabel(raw: string): string {
  return raw in CATEGORY_LABEL ? CATEGORY_LABEL[raw as Category] : raw;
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
