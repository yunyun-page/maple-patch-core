import { describe, expect, it } from "vitest";
import {
  VIEW_STATE_STORAGE_KEY,
  VIEW_STATE_TTL_MS,
  consumeFeedViewState,
  saveFeedViewState,
  type StorageLike,
} from "@/lib/viewStateRestore";
import {
  CACHE_BUST_PARAM,
  buildCacheBustUrl,
  stripCacheBustParam,
} from "@/scripts/updatePoller";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("updatePoller cache-bust URL helpers", () => {
  it("appends _v query param while preserving existing params and hash", () => {
    expect(
      buildCacheBustUrl("https://maplepatch.yunyun.page/", "abc123"),
    ).toBe(`https://maplepatch.yunyun.page/?${CACHE_BUST_PARAM}=abc123`);

    expect(
      buildCacheBustUrl(
        "https://maplepatch.yunyun.page/patches/1.2.209-test?foo=1#top",
        "def456",
      ),
    ).toBe(
      `https://maplepatch.yunyun.page/patches/1.2.209-test?foo=1&${CACHE_BUST_PARAM}=def456#top`,
    );
  });

  it("strips _v query param and returns null when absent", () => {
    expect(
      stripCacheBustParam(
        `https://maplepatch.yunyun.page/patches/1.2.209-test?${CACHE_BUST_PARAM}=abc123`,
      ),
    ).toBe("/patches/1.2.209-test");

    expect(
      stripCacheBustParam(
        `https://maplepatch.yunyun.page/patches/1.2.209-test?foo=1&${CACHE_BUST_PARAM}=abc123#sec`,
      ),
    ).toBe("/patches/1.2.209-test?foo=1#sec");

    expect(
      stripCacheBustParam("https://maplepatch.yunyun.page/patches/1.2.209-test"),
    ).toBeNull();
  });
});

describe("viewStateRestore sessionStorage helpers", () => {
  it("round-trips saved view state and consumes it once", () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    saveFeedViewState(
      {
        patchId: "1.2.209-test",
        expandedItemId: "mechanic-remaster",
        overviewOpen: false,
        category: "balance",
        query: "메카닉",
        scrollY: 420,
        detailScrollTop: 180,
      },
      storage,
      t0,
    );

    const restored = consumeFeedViewState("1.2.209-test", storage, t0 + 5_000);
    expect(restored).toEqual({
      patchId: "1.2.209-test",
      expandedItemId: "mechanic-remaster",
      overviewOpen: false,
      category: "balance",
      query: "메카닉",
      scrollY: 420,
      detailScrollTop: 180,
      savedAt: t0,
    });

    // Second consume returns null (single-use)
    expect(consumeFeedViewState("1.2.209-test", storage, t0 + 5_000)).toBeNull();
  });

  it("rejects state for a different patchId or expired TTL", () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    saveFeedViewState(
      {
        patchId: "1.2.421-live",
        expandedItemId: "item-1",
        overviewOpen: false,
        category: "all",
        query: "",
        scrollY: 0,
        detailScrollTop: 0,
      },
      storage,
      t0,
    );
    expect(consumeFeedViewState("1.2.209-test", storage, t0 + 1_000)).toBeNull();

    saveFeedViewState(
      {
        patchId: "1.2.209-test",
        expandedItemId: "item-1",
        overviewOpen: false,
        category: "all",
        query: "",
        scrollY: 0,
        detailScrollTop: 0,
      },
      storage,
      t0,
    );
    expect(
      consumeFeedViewState(
        "1.2.209-test",
        storage,
        t0 + VIEW_STATE_TTL_MS + 1,
      ),
    ).toBeNull();
  });

  it("handles corrupt JSON gracefully without throwing", () => {
    const storage = createMemoryStorage();
    storage.setItem(VIEW_STATE_STORAGE_KEY, "{not-valid-json");
    expect(consumeFeedViewState("1.2.209-test", storage)).toBeNull();
    expect(storage.getItem(VIEW_STATE_STORAGE_KEY)).toBeNull();
  });

  it("round-trips active personaGroup, job, and impact filters", () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    saveFeedViewState(
      {
        patchId: "1.2.421-live",
        expandedItemId: null,
        overviewOpen: false,
        category: "balance",
        query: "",
        personaGroup: "job_specific",
        job: "아델",
        impact: "nerf",
        scrollY: 120,
        detailScrollTop: 0,
      },
      storage,
      t0,
    );

    const restored = consumeFeedViewState("1.2.421-live", storage, t0 + 1_000);
    expect(restored).toEqual({
      patchId: "1.2.421-live",
      expandedItemId: null,
      overviewOpen: false,
      category: "balance",
      query: "",
      personaGroup: "job_specific",
      job: "아델",
      impact: "nerf",
      scrollY: 120,
      detailScrollTop: 0,
      savedAt: t0,
    });
  });
});
