import { CATEGORY_FILTER_ORDER } from "@/lib/labels";
import { tokenizeSearchQuery } from "@/algorithms/search";
import type { Category } from "@/lib/schema";
import type { SavedFeedViewState, StorageLike } from "@/lib/viewStateRestore";

export type CategoryFilter = Category | "all" | "revised";

export const DEFAULT_CATEGORY_STORAGE_KEY = "maple_patch_default_category_v1";
export const FEED_PARAM_CATEGORY = "category";
export const FEED_PARAM_QUERY = "q";
export const FEED_PARAM_ITEM = "item";
export const FEED_VIEW_STATE_CHANGE_EVENT = "maple:feed-view-state-change";

export const VALID_CATEGORY_FILTERS: ReadonlySet<string> = new Set<string>([
  "all",
  "revised",
  ...CATEGORY_FILTER_ORDER.map((c) => c.id),
]);

export interface FeedUrlState {
  category: CategoryFilter;
  query: string;
  expandedItemId: string | null;
}

export interface FeedFilterState {
  category: CategoryFilter;
  query: string;
}

export interface ParsedFeedUrlParams {
  hasFeedParams: boolean;
  hasCategoryParam: boolean;
  category: string | null;
  query: string;
  itemId: string | null;
}

export type InitialFeedStateSource = "snapshot" | "url" | "storage" | "default";

export interface ResolvedInitialFeedState {
  source: InitialFeedStateSource;
  category: CategoryFilter;
  query: string;
  expandedItemId: string | null;
  overviewOpen: boolean;
  scrollY: number;
  detailScrollTop: number;
}

export interface ResolveInitialFeedStateInput {
  savedSnapshot: SavedFeedViewState | null;
  search: string;
  storedDefaultCategory: string | null;
  categoryCounts: Record<CategoryFilter, number>;
  hasItem: (itemId: string) => boolean;
  itemSurvivesFilter: (
    itemId: string,
    category: CategoryFilter,
    query: string,
  ) => boolean;
}

function getDefaultLocalStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function isValidCategoryFilter(
  value: string | null | undefined,
): value is CategoryFilter {
  return typeof value === "string" && VALID_CATEGORY_FILTERS.has(value);
}

/**
 * Validates a raw category string against known category IDs and ensures the
 * target patch actually has items in that category; otherwise falls back to "all".
 */
export function resolveEffectiveCategory(
  rawCategory: string | null | undefined,
  categoryCounts: Record<CategoryFilter, number>,
): CategoryFilter {
  if (!isValidCategoryFilter(rawCategory)) return "all";
  if (rawCategory === "all") return "all";
  return (categoryCounts[rawCategory] ?? 0) > 0 ? rawCategory : "all";
}

export function getSavedDefaultCategory(
  storage: StorageLike | null = getDefaultLocalStorage(),
): CategoryFilter | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(DEFAULT_CATEGORY_STORAGE_KEY);
    return isValidCategoryFilter(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function saveDefaultCategory(
  category: CategoryFilter,
  storage: StorageLike | null = getDefaultLocalStorage(),
): void {
  if (!storage) return;
  try {
    if (category === "all") {
      storage.removeItem(DEFAULT_CATEGORY_STORAGE_KEY);
    } else {
      storage.setItem(DEFAULT_CATEGORY_STORAGE_KEY, category);
    }
  } catch {
    // localStorage unavailable (private browsing / quota) — degrade to URL-only state.
  }
}

export function parseFeedUrlParams(search: string): ParsedFeedUrlParams {
  const params = new URLSearchParams(search);
  const hasCategoryParam = params.has(FEED_PARAM_CATEGORY);
  const rawCategory = hasCategoryParam ? params.get(FEED_PARAM_CATEGORY) : null;
  const rawQuery = params.get(FEED_PARAM_QUERY) ?? "";
  const query = rawQuery.trim().length > 0 ? rawQuery : "";
  const rawItem = params.get(FEED_PARAM_ITEM);
  const itemId = rawItem && rawItem.trim().length > 0 ? rawItem.trim() : null;

  const hasFeedParams =
    hasCategoryParam || query.length > 0 || itemId !== null;

  return {
    hasFeedParams,
    hasCategoryParam,
    category: rawCategory,
    query,
    itemId,
  };
}

/**
 * Updates only feed query parameters (`category`, `q`, `item`) on the current
 * URL while preserving unrelated parameters (e.g. `_v` cache-bust, UTM tags)
 * and any hash fragment. Returns a relative `pathname + search + hash` string.
 */
export function buildFeedUrl(currentHref: string, state: FeedUrlState): string {
  const url = new URL(currentHref);

  if (state.category !== "all") {
    url.searchParams.set(FEED_PARAM_CATEGORY, state.category);
  } else {
    url.searchParams.delete(FEED_PARAM_CATEGORY);
  }

  const trimmedQuery = state.query.trim();
  if (trimmedQuery.length > 0) {
    url.searchParams.set(FEED_PARAM_QUERY, trimmedQuery);
  } else {
    url.searchParams.delete(FEED_PARAM_QUERY);
  }

  if (state.expandedItemId && state.expandedItemId.length > 0) {
    url.searchParams.set(FEED_PARAM_ITEM, state.expandedItemId);
  } else {
    url.searchParams.delete(FEED_PARAM_ITEM);
  }

  return url.pathname + url.search + url.hash;
}

/**
 * Builds a patch navigation href carrying active `category` and `q` parameters
 * to the destination patch while dropping patch-specific `item` selections and
 * temporary parameters like `_v`.
 */
export function buildPatchNavigationHref(
  targetPath: string,
  state: FeedFilterState,
): string {
  const params = new URLSearchParams();
  if (state.category !== "all") {
    params.set(FEED_PARAM_CATEGORY, state.category);
  }
  const trimmedQuery = state.query.trim();
  if (trimmedQuery.length > 0) {
    params.set(FEED_PARAM_QUERY, trimmedQuery);
  }
  const qs = params.toString();
  return qs ? `${targetPath}?${qs}` : targetPath;
}

/**
 * Extracts valid `category` and `q` parameters from a URL search string and
 * builds a patch navigation href for `targetPath` (dropping `item` and `_v`).
 */
export function buildPatchNavigationHrefFromSearch(
  targetPath: string,
  search: string,
): string {
  const parsed = parseFeedUrlParams(search);
  const category: CategoryFilter = isValidCategoryFilter(parsed.category)
    ? parsed.category
    : "all";
  return buildPatchNavigationHref(targetPath, {
    category,
    query: parsed.query,
  });
}

/**
 * Synchronizes feed view state into the browser address bar using
 * `history.replaceState` (preserving existing `history.state` for mobile modal
 * Back navigation and unrelated query parameters like `_v`), and notifies
 * header patch navigation links of the active filter state.
 */
export function syncFeedUrl(state: FeedUrlState): void {
  if (typeof window === "undefined") return;
  try {
    const nextUrl = buildFeedUrl(window.location.href, state);
    const currentUrl =
      window.location.pathname + window.location.search + window.location.hash;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(window.history.state, "", nextUrl);
    }
  } catch {
    // history.replaceState unavailable or throttled — ignore silently.
  }

  try {
    window.dispatchEvent(
      new CustomEvent<FeedFilterState>(FEED_VIEW_STATE_CHANGE_EVENT, {
        detail: {
          category: state.category,
          query: state.query,
        },
      }),
    );
  } catch {
    // Ignore CustomEvent dispatch failures in restricted environments.
  }
}

/**
 * Resolves initial feed state on client mount in strict priority order:
 * 1. Forced-reload snapshot (`sessionStorage`)
 * 2. URL query parameters (`category`, `q`, `item`)
 * 3. Saved `localStorage` default category
 * 4. Unfiltered defaults (`category: "all"`, `query: ""`)
 */
export function resolveInitialFeedState(
  input: ResolveInitialFeedStateInput,
): ResolvedInitialFeedState {
  const {
    savedSnapshot,
    search,
    storedDefaultCategory,
    categoryCounts,
    hasItem,
    itemSurvivesFilter,
  } = input;

  // 1. Forced-reload snapshot takes highest precedence (preserves scroll & detail panel).
  if (savedSnapshot) {
    const validCategory = resolveEffectiveCategory(
      savedSnapshot.category,
      categoryCounts,
    );
    const restoredQuery = savedSnapshot.query;

    if (
      savedSnapshot.overviewOpen &&
      validCategory === "all" &&
      tokenizeSearchQuery(restoredQuery).length === 0
    ) {
      return {
        source: "snapshot",
        category: "all",
        query: "",
        expandedItemId: null,
        overviewOpen: true,
        scrollY: 0,
        detailScrollTop: savedSnapshot.detailScrollTop,
      };
    }

    if (savedSnapshot.expandedItemId && hasItem(savedSnapshot.expandedItemId)) {
      const survives = itemSurvivesFilter(
        savedSnapshot.expandedItemId,
        validCategory,
        restoredQuery,
      );
      return {
        source: "snapshot",
        category: survives ? validCategory : "all",
        query: survives ? restoredQuery : "",
        expandedItemId: savedSnapshot.expandedItemId,
        overviewOpen: false,
        scrollY: 0,
        detailScrollTop: savedSnapshot.detailScrollTop,
      };
    }

    return {
      source: "snapshot",
      category: validCategory,
      query: restoredQuery,
      expandedItemId: null,
      overviewOpen: false,
      scrollY: savedSnapshot.scrollY,
      detailScrollTop: 0,
    };
  }

  // 2. URL query parameters take second precedence (shared/bookmarked links override localStorage).
  const parsedUrl = parseFeedUrlParams(search);
  if (parsedUrl.hasFeedParams) {
    const validCategory = resolveEffectiveCategory(
      parsedUrl.category,
      categoryCounts,
    );
    const urlQuery = parsedUrl.query;

    if (parsedUrl.itemId && hasItem(parsedUrl.itemId)) {
      const survives = itemSurvivesFilter(
        parsedUrl.itemId,
        validCategory,
        urlQuery,
      );
      return {
        source: "url",
        category: survives ? validCategory : "all",
        query: survives ? urlQuery : "",
        expandedItemId: parsedUrl.itemId,
        overviewOpen: false,
        scrollY: 0,
        detailScrollTop: 0,
      };
    }

    return {
      source: "url",
      category: validCategory,
      query: urlQuery,
      expandedItemId: null,
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 0,
    };
  }

  // 3. Saved localStorage default category takes third precedence.
  const effectiveStoredCategory = resolveEffectiveCategory(
    storedDefaultCategory,
    categoryCounts,
  );
  if (effectiveStoredCategory !== "all") {
    return {
      source: "storage",
      category: effectiveStoredCategory,
      query: "",
      expandedItemId: null,
      overviewOpen: false,
      scrollY: 0,
      detailScrollTop: 0,
    };
  }

  // 4. Unfiltered defaults last.
  return {
    source: "default",
    category: "all",
    query: "",
    expandedItemId: null,
    overviewOpen: false,
    scrollY: 0,
    detailScrollTop: 0,
  };
}
