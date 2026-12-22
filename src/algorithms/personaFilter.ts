import {
  PersonaGroupSchema,
  type PersonaGroup,
  type PersonaImpact,
} from "@/lib/schema";

export type ImpactPolarity = PersonaImpact["impact"];

export type PersonaImpactEntry = Pick<
  PersonaImpact,
  "group" | "job" | "impact"
>;

/** 필터 계산에 필요한 최소 항목 형태 (요약/전체 패치 아이템 모두 호환). */
export interface PersonaImpactItem {
  persona_impacts?: readonly PersonaImpactEntry[];
}

export interface PersonaImpactFilter {
  personaGroup: PersonaGroup | null;
  job: string | null;
  impact: ImpactPolarity | null;
}

export const EMPTY_PERSONA_IMPACT_FILTER: PersonaImpactFilter = {
  personaGroup: null,
  job: null,
  impact: null,
};

export const PERSONA_GROUP_ORDER: readonly PersonaGroup[] =
  PersonaGroupSchema.options;

export const IMPACT_ORDER: readonly ImpactPolarity[] = [
  "buff",
  "nerf",
  "mixed",
  "neutral",
];

/**
 * Splits a raw `persona_impacts[].job` string into individual selectable job labels.
 * Handles slash-delimited compound job strings such as
 * `"보우마스터/신궁/패스파인더/윈드브레이커/메르세데스"`.
 */
export function splitJobLabels(raw?: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const part of raw.split("/")) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    labels.push(trimmed);
  }
  return labels;
}

/**
 * Extracts unique selectable job labels from `job_specific` persona impacts in a patch.
 * Ordered by item frequency descending, then Korean alphabetical order.
 */
export function extractPatchJobs(items: readonly PersonaImpactItem[]): string[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const seenInItem = new Set<string>();
    for (const pi of item.persona_impacts ?? []) {
      if (pi.group !== "job_specific") continue;
      for (const label of splitJobLabels(pi.job)) {
        if (seenInItem.has(label)) continue;
        seenInItem.add(label);
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
  }
  return [...counts.entries()]
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0], "ko");
    })
    .map(([label]) => label);
}

export function hasPersonaOrImpactFilter(filter: PersonaImpactFilter): boolean {
  return (
    filter.personaGroup !== null ||
    filter.job !== null ||
    filter.impact !== null
  );
}

/**
 * Returns true if a single `persona_impacts` entry satisfies the active
 * persona/job and impact constraints simultaneously.
 */
export function matchesPersonaImpactEntry(
  pi: PersonaImpactEntry,
  filter: PersonaImpactFilter,
): boolean {
  if (filter.impact !== null && pi.impact !== filter.impact) {
    return false;
  }
  if (filter.job !== null) {
    return pi.group === "job_specific" && splitJobLabels(pi.job).includes(filter.job);
  }
  if (filter.personaGroup !== null) {
    return pi.group === filter.personaGroup;
  }
  return true;
}

/**
 * Returns true if the patch item matches the active persona/impact filter.
 * Matches when at least one `persona_impacts` entry satisfies all active constraints.
 */
export function matchesPersonaImpactFilter(
  item: PersonaImpactItem,
  filter: PersonaImpactFilter,
): boolean {
  if (!hasPersonaOrImpactFilter(filter)) return true;
  return (item.persona_impacts ?? []).some((pi) =>
    matchesPersonaImpactEntry(pi, filter),
  );
}

export function filterByPersonaImpact<T extends PersonaImpactItem>(
  items: readonly T[],
  filter: PersonaImpactFilter,
): T[] {
  if (!hasPersonaOrImpactFilter(filter)) return [...items];
  return items.filter((item) => matchesPersonaImpactFilter(item, filter));
}

export interface PersonaImpactFacets {
  /** Persona groups that appear at least once in the current patch. */
  availableGroups: PersonaGroup[];
  /** Impact polarities that appear at least once in the current patch. */
  availableImpacts: ImpactPolarity[];
  /** Individual job labels extracted from `job_specific` entries in the current patch. */
  availableJobs: string[];
  /** Live counts for each persona group under current category/query/impact filters. */
  groupCounts: Record<PersonaGroup, number>;
  /** Live counts for each impact polarity under current category/query/persona/job filters. */
  impactCounts: Record<ImpactPolarity, number>;
  /** Live counts for each job label under current category/query/impact filters. */
  jobCounts: Record<string, number>;
}

/**
 * Computes which options are present in the patch (`allItems`) and live item
 * counts for each option over `scopedItems` (items matching category + search query).
 */
export function computePersonaImpactFacets(
  allItems: readonly PersonaImpactItem[],
  scopedItems: readonly PersonaImpactItem[],
  filter: PersonaImpactFilter,
): PersonaImpactFacets {
  const patchGroups = new Set<PersonaGroup>();
  const patchImpacts = new Set<ImpactPolarity>();

  for (const item of allItems) {
    for (const pi of item.persona_impacts ?? []) {
      patchGroups.add(pi.group);
      patchImpacts.add(pi.impact);
    }
  }

  const availableGroups = PERSONA_GROUP_ORDER.filter(
    (g) => patchGroups.has(g) || filter.personaGroup === g,
  );
  const availableImpacts = IMPACT_ORDER.filter(
    (imp) => patchImpacts.has(imp) || filter.impact === imp,
  );
  const availableJobs = extractPatchJobs(allItems);
  if (filter.job && !availableJobs.includes(filter.job)) {
    availableJobs.push(filter.job);
  }

  const groupCounts: Record<PersonaGroup, number> = {
    all: 0,
    single_world: 0,
    multi_world_boss: 0,
    low_spec: 0,
    mid_spec: 0,
    high_spec: 0,
    cosmetic: 0,
    job_specific: 0,
  };
  const impactCounts: Record<ImpactPolarity, number> = {
    buff: 0,
    nerf: 0,
    mixed: 0,
    neutral: 0,
  };
  const jobCounts: Record<string, number> = {};
  for (const job of availableJobs) {
    jobCounts[job] = 0;
  }

  for (const item of scopedItems) {
    // Count persona groups (holding current impact filter constant)
    const matchedGroups = new Set<PersonaGroup>();
    // Count impacts (holding current personaGroup / job filter constant)
    const matchedImpacts = new Set<ImpactPolarity>();
    // Count jobs (holding current impact filter constant)
    const matchedJobs = new Set<string>();

    for (const pi of item.persona_impacts ?? []) {
      if (filter.impact === null || pi.impact === filter.impact) {
        matchedGroups.add(pi.group);
        if (pi.group === "job_specific") {
          for (const job of splitJobLabels(pi.job)) {
            matchedJobs.add(job);
          }
        }
      }

      if (
        matchesPersonaImpactEntry(pi, {
          personaGroup: filter.personaGroup,
          job: filter.job,
          impact: null,
        })
      ) {
        matchedImpacts.add(pi.impact);
      }
    }

    for (const g of matchedGroups) {
      groupCounts[g] += 1;
    }
    for (const imp of matchedImpacts) {
      impactCounts[imp] += 1;
    }
    for (const job of matchedJobs) {
      if (job in jobCounts) {
        jobCounts[job] += 1;
      }
    }
  }

  return {
    availableGroups,
    availableImpacts,
    availableJobs,
    groupCounts,
    impactCounts,
    jobCounts,
  };
}
