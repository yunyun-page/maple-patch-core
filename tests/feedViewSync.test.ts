import { describe, expect, it } from "vitest";
import {
  DEFAULT_CATEGORY_STORAGE_KEY,
  buildFeedUrl,
  buildPatchNavigationHref,
  buildPatchNavigationHrefFromSearch,
  getSavedDefaultCategory,
  parseFeedUrlParams,
  resolveEffectiveCategory,
  resolveInitialFeedState,
  saveDefaultCategory,
  type CategoryFilter,
} from "@/lib/feedViewSync";
import type { SavedFeedViewState, StorageLike } from "@/lib/viewStateRestore";
import {
  CACHE_BUST_PARAM,
  buildCacheBustUrl,
  stripCacheBustParam,
} from "@/scripts/updatePoller";

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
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

function createThrowingStorage(): StorageLike {
  return {
    getItem: () => {
      throw new Error("SecurityError: storage disabled");
    },
    setItem: () => {
      throw new Error("SecurityError: storage disabled");
    },
    removeItem: () => {
      throw new Error("SecurityError: storage disabled");
    },
  };
}

function makeCounts(
  overrides: Partial<Record<CategoryFilter, number>> = {},
): Record<CategoryFilter, number> {
  return {
    all: 10,
    revised: 2,
    economy: 2,
    meso: 1,
    balance: 3,
    bugfix_impact: 1,
    qol: 2,
    reward: 1,
    cash: 0,
    bm: 2,
    event_routine: 1,
    cosmetic: 0,
    pcbang: 0,
    archive: 0,
    ...overrides,
  };
}

describe("feedViewSync URL serialization & parsing", () => {
  it("serializes active category, search query, and item while omitting defaults", () => {
    expect(
      buildFeedUrl("https://maplepatch.yunyun.page/", {
        category: "all",
        query: "",
        expandedItemId: null,
      }),
    ).toBe("/");

    expect(
      buildFeedUrl("https://maplepatch.yunyun.page/", {
        category: "balance",
        query: "  메카닉  ",
        expandedItemId: "mechanic-remaster",
      }),
    ).toBe("/?category=balance&q=%EB%A9%94%EC%B9%B4%EB%8B%89&item=mechanic-remaster");

    // Whitespace-only query is omitted from URL
    expect(
      buildFeedUrl("https://maplepatch.yunyun.page/?category=balance&q=old&item=x", {
        category: "all",
        query: "   ",
        expandedItemId: null,
      }),
    ).toBe("/");
  });

  it("preserves unrelated query params (including _v cache-bust) and hash", () => {
    expect(
      buildFeedUrl(
        `https://maplepatch.yunyun.page/patches/1.2.421-live?utm_source=guild&${CACHE_BUST_PARAM}=build99#section`,
        {
          category: "bm",
          query: "큐브",
          expandedItemId: "cube-pack",
        },
      ),
    ).toBe(
      `/patches/1.2.421-live?utm_source=guild&${CACHE_BUST_PARAM}=build99&category=bm&q=%ED%81%90%EB%B8%8C&item=cube-pack#section`,
    );
  });

  it("is compatible with updatePoller _v cache-bust round-trip", () => {
    const filteredUrl =
      "https://maplepatch.yunyun.page" +
      buildFeedUrl("https://maplepatch.yunyun.page/patches/1.2.421-live", {
        category: "balance",
        query: "아델",
        expandedItemId: "adele-patch",
      });

    const busted = buildCacheBustUrl(filteredUrl, "sha2026");
    expect(busted).toContain(`${CACHE_BUST_PARAM}=sha2026`);
    expect(busted).toContain("category=balance");
    expect(busted).toContain("item=adele-patch");

    const cleaned = stripCacheBustParam(busted);
    expect(cleaned).toBe(
      "/patches/1.2.421-live?category=balance&q=%EC%95%84%EB%8D%B8&item=adele-patch",
    );
  });

  it("builds patch navigation links carrying category and q while dropping item and _v", () => {
    expect(
      buildPatchNavigationHref("/patches/1.2.209-test", {
        category: "balance",
        query: "메카닉",
      }),
    ).toBe("/patches/1.2.209-test?category=balance&q=%EB%A9%94%EC%B9%B4%EB%8B%89");

    expect(
      buildPatchNavigationHref("/patches/1.2.209-test", {
        category: "all",
        query: "   ",
      }),
    ).toBe("/patches/1.2.209-test");

    expect(
      buildPatchNavigationHrefFromSearch(
        "/patches/1.2.209-test",
        `?category=bm&q=%EC%BA%90%EC%8B%9C&item=live-only-item&${CACHE_BUST_PARAM}=abc`,
      ),
    ).toBe("/patches/1.2.209-test?category=bm&q=%EC%BA%90%EC%8B%9C");

    // Unknown category in search is dropped on cross-patch link
    expect(
      buildPatchNavigationHrefFromSearch(
        "/patches/1.2.209-test",
        "?category=bogus&q=%EB%B3%B4%EC%8A%A4&item=x",
      ),
    ).toBe("/patches/1.2.209-test?q=%EB%B3%B4%EC%8A%A4");
  });

  it("detects presence of feed params accurately (ignoring _v and utm params)", () => {
    expect(parseFeedUrlParams(`?${CACHE_BUST_PARAM}=abc123&utm_source=x`)).toEqual({
      hasFeedParams: false,
      hasCategoryParam: false,
      category: null,
      query: "",
      itemId: null,
    });

    expect(parseFeedUrlParams("?category=all")).toEqual({
      hasFeedParams: true,
      hasCategoryParam: true,
      category: "all",
      query: "",
      itemId: null,
    });

    expect(parseFeedUrlParams("?q=%EC%B9%BC%EB%A1%9C%EC%8A%A4")).toEqual({
      hasFeedParams: true,
      hasCategoryParam: false,
      category: null,
      query: "칼로스",
      itemId: null,
    });
  });
});

describe("feedViewSync localStorage default helpers", () => {
  it("saves, reads, and clears default category safely", () => {
    const storage = createMemoryStorage();
    expect(getSavedDefaultCategory(storage)).toBeNull();

    saveDefaultCategory("cosmetic", storage);
    expect(storage.getItem(DEFAULT_CATEGORY_STORAGE_KEY)).toBe("cosmetic");
    expect(getSavedDefaultCategory(storage)).toBe("cosmetic");

    saveDefaultCategory("all", storage);
    expect(storage.getItem(DEFAULT_CATEGORY_STORAGE_KEY)).toBeNull();
    expect(getSavedDefaultCategory(storage)).toBeNull();
  });

  it("ignores unknown stored category values without throwing", () => {
    const storage = createMemoryStorage({
      [DEFAULT_CATEGORY_STORAGE_KEY]: "deprecated_category",
    });
    expect(getSavedDefaultCategory(storage)).toBeNull();
  });

  it("degrades gracefully when storage is disabled or throws (private browsing)", () => {
    const broken = createThrowingStorage();
    expect(() => saveDefaultCategory("balance", broken)).not.toThrow();
    expect(getSavedDefaultCategory(broken)).toBeNull();
    expect(() => saveDefaultCategory("balance", null)).not.toThrow();
    expect(getSavedDefaultCategory(null)).toBeNull();
  });
});

describe("feedViewSync initial state precedence", () => {
  const counts = makeCounts();
  const validItems = new Set(["item-balance-1", "item-bm-1", "item-qol-1"]);
  const itemCategoryMap: Record<string, CategoryFilter> = {
    "item-balance-1": "balance",
    "item-bm-1": "bm",
    "item-qol-1": "qol",
  };
  const hasItem = (id: string) => validItems.has(id);
  const itemSurvivesFilter = (
    id: string,
    cat: CategoryFilter,
    _query: string,
  ) => cat === "all" || itemCategoryMap[id] === cat;

  it("1. forced-reload snapshot overrides URL query params and localStorage default", () => {
    const snapshot: SavedFeedViewState = {
      patchId: "1.2.421-live",
      expandedItemId: "item-qol-1",
      overviewOpen: false,
      category: "qol",
      query: "편의",
      scrollY: 0,
      detailScrollTop: 240,
      savedAt: 1_700_000_000_000,
    };

    const resolved = resolveInitialFeedState({
      savedSnapshot: snapshot,
      search: "?category=bm&q=큐브&item=item-bm-1",
      storedDefaultCategory: "balance",
      categoryCounts: counts,
      hasItem,
      itemSurvivesFilter,
    });

    expect(resolved).toEqual({
      source: "snapshot",
      category: "qol",
      query: "편의",
      expandedItemId: "item-qol-1",
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 240,
    });
  });

  it("1b. forced-reload snapshot preserves overviewOpen and scrollY", () => {
    const overviewSnapshot: SavedFeedViewState = {
      patchId: "1.2.421-live",
      expandedItemId: null,
      overviewOpen: true,
      category: "all",
      query: "",
      scrollY: 0,
      detailScrollTop: 120,
      savedAt: 1_700_000_000_000,
    };

    expect(
      resolveInitialFeedState({
        savedSnapshot: overviewSnapshot,
        search: "?category=bm",
        storedDefaultCategory: "balance",
        categoryCounts: counts,
        hasItem,
        itemSurvivesFilter,
      }),
    ).toEqual({
      source: "snapshot",
      category: "all",
      query: "",
      expandedItemId: null,
      overviewOpen: true,
      scrollY: 0,
      detailScrollTop: 120,
    });

    const scrollSnapshot: SavedFeedViewState = {
      patchId: "1.2.421-live",
      expandedItemId: null,
      overviewOpen: false,
      category: "balance",
      query: "",
      scrollY: 640,
      detailScrollTop: 0,
      savedAt: 1_700_000_000_000,
    };

    expect(
      resolveInitialFeedState({
        savedSnapshot: scrollSnapshot,
        search: "",
        storedDefaultCategory: "bm",
        categoryCounts: counts,
        hasItem,
        itemSurvivesFilter,
      }),
    ).toEqual({
      source: "snapshot",
      category: "balance",
      query: "",
      expandedItemId: null,
      overviewOpen: false,
      scrollY: 640,
      detailScrollTop: 0,
    });
  });

  it("2. URL query parameters override localStorage default without mutating storage", () => {
    const storage = createMemoryStorage({
      [DEFAULT_CATEGORY_STORAGE_KEY]: "balance",
    });

    const resolved = resolveInitialFeedState({
      savedSnapshot: null,
      search: "?category=bm&q=%ED%81%90%EB%B8%8C&item=item-bm-1",
      storedDefaultCategory: getSavedDefaultCategory(storage),
      categoryCounts: counts,
      hasItem,
      itemSurvivesFilter,
    });

    expect(resolved).toEqual({
      source: "url",
      category: "bm",
      query: "큐브",
      expandedItemId: "item-bm-1",
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 0,
    });
    // Recipient's localStorage preference remains untouched
    expect(storage.getItem(DEFAULT_CATEGORY_STORAGE_KEY)).toBe("balance");
  });

  it("2b. URL with only q or explicit category=all overrides localStorage default", () => {
    expect(
      resolveInitialFeedState({
        savedSnapshot: null,
        search: "?q=%EC%B9%BC%EB%A1%9C%EC%8A%A4",
        storedDefaultCategory: "balance",
        categoryCounts: counts,
        hasItem,
        itemSurvivesFilter,
      }),
    ).toEqual({
      source: "url",
      category: "all",
      query: "칼로스",
      expandedItemId: null,
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 0,
    });

    expect(
      resolveInitialFeedState({
        savedSnapshot: null,
        search: "?category=all",
        storedDefaultCategory: "balance",
        categoryCounts: counts,
        hasItem,
        itemSurvivesFilter,
      }),
    ).toEqual({
      source: "url",
      category: "all",
      query: "",
      expandedItemId: null,
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 0,
    });
  });

  it("3. saved localStorage default applies on bare URL or when only _v is present", () => {
    const resolved = resolveInitialFeedState({
      savedSnapshot: null,
      search: `?${CACHE_BUST_PARAM}=build42`,
      storedDefaultCategory: "balance",
      categoryCounts: counts,
      hasItem,
      itemSurvivesFilter,
    });

    expect(resolved).toEqual({
      source: "storage",
      category: "balance",
      query: "",
      expandedItemId: null,
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 0,
    });
  });

  it("4. falls back to unfiltered defaults when nothing is set", () => {
    expect(
      resolveInitialFeedState({
        savedSnapshot: null,
        search: "",
        storedDefaultCategory: null,
        categoryCounts: counts,
        hasItem,
        itemSurvivesFilter,
      }),
    ).toEqual({
      source: "default",
      category: "all",
      query: "",
      expandedItemId: null,
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 0,
    });
  });

  it("falls back unknown or zero-count categories to 'all' without erasing localStorage", () => {
    const storage = createMemoryStorage({
      [DEFAULT_CATEGORY_STORAGE_KEY]: "cosmetic", // count is 0 in counts
    });

    // Zero-count stored category falls back to "all"
    const fromEmptyStorage = resolveInitialFeedState({
      savedSnapshot: null,
      search: "",
      storedDefaultCategory: getSavedDefaultCategory(storage),
      categoryCounts: counts,
      hasItem,
      itemSurvivesFilter,
    });
    expect(fromEmptyStorage.category).toBe("all");
    expect(fromEmptyStorage.source).toBe("default");
    // Saved preference is NOT erased
    expect(storage.getItem(DEFAULT_CATEGORY_STORAGE_KEY)).toBe("cosmetic");

    // Unknown or zero-count URL category falls back to "all" (does not leak localStorage)
    const fromInvalidUrl = resolveInitialFeedState({
      savedSnapshot: null,
      search: "?category=nonexistent",
      storedDefaultCategory: "balance",
      categoryCounts: counts,
      hasItem,
      itemSurvivesFilter,
    });
    expect(fromInvalidUrl.source).toBe("url");
    expect(fromInvalidUrl.category).toBe("all");

    expect(resolveEffectiveCategory("cosmetic", counts)).toBe("all");
    expect(resolveEffectiveCategory("unknown", counts)).toBe("all");
    expect(resolveEffectiveCategory("balance", counts)).toBe("balance");
  });

  it("handles unknown item IDs and cross-category item links safely", () => {
    // Unknown item ID is ignored while preserving category & query
    expect(
      resolveInitialFeedState({
        savedSnapshot: null,
        search: "?category=balance&q=%EB%A9%94%EC%B9%B4%EB%8B%89&item=missing-item",
        storedDefaultCategory: null,
        categoryCounts: counts,
        hasItem,
        itemSurvivesFilter,
      }),
    ).toEqual({
      source: "url",
      category: "balance",
      query: "메카닉",
      expandedItemId: null,
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 0,
    });

    // Item exists in patch but not under requested category -> opens item under "all"
    expect(
      resolveInitialFeedState({
        savedSnapshot: null,
        search: "?category=balance&item=item-bm-1",
        storedDefaultCategory: null,
        categoryCounts: counts,
        hasItem,
        itemSurvivesFilter,
      }),
    ).toEqual({
      source: "url",
      category: "all",
      query: "",
      expandedItemId: "item-bm-1",
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 0,
    });
  });
});
