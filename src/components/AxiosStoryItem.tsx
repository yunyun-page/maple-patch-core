import { memo } from "react";
import {
  CATEGORY_LABEL,
  IMPACT_LABEL,
  formatKrw,
  formatPersonaBadgeText,
  formatStructuralTag,
  personaWhoLabel,
  revisionKindLabel,
  revisionToneClass,
  selectSlimPersonaBadge,
} from "@/lib/labels";
import { orderPersonaImpactsForProfile } from "@/algorithms/ranking";
import type {
  PatchFeedItem,
  PatchFeedRevisionBadge,
} from "@/lib/feedSummary";
import type { PlayerProfile } from "@/lib/playerProfile";

interface AxiosStoryItemProps {
  item: PatchFeedItem;
  revision?: PatchFeedRevisionBadge | null;
  activeProfile?: PlayerProfile | null;
  isFocused: boolean;
  onOpenDetail: (id: string) => void;
  onRegisterElement?: (id: string, el: HTMLElement | null) => void;
  /** "full" = feed grid card, "slim" = desktop master-detail side list row */
  variant?: "full" | "slim";
}

export const AxiosStoryItem = memo(function AxiosStoryItem({
  item,
  revision,
  activeProfile = null,
  isFocused,
  onOpenDetail,
  onRegisterElement,
  variant = "full",
}: AxiosStoryItemProps) {
  const isSlim = variant === "slim";
  const effectiveRevision = revision ?? item.revision ?? null;
  const details = item.details ?? [];
  const personaImpacts = item.persona_impacts ?? [];
  const warnings = item.warnings ?? [];
  const hasMeta =
    Boolean(item.balance_analysis) ||
    Boolean(item.bm_cost_breakdown) ||
    Boolean(item.subtitle) ||
    personaImpacts.length > 0 ||
    warnings.length > 0;

  const damagePct = item.balance_analysis?.theoretical_damage_delta_pct ?? null;
  const orderedPersonas = orderPersonaImpactsForProfile(
    personaImpacts,
    activeProfile,
  );
  const slimPersona = selectSlimPersonaBadge(personaImpacts);
  const matchedPrimaryEntry = orderedPersonas[0]?.matched
    ? orderedPersonas[0]
    : null;
  const primaryPersona = matchedPrimaryEntry?.impact ?? slimPersona.primary;
  const primaryPersonaMatched = Boolean(matchedPrimaryEntry);
  const primaryPersonaImp = primaryPersona
    ? IMPACT_LABEL[primaryPersona.impact]
    : null;
  const slimHiddenImpacts = matchedPrimaryEntry
    ? selectSlimPersonaBadge(
        orderedPersonas.slice(1).map((entry) => entry.impact),
      ).orderedImpacts
    : slimPersona.orderedImpacts.slice(1);
  const slimExtraCount = slimHiddenImpacts.length;
  const slimOverflowToneClass = matchedPrimaryEntry
    ? slimHiddenImpacts.some((pi) => pi.impact === "nerf")
      ? IMPACT_LABEL.nerf.toneClass
      : slimHiddenImpacts.some((pi) => pi.impact === "mixed")
        ? IMPACT_LABEL.mixed.toneClass
        : IMPACT_LABEL.neutral.toneClass
    : slimPersona.overflowToneClass;
  const slimSummaryText = primaryPersona
    ? [primaryPersona, ...slimHiddenImpacts]
        .map(formatPersonaBadgeText)
        .join(" · ")
    : "";

  // "Why it matters": show the profile-matched persona's reason first, else the
  // highest-priority persona's reason. One line only — remaining reasons live in
  // the detail modal.
  const whyEntry =
    orderedPersonas.find(({ matched }) => matched) ?? orderedPersonas[0] ?? null;
  const whyReason = whyEntry?.impact.reason?.trim() || null;
  const whyMatched = Boolean(whyEntry?.matched);

  if (isSlim) {
    return (
      <button
        type="button"
        ref={(el) => {
          onRegisterElement?.(item.id, el);
        }}
        id={`item-slim-${item.id}`}
        data-focused={isFocused ? "true" : "false"}
        aria-current={isFocused ? "true" : undefined}
        onClick={() => onOpenDetail(item.id)}
        className={`group relative flex min-h-[68px] w-full cursor-pointer flex-col justify-between overflow-hidden rounded-none pl-3 pr-4 py-2.5 text-left ${
          isFocused ? "rail-card-active" : "rail-card"
        }`}
      >
        <span className="flex h-5 w-full shrink-0 items-center justify-between gap-2">
          <span className="flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden">
            {isFocused && (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-vivid)]"
                aria-hidden="true"
              />
            )}
            {item.categories.map((cat) => (
              <span
                key={cat}
                className="inline-flex shrink-0 whitespace-nowrap items-center px-2 py-0.5 rounded bg-[var(--pill-bg)] text-[11px] font-bold tracking-[-0.01em] text-[var(--pill-ink)]"
              >
                {CATEGORY_LABEL[cat]}
              </span>
            ))}
            {effectiveRevision && (
              <span
                className={`shrink-0 whitespace-nowrap text-[11px] font-bold tabular-nums ${revisionToneClass(effectiveRevision.kind)}`}
              >
                · {effectiveRevision.dateShort ? `${effectiveRevision.dateShort} ` : ""}
                {revisionKindLabel(effectiveRevision.kind)}
              </span>
            )}
          </span>
          <span className="flex max-w-[46%] shrink-0 items-center justify-end overflow-hidden">
            {damagePct !== null ? (
              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-[var(--badge-highlight-ink)]">
                {damagePct > 0 ? "+" : ""}
                {damagePct}%
              </span>
            ) : primaryPersona && primaryPersonaImp ? (
              <span
                className="flex min-w-0 max-w-full items-center justify-end gap-1"
                title={slimSummaryText}
                aria-label={slimSummaryText}
              >
                <span
                  data-persona-matched={primaryPersonaMatched ? "true" : undefined}
                  className={`inline-flex min-w-0 items-center rounded bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-semibold ${primaryPersonaImp.toneClass} ${
                    primaryPersonaMatched ? "ring-1 ring-[var(--accent)]/45" : ""
                  }`}
                >
                  <span className="truncate">
                    [{primaryPersonaImp.label}] {personaWhoLabel(primaryPersona)}
                  </span>
                </span>
                {slimExtraCount > 0 && (
                  <span
                    className={`inline-flex shrink-0 whitespace-nowrap items-center rounded bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${slimOverflowToneClass}`}
                  >
                    +{slimExtraCount}
                  </span>
                )}
              </span>
            ) : item.bm_cost_breakdown ? (
              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-[var(--badge-highlight-ink)]">
                {formatKrw(item.bm_cost_breakdown.max_milestone_total)}
              </span>
            ) : item.subtitle ? (
              <span className="inline-flex min-w-0 max-w-full items-center rounded bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--pill-ink)]">
                <span className="truncate">{item.subtitle}</span>
              </span>
            ) : null}
          </span>
        </span>
        <span
          className={`mt-1.5 block w-full truncate text-[0.9375rem] leading-[1.35] tracking-[-0.02em] ${
            isFocused
              ? "ui-ink font-bold"
              : "ui-ink-sub font-semibold group-hover:ui-ink"
          }`}
        >
          {item.title}
        </span>
      </button>
    );
  }

  return (
    <article
      ref={(el) => {
        onRegisterElement?.(item.id, el);
      }}
      id={`item-${item.id}`}
      data-focused={isFocused ? "true" : "false"}
      className="axios-article group story-card"
    >
      {/* 1. Top Header Bar */}
      <div className="story-head">
        <div className="story-tags">
          {item.categories.map((cat) => (
            <span key={cat} className="story-cat">
              {CATEGORY_LABEL[cat]}
            </span>
          ))}
          {effectiveRevision && (
            <span
              className={`story-rev ${revisionToneClass(effectiveRevision.kind)}`}
            >
              · {effectiveRevision.dateShort ? `${effectiveRevision.dateShort} ` : ""}
              {revisionKindLabel(effectiveRevision.kind)}
            </span>
          )}
        </div>
        <span aria-hidden="true" className="story-more">
          <span>자세히 보기</span>
          <span>→</span>
        </span>
      </div>

      {/* 2. Headline & Summary — content-sized to avoid clipping critical numbers */}
      <div className="story-body">
        <div className="story-lead">
          <h2 id={`item-title-${item.id}`} className="story-title">
            <button
              type="button"
              onClick={() => onOpenDetail(item.id)}
              className="card-open-trigger inline text-left"
            >
              {item.title}
            </button>
          </h2>
          <p className="story-summary">{item.summary}</p>
        </div>

        {/* 3. Core Details — wrapped cleanly to 2 lines so numbers & caveats stay readable */}
        {details.length > 0 && (
          <ul className="story-bullets">
            {details.slice(0, 2).map((d, idx) => (
              <li key={idx} className="story-bullet">
                <span aria-hidden="true" className="story-dot" />
                <span className="story-bullet-text">{d}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 4. Scannable Metadata (3-tier hierarchy: Sunburst KPI, Persona/Category Pill, Bordered Chip + Warning Strip) */}
      {hasMeta && (
        <div className="story-meta">
          <div className="story-meta-row">
            {item.balance_analysis && (
              <>
                {item.balance_analysis.theoretical_damage_delta_pct !== null && (
                  <span className="story-badge-num">
                    이론 총딜{" "}
                    {item.balance_analysis.theoretical_damage_delta_pct > 0
                      ? "+"
                      : ""}
                    {item.balance_analysis.theoretical_damage_delta_pct}%
                  </span>
                )}
                {item.balance_analysis.structural_tags.slice(0, 3).map((tag, i) => (
                  <span key={i} className="story-badge-tag">
                    {formatStructuralTag(tag)}
                  </span>
                ))}
              </>
            )}

            {item.bm_cost_breakdown ? (
              <>
                <span className="story-badge-num">
                  총 {formatKrw(item.bm_cost_breakdown.max_milestone_total)}
                </span>
                <span className="story-badge-bm">
                  {formatKrw(item.bm_cost_breakdown.unit_price)} ×{" "}
                  {item.bm_cost_breakdown.max_milestone_count}회 ·{" "}
                  {item.bm_cost_breakdown.maple_point_allowed
                    ? "메포 가능"
                    : "메포 불가"}{" "}
                  · {item.bm_cost_breakdown.tradable ? "거래 가능" : "교환 불가"}
                </span>
              </>
            ) : (
              item.subtitle && (
                <span className="story-badge-sub">
                  <span className="min-w-0 truncate">{item.subtitle}</span>
                </span>
              )
            )}

            {orderedPersonas.slice(0, 2).map(({ impact: pi, matched }, idx) => {
              const imp = IMPACT_LABEL[pi.impact];
              const who = personaWhoLabel(pi);
              return (
                <span
                  key={idx}
                  data-persona-matched={matched ? "true" : undefined}
                  className={`story-badge-persona ${imp.toneClass}${
                    matched ? " ring-1 ring-[var(--accent)]/45" : ""
                  }`}
                >
                  <span className="min-w-0 truncate">
                    [{imp.label}] <span className="ui-ink font-semibold">{who}</span>
                  </span>
                </span>
              );
            })}
          </div>

          {whyReason && (
            <p
              data-persona-matched={whyMatched ? "true" : undefined}
              className="story-why"
            >
              {whyReason}
            </p>
          )}

          {warnings.length > 0 && (
            <div className="story-warn">
              <span className="font-bold shrink-0">주의</span>
              <span aria-hidden="true">·</span>
              <span className="min-w-0 ko-wrap">{warnings.join(" · ")}</span>
            </div>
          )}
        </div>
      )}
    </article>
  );
});
