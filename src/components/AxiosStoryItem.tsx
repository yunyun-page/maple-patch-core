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
import type { ResolvedItemRevision } from "@/algorithms/revisions";
import type { PlayerProfile } from "@/lib/playerProfile";
import type { PatchItem } from "@/lib/schema";

interface AxiosStoryItemProps {
  item: PatchItem;
  revision?: ResolvedItemRevision | null;
  activeProfile?: PlayerProfile | null;
  isFocused: boolean;
  onHoverChange: (hovered: boolean) => void;
  onOpenDetail: () => void;
  onRegisterElement?: (id: string, el: HTMLElement | null) => void;
  /** "full" = feed grid card, "slim" = desktop master-detail side list row */
  variant?: "full" | "slim";
}

const BADGE_CLASS =
  "inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs";

const CHIP_CLASS =
  "inline-flex items-center px-2 py-0.5 rounded-md border border-[var(--chip-border)] bg-[var(--bg-canvas)] text-xs";

export function AxiosStoryItem({
  item,
  revision,
  activeProfile = null,
  isFocused,
  onHoverChange,
  onOpenDetail,
  onRegisterElement,
  variant = "full",
}: AxiosStoryItemProps) {
  const isSlim = variant === "slim";
  const effectiveRevision =
    revision ??
    (item.diff_from_prev
      ? {
          kind: item.changeType ?? ("modified" as const),
          dateIso: null,
          dateShort: null,
          text: item.diff_from_prev,
        }
      : null);
  const hasMeta =
    Boolean(item.balance_analysis) ||
    Boolean(item.bm_cost_breakdown) ||
    Boolean(item.subtitle) ||
    item.persona_impacts.length > 0 ||
    item.warnings.length > 0;

  const damagePct = item.balance_analysis?.theoretical_damage_delta_pct ?? null;
  const orderedPersonas = orderPersonaImpactsForProfile(
    item.persona_impacts,
    activeProfile,
  );
  const slimPersona = selectSlimPersonaBadge(item.persona_impacts);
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

  return (
    <article
      ref={(el) => {
        onRegisterElement?.(item.id, el);
      }}
      id={isSlim ? `item-slim-${item.id}` : `item-${item.id}`}
      data-focused={isFocused ? "true" : "false"}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") onHoverChange(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") onHoverChange(false);
      }}
      onClick={(e) => {
        e.currentTarget.blur();
        onOpenDetail();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenDetail();
        }
      }}
      role="button"
      tabIndex={0}
      aria-labelledby={
        isSlim ? `item-slim-title-${item.id}` : `item-title-${item.id}`
      }
      className={
        isSlim
          ? `group relative flex min-h-[68px] w-full cursor-pointer flex-col justify-between overflow-hidden rounded-none pl-3 pr-4 py-2.5 text-left ${
              isFocused ? "rail-card-active" : "rail-card"
            }`
          : "axios-article group flex flex-col justify-between min-h-[320px] h-full rounded-2xl p-5 sm:p-6 cursor-pointer text-left"
      }
    >
      {/* 1. Top Header Bar */}
      <div
        className={
          isSlim
            ? "flex h-5 shrink-0 items-center justify-between gap-2"
            : "pb-3 border-b ui-divider flex shrink-0 items-center justify-between gap-2"
        }
      >
        <div
          className={
            isSlim
              ? "flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden"
              : "flex min-w-0 flex-wrap items-center gap-1.5"
          }
        >
          {isSlim && isFocused && (
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-vivid)]"
              aria-hidden="true"
            />
          )}
          {item.categories.map((cat) => (
            <span
              key={cat}
              className={
                isSlim
                  ? "inline-flex shrink-0 whitespace-nowrap items-center px-2 py-0.5 rounded bg-[var(--pill-bg)] text-[11px] font-bold tracking-[-0.01em] text-[var(--pill-ink)]"
                  : "inline-flex items-center px-2.5 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs font-bold tracking-[-0.01em] text-[var(--pill-ink)]"
              }
            >
              {CATEGORY_LABEL[cat]}
            </span>
          ))}
          {effectiveRevision && (
            <span
              className={
                isSlim
                  ? `shrink-0 whitespace-nowrap text-[11px] font-bold tabular-nums ${revisionToneClass(effectiveRevision.kind)}`
                  : `text-xs font-bold tabular-nums ${revisionToneClass(effectiveRevision.kind)}`
              }
            >
              · {effectiveRevision.dateShort ? `${effectiveRevision.dateShort} ` : ""}
              {revisionKindLabel(effectiveRevision.kind)}
            </span>
          )}
        </div>
        {isSlim ? (
          <div className="flex max-w-[46%] shrink-0 items-center justify-end overflow-hidden">
            {damagePct !== null ? (
              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-[var(--badge-highlight-ink)]">
                {damagePct > 0 ? "+" : ""}
                {damagePct}%
              </span>
            ) : primaryPersona && primaryPersonaImp ? (
              <div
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
              </div>
            ) : item.bm_cost_breakdown ? (
              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-[var(--badge-highlight-ink)]">
                {formatKrw(item.bm_cost_breakdown.max_milestone_total)}
              </span>
            ) : item.subtitle ? (
              <span className="inline-flex min-w-0 max-w-full items-center rounded bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--pill-ink)]">
                <span className="truncate">{item.subtitle}</span>
              </span>
            ) : null}
          </div>
        ) : (
          <span
            aria-hidden="true"
            className="inline-flex shrink-0 items-center gap-0.5 text-xs font-semibold ui-ink-muted transition-colors group-hover:text-[var(--accent)]"
          >
            <span>자세히 보기</span>
            <span>→</span>
          </span>
        )}
      </div>

      {/* 2. Headline & Summary — content-sized to avoid clipping critical numbers */}
      <div className={isSlim ? "contents" : "flex flex-1 flex-col min-h-0"}>
        <div className={isSlim ? "mt-1.5 min-w-0" : "pt-3.5 pb-3 space-y-1.5"}>
          <h2
            id={isSlim ? `item-slim-title-${item.id}` : `item-title-${item.id}`}
            className={
              isSlim
                ? `truncate text-[0.9375rem] leading-[1.35] tracking-[-0.02em] ${
                    isFocused
                      ? "ui-ink font-bold"
                      : "ui-ink-sub font-semibold group-hover:ui-ink"
                  }`
                : "line-clamp-2 text-[1.125rem] sm:text-[1.1875rem] font-bold leading-[1.38] tracking-[-0.02em] ui-ink ko-heading transition-colors group-hover:text-[var(--accent)]"
            }
          >
            {item.title}
          </h2>
          {!isSlim && (
            <p className="line-clamp-2 text-[0.9375rem] leading-[1.6] ui-ink-sub ko-wrap">
              {item.summary}
            </p>
          )}
        </div>

        {/* 3. Core Details — wrapped cleanly to 2 lines so numbers & caveats stay readable */}
        {!isSlim && item.details.length > 0 && (
          <ul className="border-t ui-divider py-3 space-y-2 text-[0.875rem] leading-[1.58] ui-ink-sub">
            {item.details.slice(0, 2).map((d, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className="mt-[0.58em] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-vivid)]"
                />
                <span className="min-w-0 line-clamp-2 ko-wrap">{d}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 4. Scannable Metadata (3-tier hierarchy: Sunburst KPI, Persona/Category Pill, Bordered Chip + Warning Strip) */}
      {!isSlim && hasMeta && (
        <div className="mt-auto shrink-0 border-t ui-divider pt-3 space-y-2 text-[0.8125rem] leading-[1.5]">
          <div className="flex flex-wrap items-center gap-1.5">
            {item.balance_analysis && (
              <>
                {item.balance_analysis.theoretical_damage_delta_pct !== null && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] text-xs font-bold tabular-nums text-[var(--badge-highlight-ink)]">
                    이론 총딜{" "}
                    {item.balance_analysis.theoretical_damage_delta_pct > 0
                      ? "+"
                      : ""}
                    {item.balance_analysis.theoretical_damage_delta_pct}%
                  </span>
                )}
                {item.balance_analysis.structural_tags.slice(0, 3).map((tag, i) => (
                  <span key={i} className={`${CHIP_CLASS} font-medium ui-ink-sub`}>
                    {formatStructuralTag(tag)}
                  </span>
                ))}
              </>
            )}

            {item.bm_cost_breakdown ? (
              <>
                <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] text-xs font-bold tabular-nums text-[var(--badge-highlight-ink)]">
                  총 {formatKrw(item.bm_cost_breakdown.max_milestone_total)}
                </span>
                <span className={`${CHIP_CLASS} tabular-nums ui-ink-sub`}>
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
                <span className={`${CHIP_CLASS} min-w-0 max-w-full font-medium ui-ink-sub`}>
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
                  className={`${BADGE_CLASS} min-w-[3.25rem] max-w-full font-bold ${imp.toneClass} ${
                    matched ? "ring-1 ring-[var(--accent)]/45" : ""
                  }`}
                >
                  <span className="min-w-0 truncate">
                    [{imp.label}] <span className="ui-ink font-semibold">{who}</span>
                  </span>
                </span>
              );
            })}
          </div>

          {item.warnings.length > 0 && (
            <div className="flex items-start gap-1.5 rounded-md bg-[var(--bg-inset-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--tone-warning)]">
              <span className="font-bold shrink-0">주의</span>
              <span aria-hidden="true">·</span>
              <span className="min-w-0 ko-wrap">{item.warnings.join(" · ")}</span>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
