import {
  CATEGORY_LABEL,
  IMPACT_LABEL,
  formatKrw,
  formatStructuralTag,
  personaWhoLabel,
  revisionKindLabel,
  revisionToneClass,
} from "@/lib/labels";
import type {
  PatchFeedItem,
  PatchFeedRevisionBadge,
} from "@/lib/feedSummary";

interface AxiosStoryItemProps {
  item: PatchFeedItem;
  revision?: PatchFeedRevisionBadge | null;
  isFocused: boolean;
  onHoverChange: (hovered: boolean) => void;
  onOpenDetail: () => void;
  onRegisterElement?: (id: string, el: HTMLElement | null) => void;
  /** "full" = feed grid card, "slim" = desktop master-detail side list row */
  variant?: "full" | "slim";
}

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
  const firstPersona = personaImpacts[0] ?? null;
  const firstPersonaImp = firstPersona ? IMPACT_LABEL[firstPersona.impact] : null;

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
          : "axios-article group story-card"
      }
    >
      {/* 1. Top Header Bar */}
      <div
        className={
          isSlim
            ? "flex h-5 shrink-0 items-center justify-between gap-2"
            : "story-head"
        }
      >
        <div
          className={
            isSlim
              ? "flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden"
              : "story-tags"
          }
        >
          {item.categories.map((cat) => (
            <span
              key={cat}
              className={
                isSlim
                  ? "inline-flex shrink-0 whitespace-nowrap items-center px-2 py-0.5 rounded bg-[var(--pill-bg)] text-[11px] font-semibold tracking-[-0.01em] text-[var(--pill-ink)]"
                  : "story-cat"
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
                  : `story-rev ${revisionToneClass(effectiveRevision.kind)}`
              }
            >
              · {effectiveRevision.dateShort ? `${effectiveRevision.dateShort} ` : ""}
              {revisionKindLabel(effectiveRevision.kind)}
            </span>
          )}
        </div>
        {isSlim ? (
          <div className="flex max-w-[44%] shrink-0 items-center justify-end overflow-hidden">
            {firstPersona && firstPersonaImp ? (
              <span
                className={`inline-flex min-w-0 max-w-full items-center rounded bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-semibold ${firstPersonaImp.toneClass}`}
              >
                <span className="truncate">
                  [{firstPersonaImp.label}] {personaWhoLabel(firstPersona)}
                </span>
              </span>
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
          <span aria-hidden="true" className="story-more">
            자세히 보기
          </span>
        )}
      </div>

      {/* 2. Headline & Summary — full cards: shrinkable body region so fixed-height
          cards clip here instead of pushing the footer tags out of alignment */}
      <div className={isSlim ? "contents" : "story-body"}>
        <div className={isSlim ? "mt-1.5 min-w-0" : "story-lead"}>
          <h2
            id={isSlim ? `item-slim-title-${item.id}` : `item-title-${item.id}`}
            className={
              isSlim
                ? `truncate text-[0.9375rem] font-semibold leading-[1.35] tracking-[-0.02em] ${
                    isFocused
                      ? "ui-ink"
                      : "ui-ink-sub group-hover:ui-ink"
                  }`
                : "story-title"
            }
          >
            {item.title}
          </h2>
          {!isSlim && <p className="story-summary">{item.summary}</p>}
          {/* Revision detail text lives in the detail view; the header `· 수정` badge
              alone marks revised cards so bullets start on the same line everywhere. */}
        </div>

        {/* 3. Core Details */}
        {!isSlim && details.length > 0 && (
          <ul className="story-bullets">
            {details.slice(0, 2).map((d, idx) => (
              <li key={idx} className="story-bullet">
                <span aria-hidden="true" className="story-dot" />
                <span className="min-w-0 truncate">{d}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 4. Scannable Metadata (badges, 1–2 lines) */}
      {!isSlim && hasMeta && (
        <div className="story-meta">
          {/* Row 1 (desktop): core meta only — damage/structural/price/persona badges.
              Row wrappers are `contents` on mobile so badges wrap naturally there. */}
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
                {item.balance_analysis.structural_tags.map((tag, i) => (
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

            {personaImpacts.map((pi, idx) => {
              const imp = IMPACT_LABEL[pi.impact];
              const who = personaWhoLabel(pi);
              return (
                <span
                  key={idx}
                  className={`story-badge-persona ${imp.toneClass}`}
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
          <div className="story-meta-row">
            {warnings.length > 0 && (
              <span className="story-badge-warn">
                <span className="min-w-0 truncate">
                  주의 · {warnings.join(" · ")}
                </span>
              </span>
            )}
          </div>
        </div>
      )}
    </article>
  );
}
