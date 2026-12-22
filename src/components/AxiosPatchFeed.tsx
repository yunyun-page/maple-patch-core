import { LayoutGrid, PanelLeft, X } from "lucide-react";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LG_MEDIA_QUERY, useMediaQuery } from "@/hooks/useMediaQuery";
import { aggregatePatchPersonaImpacts } from "@/algorithms/personaImpact";
import {
  IMPACT_ORDER,
  PERSONA_GROUP_ORDER,
  computePersonaImpactFacets,
  filterByPersonaImpact,
  hasPersonaOrImpactFilter,
  splitJobLabels,
  type ImpactPolarity,
  type PersonaImpactFilter,
} from "@/algorithms/personaFilter";
import { rankPatchItems } from "@/algorithms/ranking";
import {
  buildSearchIndex,
  searchItems,
  tokenizeSearchQuery,
} from "@/algorithms/search";
import { resolveItemRevisionMap } from "@/algorithms/revisions";
import type { PatchLifecycleInfo } from "@/lib/patchCycle";
import {
  CATEGORY_LABEL,
  IMPACT_LABEL,
  revisionKindLabel,
  revisionToneClass,
} from "@/lib/labels";
import {
  summaryToSearchablePatch,
  type PatchFeedItem,
  type PatchFeedSummary,
} from "@/lib/feedSummary";
import { fetchFullPatch, getCachedFullPatch } from "@/lib/patchDetailLoader";
import {
  buildPatchNavigationHref,
  getSavedDefaultCategory,
  resolveInitialFeedState,
  saveDefaultCategory,
  syncFeedUrl,
} from "@/lib/feedViewSync";
import {
  DEFAULT_PLAYER_PROFILE_STATE,
  EMPTY_PLAYER_PROFILE,
  clearPlayerProfileState,
  hasActiveProfile,
  loadPlayerProfileState,
  savePlayerProfileState,
  type PlayerProfile,
  type StoredPlayerProfileState,
} from "@/lib/playerProfile";
import {
  BEFORE_UPDATE_RELOAD_EVENT,
  consumeFeedViewState,
  saveFeedViewState,
} from "@/lib/viewStateRestore";
import { syncRailStickyOffset } from "@/lib/railStickyOffset";
import type {
  PatchIndexEntry,
  PatchSummary,
  PersonaGroup,
} from "@/lib/schema";
import { closeHeaderMenus } from "@/scripts/headerMenus";
import { AccessibleScrollPane } from "./AccessibleScrollPane";
import { AxiosStoryItem } from "./AxiosStoryItem";
import {
  CategoryFilterStrip,
  type CategoryFilter,
} from "./CategoryFilterStrip";
import { PatchOverviewCard } from "./PatchOverviewCard";
import { PatchSearchInput } from "./PatchSearchInput";
import { PersonaImpactFilterStrip } from "./PersonaImpactFilterStrip";
import { PlayerProfileBar } from "./PlayerProfileBar";
import type { ModalSlideData } from "./ModalDialogShell";
import { RailScrollSlider } from "./RailScrollSlider";

const LazyModalDialogShell = lazy(() =>
  import("./ModalDialogShell").then((m) => ({ default: m.ModalDialogShell })),
);

type DetailSlideBuilder =
  typeof import("./PatchDetailModal").buildPatchDetailSlide;
type OverviewSlideBuilder =
  typeof import("./PatchOverviewModal").buildPatchOverviewSlide;

let detailSlideBuilderPromise: Promise<DetailSlideBuilder> | null = null;
let overviewSlideBuilderPromise: Promise<OverviewSlideBuilder> | null = null;

function loadDetailSlideBuilder(): Promise<DetailSlideBuilder> {
  if (!detailSlideBuilderPromise) {
    detailSlideBuilderPromise = import("./PatchDetailModal")
      .then((m) => m.buildPatchDetailSlide)
      .catch((err) => {
        detailSlideBuilderPromise = null;
        throw err;
      });
  }
  return detailSlideBuilderPromise;
}

function loadOverviewSlideBuilder(): Promise<OverviewSlideBuilder> {
  if (!overviewSlideBuilderPromise) {
    overviewSlideBuilderPromise = import("./PatchOverviewModal")
      .then((m) => m.buildPatchOverviewSlide)
      .catch((err) => {
        overviewSlideBuilderPromise = null;
        throw err;
      });
  }
  return overviewSlideBuilderPromise;
}

type FeedSlide = { type: "overview" } | { type: "item"; id: string };
type FeedItem = PatchFeedItem;

interface AxiosPatchFeedProps {
  patch: PatchFeedSummary;
  detailDataUrl: string;
  lifecycle?: PatchLifecycleInfo;
  activeTestPatch?: PatchIndexEntry | null;
}

export interface SearchShortcutEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  target:
    | EventTarget
    | { tagName?: string; isContentEditable?: boolean }
    | null;
}

export function isSearchShortcutEvent(
  e: SearchShortcutEventLike,
  isMobileModalOpen: boolean,
): boolean {
  if (
    isMobileModalOpen ||
    e.isComposing ||
    !(e.ctrlKey || e.metaKey) ||
    e.altKey ||
    e.shiftKey ||
    e.key.toLowerCase() !== "k"
  ) {
    return false;
  }
  const target = e.target as {
    tagName?: string;
    isContentEditable?: boolean;
  } | null;
  if (
    target &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  ) {
    return false;
  }
  return true;
}

export function AxiosPatchFeed({
  patch,
  detailDataUrl,
  lifecycle,
  activeTestPatch,
}: AxiosPatchFeedProps) {
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [query, setQuery] = useState("");
  const hasQuery = useMemo(
    () => tokenizeSearchQuery(query).length > 0,
    [query],
  );
  const [searchActivated, setSearchActivated] = useState(false);
  const [personaGroup, setPersonaGroup] = useState<PersonaGroup | null>(null);
  const [job, setJob] = useState<string | null>(null);
  const [impact, setImpact] = useState<ImpactPolarity | null>(null);
  const personaImpactFilter = useMemo<PersonaImpactFilter>(
    () => ({ personaGroup, job, impact }),
    [personaGroup, job, impact],
  );
  const hasSecondaryFilter = hasPersonaOrImpactFilter(personaImpactFilter);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [profileState, setProfileState] = useState<StoredPlayerProfileState>(
    DEFAULT_PLAYER_PROFILE_STATE,
  );
  const [hasOpenedMobileModal, setHasOpenedMobileModal] = useState(false);
  const [fullPatch, setFullPatch] = useState<PatchSummary | null>(() =>
    getCachedFullPatch(detailDataUrl),
  );
  const [detailLoadStatus, setDetailLoadStatus] = useState<
    "idle" | "loading" | "error"
  >("idle");
  const [detailSlideBuilder, setDetailSlideBuilder] =
    useState<DetailSlideBuilder | null>(null);
  const [overviewSlideBuilder, setOverviewSlideBuilder] =
    useState<OverviewSlideBuilder | null>(null);
  const [hydratedPatchId, setHydratedPatchId] = useState<string | null>(null);
  const isDesktop = useMediaQuery(LG_MEDIA_QUERY);

  const detailScrollRef = useRef<HTMLDivElement>(null);
  const railScrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const suppressScrollRestoreRef = useRef(false);
  const slimRefs = useRef<Map<string, HTMLElement>>(new Map());
  const wasDesktopDetailOpenRef = useRef(false);
  const pendingDetailScrollTopRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const viewStateRef = useRef({
    patchId: patch.id,
    expandedItemId,
    overviewOpen,
    category,
    query,
    personaGroup,
    job,
    impact,
  });
  viewStateRef.current = {
    patchId: patch.id,
    expandedItemId,
    overviewOpen,
    category,
    query,
    personaGroup,
    job,
    impact,
  };

  const ensureFullPatch = useCallback(async () => {
    const cached = getCachedFullPatch(detailDataUrl);
    if (cached) {
      setFullPatch(cached);
      setDetailLoadStatus("idle");
      return cached;
    }
    setDetailLoadStatus("loading");
    try {
      const loaded = await fetchFullPatch(detailDataUrl, patch.id);
      if (mountedRef.current) {
        setFullPatch(loaded);
        setDetailLoadStatus("idle");
      }
      return loaded;
    } catch {
      if (mountedRef.current) {
        setDetailLoadStatus("error");
      }
      return null;
    }
  }, [detailDataUrl, patch.id]);

  const ensureDetailModules = useCallback(
    (target: "overview" | "item" | "both") => {
      if ((target === "item" || target === "both") && !detailSlideBuilder) {
        void loadDetailSlideBuilder()
          .then((builder) => {
            if (mountedRef.current) {
              setDetailSlideBuilder(() => builder);
            }
          })
          .catch(() => {
            if (mountedRef.current) {
              setDetailLoadStatus("error");
            }
          });
      }
      if (
        (target === "overview" || target === "both") &&
        !overviewSlideBuilder
      ) {
        void loadOverviewSlideBuilder()
          .then((builder) => {
            if (mountedRef.current) {
              setOverviewSlideBuilder(() => builder);
            }
          })
          .catch(() => {
            if (mountedRef.current) {
              setDetailLoadStatus("error");
            }
          });
      }
    },
    [detailSlideBuilder, overviewSlideBuilder],
  );

  const activateSearch = useCallback(() => {
    setSearchActivated(true);
    void ensureFullPatch();
  }, [ensureFullPatch]);

  const registerSlimElement = useCallback(
    (id: string, el: HTMLElement | null) => {
      if (el) slimRefs.current.set(id, el);
      else slimRefs.current.delete(id);
    },
    [],
  );

  const activeItemId =
    expandedItemId ?? (overviewOpen ? "__overview__" : null);

  // SSR-safe hydration of saved localStorage player profile.
  useEffect(() => {
    const loaded = loadPlayerProfileState();
    if (hasActiveProfile(loaded.profile)) {
      setProfileState(loaded);
    }
  }, []);

  const handleProfileChange = useCallback((nextProfile: PlayerProfile) => {
    const nextState: StoredPlayerProfileState = {
      profile: nextProfile,
      enabled: true,
    };
    setProfileState(nextState);
    savePlayerProfileState(nextState);
  }, []);

  const handleToggleProfileRanking = useCallback(() => {
    setProfileState((prev) => {
      const nextState: StoredPlayerProfileState = {
        ...prev,
        enabled: !prev.enabled,
      };
      savePlayerProfileState(nextState);
      return nextState;
    });
  }, []);

  const handleResetProfile = useCallback(() => {
    setProfileState({
      profile: { ...EMPTY_PLAYER_PROFILE, playStyles: [] },
      enabled: true,
    });
    clearPlayerProfileState();
  }, []);

  const activeProfile = useMemo(
    () =>
      profileState.enabled && hasActiveProfile(profileState.profile)
        ? profileState.profile
        : null,
    [profileState],
  );

  // When a player profile is active, lazily fetch full patch data so additive
  // persona ranking uses exact baseScore values.
  useEffect(() => {
    if (activeProfile && !fullPatch) {
      void ensureFullPatch();
    }
  }, [activeProfile, fullPatch, ensureFullPatch]);

  const fullBaseScoreMap = useMemo(() => {
    if (!fullPatch) return null;
    return new Map(fullPatch.items.map((item) => [item.id, item.baseScore]));
  }, [fullPatch]);

  // Items arrive pre-sorted by baseScore from projectPatchFeedSummary.
  // When a profile is active, apply bounded additive persona ranking using
  // exact baseScore values once fullPatch loads (or monotonic fallback order).
  const sortedAll = useMemo(() => {
    if (!activeProfile) return patch.items;
    return rankPatchItems(
      patch.items.map((item, idx) => ({
        item,
        baseScore:
          fullBaseScoreMap?.get(item.id) ?? Math.max(30, 95 - idx * 3),
        persona_impacts: item.persona_impacts,
      })),
      activeProfile,
    ).map((entry) => entry.item);
  }, [patch.items, activeProfile, fullBaseScoreMap]);

  const itemMap = useMemo(
    () => new Map(patch.items.map((item) => [item.id, item])),
    [patch.items],
  );

  const displayUpdatedAt = patch.updatedAt;
  const impactSummary = useMemo(
    () => aggregatePatchPersonaImpacts(patch.items),
    [patch.items],
  );
  const pinnedPolarityParts = useMemo(() => {
    const parts: Array<{ key: "nerf" | "mixed" | "buff" | "neutral"; count: number }> = [];
    if (impactSummary.totals.nerf > 0) {
      parts.push({ key: "nerf", count: impactSummary.totals.nerf });
    }
    if (impactSummary.totals.mixed > 0) {
      parts.push({ key: "mixed", count: impactSummary.totals.mixed });
    }
    if (impactSummary.totals.buff > 0) {
      parts.push({ key: "buff", count: impactSummary.totals.buff });
    }
    if (parts.length === 0 && impactSummary.totals.neutral > 0) {
      parts.push({ key: "neutral", count: impactSummary.totals.neutral });
    }
    return parts;
  }, [impactSummary]);

  const categoryCounts = useMemo<Record<CategoryFilter, number>>(() => {
    let revised = 0;
    const counts = {
      all: patch.items.length,
      revised: 0,
      economy: 0,
      meso: 0,
      balance: 0,
      bugfix_impact: 0,
      qol: 0,
      reward: 0,
      cash: 0,
      bm: 0,
      event_routine: 0,
      cosmetic: 0,
      pcbang: 0,
      archive: 0,
    } satisfies Record<CategoryFilter, number>;
    for (const item of patch.items) {
      if (item.revision) revised += 1;
      for (const cat of item.categories) {
        counts[cat] += 1;
      }
    }
    counts.revised = revised;
    return counts;
  }, [patch.items]);

  const fullSortedAll = useMemo(
    () => (fullPatch ? rankPatchItems(fullPatch.items, activeProfile) : null),
    [fullPatch, activeProfile],
  );

  const fullItemMap = useMemo(
    () =>
      fullSortedAll
        ? new Map(fullSortedAll.map((item) => [item.id, item]))
        : null,
    [fullSortedAll],
  );

  const fullRevisionMap = useMemo(
    () => (fullPatch ? resolveItemRevisionMap(fullPatch) : null),
    [fullPatch],
  );

  // Deferred search index: never built during initial hydration while query is empty.
  const searchIndex = useMemo(() => {
    if (!searchActivated && !hasQuery) return null;
    if (fullPatch && fullRevisionMap) {
      return buildSearchIndex(fullPatch, fullRevisionMap);
    }
    return buildSearchIndex(summaryToSearchablePatch(patch), new Map());
  }, [searchActivated, hasQuery, fullPatch, fullRevisionMap, patch]);

  const filterByCategory = useCallback(
    (next: CategoryFilter, items: readonly FeedItem[]) => {
      if (next === "all") return [...items];
      if (next === "revised") {
        return items.filter((item) => Boolean(item.revision));
      }
      return items.filter((item) => item.categories.includes(next));
    },
    [],
  );

  const filtered = useMemo(
    () => filterByCategory(category, sortedAll),
    [filterByCategory, sortedAll, category],
  );

  const searchedItems = useMemo(() => {
    if (!hasQuery || !searchIndex) return filtered;
    return searchItems(filtered, query, searchIndex);
  }, [filtered, query, hasQuery, searchIndex]);

  const visibleItems = useMemo(
    () => filterByPersonaImpact(searchedItems, personaImpactFilter),
    [searchedItems, personaImpactFilter],
  );

  const personaFacets = useMemo(
    () =>
      computePersonaImpactFacets(
        sortedAll,
        searchedItems,
        personaImpactFilter,
      ),
    [sortedAll, searchedItems, personaImpactFilter],
  );

  const slides = useMemo<FeedSlide[]>(() => {
    const itemSlides: FeedSlide[] = visibleItems.map((item) => ({
      type: "item",
      id: item.id,
    }));
    // Overview slide is part of the unfiltered "all" view only; while a
    // search or persona/impact filter is active the deck/list contains result items exclusively.
    if (category === "all" && !hasQuery && !hasSecondaryFilter) {
      return [{ type: "overview" }, ...itemSlides];
    }
    return itemSlides;
  }, [category, visibleItems, hasQuery, hasSecondaryFilter]);

  const currentSlideIndex = useMemo(() => {
    if (overviewOpen) {
      return slides.findIndex((s) => s.type === "overview");
    }
    if (expandedItemId) {
      return slides.findIndex(
        (s) => s.type === "item" && s.id === expandedItemId,
      );
    }
    return -1;
  }, [overviewOpen, expandedItemId, slides]);

  const isAnyModalOpen = currentSlideIndex >= 0;
  const isDesktopDetailOpen = isDesktop && isAnyModalOpen;
  const isMobileModalOpen = isAnyModalOpen && !isDesktop;

  // Trigger lazy fetches whenever a detail/overview view is open.
  useEffect(() => {
    if (!isAnyModalOpen) return;
    if (isMobileModalOpen) {
      setHasOpenedMobileModal(true);
      ensureDetailModules("both");
    } else if (overviewOpen) {
      ensureDetailModules("overview");
    } else if (expandedItemId) {
      ensureDetailModules("item");
    }
    if (!fullPatch) {
      void ensureFullPatch();
    }
  }, [
    isAnyModalOpen,
    isMobileModalOpen,
    overviewOpen,
    expandedItemId,
    fullPatch,
    ensureDetailModules,
    ensureFullPatch,
  ]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (isMobileModalOpen) {
      document.documentElement.setAttribute("data-modal-open", "true");
      closeHeaderMenus();
    } else {
      document.documentElement.removeAttribute("data-modal-open");
    }
    return () => {
      document.documentElement.removeAttribute("data-modal-open");
    };
  }, [isMobileModalOpen]);

  const goToSlide = useCallback(
    (idx: number) => {
      const target = slides[idx];
      if (!target) return;
      if (target.type === "overview") {
        setExpandedItemId(null);
        setOverviewOpen(true);
      } else {
        setOverviewOpen(false);
        setExpandedItemId(target.id);
      }
    },
    [slides],
  );

  const handleCloseModal = useCallback(() => {
    const closingOverview = overviewOpen;
    const closingItemId = expandedItemId;
    setOverviewOpen(false);
    setExpandedItemId(null);
    // Desktop pane: return focus to the originating grid trigger once it remounts.
    if (isDesktop && (closingOverview || closingItemId)) {
      window.requestAnimationFrame(() => {
        const container = closingOverview
          ? document.getElementById("patch-overview-open-btn")
          : closingItemId
            ? (document.getElementById(`item-${closingItemId}`) ??
              document.getElementById(`item-slim-${closingItemId}`))
            : null;
        const target =
          container instanceof HTMLButtonElement
            ? container
            : (container?.querySelector<HTMLButtonElement>(
                "button.card-open-trigger",
              ) ??
              null);
        const focusTarget = target ?? document.getElementById("main-content");
        focusTarget?.focus({ preventScroll: true });
      });
    }
  }, [overviewOpen, expandedItemId, isDesktop]);

  // Reconcile the desktop split-pane selection against a new candidate set
  // (shared by category and search changes): keep the current item when it
  // survives, otherwise jump to the first candidate, or clear on empty.
  const reconcileDesktopSelection = useCallback(
    (candidates: readonly FeedItem[]) => {
      if (!isDesktopDetailOpen) return;

      if (candidates.length === 0) {
        // Closing via filter/search: stay at the masthead instead of
        // restoring the pre-open scroll position.
        suppressScrollRestoreRef.current = true;
        setOverviewOpen(false);
        setExpandedItemId(null);
        return;
      }

      // Current item still present: keep it selected. (Overview has no
      // expandedItemId, so it falls through to the first item.)
      if (
        !overviewOpen &&
        expandedItemId &&
        candidates.some((item) => item.id === expandedItemId)
      ) {
        return;
      }

      // Otherwise jump to the first candidate. The slide key changes, so
      // the detail scroll-reset effect returns it to the top.
      setOverviewOpen(false);
      setExpandedItemId(candidates[0].id);
    },
    [isDesktopDetailOpen, overviewOpen, expandedItemId],
  );

  const computeVisibleItems = useCallback(
    (
      nextCategory: CategoryFilter,
      nextQuery: string,
      nextFilter: PersonaImpactFilter,
    ) => {
      const byCat = filterByCategory(nextCategory, sortedAll);
      const searched =
        tokenizeSearchQuery(nextQuery).length > 0
          ? searchItems(
              byCat,
              nextQuery,
              searchIndex ??
                buildSearchIndex(summaryToSearchablePatch(patch), new Map()),
            )
          : byCat;
      return filterByPersonaImpact(searched, nextFilter);
    },
    [filterByCategory, sortedAll, searchIndex, patch],
  );

  const handleCategoryChange = useCallback(
    (next: CategoryFilter) => {
      setCategory(next);
      saveDefaultCategory(next);

      // Idle (nothing selected) or mobile: category change only, as before.
      if (!isDesktopDetailOpen) return;

      reconcileDesktopSelection(
        computeVisibleItems(next, query, personaImpactFilter),
      );
    },
    [
      isDesktopDetailOpen,
      reconcileDesktopSelection,
      computeVisibleItems,
      query,
      personaImpactFilter,
    ],
  );

  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      setQuery(nextQuery);

      const nextHasQuery = tokenizeSearchQuery(nextQuery).length > 0;
      if (nextHasQuery) {
        activateSearch();
      }

      // Idle (nothing selected) or mobile: query change only, as before.
      if (!isDesktopDetailOpen) return;

      reconcileDesktopSelection(
        computeVisibleItems(category, nextQuery, personaImpactFilter),
      );
    },
    [
      activateSearch,
      isDesktopDetailOpen,
      category,
      computeVisibleItems,
      personaImpactFilter,
      reconcileDesktopSelection,
    ],
  );

  const handleToggleImpact = useCallback(
    (nextImpact: ImpactPolarity) => {
      const updatedImpact: ImpactPolarity | null =
        impact === nextImpact ? null : nextImpact;
      setImpact(updatedImpact);

      if (!isDesktopDetailOpen) return;

      reconcileDesktopSelection(
        computeVisibleItems(category, query, {
          personaGroup,
          job,
          impact: updatedImpact,
        }),
      );
    },
    [
      impact,
      isDesktopDetailOpen,
      reconcileDesktopSelection,
      computeVisibleItems,
      category,
      query,
      personaGroup,
      job,
    ],
  );

  const handleTogglePersonaGroup = useCallback(
    (nextGroup: PersonaGroup) => {
      const updatedGroup: PersonaGroup | null =
        personaGroup === nextGroup ? null : nextGroup;
      setPersonaGroup(updatedGroup);
      setJob(null);

      if (!isDesktopDetailOpen) return;

      reconcileDesktopSelection(
        computeVisibleItems(category, query, {
          personaGroup: updatedGroup,
          job: null,
          impact,
        }),
      );
    },
    [
      personaGroup,
      isDesktopDetailOpen,
      computeVisibleItems,
      category,
      query,
      impact,
      reconcileDesktopSelection,
    ],
  );

  const handleJobChange = useCallback(
    (nextJob: string | null) => {
      const updatedGroup: PersonaGroup | null = nextJob ? "job_specific" : null;
      setJob(nextJob);
      setPersonaGroup(updatedGroup);

      if (!isDesktopDetailOpen) return;

      reconcileDesktopSelection(
        computeVisibleItems(category, query, {
          personaGroup: updatedGroup,
          job: nextJob,
          impact,
        }),
      );
    },
    [
      isDesktopDetailOpen,
      reconcileDesktopSelection,
      computeVisibleItems,
      category,
      query,
      impact,
    ],
  );

  const handleResetSecondaryFilters = useCallback(() => {
    setPersonaGroup(null);
    setJob(null);
    setImpact(null);

    if (!isDesktopDetailOpen) return;

    reconcileDesktopSelection(
      computeVisibleItems(category, query, {
        personaGroup: null,
        job: null,
        impact: null,
      }),
    );
  }, [
    isDesktopDetailOpen,
    reconcileDesktopSelection,
    computeVisibleItems,
    category,
    query,
  ]);

  const handleOpenItem = useCallback((itemId: string) => {
    setOverviewOpen(false);
    setExpandedItemId(itemId);
  }, []);

  const handleOpenOverview = useCallback(() => {
    setOverviewOpen(true);
  }, []);

  const handleRetryDetailLoad = useCallback(() => {
    ensureDetailModules(isMobileModalOpen ? "both" : overviewOpen ? "overview" : "item");
    void ensureFullPatch();
  }, [ensureDetailModules, ensureFullPatch, isMobileModalOpen, overviewOpen]);

  const buildPlaceholderSlide = useCallback(
    (slide: FeedSlide): ModalSlideData | null => {
      const isError = detailLoadStatus === "error";
      const body = (
        <div className="px-5 sm:px-8 py-10 flex flex-col items-center justify-center gap-3 text-center">
          {isError ? (
            <>
              <p className="text-sm ui-ink-sub">
                상세 내용을 불러오지 못했습니다.
              </p>
              <button
                type="button"
                onClick={handleRetryDetailLoad}
                className="inline-flex items-center rounded-lg bg-[var(--pill-bg)] px-3.5 py-2 text-xs font-semibold text-[var(--pill-ink)] hover:bg-[var(--pill-hover)] transition-colors cursor-pointer"
              >
                다시 시도
              </button>
            </>
          ) : (
            <p
              role="status"
              aria-live="polite"
              className="text-sm ui-ink-muted"
            >
              상세 내용을 불러오는 중…
            </p>
          )}
        </div>
      );

      if (slide.type === "overview") {
        return {
          key: "__overview__:loading",
          labelledBy: "modal-overview-title",
          header: (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[var(--accent)] tabular-nums">
                v{patch.version} · {patch.server === "live" ? "LIVE" : "TEST"}
              </div>
              <h2
                id="modal-overview-title"
                className="text-[1.25rem] sm:text-[1.5rem] font-bold tracking-[-0.02em] ui-ink leading-[1.35] ko-heading"
              >
                {patch.title}
              </h2>
            </div>
          ),
          body,
        };
      }

      const summaryItem = itemMap.get(slide.id);
      if (!summaryItem) return null;
      return {
        key: `${summaryItem.id}:loading`,
        labelledBy: `modal-patch-title-${summaryItem.id}`,
        header: (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {summaryItem.categories.map((cat) => (
                <span
                  key={cat}
                  className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[var(--pill-bg)] text-xs font-semibold tracking-[-0.01em] text-[var(--pill-ink)]"
                >
                  {CATEGORY_LABEL[cat]}
                </span>
              ))}
              {summaryItem.revision && (
                <span
                  className={`text-xs font-semibold tabular-nums ${revisionToneClass(summaryItem.revision.kind)}`}
                >
                  ·{" "}
                  {summaryItem.revision.dateShort
                    ? `${summaryItem.revision.dateShort} `
                    : ""}
                  {revisionKindLabel(summaryItem.revision.kind)}
                </span>
              )}
            </div>
            <h2
              id={`modal-patch-title-${summaryItem.id}`}
              className="text-[1.25rem] sm:text-[1.5rem] font-bold tracking-[-0.02em] ui-ink leading-[1.35] ko-heading"
            >
              {summaryItem.title}
            </h2>
          </div>
        ),
        body,
      };
    },
    [detailLoadStatus, handleRetryDetailLoad, itemMap, patch],
  );

  const buildSlideAt = useCallback(
    (idx: number): ModalSlideData | null => {
      const slide = slides[idx];
      if (!slide) return null;
      if (slide.type === "overview") {
        if (fullPatch && fullSortedAll && overviewSlideBuilder) {
          return overviewSlideBuilder(
            fullPatch,
            fullSortedAll,
            handleOpenItem,
            fullRevisionMap ?? undefined,
            lifecycle,
          );
        }
        return buildPlaceholderSlide(slide);
      }
      if (fullItemMap && detailSlideBuilder) {
        const fullItem = fullItemMap.get(slide.id);
        if (fullItem) {
          return detailSlideBuilder(
            fullItem,
            fullRevisionMap?.get(fullItem.id) ?? null,
            activeProfile,
          );
        }
      }
      return buildPlaceholderSlide(slide);
    },
    [
      slides,
      fullPatch,
      fullSortedAll,
      overviewSlideBuilder,
      handleOpenItem,
      fullRevisionMap,
      lifecycle,
      fullItemMap,
      detailSlideBuilder,
      buildPlaceholderSlide,
      activeProfile,
    ],
  );

  const currentSlide = useMemo(
    () => (currentSlideIndex >= 0 ? buildSlideAt(currentSlideIndex) : null),
    [currentSlideIndex, buildSlideAt],
  );

  const isCurrentSlideReady = Boolean(
    currentSlide && !currentSlide.key.endsWith(":loading"),
  );

  const prevPrevSlide = useMemo(
    () =>
      currentSlideIndex > 1 && !isDesktop
        ? buildSlideAt(currentSlideIndex - 2)
        : null,
    [currentSlideIndex, buildSlideAt, isDesktop],
  );

  const prevSlide = useMemo(
    () =>
      currentSlideIndex > 0 && !isDesktop
        ? buildSlideAt(currentSlideIndex - 1)
        : null,
    [currentSlideIndex, buildSlideAt, isDesktop],
  );

  const nextSlide = useMemo(
    () =>
      !isDesktop &&
      currentSlideIndex >= 0 &&
      currentSlideIndex < slides.length - 1
        ? buildSlideAt(currentSlideIndex + 1)
        : null,
    [currentSlideIndex, slides.length, buildSlideAt, isDesktop],
  );

  const nextNextSlide = useMemo(
    () =>
      !isDesktop &&
      currentSlideIndex >= 0 &&
      currentSlideIndex < slides.length - 2
        ? buildSlideAt(currentSlideIndex + 2)
        : null,
    [currentSlideIndex, slides.length, buildSlideAt, isDesktop],
  );

  const handlePrev =
    currentSlideIndex > 0 ? () => goToSlide(currentSlideIndex - 1) : undefined;

  const handleNext =
    currentSlideIndex >= 0 && currentSlideIndex < slides.length - 1
      ? () => goToSlide(currentSlideIndex + 1)
      : undefined;

  // 강제 업데이트 리로드 직전 현재 보고 있던 카드·필터·스크롤 상태 저장
  useEffect(() => {
    const handleBeforeReload = () => {
      saveFeedViewState({
        ...viewStateRef.current,
        scrollY: window.scrollY,
        detailScrollTop: detailScrollRef.current?.scrollTop ?? 0,
      });
    };
    window.addEventListener(BEFORE_UPDATE_RELOAD_EVENT, handleBeforeReload);
    return () => {
      window.removeEventListener(BEFORE_UPDATE_RELOAD_EVENT, handleBeforeReload);
    };
  }, []);

  // 마운트 후 초기 상태 복원 (우선순위: 강제 리로드 스냅샷 > URL 쿼리 > localStorage 기본값 > 전체)
  useEffect(() => {
    const savedSnapshot = consumeFeedViewState(patch.id);
    const patchGroups = new Set<PersonaGroup>();
    const patchImpacts = new Set<ImpactPolarity>();
    const patchJobs = new Set<string>();
    for (const item of patch.items) {
      for (const pi of item.persona_impacts ?? []) {
        patchGroups.add(pi.group);
        patchImpacts.add(pi.impact);
        if (pi.group === "job_specific") {
          for (const label of splitJobLabels(pi.job)) patchJobs.add(label);
        }
      }
    }
    const restoredJob: string | null =
      typeof savedSnapshot?.job === "string" && patchJobs.has(savedSnapshot.job)
        ? savedSnapshot.job
        : null;
    const restoredGroup: PersonaGroup | null = restoredJob
      ? "job_specific"
      : typeof savedSnapshot?.personaGroup === "string" &&
          (PERSONA_GROUP_ORDER as readonly string[]).includes(
            savedSnapshot.personaGroup,
          ) &&
          patchGroups.has(savedSnapshot.personaGroup as PersonaGroup)
        ? (savedSnapshot.personaGroup as PersonaGroup)
        : null;
    const restoredImpact: ImpactPolarity | null =
      typeof savedSnapshot?.impact === "string" &&
      (IMPACT_ORDER as readonly string[]).includes(savedSnapshot.impact) &&
      patchImpacts.has(savedSnapshot.impact as ImpactPolarity)
        ? (savedSnapshot.impact as ImpactPolarity)
        : null;
    const restoredFilter: PersonaImpactFilter = {
      personaGroup: restoredGroup,
      job: restoredJob,
      impact: restoredImpact,
    };

    const resolved = resolveInitialFeedState({
      savedSnapshot,
      search: window.location.search,
      storedDefaultCategory: getSavedDefaultCategory(),
      categoryCounts,
      hasItem: (itemId) => itemMap.has(itemId),
      itemSurvivesFilter: (itemId, cat, q) => {
        const byCat = filterByCategory(cat, patch.items);
        const byPersona = filterByPersonaImpact(byCat, restoredFilter);
        if (tokenizeSearchQuery(q).length === 0) {
          return byPersona.some((item) => item.id === itemId);
        }
        const indexForFilter =
          searchIndex ??
          buildSearchIndex(summaryToSearchablePatch(patch), new Map());
        return searchItems(byPersona, q, indexForFilter).some(
          (item) => item.id === itemId,
        );
      },
    });

    setCategory(resolved.category);
    setQuery(resolved.query);
    setPersonaGroup(restoredGroup);
    setJob(restoredJob);
    setImpact(restoredImpact);
    setOverviewOpen(resolved.overviewOpen);
    setExpandedItemId(resolved.expandedItemId);
    if (resolved.detailScrollTop > 0) {
      pendingDetailScrollTopRef.current = resolved.detailScrollTop;
    }
    if (resolved.scrollY > 0) {
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: resolved.scrollY, behavior: "instant" });
      });
    }
    if (tokenizeSearchQuery(resolved.query).length > 0) {
      activateSearch();
    }
    setHydratedPatchId(patch.id);
  }, [
    patch.id,
    patch,
    itemMap,
    filterByCategory,
    searchIndex,
    categoryCounts,
    activateSearch,
  ]);

  // 초기 복원 완료 후 활성 필터·검색어·선택 항목을 URL 쿼리와 헤더 패치 링크에 동기화
  useEffect(() => {
    if (hydratedPatchId !== patch.id) return;
    syncFeedUrl({
      category,
      query,
      expandedItemId,
    });
  }, [hydratedPatchId, patch.id, category, query, expandedItemId]);

  // Desktop inline pane: reset its own scroll position on slide change.
  useEffect(() => {
    if (isDesktopDetailOpen && detailScrollRef.current) {
      if (pendingDetailScrollTopRef.current !== null && isCurrentSlideReady) {
        detailScrollRef.current.scrollTop = pendingDetailScrollTopRef.current;
        pendingDetailScrollTopRef.current = null;
      } else if (pendingDetailScrollTopRef.current === null) {
        detailScrollRef.current.scrollTop = 0;
      }
    }
  }, [isDesktopDetailOpen, currentSlide?.key, isCurrentSlideReady]);

  // Desktop inline pane: sync #detail-rail-list scroll-padding-top to the sticky
  // active row height so keyboard focus never lands obscured beneath it (WCAG 2.4.11 / C43).
  useEffect(() => {
    const activeEl =
      isDesktopDetailOpen && !overviewOpen && expandedItemId
        ? (slimRefs.current.get(expandedItemId) ?? null)
        : null;
    return syncRailStickyOffset(railScrollRef.current, activeEl);
  }, [isDesktopDetailOpen, overviewOpen, expandedItemId, currentSlideIndex]);

  // Desktop inline pane: keep the active slim row visible in the side list.
  useEffect(() => {
    if (!isDesktopDetailOpen) return;
    const key = overviewOpen ? "__overview__" : expandedItemId;
    if (!key) return;
    slimRefs.current.get(key)?.scrollIntoView({
      block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }, [isDesktopDetailOpen, overviewOpen, expandedItemId, currentSlideIndex]);

  // Desktop inline pane keyboard shortcuts (the mobile deck owns its own).
  useEffect(() => {
    if (!isDesktopDetailOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Inputs (e.g. the search box) own their keys first — including
      // Escape, which clears/blurs there instead of closing the pane.
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        handleCloseModal();
        return;
      }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" && currentSlideIndex > 0) {
        e.preventDefault();
        goToSlide(currentSlideIndex - 1);
      } else if (
        e.key === "ArrowRight" &&
        currentSlideIndex >= 0 &&
        currentSlideIndex < slides.length - 1
      ) {
        e.preventDefault();
        goToSlide(currentSlideIndex + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isDesktopDetailOpen,
    currentSlideIndex,
    slides.length,
    goToSlide,
    handleCloseModal,
  ]);

  // Ctrl+K / Cmd+K focuses the search box (unless already typing, composing IME,
  // or the mobile deck modal owns the screen with an inert background).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isSearchShortcutEvent(e, isMobileModalOpen)) {
        return;
      }
      e.preventDefault();
      activateSearch();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isMobileModalOpen, activateSearch]);

  // Move focus to the detail scroll container when entering desktop detail so keyboard navigation works immediately.
  useEffect(() => {
    const wasOpen = wasDesktopDetailOpenRef.current;
    wasDesktopDetailOpenRef.current = isDesktopDetailOpen;
    if (isDesktopDetailOpen && !wasOpen) {
      const timer = window.setTimeout(() => {
        detailScrollRef.current?.focus({ preventScroll: true });
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [isDesktopDetailOpen]);

  // Desktop split pane: lock outer page scroll (CSS keyed on data-split-open)
  // and restore the pre-open scroll position on close.
  useEffect(() => {
    if (!isDesktopDetailOpen) return;
    const prevScrollY = window.scrollY;
    document.documentElement.setAttribute("data-split-open", "true");
    return () => {
      document.documentElement.removeAttribute("data-split-open");
      // Closed via category/search filtering to zero results: stay at the
      // masthead instead of jumping back to the pre-open scroll position.
      if (suppressScrollRestoreRef.current) {
        suppressScrollRestoreRef.current = false;
        return;
      }
      // Crossing below lg hands the screen to the mobile deck modal (which
      // locks body scroll itself); restoring here would be lost/contested.
      if (!window.matchMedia(LG_MEDIA_QUERY).matches) return;
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: prevScrollY, behavior: "instant" });
      });
    };
  }, [isDesktopDetailOpen]);

  const showSplitPane = isDesktopDetailOpen && Boolean(currentSlide);

  return (
    <div
      className={
        showSplitPane
          ? "flex h-[calc(100vh-var(--site-header-h))] flex-col pb-3"
          : "space-y-6"
      }
    >
      <noscript>
        <p className="rounded-xl bg-[var(--bg-inset)] px-4 py-3 text-sm leading-[1.6] ui-ink-sub">
          카테고리 필터와 상세 보기는 JavaScript가 필요합니다. 핵심 요약과 항목
          목록은 위에서 그대로 읽을 수 있습니다.
        </p>
      </noscript>

      {/* Patch Header Strip (Axios Masthead Style) */}
      <section
        className={
          showSplitPane
            ? "shrink-0 pt-2.5 pb-2.5"
            : "pb-3"
        }
      >
        <div
          className="masthead-collapsible"
          data-collapsed={showSplitPane ? "true" : "false"}
        >
          <div className="masthead-collapsible-inner space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3 text-xs">
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-y-1 sm:gap-x-2.5 tabular-nums ui-ink-muted">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] text-[var(--badge-highlight-ink)] font-bold whitespace-nowrap">
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-vivid)]" aria-hidden="true" />
                    v{patch.version} · {patch.server === "live" ? "LIVE" : "TEST"}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs ui-ink-sub">
                  <span className="whitespace-nowrap">적용일 {patch.publishedAt}</span>
                  {displayUpdatedAt !== patch.publishedAt && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="whitespace-nowrap">
                        수정 반영 {displayUpdatedAt}
                      </span>
                    </>
                  )}
                  {lifecycle && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        className={`font-bold whitespace-nowrap ${
                          lifecycle.status === "active"
                            ? "text-[var(--tone-positive)]"
                            : lifecycle.status === "live_standing"
                              ? "text-[var(--accent)]"
                              : "ui-ink-muted"
                        }`}
                      >
                        {lifecycle.badgeLabel}
                      </span>
                    </>
                  )}
                </div>
              </div>
              <div
                className="hidden sm:flex flex-wrap items-center justify-end gap-1.5"
                inert={showSplitPane ? true : undefined}
              >
                {(patch.sourceNotices?.length
                  ? patch.sourceNotices
                  : patch.sourceUrl
                    ? [{ title: "공식 원문", url: patch.sourceUrl }]
                    : []
                ).map((notice) => (
                  <a
                    key={notice.url}
                    href={notice.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--border-control)] bg-[var(--bg-surface)] hover:border-[var(--accent-vivid)] hover:text-[var(--accent)] text-xs font-medium ui-ink-sub shrink-0 transition-colors"
                    title={notice.title}
                  >
                    {notice.title} ↗
                  </a>
                ))}
              </div>
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold tracking-[-0.02em] ui-ink leading-[1.3] ko-heading">
              {patch.title}
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <CategoryFilterStrip
            category={category}
            counts={categoryCounts}
            onCategoryChange={handleCategoryChange}
          />
          <div className="ml-auto flex w-full sm:w-auto items-center gap-2">
            <PatchSearchInput
              value={query}
              onChange={handleQueryChange}
              onFocus={activateSearch}
              resultCount={hasQuery ? visibleItems.length : null}
              inputRef={searchInputRef}
            />
            <div
              className="hidden lg:inline-flex h-9 items-center rounded-lg border border-[var(--border-control)] bg-[var(--bg-inset-soft)] p-0.5 shrink-0"
              role="group"
              aria-label="보기 방식 전환"
            >
              <button
                type="button"
                aria-pressed={!showSplitPane}
                onClick={handleCloseModal}
                className={`inline-flex h-full items-center gap-1.5 px-2.5 rounded-md text-xs transition-colors cursor-pointer ${
                  !showSplitPane
                    ? "bg-[var(--bg-surface)] font-bold text-[var(--accent)] shadow-xs"
                    : "font-medium ui-ink-sub hover:ui-ink"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                <span>카드 그리드</span>
              </button>
              <button
                type="button"
                aria-pressed={showSplitPane}
                onClick={() => {
                  if (showSplitPane) return;
                  if (slides[0]) {
                    goToSlide(0);
                  }
                }}
                className={`inline-flex h-full items-center gap-1.5 px-2.5 rounded-md text-xs transition-colors cursor-pointer ${
                  showSplitPane
                    ? "bg-[var(--bg-surface)] font-bold text-[var(--accent)] shadow-xs"
                    : "font-medium ui-ink-sub hover:ui-ink"
                }`}
              >
                <PanelLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>분할 보기</span>
              </button>
            </div>
          </div>
          <PersonaImpactFilterStrip
            filter={personaImpactFilter}
            facets={personaFacets}
            compact={showSplitPane}
            onToggleImpact={handleToggleImpact}
            onTogglePersonaGroup={handleTogglePersonaGroup}
            onJobChange={handleJobChange}
            onResetFilters={handleResetSecondaryFilters}
          />
        </div>

        <PlayerProfileBar
          profile={profileState.profile}
          enabled={profileState.enabled}
          compact={showSplitPane}
          onChangeProfile={handleProfileChange}
          onToggleEnabled={handleToggleProfileRanking}
          onReset={handleResetProfile}
        />
      </section>

      {/* Desktop (lg+) selected: Master-Detail split pane.
          Otherwise: full-width Patch Overview + story grid; the mobile
          deck modal below remains the detail surface under `lg`. */}
      {isDesktopDetailOpen && currentSlide ? (
        <div className="view-surface-enter flex min-h-0 flex-1 pt-1">
          <aside
            aria-label="패치 항목 목록"
            className="relative flex w-[348px] shrink-0 min-h-0"
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {slides[0]?.type === "overview" && (
                <button
                  key="__overview__"
                  type="button"
                  ref={(el) => registerSlimElement("__overview__", el)}
                  aria-current={overviewOpen || undefined}
                  onClick={() => goToSlide(0)}
                  className={`group relative flex h-[66px] w-full shrink-0 cursor-pointer flex-col justify-between overflow-hidden rounded-none pl-3 pr-4 py-2.5 text-left rail-pinned-header ${
                    overviewOpen ? "rail-card-active" : ""
                  }`}
                >
                  <div className="flex h-5 shrink-0 items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {overviewOpen && (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-vivid)]"
                          aria-hidden="true"
                        />
                      )}
                      <span className="inline-flex shrink-0 whitespace-nowrap items-center px-2 py-0.5 rounded border border-[var(--badge-highlight-border)] bg-[var(--badge-highlight-bg)] text-[11px] font-bold tracking-[-0.01em] text-[var(--badge-highlight-ink)]">
                        패치 전체 요약
                      </span>
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums ui-ink-muted">
                      v{patch.version} · {sortedAll.length}개
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <span
                      className={`min-w-0 truncate text-[0.9375rem] leading-[1.35] tracking-[-0.02em] ${
                        overviewOpen
                          ? "ui-ink font-bold"
                          : "ui-ink-sub font-semibold group-hover:ui-ink"
                      }`}
                    >
                      {patch.title}
                    </span>
                    {pinnedPolarityParts.length > 0 && (
                      <span
                        className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold tabular-nums"
                        aria-label={pinnedPolarityParts
                          .map((p) => `${IMPACT_LABEL[p.key].label} ${p.count}`)
                          .join(", ")}
                      >
                        {pinnedPolarityParts.map((part, idx) => (
                          <span
                            key={part.key}
                            className="inline-flex items-center gap-1"
                          >
                            {idx > 0 && (
                              <span
                                className="ui-ink-muted opacity-60"
                                aria-hidden="true"
                              >
                                ·
                              </span>
                            )}
                            <span className={IMPACT_LABEL[part.key].toneClass}>
                              {IMPACT_LABEL[part.key].label} {part.count}
                            </span>
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                </button>
              )}
              <div className="relative flex min-h-0 flex-1">
                <div className="pointer-events-auto absolute -left-3 top-0 bottom-0 flex w-3">
                  <RailScrollSlider
                    scrollRef={railScrollRef}
                    resetKey={slides.length}
                    ariaLabel="패치 항목 목록 스크롤"
                    controlsId="detail-rail-list"
                    className="rail-slider-edge-right"
                  />
                </div>
                <div
                  id="detail-rail-list"
                  ref={railScrollRef}
                  className="rail-list-fade modal-scroll-hidden min-h-0 flex-1 overflow-y-auto overscroll-contain [scroll-behavior:auto]"
                >
                  <div className="pb-12">
                    {slides.map((slide) => {
                      if (slide.type === "overview") return null;
                      const slimItem = itemMap.get(slide.id);
                      if (!slimItem) return null;
                      return (
                        <AxiosStoryItem
                          key={slimItem.id}
                          variant="slim"
                          item={slimItem}
                          revision={slimItem.revision ?? null}
                          activeProfile={activeProfile}
                          isFocused={expandedItemId === slimItem.id}
                          onOpenDetail={handleOpenItem}
                          onRegisterElement={registerSlimElement}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </aside>
          <div className="rail-vertical-divider" aria-hidden="true" />

          <div className="relative flex min-h-0 min-w-0 flex-1 pl-3 sm:pl-4">
            <section className="accessible-scroll-pane-host flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-xl">
              <AccessibleScrollPane
                id="detail-body-scroll"
                ref={detailScrollRef}
                labelledBy={currentSlide.labelledBy}
                className="rail-scroll-mask modal-scroll-hidden min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-xl [scroll-behavior:auto]"
              >
                <div className="min-w-0 pb-12">
                  <div className="px-5 sm:px-8 pt-5 sm:pt-7 pb-0 flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">{currentSlide.header}</div>
                    <button
                      type="button"
                      onClick={handleCloseModal}
                      className="h-10 w-10 -mr-2 -mt-1.5 inline-flex items-center justify-center rounded-lg ui-ink-muted hover:ui-ink hover:bg-[var(--pill-bg)] transition-colors cursor-pointer shrink-0"
                      aria-label="닫기"
                      title="닫기 (Esc)"
                    >
                      <X className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </div>
                  {currentSlide.body}
                </div>
              </AccessibleScrollPane>
            </section>
            <div className="pointer-events-auto absolute -right-3 top-0 bottom-0 flex w-3">
              <RailScrollSlider
                scrollRef={detailScrollRef}
                resetKey={currentSlide.key}
                ariaLabel="상세 내용 스크롤"
                controlsId="detail-body-scroll"
                className="rail-slider-edge-left"
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="view-surface-enter space-y-6">
          {/* Main Feed: Top full-width Patch Overview + 1–3 col uniform story grid */}
          {category === "all" && !hasQuery && (
            <PatchOverviewCard
              patch={patch}
              lifecycle={lifecycle}
              activeTestPatch={activeTestPatch}
              activeTestPatchHref={
                activeTestPatch
                  ? buildPatchNavigationHref(`/patches/${activeTestPatch.id}`, {
                      category,
                      query,
                    })
                  : undefined
              }
              isFocused={overviewOpen || activeItemId === "__overview__"}
              onOpen={handleOpenOverview}
            />
          )}

          <section className="grid grid-cols-1 lg:grid-cols-3 items-stretch gap-5">
            {visibleItems.length === 0 ? (
              <div className="axios-article lg:col-span-3 rounded-2xl p-8 text-center text-sm ui-ink-muted">
                {hasQuery ? (
                  <>
                    <p>
                      “{query.trim()}” 검색 결과가 없습니다.
                    </p>
                    <button
                      type="button"
                      onClick={() => handleQueryChange("")}
                      className="footer-ghost-btn mt-1 text-sm font-medium text-[var(--accent)]"
                    >
                      검색어 지우기
                    </button>
                  </>
                ) : hasSecondaryFilter ? (
                  <>
                    <p>선택한 대상·영향 필터에 해당하는 패치 항목이 없습니다.</p>
                    <button
                      type="button"
                      onClick={handleResetSecondaryFilters}
                      className="footer-ghost-btn mt-1 text-sm font-medium text-[var(--accent)]"
                    >
                      필터 초기화
                    </button>
                  </>
                ) : (
                  "선택한 카테고리에 해당하는 패치 항목이 없습니다."
                )}
              </div>
            ) : (
              visibleItems.map((item) => (
                <AxiosStoryItem
                  key={item.id}
                  item={item}
                  revision={item.revision ?? null}
                  activeProfile={activeProfile}
                  isFocused={activeItemId === item.id}
                  onOpenDetail={handleOpenItem}
                />
              ))
            )}
          </section>
        </div>
      )}

      {/* Unified Directional 5-Slot Card Deck Modal (Overview + Detail Items).
          Mobile only: lazy-loaded on first mobile modal open. */}
      {(hasOpenedMobileModal || isMobileModalOpen) && (
        <Suspense fallback={null}>
          <LazyModalDialogShell
            open={isMobileModalOpen}
            suppressHistoryConsume={isDesktop}
            currentSlide={currentSlide}
            prevPrevSlide={prevPrevSlide}
            prevSlide={prevSlide}
            nextSlide={nextSlide}
            nextNextSlide={nextNextSlide}
            totalCount={slides.length}
            onClose={handleCloseModal}
            onCommitPrev={handlePrev}
            onCommitNext={handleNext}
          />
        </Suspense>
      )}
    </div>
  );
}
