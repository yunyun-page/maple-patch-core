// @vitest-environment happy-dom
import {
  Profiler,
  act,
  memo,
  type ComponentProps,
  type ComponentType,
  type ProfilerOnRenderCallback,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PatchFeedItem, PatchFeedSummary } from "@/lib/feedSummary";

const cardRenderLog: string[] = [];
const overviewRenderCount = { current: 0 };

vi.mock("@/components/AxiosStoryItem", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/AxiosStoryItem")>();
  const memoObj = actual.AxiosStoryItem as unknown as {
    $$typeof: symbol;
    type: ComponentType<ComponentProps<typeof actual.AxiosStoryItem>>;
  };
  const Inner = memoObj.type;
  const Tracked = memo(function TrackedAxiosStoryItem(
    props: ComponentProps<typeof actual.AxiosStoryItem>,
  ) {
    cardRenderLog.push(props.item.id);
    return <Inner {...props} />;
  });
  return {
    ...actual,
    AxiosStoryItem: Tracked,
    __isRealMemo: memoObj.$$typeof === Symbol.for("react.memo"),
  };
});

vi.mock("@/components/PatchOverviewCard", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/PatchOverviewCard")>();
  const memoObj = actual.PatchOverviewCard as unknown as {
    $$typeof: symbol;
    type: ComponentType<ComponentProps<typeof actual.PatchOverviewCard>>;
  };
  const Inner = memoObj.type;
  const Tracked = memo(function TrackedPatchOverviewCard(
    props: ComponentProps<typeof actual.PatchOverviewCard>,
  ) {
    overviewRenderCount.current += 1;
    return <Inner {...props} />;
  });
  return {
    ...actual,
    PatchOverviewCard: Tracked,
    __isRealMemo: memoObj.$$typeof === Symbol.for("react.memo"),
  };
});

import { AxiosPatchFeed } from "@/components/AxiosPatchFeed";
import * as StoryItemMod from "@/components/AxiosStoryItem";
import * as OverviewCardMod from "@/components/PatchOverviewCard";

function makePatch(itemCount = 10): PatchFeedSummary {
  return {
    id: "1.2.422-live",
    version: "1.2.422",
    server: "live",
    title: "테스트 패치 1.2.422",
    publishedAt: "2026-04-16",
    updatedAt: "2026-04-16",
    sourceUrl: "https://maplestory.nexon.com/News/Update/1",
    tldr: ["핵심 요약 1", "핵심 요약 2", "핵심 요약 3"],
    diff_from_prev: [],
    items: Array.from({ length: itemCount }, (_, idx) => ({
      id: `item-${idx}`,
      title: `패치 항목 ${idx}`,
      summary: `패치 항목 ${idx} 요약 설명입니다.`,
      details: [`세부 내용 ${idx}-1`, `세부 내용 ${idx}-2`],
      categories: ["qol"] as PatchFeedItem["categories"],
      persona_impacts: [],
      warnings: [],
    })),
  };
}

function setScrollGeometry(
  el: HTMLElement,
  geometry: { scrollTop: number; scrollHeight: number; clientHeight: number },
) {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    value: geometry.scrollHeight,
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    value: geometry.clientHeight,
  });
  el.scrollTop = geometry.scrollTop;
}

describe("AxiosPatchFeed scroll, hover, and memoization performance", () => {
  let container: HTMLDivElement;
  let root: Root;
  let rafQueue: Map<number, FrameRequestCallback>;
  let nextRafId: number;
  let cancelledRafIds: number[];

  const flushRaf = () => {
    const pending = Array.from(rafQueue.entries());
    rafQueue.clear();
    act(() => {
      for (const [, cb] of pending) {
        cb(performance.now());
      }
    });
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    // URL 쿼리·localStorage 복원이 테스트 간에 누수되지 않도록 초기화합니다.
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
    cardRenderLog.length = 0;
    overviewRenderCount.current = 0;
    rafQueue = new Map();
    nextRafId = 1;
    cancelledRafIds = [];

    // Desktop viewport (lg: min-width: 1024px)
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("1024px"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      cancelledRafIds.push(id);
      rafQueue.delete(id);
    });
    // Lazy detail fetch는 이 테스트의 관심사가 아니므로 pending 상태로 고정합니다.
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));

    // scrollIntoView may not exist in happy-dom
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn();
    } else {
      vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
        () => {},
      );
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("wraps AxiosStoryItem and PatchOverviewCard exports in React.memo", () => {
    expect((StoryItemMod as unknown as { __isRealMemo: boolean }).__isRealMemo).toBe(
      true,
    );
    expect(
      (OverviewCardMod as unknown as { __isRealMemo: boolean }).__isRealMemo,
    ).toBe(true);
  });

  it("triggers zero AxiosPatchFeed and AxiosStoryItem re-renders on grid card and overview hover", () => {
    let feedCommits = 0;
    const onFeedRender: ProfilerOnRenderCallback = () => {
      feedCommits += 1;
    };

    const patch = makePatch(10);
    act(() => {
      root.render(
        <Profiler id="AxiosPatchFeed" onRender={onFeedRender}>
          <AxiosPatchFeed
            patch={patch}
            detailDataUrl="/patch-data/test-build/1.2.422-live.json"
          />
        </Profiler>,
      );
    });

    const initialCommits = feedCommits;
    cardRenderLog.length = 0;
    overviewRenderCount.current = 0;

    const overviewArticle = container.querySelector(
      "article.axios-article:not([id])",
    ) as HTMLElement | null;
    const firstCard = container.querySelector("#item-item-0") as HTMLElement | null;
    const secondCard = container.querySelector("#item-item-1") as HTMLElement | null;
    expect(overviewArticle).not.toBeNull();
    expect(firstCard).not.toBeNull();
    expect(secondCard).not.toBeNull();

    act(() => {
      for (const el of [overviewArticle!, firstCard!, secondCard!]) {
        el.dispatchEvent(
          new PointerEvent("pointerenter", {
            bubbles: true,
            pointerType: "mouse",
          }),
        );
        el.dispatchEvent(
          new PointerEvent("pointerleave", {
            bubbles: true,
            pointerType: "mouse",
          }),
        );
      }
    });

    expect(feedCommits).toBe(initialCommits);
    expect(cardRenderLog).toHaveLength(0);
    expect(overviewRenderCount.current).toBe(0);
  });

  it("isolates split-pane scroll updates to DOM mutations with zero feed/card re-renders and coalesces via rAF", () => {
    let feedCommits = 0;
    const onFeedRender: ProfilerOnRenderCallback = () => {
      feedCommits += 1;
    };

    const patch = makePatch(10);
    act(() => {
      root.render(
        <Profiler id="AxiosPatchFeed" onRender={onFeedRender}>
          <AxiosPatchFeed
            patch={patch}
            detailDataUrl="/patch-data/test-build/1.2.422-live.json"
          />
        </Profiler>,
      );
    });

    // Open desktop split-pane by clicking first card
    const firstGridCard = container.querySelector(
      "#item-item-0 button.card-open-trigger",
    ) as HTMLElement;
    act(() => {
      firstGridCard.click();
    });

    const railList = container.querySelector("#detail-rail-list") as HTMLDivElement;
    const detailBody = container.querySelector(
      "#detail-body-scroll",
    ) as HTMLDivElement;
    expect(railList).not.toBeNull();
    expect(detailBody).not.toBeNull();

    setScrollGeometry(railList, {
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 400,
    });
    setScrollGeometry(detailBody, {
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 400,
    });

    // Flush initial rAF so RailScrollSliders mount their scrollbars (visible: false -> true)
    flushRaf();

    const railTrack = container.querySelector(
      '[role="scrollbar"][aria-controls="detail-rail-list"]',
    ) as HTMLDivElement;
    const detailTrack = container.querySelector(
      '[role="scrollbar"][aria-controls="detail-body-scroll"]',
    ) as HTMLDivElement;
    expect(railTrack).not.toBeNull();
    expect(detailTrack).not.toBeNull();
    expect(railList.getAttribute("data-fade-top")).toBe("false");
    expect(railList.getAttribute("data-fade-bottom")).toBe("true");
    expect(railTrack.getAttribute("aria-valuenow")).toBe("0");

    // Reset render counters after split-pane is settled
    const settledFeedCommits = feedCommits;
    cardRenderLog.length = 0;

    // Fire multiple scroll events within one frame on both containers to verify rAF coalescing
    const rafSpy = vi.mocked(window.requestAnimationFrame);
    const rafCallsBefore = rafSpy.mock.calls.length;

    act(() => {
      railList.scrollTop = 100;
      railList.dispatchEvent(new Event("scroll"));
      railList.scrollTop = 200;
      railList.dispatchEvent(new Event("scroll"));
      railList.scrollTop = 300;
      railList.dispatchEvent(new Event("scroll"));

      detailBody.scrollTop = 400;
      detailBody.dispatchEvent(new Event("scroll"));
      detailBody.scrollTop = 800;
      detailBody.dispatchEvent(new Event("scroll"));
    });

    // Exactly 1 rAF per slider (2 total), despite 5 scroll events
    expect(rafSpy.mock.calls.length - rafCallsBefore).toBe(2);

    flushRaf();

    // Zero React re-renders of AxiosPatchFeed or AxiosStoryItem during scroll!
    expect(feedCommits).toBe(settledFeedCommits);
    expect(cardRenderLog).toHaveLength(0);

    // Imperative DOM attributes & thumb styles updated accurately
    expect(railList.getAttribute("data-fade-top")).toBe("true");
    expect(railList.getAttribute("data-fade-bottom")).toBe("true");
    expect(railTrack.getAttribute("aria-valuenow")).toBe("50");
    const railThumb = railTrack.querySelector(
      ".rail-slider-thumb",
    ) as HTMLDivElement;
    expect(railThumb.style.height).toBe("40%");
    expect(railThumb.style.top).toBe("30%");

    expect(detailBody.getAttribute("data-fade-top")).toBe("true");
    expect(detailBody.getAttribute("data-fade-bottom")).toBe("false");
    expect(detailTrack.getAttribute("aria-valuenow")).toBe("100");
    const detailThumb = detailTrack.querySelector(
      ".rail-slider-thumb",
    ) as HTMLDivElement;
    expect(detailThumb.style.top).toBe(`${100 - (400 / 1200) * 100}%`);

    // Hovering slim rail rows also causes zero React re-renders
    const slimRow = container.querySelector("#item-slim-item-2") as HTMLElement;
    act(() => {
      slimRow.dispatchEvent(
        new PointerEvent("pointerenter", {
          bubbles: true,
          pointerType: "mouse",
        }),
      );
      slimRow.dispatchEvent(
        new PointerEvent("pointerleave", {
          bubbles: true,
          pointerType: "mouse",
        }),
      );
    });
    expect(feedCommits).toBe(settledFeedCommits);
    expect(cardRenderLog).toHaveLength(0);
  });

  it("re-renders only previously active and newly active AxiosStoryItem cards when selecting a different item", () => {
    const patch = makePatch(10);
    act(() => {
      root.render(<AxiosPatchFeed
            patch={patch}
            detailDataUrl="/patch-data/test-build/1.2.422-live.json"
          />);
    });

    // Open split-pane with item-0 active
    act(() => {
      (
        container.querySelector(
          "#item-item-0 button.card-open-trigger",
        ) as HTMLElement
      ).click();
    });
    flushRaf();

    // Clear render log after initial split-pane render
    cardRenderLog.length = 0;

    // Select item-3 in the slim rail
    act(() => {
      (container.querySelector("#item-slim-item-3") as HTMLElement).click();
    });

    // Only item-0 (was active) and item-3 (now active) should re-render out of 10 cards
    expect(cardRenderLog).toEqual(["item-0", "item-3"]);
  });

  it("updates scrollTop and data-dragging on slider thumb drag without re-rendering cards", () => {
    const patch = makePatch(10);
    act(() => {
      root.render(<AxiosPatchFeed
            patch={patch}
            detailDataUrl="/patch-data/test-build/1.2.422-live.json"
          />);
    });

    act(() => {
      (
        container.querySelector(
          "#item-item-0 button.card-open-trigger",
        ) as HTMLElement
      ).click();
    });

    const railList = container.querySelector("#detail-rail-list") as HTMLDivElement;
    setScrollGeometry(railList, {
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 400,
    });
    flushRaf();

    const railTrack = container.querySelector(
      '[role="scrollbar"][aria-controls="detail-rail-list"]',
    ) as HTMLDivElement;
    expect(railTrack).not.toBeNull();
    vi.spyOn(railTrack, "getBoundingClientRect").mockReturnValue({
      top: 0,
      left: 0,
      bottom: 400,
      right: 12,
      width: 12,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    railTrack.setPointerCapture = vi.fn();
    railTrack.hasPointerCapture = vi.fn().mockReturnValue(true);
    railTrack.releasePointerCapture = vi.fn();

    cardRenderLog.length = 0;

    act(() => {
      railTrack.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          clientY: 200,
          pointerId: 1,
        }),
      );
    });
    expect(railTrack.getAttribute("data-dragging")).toBe("true");
    expect(railList.scrollTop).toBe(300);

    flushRaf();
    expect(railTrack.getAttribute("aria-valuenow")).toBe("50");

    act(() => {
      railTrack.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          clientY: 200,
          pointerId: 1,
        }),
      );
    });
    expect(railTrack.getAttribute("data-dragging")).toBe("false");
    expect(cardRenderLog).toHaveLength(0);
  });

  it("cancels pending animation frames safely on unmount", () => {
    const patch = makePatch(5);
    act(() => {
      root.render(<AxiosPatchFeed
            patch={patch}
            detailDataUrl="/patch-data/test-build/1.2.422-live.json"
          />);
    });

    act(() => {
      (
        container.querySelector(
          "#item-item-0 button.card-open-trigger",
        ) as HTMLElement
      ).click();
    });

    // Pending rAFs from RailScrollSlider mount have not flushed yet
    const pendingBeforeUnmount = Array.from(rafQueue.keys());
    expect(pendingBeforeUnmount.length).toBeGreaterThan(0);

    act(() => {
      root.unmount();
    });

    for (const id of pendingBeforeUnmount) {
      expect(cancelledRafIds).toContain(id);
    }
  });
});
