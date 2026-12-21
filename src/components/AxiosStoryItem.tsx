import {
  CATEGORY_LABEL,
  IMPACT_LABEL,
  formatKrw,
  formatStructuralTag,
  personaWhoLabel,
  revisionKindLabel,
  revisionToneClass,
  selectSlimPersonaBadge,
} from "@/lib/labels";
import type { ResolvedItemRevision } from "@/algorithms/revisions";
import type { PatchItem } from "@/lib/schema";

interface AxiosStoryItemProps {
  item: PatchItem;
  revision?: ResolvedItemRevision | null;
  isFocused: boolean;
  onHoverChange: (hovered: boolean) => void;
  onOpenDetail: () => void;
  onRegisterElement?: (id: string, el: HTMLElement | null) => void;
  /** "full" = feed grid card, "slim" = desktop master-detail side list row */
  variant?: "full" | "slim";
}

const BADGE_CLASS =
  "inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs";

export function AxiosStoryItem({
  item,
  revision,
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
  const slimPersona = selectSlimPersonaBadge(item.persona_impacts);
  const primaryPersona = slimPersona.primary;
  const primaryPersonaImp = primaryPersona
    ? IMPACT_LABEL[primaryPersona.impact]
    : null;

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
          ? `group relative flex h-[66px] w-full cursor-pointer flex-col justify-between overflow-hidden rounded-none pl-3 pr-4 py-2.5 text-left ${
              isFocused ? "rail-card-active" : "rail-card"
            }`
          : "axios-article group flex flex-col overflow-hidden h-auto md:h-[340px] rounded-2xl p-5 sm:p-6 cursor-pointer text-left"
      }
    >
      {/* 1. Top Header Bar */}
      <div
        className={
          isSlim
            ? "flex h-5 shrink-0 items-center justify-between gap-2"
            : "pb-3 border-b ui-divider flex shrink-0 items-center justify-between gap-2 md:h-9"
        }
      >
        <div
          className={
            isSlim
              ? "flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden"
              : "flex min-w-0 flex-wrap items-center gap-1.5 md:flex-nowrap md:overflow-hidden"
          }
        >
          {item.categories.map((cat) => (
            <span
              key={cat}
              className={
                isSlim
                  ? "inline-flex shrink-0 whitespace-nowrap items-center px-2 py-0.5 rounded bg-[var(--pill-bg)] text-[11px] font-semibold tracking-[-0.01em] text-[var(--pill-ink)]"
                  : "inline-flex items-center px-2.5 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs font-semibold tracking-[-0.01em] text-[var(--pill-ink)] md:shrink-0 md:whitespace-nowrap"
              }
            >
              {CATEGORY_LABEL[cat]}
            </span>
          ))}
          {effectiveRevision && (
            <span
              className={
                isSlim
                  ? `shrink-0 whitespace-nowrap text-[11px] font-semibold tabular-nums ${revisionToneClass(effectiveRevision.kind)}`
                  : `text-xs font-semibold tabular-nums md:shrink-0 md:whitespace-nowrap ${revisionToneClass(effectiveRevision.kind)}`
              }
            >
              · {effectiveRevision.dateShort ? `${effectiveRevision.dateShort} ` : ""}
              {revisionKindLabel(effectiveRevision.kind)}
            </span>
          )}
        </div>
        {isSlim ? (
          <div className="flex max-w-[44%] shrink-0 items-center justify-end overflow-hidden">
            {primaryPersona && primaryPersonaImp ? (
              <div
                className="flex min-w-0 max-w-full items-center justify-end gap-1"
                title={slimPersona.summaryText}
                aria-label={slimPersona.summaryText}
              >
                <span
                  className={`inline-flex min-w-0 items-center rounded bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-semibold ${primaryPersonaImp.toneClass}`}
                >
                  <span className="truncate">
                    [{primaryPersonaImp.label}] {personaWhoLabel(primaryPersona)}
                  </span>
                </span>
                {slimPersona.extraCount > 0 && (
                  <span
                    className={`inline-flex shrink-0 whitespace-nowrap items-center rounded bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${slimPersona.overflowToneClass}`}
                  >
                    +{slimPersona.extraCount}
                  </span>
                )}
              </div>
            ) : damagePct !== null ? (
              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ui-ink">
                이론 총딜 {damagePct > 0 ? "+" : ""}
                {damagePct}%
              </span>
            ) : item.bm_cost_breakdown ? (
              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ui-ink">
                총 {formatKrw(item.bm_cost_breakdown.max_milestone_total)}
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
            className="inline-flex shrink-0 items-center text-xs font-medium ui-ink-muted transition-colors group-hover:text-[var(--accent)]"
          >
            자세히 보기
          </span>
        )}
      </div>

      {/* 2. Headline & Summary — full cards: shrinkable body region so fixed-height
          cards clip here instead of pushing the footer tags out of alignment */}
      <div className={isSlim ? "contents" : "flex flex-1 flex-col min-h-0 overflow-hidden"}>
      <div className={isSlim ? "mt-1.5 min-w-0" : "min-h-0 overflow-hidden pt-3.5 pb-2.5 space-y-1.5"}>
        <h2
          id={isSlim ? `item-slim-title-${item.id}` : `item-title-${item.id}`}
          className={
            isSlim
              ? `truncate text-[0.9375rem] font-semibold leading-[1.35] tracking-[-0.02em] ${
                  isFocused
                    ? "ui-ink"
                    : "ui-ink-sub group-hover:ui-ink"
                }`
              : "line-clamp-2 text-[1.125rem] sm:text-[1.25rem] font-bold leading-[1.38] tracking-[-0.02em] ui-ink ko-heading md:line-clamp-1 md:h-[1.725rem]"
          }
        >
          {item.title}
        </h2>
        {!isSlim && (
          <p className="line-clamp-2 text-[0.9375rem] leading-[1.6] ui-ink-sub ko-wrap md:h-12">
            {item.summary}
          </p>
        )}
        {/* Revision detail text lives in the detail view; the header `· 수정` badge
            alone marks revised cards so bullets start on the same line everywhere. */}
      </div>

      {/* 3. Core Details */}
      {!isSlim && item.details.length > 0 && (
        <ul className="shrink-0 border-t ui-divider py-3.5 space-y-2 text-sm leading-[1.6] ui-ink-sub">
          {item.details.slice(0, 2).map((d, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="mt-[0.58em] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ink-muted)]/70"
              />
              <span className="min-w-0 truncate">{d}</span>
            </li>
          ))}
        </ul>
      )}
      </div>

      {/* 4. Scannable Metadata (badges, 1–2 lines) */}
      {!isSlim && hasMeta && (
        <div className="mt-auto shrink-0 border-t ui-divider pt-3 flex flex-wrap gap-1.5 text-[0.8125rem] leading-[1.55] md:h-[3.75rem] md:flex-col md:flex-nowrap md:overflow-hidden">
          {/* Row 1 (desktop): core meta only — damage/structural/price/persona badges.
              Row wrappers are `contents` on mobile so badges wrap naturally there. */}
          <div className="contents items-center gap-1.5 md:flex md:h-5 md:flex-nowrap md:overflow-hidden">
          {item.balance_analysis && (
            <>
              {item.balance_analysis.theoretical_damage_delta_pct !== null && (
                <span
                  className={`${BADGE_CLASS} font-semibold tabular-nums ui-ink md:shrink-0 md:whitespace-nowrap`}
                >
                  이론 총딜{" "}
                  {item.balance_analysis.theoretical_damage_delta_pct > 0
                    ? "+"
                    : ""}
                  {item.balance_analysis.theoretical_damage_delta_pct}%
                </span>
              )}
              {item.balance_analysis.structural_tags.map((tag, i) => (
                <span key={i} className={`${BADGE_CLASS} font-medium ui-ink-sub md:shrink-0 md:whitespace-nowrap`}>
                  {formatStructuralTag(tag)}
                </span>
              ))}
            </>
          )}

          {item.bm_cost_breakdown ? (
            <>
              <span
                className={`${BADGE_CLASS} font-semibold tabular-nums ui-ink md:shrink-0 md:whitespace-nowrap`}
              >
                총 {formatKrw(item.bm_cost_breakdown.max_milestone_total)}
              </span>
              <span className={`${BADGE_CLASS} tabular-nums ui-ink-muted md:shrink-0 md:whitespace-nowrap`}>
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
              <span
                className={`${BADGE_CLASS} min-w-0 max-w-full font-medium text-[var(--pill-ink)]`}
              >
                <span className="min-w-0 truncate">{item.subtitle}</span>
              </span>
            )
          )}

          {item.persona_impacts.map((pi, idx) => {
            const imp = IMPACT_LABEL[pi.impact];
            const who = personaWhoLabel(pi);
            return (
              <span
                key={idx}
                className={`${BADGE_CLASS} min-w-[3.25rem] max-w-full font-semibold ${imp.toneClass}`}
              >
                <span className="min-w-0 truncate">
                  [{imp.label}] <span className="ui-ink">{who}</span>
                </span>
              </span>
            );
          })}

          </div>

          {/* Row 2 (desktop): warnings only. Always rendered so core-meta row 1
              stays on the same line even when a card has no warnings. */}
          <div className="contents items-center gap-1.5 md:flex md:h-5 md:flex-nowrap md:overflow-hidden">
          {item.warnings.length > 0 && (
            <span
              className={`${BADGE_CLASS} min-w-0 max-w-full font-medium ui-ink-muted`}
            >
              <span className="min-w-0 truncate">
                주의 · {item.warnings.join(" · ")}
              </span>
            </span>
          )}
          </div>
        </div>
      )}
    </article>
  );
}
