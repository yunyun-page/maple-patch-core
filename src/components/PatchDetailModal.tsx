import {
  CATEGORY_LABEL,
  IMPACT_LABEL,
  formatKrw,
  formatStructuralTag,
  personaWhoLabel,
  revisionKindLabel,
  revisionToneClass,
} from "@/lib/labels";
import { orderPersonaImpactsForProfile } from "@/algorithms/ranking";
import type { ResolvedItemRevision } from "@/algorithms/revisions";
import type { PlayerProfile } from "@/lib/playerProfile";
import type { PatchItem } from "@/lib/schema";
import type { ModalSlideData } from "./ModalDialogShell";

export function buildPatchDetailSlide(
  item: PatchItem,
  revision?: ResolvedItemRevision | null,
  activeProfile?: PlayerProfile | null,
): ModalSlideData {
  const orderedPersonas = orderPersonaImpactsForProfile(
    item.persona_impacts,
    activeProfile,
  );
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

  const hasLeftGroup =
    item.details.length > 0 ||
    Boolean(item.balance_analysis) ||
    Boolean(item.bm_cost_breakdown) ||
    Boolean(item.cosmetic_meta);
  const hasRightGroup =
    item.persona_impacts.length > 0 || item.warnings.length > 0;

  const header = (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {item.categories.map((cat) => (
          <span
            key={cat}
            className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs font-semibold tracking-[-0.01em] text-[var(--pill-ink)]"
          >
            {CATEGORY_LABEL[cat]}
          </span>
        ))}
        {effectiveRevision && (
          <span
            className={`text-xs font-semibold tabular-nums ${revisionToneClass(effectiveRevision.kind)}`}
          >
            · {effectiveRevision.dateShort ? `${effectiveRevision.dateShort} ` : ""}
            {revisionKindLabel(effectiveRevision.kind)}
          </span>
        )}
      </div>
      <h2
        id={`modal-patch-title-${item.id}`}
        className="text-[1.25rem] sm:text-[1.5rem] font-bold tracking-[-0.02em] ui-ink leading-[1.35] ko-heading"
      >
        {item.title}
      </h2>
    </div>
  );

  const body = (
    <div className="px-5 sm:px-8 py-5 sm:py-6 space-y-6">
      {/* Lead Summary */}
      <div className="space-y-3">
        <p className="text-[0.9375rem] sm:text-[1.0625rem] font-medium leading-[1.65] ui-ink ko-wrap">
          {item.summary}
        </p>
        {effectiveRevision && (
          <p className="rounded-xl bg-[var(--bg-inset)] px-4 py-3 text-sm leading-[1.6] ui-ink ko-wrap">
            <strong
              className={`font-semibold ${
                effectiveRevision.kind === "added"
                  ? "text-[var(--tone-positive)]"
                  : "text-[var(--accent)]"
              }`}
            >
              {effectiveRevision.kind === "added" ? "추가 내역 · " : "수정 내역 · "}
            </strong>
            {effectiveRevision.text}
          </p>
        )}
        {item.subtitle && !item.bm_cost_breakdown && (
          <p className="rounded-xl bg-[var(--bg-inset)] px-4 py-3 text-sm font-medium text-[var(--accent)] leading-[1.6] ko-wrap">
            {item.subtitle}
          </p>
        )}
      </div>

      {(hasLeftGroup || hasRightGroup) && (
        <div
          className={
            hasLeftGroup && hasRightGroup
              ? "grid gap-6 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]"
              : undefined
          }
        >
          {hasLeftGroup && (
            <div className="min-w-0 space-y-6">
      {/* Structured Details */}
      {item.details.length > 0 && (
        <section className="border-t ui-divider pt-6 space-y-3">
          <h3 className="text-[0.8125rem] font-bold tracking-[-0.01em] text-[var(--accent)]">
            핵심 수치 정리
          </h3>
          <ul className="space-y-2.5 text-[0.9375rem] sm:text-base ui-ink-sub leading-[1.7]">
            {item.details.map((d, idx) => (
              <li key={idx} className="flex items-start gap-2.5">
                <span className="mt-[0.62em] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-vivid)]" aria-hidden="true" />
                <span className="min-w-0 ko-wrap">{d}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Balance Analysis */}
      {item.balance_analysis && (
        <section className="border-t ui-divider pt-6">
          <div className="rounded-xl bg-[var(--bg-inset)] px-4 sm:px-5 py-4 space-y-3">
            <div className="space-y-1">
              <h3 className="text-[0.8125rem] font-bold tracking-[-0.01em] ui-ink-muted">
                수치 비교
              </h3>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <div className="text-[0.9375rem] sm:text-base font-bold ui-ink ko-wrap">
                  {item.balance_analysis.job} · {item.balance_analysis.skill}
                </div>
                {item.balance_analysis.theoretical_damage_delta_pct !== null && (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-md border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] text-sm sm:text-base font-bold tabular-nums text-[var(--badge-highlight-ink)] shrink-0">
                    이론 총딜{" "}
                    {item.balance_analysis.theoretical_damage_delta_pct > 0
                      ? "+"
                      : ""}
                    {item.balance_analysis.theoretical_damage_delta_pct}%
                  </span>
                )}
              </div>
            </div>
            {item.balance_analysis.structural_tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {item.balance_analysis.structural_tags.map((tag, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs font-medium ui-ink"
                  >
                    {formatStructuralTag(tag)}
                  </span>
                ))}
              </div>
            )}
            <p className="border-t ui-divider pt-3 text-[0.9375rem] sm:text-base ui-ink leading-[1.65] ko-wrap">
              {item.balance_analysis.verdict}
            </p>
          </div>
        </section>
      )}

      {/* BM Breakdown */}
      {item.bm_cost_breakdown && (
        <section className="border-t ui-divider pt-6">
          <div className="rounded-xl bg-[var(--bg-inset)] px-4 sm:px-5 py-4 space-y-2.5">
            <div className="space-y-1">
              <h3 className="text-[0.8125rem] font-bold tracking-[-0.01em] ui-ink-muted">
                비용 계산
              </h3>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div className="min-w-0 text-[0.9375rem] sm:text-base font-bold ui-ink ko-wrap">
                  {item.bm_cost_breakdown.item_name}
                </div>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-md border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] text-base sm:text-lg font-bold tabular-nums text-[var(--badge-highlight-ink)] shrink-0">
                  {formatKrw(item.bm_cost_breakdown.max_milestone_total)}
                </span>
              </div>
            </div>
            <p className="text-sm ui-ink-sub tabular-nums ko-wrap leading-[1.6]">
              {formatKrw(item.bm_cost_breakdown.unit_price)} ×{" "}
              {item.bm_cost_breakdown.max_milestone_count}회 ·{" "}
              {item.bm_cost_breakdown.maple_point_allowed
                ? "메포 가능"
                : "메포 불가"}{" "}
              · {item.bm_cost_breakdown.tradable ? "거래 가능" : "교환 불가"}
            </p>
            {item.bm_cost_breakdown.auction_note && (
              <p className="border-t ui-divider pt-2.5 text-[0.9375rem] sm:text-base ui-ink leading-[1.65] ko-wrap">
                {item.bm_cost_breakdown.auction_note}
              </p>
            )}
          </div>
        </section>
      )}

      {/* Cosmetic Meta */}
      {item.cosmetic_meta && (
        <section className="border-t ui-divider pt-6">
          <div className="rounded-xl bg-[var(--bg-inset)] px-4 sm:px-5 py-4 space-y-2">
            <h3 className="text-[0.8125rem] font-bold tracking-[-0.01em] ui-ink-muted">
              코디 정보
            </h3>
            <p className="text-sm sm:text-[0.9375rem] ui-ink-sub ko-wrap leading-[1.6]">
              {item.cosmetic_meta.dyeable ? "염색 가능" : "염색 불가"} ·{" "}
              {item.cosmetic_meta.tradable ? "거래 가능" : "교환 불가"}
              {item.cosmetic_meta.shared_scope
                ? ` · ${item.cosmetic_meta.shared_scope}`
                : ""}
            </p>
          </div>
        </section>
      )}

            </div>
          )}
          {hasRightGroup && (
            <div className="min-w-0 space-y-6">
      {/* Persona Impacts */}
      {orderedPersonas.length > 0 && (
        <section className="border-t ui-divider pt-6 space-y-3">
          <h3 className="text-[0.8125rem] font-bold tracking-[-0.01em] ui-ink-muted">
            대상별 영향
          </h3>
          <ul className="divide-y divide-[var(--line-inner)]">
            {orderedPersonas.map(({ impact: pi, matched }, idx) => {
              const imp = IMPACT_LABEL[pi.impact];
              const who = personaWhoLabel(pi);
              return (
                <li
                  key={idx}
                  data-persona-matched={matched ? "true" : undefined}
                  className="py-3 first:pt-0 last:pb-0 space-y-1"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs font-semibold ${imp.toneClass}`}
                    >
                      {imp.label}
                    </span>
                    <strong className="text-[0.9375rem] font-semibold ui-ink">
                      {who}
                    </strong>
                    {matched && (
                      <span className="inline-flex items-center rounded-md bg-[var(--pill-active-bg)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--pill-active-ink)]">
                        내 프로필
                      </span>
                    )}
                  </div>
                  <p className="text-[0.9375rem] leading-[1.65] ui-ink-sub ko-wrap">
                    {pi.reason}
                  </p>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Warnings */}
      {item.warnings.length > 0 && (
        <section className="border-t ui-divider pt-6 space-y-3">
          <h3 className="text-[0.8125rem] font-bold tracking-[-0.01em] ui-ink-muted">
            주의 조건
          </h3>
          <ul className="space-y-2 text-sm sm:text-[0.9375rem] leading-[1.6] ui-ink-sub">
            {item.warnings.map((w, idx) => (
              <li key={idx} className="flex items-start gap-2.5">
                <span
                  aria-hidden="true"
                  className="mt-[0.58em] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]/70"
                />
                <span className="min-w-0 ko-wrap">{w}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  return {
    key: item.id,
    labelledBy: `modal-patch-title-${item.id}`,
    header,
    body,
  };
}
