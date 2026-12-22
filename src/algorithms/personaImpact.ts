import type { PersonaGroup, PersonaImpact } from "@/lib/schema";

export type PersonaImpactPolarity = PersonaImpact["impact"];

export const POLARITY_DISPLAY_ORDER: readonly PersonaImpactPolarity[] = [
  "nerf",
  "mixed",
  "buff",
  "neutral",
] as const;

export interface PersonaImpactCounts {
  buff: number;
  nerf: number;
  mixed: number;
  neutral: number;
  total: number;
}

export interface SegmentImpactSummary extends PersonaImpactCounts {
  group: PersonaGroup;
}

export interface PatchPersonaImpactSummary {
  totals: PersonaImpactCounts;
  segments: SegmentImpactSummary[];
  topJobs: string[];
}

const SEGMENT_TIE_ORDER: Record<PersonaGroup, number> = {
  high_spec: 0,
  multi_world_boss: 1,
  job_specific: 2,
  cosmetic: 3,
  mid_spec: 4,
  low_spec: 5,
  single_world: 6,
  all: 7,
};

function createEmptyCounts(): PersonaImpactCounts {
  return { buff: 0, nerf: 0, mixed: 0, neutral: 0, total: 0 };
}

/**
 * 패치 항목들의 persona_impacts를 클라이언트에서 세그먼트별·전체 극성(nerf/mixed/buff/neutral) 및
 * 주요 영향 직업 목록으로 집계합니다.
 * - 항목 수가 0인 세그먼트는 제외합니다.
 * - 하향(nerf) → 복합(mixed) → 상향(buff) → 총합 내림차순으로 정렬해 부정적 영향을 먼저 노출합니다.
 */
export type PersonaImpactBadgeLike = Pick<PersonaImpact, "group" | "job" | "impact">;

export interface PersonaImpactItemLike {
  persona_impacts?: readonly PersonaImpactBadgeLike[];
}

export function aggregatePatchPersonaImpacts(
  items: readonly PersonaImpactItemLike[],
): PatchPersonaImpactSummary {
  const totals = createEmptyCounts();
  const segmentMap = new Map<PersonaGroup, SegmentImpactSummary>();
  const jobMap = new Map<
    string,
    { name: string; nerf: number; mixed: number; total: number; firstIndex: number }
  >();
  let jobCounter = 0;

  for (const item of items) {
    for (const pi of item.persona_impacts ?? []) {
      totals[pi.impact] += 1;
      totals.total += 1;

      let seg = segmentMap.get(pi.group);
      if (!seg) {
        seg = { group: pi.group, ...createEmptyCounts() };
        segmentMap.set(pi.group, seg);
      }
      seg[pi.impact] += 1;
      seg.total += 1;

      if (pi.group === "job_specific" && pi.job) {
        const normalizedJob = pi.job.trim();
        if (normalizedJob.length > 0) {
          let entry = jobMap.get(normalizedJob);
          if (!entry) {
            entry = {
              name: normalizedJob,
              nerf: 0,
              mixed: 0,
              total: 0,
              firstIndex: jobCounter++,
            };
            jobMap.set(normalizedJob, entry);
          }
          if (pi.impact === "nerf") entry.nerf += 1;
          if (pi.impact === "mixed") entry.mixed += 1;
          entry.total += 1;
        }
      }
    }
  }

  const segments = Array.from(segmentMap.values())
    .filter((seg) => seg.total > 0)
    .sort((a, b) => {
      if (b.nerf !== a.nerf) return b.nerf - a.nerf;
      if (b.mixed !== a.mixed) return b.mixed - a.mixed;
      if (b.buff !== a.buff) return b.buff - a.buff;
      if (b.total !== a.total) return b.total - a.total;
      return SEGMENT_TIE_ORDER[a.group] - SEGMENT_TIE_ORDER[b.group];
    });

  const topJobs = Array.from(jobMap.values())
    .sort((a, b) => {
      if (b.nerf !== a.nerf) return b.nerf - a.nerf;
      if (b.mixed !== a.mixed) return b.mixed - a.mixed;
      if (b.total !== a.total) return b.total - a.total;
      return a.firstIndex - b.firstIndex;
    })
    .map((entry) => entry.name);

  return {
    totals,
    segments,
    topJobs,
  };
}
