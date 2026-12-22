import {
  POLARITY_DISPLAY_ORDER,
  type PatchPersonaImpactSummary,
} from "@/algorithms/personaImpact";
import { IMPACT_LABEL, PERSONA_GROUP_LABEL } from "@/lib/labels";

interface PersonaImpactStripProps {
  summary: PatchPersonaImpactSummary;
  className?: string;
}

export function PersonaImpactStrip({
  summary,
  className = "",
}: PersonaImpactStripProps) {
  if (summary.segments.length === 0) return null;

  const topJobsTitle =
    summary.topJobs.length > 0
      ? `영향 직업: ${summary.topJobs.join(", ")}`
      : undefined;

  return (
    <div
      className={className}
      aria-label="유저별 영향 요약"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="mr-1 text-xs font-bold tracking-[-0.01em] ui-ink-muted">
          유저별 영향 요약
        </span>
        {summary.segments.map((seg) => {
          const activePolarities = POLARITY_DISPLAY_ORDER.filter(
            (polarity) => seg[polarity] > 0,
          );
          if (activePolarities.length === 0) return null;

          return (
            <span
              key={seg.group}
              title={seg.group === "job_specific" ? topJobsTitle : undefined}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--chip-border)] bg-[var(--bg-inset-soft)] px-2.5 py-0.5 text-xs tabular-nums"
            >
              <span className="font-semibold ui-ink">
                {PERSONA_GROUP_LABEL[seg.group]}
              </span>
              {activePolarities.map((polarity) => {
                const imp = IMPACT_LABEL[polarity];
                return (
                  <span
                    key={polarity}
                    className="inline-flex items-center gap-1.5"
                  >
                    <span className="ui-ink-muted opacity-60" aria-hidden="true">
                      ·
                    </span>
                    <span className={`font-semibold ${imp.toneClass}`}>
                      {imp.label} {seg[polarity]}
                    </span>
                  </span>
                );
              })}
            </span>
          );
        })}
      </div>
    </div>
  );
}
