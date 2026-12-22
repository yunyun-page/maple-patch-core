import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  RAIL_FOCUS_RING_ALLOWANCE_PX,
  RAIL_STICKY_OFFSET_VAR,
  formatRailStickyOffset,
  syncRailStickyOffset,
  type ResizeObserverLike,
} from "@/lib/railStickyOffset";

describe("desktop rail list scroll-padding-top (WCAG 2.2 SC 2.4.11 / C43)", () => {
  it("defines scroll-padding-top with --rail-sticky-offset and 72px fallback in global.css", () => {
    const css = readFileSync(
      path.resolve(process.cwd(), "src/styles/global.css"),
      "utf8",
    );

    expect(css).toMatch(
      /#detail-rail-list\s*\{[^}]*scroll-padding-top:\s*var\(--rail-sticky-offset,\s*0px\)/,
    );
    expect(css).toMatch(
      /#detail-rail-list:has\(\.rail-card-active\)\s*\{[^}]*scroll-padding-top:\s*var\(--rail-sticky-offset,\s*72px\)/,
    );
  });

  it("formats active row height with a 4px focus-ring allowance and rounds up", () => {
    expect(RAIL_FOCUS_RING_ALLOWANCE_PX).toBe(4);
    expect(formatRailStickyOffset(68)).toBe("72px");
    expect(formatRailStickyOffset(68.2)).toBe("73px");
    expect(formatRailStickyOffset(136)).toBe("140px");
    expect(formatRailStickyOffset(0)).toBe("0px");
    expect(formatRailStickyOffset(-10)).toBe("0px");
    expect(formatRailStickyOffset(Number.NaN)).toBe("0px");
  });

  it("resets --rail-sticky-offset to 0px when no active row exists (e.g. overviewOpen)", () => {
    const setProperty = vi.fn();
    const cleanup = syncRailStickyOffset({ style: { setProperty } }, null);

    expect(setProperty).toHaveBeenCalledTimes(1);
    expect(setProperty).toHaveBeenCalledWith(RAIL_STICKY_OFFSET_VAR, "0px");
    expect(() => cleanup()).not.toThrow();
  });

  it("syncs --rail-sticky-offset immediately and updates via ResizeObserver (e.g. 200% text zoom)", () => {
    const setProperty = vi.fn();
    const observe = vi.fn();
    const disconnect = vi.fn();
    const resizeCallbacks: Array<() => void> = [];

    class MockResizeObserver implements ResizeObserverLike {
      constructor(cb: () => void) {
        resizeCallbacks.push(cb);
      }
      observe = observe;
      disconnect = disconnect;
    }

    const activeRow = { offsetHeight: 68 };
    const cleanup = syncRailStickyOffset(
      { style: { setProperty } },
      activeRow,
      MockResizeObserver,
    );

    expect(setProperty).toHaveBeenLastCalledWith(RAIL_STICKY_OFFSET_VAR, "72px");
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith(activeRow);

    // Simulate 200% text zoom or multi-line title wrapping increasing row height
    activeRow.offsetHeight = 142;
    expect(resizeCallbacks).toHaveLength(1);
    resizeCallbacks[0]();
    expect(setProperty).toHaveBeenLastCalledWith(RAIL_STICKY_OFFSET_VAR, "146px");

    cleanup();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
