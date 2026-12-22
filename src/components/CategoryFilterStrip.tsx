import { CATEGORY_FILTER_ORDER } from "@/lib/labels";
import type { Category } from "@/lib/schema";

export type CategoryFilter = Category | "all" | "revised";

interface CategoryFilterStripProps {
  category: CategoryFilter;
  counts: Record<CategoryFilter, number>;
  onCategoryChange: (category: CategoryFilter) => void;
}

export function CategoryFilterStrip({
  category,
  counts,
  onCategoryChange,
}: CategoryFilterStripProps) {
  const visibleCategories = CATEGORY_FILTER_ORDER.filter(
    (c) => c.id === "all" || (counts[c.id] ?? 0) > 0 || category === c.id,
  );
  const revisedCount = counts.revised ?? 0;

  return (
    <nav
      aria-label="카테고리 필터"
      className="flex flex-wrap items-center gap-x-3.5 sm:gap-x-4 gap-y-2 pt-0.5"
    >
      {visibleCategories.map((c) => {
        const active = category === c.id;
        return (
          <button
            key={c.id}
            type="button"
            data-active={active ? "true" : "false"}
            aria-pressed={active}
            onClick={() => onCategoryChange(c.id)}
            className={`obs-trigger-btn inline-flex flex-col items-center gap-1.5 text-xs sm:text-[13px] tracking-tight whitespace-nowrap cursor-pointer ${
              active ? "font-bold" : "font-semibold"
            }`}
          >
            <span className="inline-flex items-baseline gap-1 leading-none">
              <span>{c.label}</span>
              <span className="obs-trigger-count text-[11px] font-medium tabular-nums">
                {counts[c.id] ?? 0}
              </span>
            </span>
            <span className="obs-trigger-indicator" aria-hidden="true" />
          </button>
        );
      })}
      {revisedCount > 0 && (
        <button
          type="button"
          data-active={category === "revised" ? "true" : "false"}
          aria-pressed={category === "revised"}
          onClick={() => onCategoryChange("revised")}
          className={`obs-trigger-btn inline-flex flex-col items-center gap-1.5 text-xs sm:text-[13px] tracking-tight whitespace-nowrap cursor-pointer ${
            category === "revised" ? "font-bold" : "font-semibold"
          }`}
        >
          <span className="inline-flex items-baseline gap-1 leading-none">
            <span>사후 수정</span>
            <span className="obs-trigger-count text-[11px] font-medium tabular-nums">
              {revisedCount}
            </span>
          </span>
          <span className="obs-trigger-indicator" aria-hidden="true" />
        </button>
      )}
    </nav>
  );
}
