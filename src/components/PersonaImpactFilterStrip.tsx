import { RotateCcw } from "lucide-react";
import { IMPACT_LABEL, PERSONA_GROUP_LABEL } from "@/lib/labels";
import type { PersonaGroup } from "@/lib/schema";
import {
  hasPersonaOrImpactFilter,
  type ImpactPolarity,
  type PersonaImpactFacets,
  type PersonaImpactFilter,
} from "@/algorithms/personaFilter";

interface PersonaImpactFilterStripProps {
  filter: PersonaImpactFilter;
  facets: PersonaImpactFacets;
  compact?: boolean;
  onToggleImpact: (impact: ImpactPolarity) => void;
  onTogglePersonaGroup: (group: PersonaGroup) => void;
  onJobChange: (job: string | null) => void;
  onResetFilters: () => void;
}

function personaChipLabel(group: PersonaGroup): string {
  return group === "all" ? "전체 유저" : PERSONA_GROUP_LABEL[group];
}

export function PersonaImpactFilterStrip({
  filter,
  facets,
  compact = false,
  onToggleImpact,
  onTogglePersonaGroup,
  onJobChange,
  onResetFilters,
}: PersonaImpactFilterStripProps) {
  const {
    availableImpacts,
    availableGroups,
    availableJobs,
    impactCounts,
    groupCounts,
    jobCounts,
  } = facets;

  if (
    availableImpacts.length === 0 &&
    availableGroups.length === 0 &&
    availableJobs.length === 0
  ) {
    return null;
  }

  const hasSecondaryFilter = hasPersonaOrImpactFilter(filter);

  return (
    <div
      role="region"
      aria-label="대상 및 영향 필터"
      className={`border-t ui-divider ${compact ? "mt-1.5 pt-1.5" : "mt-2 pt-2.5"}`}
    >
      <div
        className={`flex items-center gap-1.5 ${
          compact
            ? "flex-nowrap overflow-x-auto modal-scroll-hidden pb-0.5"
            : "flex-nowrap overflow-x-auto modal-scroll-hidden pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0"
        }`}
      >
        {availableImpacts.length > 0 && (
          <div
            role="group"
            aria-label="영향 필터"
            className="flex shrink-0 items-center gap-1"
          >
            <span className="mr-0.5 text-[11px] font-semibold tracking-[-0.01em] ui-ink-muted whitespace-nowrap">
              영향
            </span>
            {availableImpacts.map((imp) => {
              const meta = IMPACT_LABEL[imp];
              const active = filter.impact === imp;
              const count = impactCounts[imp] ?? 0;
              return (
                <button
                  key={imp}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggleImpact(imp)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold tracking-[-0.01em] whitespace-nowrap cursor-pointer transition-colors ${
                    active
                      ? "bg-[var(--pill-active-bg)] text-[var(--pill-active-ink)] ring-1 ring-[var(--accent)]"
                      : `bg-[var(--pill-bg)] hover:bg-[var(--pill-hover)] ${meta.toneClass}`
                  }`}
                >
                  <span>{meta.label}</span>
                  <span className="text-[11px] font-medium tabular-nums">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {availableImpacts.length > 0 && availableGroups.length > 0 && (
          <span
            aria-hidden="true"
            className="mx-1 h-3.5 w-px shrink-0 bg-[var(--line-strong)]/40"
          />
        )}

        {availableGroups.length > 0 && (
          <div
            role="group"
            aria-label="대상 필터"
            className={`flex shrink-0 items-center gap-1 ${
              compact ? "" : "sm:flex-wrap"
            }`}
          >
            <span className="mr-0.5 text-[11px] font-semibold tracking-[-0.01em] ui-ink-muted whitespace-nowrap">
              대상
            </span>
            {availableGroups.map((group) => {
              const active =
                filter.personaGroup === group &&
                (group !== "job_specific" || filter.job === null);
              const jobActive = group === "job_specific" && filter.job !== null;
              const count = groupCounts[group] ?? 0;
              return (
                <button
                  key={group}
                  type="button"
                  aria-pressed={active || jobActive}
                  onClick={() => onTogglePersonaGroup(group)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold tracking-[-0.01em] whitespace-nowrap cursor-pointer transition-colors ${
                    active || jobActive
                      ? "bg-[var(--pill-active-bg)] text-[var(--pill-active-ink)] ring-1 ring-[var(--accent)]"
                      : "bg-[var(--pill-bg)] text-[var(--pill-ink)] hover:bg-[var(--pill-hover)]"
                  }`}
                >
                  <span>{personaChipLabel(group)}</span>
                  <span className="text-[11px] font-medium tabular-nums">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {availableJobs.length > 0 && (
          <div className="flex shrink-0 items-center gap-1">
            <label htmlFor="persona-job-select" className="sr-only">
              직업 선택
            </label>
            <select
              id="persona-job-select"
              aria-label="직업 필터"
              value={filter.job ?? ""}
              onChange={(e) => {
                const next = e.target.value;
                onJobChange(next === "" ? null : next);
              }}
              className={`h-[26px] max-w-[160px] shrink-0 cursor-pointer rounded-md border px-2 pr-6 text-xs font-semibold tracking-[-0.01em] outline-none transition-colors ${
                filter.job
                  ? "border-[var(--accent)] bg-[var(--pill-active-bg)] text-[var(--pill-active-ink)]"
                  : "border-[var(--line)] bg-[var(--bg-inset)] text-[var(--pill-ink)] hover:border-[var(--line-strong)]"
              }`}
            >
              <option value="">직업 선택 ({availableJobs.length})</option>
              {availableJobs.map((job) => (
                <option key={job} value={job}>
                  {job} ({jobCounts[job] ?? 0})
                </option>
              ))}
            </select>
          </div>
        )}

        {hasSecondaryFilter && (
          <button
            type="button"
            onClick={onResetFilters}
            className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-[var(--accent)] whitespace-nowrap cursor-pointer transition-colors hover:bg-[var(--pill-bg)]"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>필터 초기화</span>
          </button>
        )}
      </div>
    </div>
  );
}
