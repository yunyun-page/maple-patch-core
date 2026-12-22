export const RAIL_STICKY_OFFSET_VAR = "--rail-sticky-offset";
export const RAIL_FOCUS_RING_ALLOWANCE_PX = 4;

/**
 * Computes the CSS `scroll-padding-top` offset for `#detail-rail-list` from
 * the active sticky row height, adding 4px for the 2px `:focus-visible`
 * outline plus 2px `outline-offset` (WCAG 2.2 SC 2.4.11 / Technique C43).
 */
export function formatRailStickyOffset(activeRowHeight: number): string {
  if (!Number.isFinite(activeRowHeight) || activeRowHeight <= 0) {
    return "0px";
  }
  return `${Math.ceil(activeRowHeight + RAIL_FOCUS_RING_ALLOWANCE_PX)}px`;
}

export interface RailStickyTarget {
  style: {
    setProperty: (name: string, value: string) => void;
  };
}

export interface StickyRowElement {
  offsetHeight: number;
}

export interface ResizeObserverLike {
  observe: (target: Element) => void;
  disconnect: () => void;
}

export type ResizeObserverConstructor = new (
  callback: () => void,
) => ResizeObserverLike;

/**
 * Keeps `--rail-sticky-offset` on `#detail-rail-list` synced to the rendered
 * height of the sticky `.rail-card-active` row via `ResizeObserver`, and
 * resets it to `0px` when no active row is pinned in the list.
 */
export function syncRailStickyOffset(
  rail: RailStickyTarget | null,
  activeRow: StickyRowElement | null,
  ResizeObserverImpl: ResizeObserverConstructor | undefined =
    typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined,
): () => void {
  if (!rail) return () => {};

  if (!activeRow) {
    rail.style.setProperty(RAIL_STICKY_OFFSET_VAR, "0px");
    return () => {};
  }

  const updateOffset = () => {
    rail.style.setProperty(
      RAIL_STICKY_OFFSET_VAR,
      formatRailStickyOffset(activeRow.offsetHeight),
    );
  };

  updateOffset();

  if (!ResizeObserverImpl) {
    return () => {};
  }

  const observer = new ResizeObserverImpl(updateOffset);
  observer.observe(activeRow as unknown as Element);

  return () => {
    observer.disconnect();
  };
}
