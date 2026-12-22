import { memo, useMemo } from "react";
import { aggregatePatchPersonaImpacts } from "@/algorithms/personaImpact";
import {
  formatDiffCategoryLabel,
  revisionKindLabel,
  revisionToneClass,
} from "@/lib/labels";
import type { PatchFeedSummary } from "@/lib/feedSummary";
import type { PatchLifecycleInfo } from "@/lib/patchCycle";
import type { PatchIndexEntry } from "@/lib/schema";
import { PersonaImpactStrip } from "./PersonaImpactStrip";

interface PatchOverviewCardProps {
  patch: PatchFeedSummary;
  lifecycle?: PatchLifecycleInfo;
  activeTestPatch?: PatchIndexEntry | null;
  activeTestPatchHref?: string;
  isFocused: boolean;
  onOpen: () => void;
}

export const PatchOverviewCard = memo(function PatchOverviewCard({
  patch,
  lifecycle,
  activeTestPatch,
  activeTestPatchHref,
  isFocused,
  onOpen,
}: PatchOverviewCardProps) {
  const diffs = patch.diff_from_prev ?? [];
  const impactSummary = useMemo(
    () => aggregatePatchPersonaImpacts(patch.items),
    [patch.items],
  );
  const statusToneClass =
    lifecycle?.status === "active"
      ? "text-[var(--tone-positive)]"
      : lifecycle?.status === "live_standing"
        ? "text-[var(--accent)]"
        : "ui-ink-muted";
  return (
    <article
      data-focused={isFocused ? "true" : "false"}
      className="axios-article group relative overflow-hidden rounded-2xl cursor-pointer text-left"
    >
      <div className="halftone-strip bg-[var(--bg-inset-soft)] px-5 sm:px-6 py-3.5 border-b ui-divider flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-md border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] text-xs font-bold tracking-[-0.01em] text-[var(--badge-highlight-ink)]">
            패치 전체 요약
          </span>
          {lifecycle && (
            <span className="inline-flex items-center gap-1.5 text-xs tabular-nums">
              <span className={`font-bold ${statusToneClass}`}>
                {lifecycle.badgeLabel}
              </span>
              <span className="ui-ink-muted" aria-hidden="true">
                ·
              </span>
              <span className="ui-ink-sub font-medium">{lifecycle.periodLabel}</span>
            </span>
          )}
          {activeTestPatch && patch.server === "live" && (
            <a
              href={activeTestPatchHref ?? `/patches/${activeTestPatch.id}`}
              className="relative z-10 inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-control)] hover:border-[var(--accent-vivid)] text-xs font-semibold text-[var(--tone-positive)] transition-colors before:absolute before:inset-x-0 before:-inset-y-3 before:content-['']"
            >
              v{activeTestPatch.version} 테섭 주간 보기 →
            </a>
          )}
        </div>
        <button
          id="patch-overview-open-btn"
          type="button"
          onClick={onOpen}
          aria-label="패치 전체 요약 자세히 보기"
          className="card-open-trigger inline-flex shrink-0 items-center gap-1 text-xs font-bold text-[var(--accent)] transition-opacity group-hover:opacity-80"
        >
          <span>자세히 보기</span>
          <span aria-hidden="true">→</span>
        </button>
      </div>

      <div className="px-5 sm:px-6 py-1.5">
        <ol className="divide-y divide-[var(--line-inner)] text-[0.9375rem] leading-[1.6] ui-ink">
          {patch.tldr.map((line, idx) => (
            <li
              key={idx}
              className="grid grid-cols-[1.75rem_1fr] items-baseline gap-x-2.5 py-2.5"
            >
              <span className="text-[0.8125rem] font-extrabold tabular-nums text-[var(--accent)]">
                0{idx + 1}
              </span>
              <span className="min-w-0 ko-wrap">{line}</span>
            </li>
          ))}
        </ol>
      </div>

      {impactSummary.segments.length > 0 && (
        <PersonaImpactStrip
          summary={impactSummary}
          className={`mx-5 sm:mx-6 border-t ui-divider py-2.5 ${
            diffs.length === 0 ? "mb-2" : ""
          }`}
        />
      )}

      {diffs.length > 0 && (
        <div className="mx-5 sm:mx-6 mb-5 mt-1 border-t ui-divider pt-3.5 space-y-2 text-[0.8125rem] leading-[1.6]">
          <div className="text-xs font-bold tracking-[-0.01em] ui-ink-muted">
            수정 공지 변경점
          </div>
          {diffs.map((d, idx) => (
            <div
              key={idx}
              className="flex flex-wrap items-center gap-x-1.5 gap-y-1 ui-ink-sub ko-wrap"
            >
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--pill-bg)] text-xs font-semibold tabular-nums ${revisionToneClass(d.kind)}`}
              >
                {d.dateShort ? `${d.dateShort} ` : ""}
                {revisionKindLabel(d.kind)}
              </span>
              <span className="inline-flex flex-wrap items-center gap-1">
                {d.categories.map((cat) => (
                  <span
                    key={cat}
                    className="inline-flex items-center px-1.5 py-0.5 rounded border border-[var(--chip-border)] bg-[var(--bg-canvas)] text-xs font-semibold ui-ink-sub"
                  >
                    {formatDiffCategoryLabel(cat)}
                  </span>
                ))}
              </span>
              <span className="ui-ink font-medium">{d.summary}</span>
            </div>
          ))}
        </div>
      )}
    </article>
  );
});
