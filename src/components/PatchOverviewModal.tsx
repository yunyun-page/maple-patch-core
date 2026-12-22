import {
  CATEGORY_LABEL,
  formatDiffCategoryLabel,
  revisionKindLabel,
} from "@/lib/labels";
import {
  resolveDiffMeta,
  resolvePatchUpdatedAt,
  type ResolvedItemRevision,
} from "@/algorithms/revisions";
import type { PatchLifecycleInfo } from "@/lib/patchCycle";
import type { PatchItem, PatchSummary } from "@/lib/schema";
import type { ModalSlideData } from "./ModalDialogShell";

export function buildPatchOverviewSlide(
  patch: PatchSummary,
  items: PatchItem[],
  onSelectItem: (itemId: string) => void,
  revisionMap?: Map<string, ResolvedItemRevision>,
  lifecycle?: PatchLifecycleInfo,
): ModalSlideData {
  const displayUpdatedAt = resolvePatchUpdatedAt(patch);
  const fallbackYear = patch.publishedAt.slice(0, 4);

  const header = (
    <div className="space-y-1.5">
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-y-0.5 sm:gap-x-2 tabular-nums text-xs sm:text-[0.8125rem] ui-ink-muted">
        <span className="font-semibold text-[var(--accent)] whitespace-nowrap">
          v{patch.version} · {patch.server === "live" ? "LIVE" : "TEST"}
        </span>
        <span className="hidden sm:inline" aria-hidden="true">
          /
        </span>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {lifecycle ? (
            <>
              <span
                className={`font-semibold whitespace-nowrap ${
                  lifecycle.status === "active"
                    ? "text-[var(--tone-positive)]"
                    : lifecycle.status === "live_standing"
                      ? "text-[var(--accent)]"
                      : "ui-ink-muted"
                }`}
              >
                {lifecycle.badgeLabel}
              </span>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                기간 {lifecycle.periodLabel}
              </span>
            </>
          ) : (
            <span className="whitespace-nowrap">적용일 {patch.publishedAt}</span>
          )}
          {displayUpdatedAt !== patch.publishedAt && (
            <>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                수정 반영 {displayUpdatedAt}
              </span>
            </>
          )}
        </div>
      </div>
      <h2
        id="modal-overview-title"
        className="text-[1.25rem] sm:text-[1.5rem] font-bold tracking-[-0.02em] ui-ink leading-[1.35] ko-heading"
      >
        {patch.title}
      </h2>
    </div>
  );

  const body = (
    <div className="px-5 sm:px-8 py-5 sm:py-6 space-y-6">
      {/* Full 3-line summary */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[0.8125rem] font-bold tracking-[-0.01em] text-[var(--accent)]">
            패치 전체 요약
          </h3>
          <div className="flex flex-wrap justify-end gap-x-3 gap-y-1">
            {(patch.sourceNotices?.length
              ? patch.sourceNotices
              : patch.sourceUrl
                ? [{ title: "공식 공지 전체 보기", url: patch.sourceUrl }]
                : []
            ).map((notice) => (
              <a
                key={notice.url}
                href={notice.url}
                target="_blank"
                rel="noopener noreferrer"
                className="footer-ghost-btn text-xs sm:text-sm font-medium"
              >
                {notice.title} ↗
              </a>
            ))}
          </div>
        </div>
        <ol className="divide-y divide-[var(--line-inner)] text-[0.9375rem] sm:text-base leading-[1.7] ui-ink">
          {patch.tldr.map((line, idx) => (
            <li
              key={idx}
              className="grid grid-cols-[1.75rem_1fr] items-baseline gap-x-2.5 py-3.5 first:pt-0 last:pb-0"
            >
              <span className="text-xs sm:text-[0.8125rem] font-extrabold tabular-nums text-[var(--accent)]">
                0{idx + 1}
              </span>
              <span className="min-w-0 ko-wrap">{line}</span>
            </li>
          ))}
        </ol>
      </section>

      {/* Revision Diffs */}
      {patch.diff_from_prev.length > 0 && (
        <section className="border-t ui-divider pt-6">
          <div className="rounded-xl bg-[var(--bg-inset)] px-4 sm:px-5 py-4 space-y-3">
            <h3 className="text-[0.8125rem] font-bold tracking-[-0.01em] ui-ink-muted">
              수정 공지 변경점
            </h3>
            <div className="divide-y divide-[var(--line-inner)]">
              {patch.diff_from_prev.map((d, idx) => {
                const meta = resolveDiffMeta(d, fallbackYear);
                const kindTone =
                  meta.kind === "added"
                    ? "text-[var(--tone-positive)]"
                    : "text-[var(--tone-warning)]";
                return (
                  <div
                    key={idx}
                    className="py-3 first:pt-0 last:pb-0 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs font-semibold tabular-nums ${kindTone}`}
                      >
                        {meta.dateShort ? `${meta.dateShort} ` : ""}
                        {revisionKindLabel(meta.kind)}
                      </span>
                      {d.categories.map((cat) => (
                        <span
                          key={cat}
                          className="inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs font-semibold text-[var(--pill-ink)]"
                        >
                          {formatDiffCategoryLabel(cat)}
                        </span>
                      ))}
                    </div>
                    <p className="text-[0.9375rem] sm:text-base font-semibold ui-ink ko-wrap">
                      {d.summary}
                    </p>
                    <p className="text-sm sm:text-[0.9375rem] ui-ink-sub leading-[1.65] ko-wrap">
                      {d.detail}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* Quick item index */}
      <section className="border-t ui-divider pt-6 space-y-3">
        <h3 className="text-[0.8125rem] font-bold tracking-[-0.01em] ui-ink-muted">
          포함된 변경 항목 ({items.length})
        </h3>
        <ul className="divide-y divide-[var(--line-inner)]">
          {items.map((item) => {
            const rev = revisionMap?.get(item.id);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onSelectItem(item.id)}
                  className="w-full py-3 flex items-center justify-between gap-3 text-left group cursor-pointer"
                >
                  <span className="min-w-0 block text-[0.9375rem] font-medium ui-ink ko-wrap group-hover:text-[var(--accent)] transition-colors">
                    {item.title}
                  </span>
                  <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                    {rev && (
                      <span
                        className={`text-xs font-semibold px-2 py-0.5 rounded-md bg-[var(--pill-bg)] tabular-nums ${
                          rev.kind === "added"
                            ? "text-[var(--tone-positive)]"
                            : "text-[var(--tone-warning)]"
                        }`}
                      >
                        {revisionKindLabel(rev.kind)}
                      </span>
                    )}
                    {item.categories.map((cat) => (
                      <span
                        key={cat}
                        className="text-xs font-medium px-2 py-0.5 rounded-md bg-[var(--pill-bg)] text-[var(--pill-ink)]"
                      >
                        {CATEGORY_LABEL[cat]}
                      </span>
                    ))}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );

  return {
    key: "__overview__",
    labelledBy: "modal-overview-title",
    header,
    body,
  };
}
