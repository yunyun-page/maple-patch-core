import { LayoutGrid, PanelLeft, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LG_MEDIA_QUERY, useMediaQuery } from "@/hooks/useMediaQuery";
import { rankPatchItems } from "@/algorithms/ranking";
import {
  buildSearchIndex,
  searchItems,
  tokenizeSearchQuery,
} from "@/algorithms/search";
import {
  resolveItemRevisionMap,
  resolvePatchUpdatedAt,
} from "@/algorithms/revisions";
import type { PatchLifecycleInfo } from "@/lib/patchCycle";
import { CATEGORY_FILTER_ORDER } from "@/lib/labels";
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
import type { PatchIndexEntry, PatchSummary } from "@/lib/schema";
import { closeHeaderMenus } from "@/scripts/headerMenus";
import { AccessibleScrollPane } from "./AccessibleScrollPane";
import { AxiosStoryItem } from "./AxiosStoryItem";
import {
  CategoryFilterStrip,
  type CategoryFilter,
} from "./CategoryFilterStrip";
import { PatchOverviewCard } from "./PatchOverviewCard";
import { PatchSearchInput } from "./PatchSearchInput";
import { PlayerProfileBar } from "./PlayerProfileBar";
import { ModalDialogShell, type ModalSlideData } from "./ModalDialogShell";
import { buildPatchDetailSlide } from "./PatchDetailModal";
import { buildPatchOverviewSlide } from "./PatchOverviewModal";
import { RailScrollSlider, useScrollIndicator } from "./RailScrollSlider";

type FeedSlide = { type: "overview" } | { type: "item"; id: string };
type FeedItem = PatchSummary["items"][number];

interface AxiosPatchFeedProps {
  patch: PatchSummary;
  lifecycle?: PatchLifecycleInfo;
  activeTestPatch?: PatchIndexEntry | null;
}

export function AxiosPatchFeed({
  patch,
  lifecycle,
  activeTestPatch,
}: AxiosPatchFeedProps) {
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [query, setQuery] = useState("");
  const hasQuery = tokenizeSearchQuery(query).length > 0;
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [profileState, setProfileState] = useState<StoredPlayerProfileState>(
    DEFAULT_PLAYER_PROFILE_STATE,
  );
  const isDesktop = useMediaQuery(LG_MEDIA_QUERY);

  const detailScrollRef = useRef<HTMLDivElement>(null);
  const railScrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const suppressScrollRestoreRef = useRef(false);
  const slimRefs = useRef<Map<string, HTMLElement>>(new Map());
  const wasDesktopDetailOpenRef = useRef(false);
  const pendingDetailScrollTopRef = useRef<number | null>(null);
  const viewStateRef = useRef({
    patchId: patch.id,
    expandedItemId,
    overviewOpen,
    category,
    query,
  });
  viewStateRef.current = {
    patchId: patch.id,
    expandedItemId,
    overviewOpen,
    category,
    query,
  };

  const registerSlimElement = useCallback(
    (id: string, el: HTMLElement | null) => {
      if (el) slimRefs.current.set(id, el);
      else slimRefs.current.delete(id);
    },
    [],
  );

  const activeItemId =
    expandedItemId ?? (overviewOpen ? "__overview__" : hoveredItemId);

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

  const sortedAll = useMemo(
    () => rankPatchItems(patch.items, activeProfile),
    [patch.items, activeProfile],
  );

  const itemMap = useMemo(
    () => new Map(sortedAll.map((item) => [item.id, item])),
    [sortedAll],
  );

  const revisionMap = useMemo(() => resolveItemRevisionMap(patch), [patch]);
  const displayUpdatedAt = useMemo(() => resolvePatchUpdatedAt(patch), [patch]);
  const fallbackYear = patch.publishedAt.slice(0, 4);

  const categoryCounts = useMemo<Record<CategoryFilter, number>>(() => {
    const counts = {
      all: sortedAll.length,
      revised: revisionMap.size,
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
    for (const item of sortedAll) {
      for (const cat of item.categories) {
        counts[cat] += 1;
      }
    }
    return counts;
  }, [sortedAll, revisionMap]);

  const searchIndex = useMemo(
    () => buildSearchIndex(patch, revisionMap),
    [patch, revisionMap],
  );

  const filterByCategory = useCallback(
    (next: CategoryFilter, items: readonly FeedItem[]) => {
      if (next === "all") return [...items];
      if (next === "revised") {
        return items.filter((item) => revisionMap.has(item.id));
      }
      return items.filter((item) => item.categories.includes(next));
    },
    [revisionMap],
  );

  const filtered = useMemo(
    () => filterByCategory(category, sortedAll),
    [filterByCategory, sortedAll, category],
  );

  const visibleItems = useMemo(
    () => searchItems(filtered, query, searchIndex),
    [filtered, query, searchIndex],
  );

  const slides = useMemo<FeedSlide[]>(() => {
    const itemSlides: FeedSlide[] = visibleItems.map((item) => ({
      type: "item",
      id: item.id,
    }));
    // Overview slide is part of the unfiltered "all" view only; while a
    // search is active the deck/list contains result items exclusively.
    if (category === "all" && !hasQuery) {
      return [{ type: "overview" }, ...itemSlides];
    }
    return itemSlides;
  }, [category, visibleItems, hasQuery]);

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

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (isMobileModalOpen) {
      document.documentElement.setAttribute("data-modal-open", "true");
      setHoveredItemId(null);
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
    setHoveredItemId(null);
    // Desktop pane: return focus to the originating grid trigger once it remounts.
    if (isDesktop && (closingOverview || closingItemId)) {
      window.requestAnimationFrame(() => {
        const target = closingOverview
          ? document.getElementById("patch-overview-open-btn")
          : closingItemId
            ? document.getElementById(`item-${closingItemId}`)
            : null;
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

  const handleCategoryChange = useCallback(
    (next: CategoryFilter) => {
      setCategory(next);
      setHoveredItemId(null);

      // Idle (nothing selected) or mobile: category change only, as before.
      if (!isDesktopDetailOpen) return;

      reconcileDesktopSelection(
        searchItems(filterByCategory(next, sortedAll), query, searchIndex),
      );
    },
    [
      isDesktopDetailOpen,
      reconcileDesktopSelection,
      filterByCategory,
      sortedAll,
      query,
      searchIndex,
    ],
  );

  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      setQuery(nextQuery);
      setHoveredItemId(null);

      // Idle (nothing selected) or mobile: query change only, as before.
      if (!isDesktopDetailOpen) return;

      reconcileDesktopSelection(
        searchItems(
          filterByCategory(category, sortedAll),
          nextQuery,
          searchIndex,
        ),
      );
    },
    [
      isDesktopDetailOpen,
      category,
      sortedAll,
      filterByCategory,
      searchIndex,
      reconcileDesktopSelection,
    ],
  );

  const handleSelectFromOverview = useCallback((itemId: string) => {
    setOverviewOpen(false);
    setExpandedItemId(itemId);
  }, []);

  const buildSlideAt = useCallback(
    (idx: number): ModalSlideData | null => {
      const slide = slides[idx];
      if (!slide) return null;
      if (slide.type === "overview") {
        return buildPatchOverviewSlide(
          patch,
          sortedAll,
          handleSelectFromOverview,
          revisionMap,
          lifecycle,
        );
      }
      const item = itemMap.get(slide.id);
      return item
        ? buildPatchDetailSlide(
            item,
            revisionMap.get(item.id) ?? null,
            activeProfile,
          )
        : null;
    },
    [
      slides,
      patch,
      sortedAll,
      handleSelectFromOverview,
      itemMap,
      revisionMap,
      lifecycle,
      activeProfile,
    ],
  );

  const currentSlide = useMemo(
    () => (currentSlideIndex >= 0 ? buildSlideAt(currentSlideIndex) : null),
    [currentSlideIndex, buildSlideAt],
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

  // 강제 업데이트 리로드 직후 저장된 카드·필터·스크롤 상태 1회 복원 (SSR 하이드레이션 안전)
  useEffect(() => {
    const saved = consumeFeedViewState(patch.id);
    if (!saved) return;

    const validCategoryIds = new Set<string>([
      "all",
      "revised",
      ...CATEGORY_FILTER_ORDER.map((c) => c.id),
    ]);
    const candidateCategory: CategoryFilter = validCategoryIds.has(saved.category)
      ? (saved.category as CategoryFilter)
      : "all";
    const validCategory: CategoryFilter =
      candidateCategory === "all" || (categoryCounts[candidateCategory] ?? 0) > 0
        ? candidateCategory
        : "all";
    const restoredQuery = saved.query;

    if (
      saved.overviewOpen &&
      validCategory === "all" &&
      tokenizeSearchQuery(restoredQuery).length === 0
    ) {
      pendingDetailScrollTopRef.current = saved.detailScrollTop;
      setOverviewOpen(true);
      return;
    }

    if (saved.expandedItemId && itemMap.has(saved.expandedItemId)) {
      const surviving = searchItems(
        filterByCategory(validCategory, sortedAll),
        restoredQuery,
        searchIndex,
      );
      if (surviving.some((item) => item.id === saved.expandedItemId)) {
        if (validCategory !== "all") setCategory(validCategory);
        if (restoredQuery) setQuery(restoredQuery);
      }
      pendingDetailScrollTopRef.current = saved.detailScrollTop;
      setExpandedItemId(saved.expandedItemId);
      return;
    }

    if (validCategory !== "all") setCategory(validCategory);
    if (restoredQuery) setQuery(restoredQuery);
    if (saved.scrollY > 0) {
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: saved.scrollY, behavior: "instant" });
      });
    }
  }, [patch.id, itemMap, filterByCategory, sortedAll, searchIndex, categoryCounts]);

  const { metrics: railMetrics, sync: syncRailMetrics } = useScrollIndicator(
    railScrollRef,
    isDesktopDetailOpen,
    slides.length,
  );
  const { metrics: detailMetrics, sync: syncDetailMetrics } = useScrollIndicator(
    detailScrollRef,
    isDesktopDetailOpen,
    currentSlide?.key ?? "",
  );

  // Desktop inline pane: reset its own scroll position on slide change.
  useEffect(() => {
    if (isDesktopDetailOpen && detailScrollRef.current) {
      if (pendingDetailScrollTopRef.current !== null) {
        detailScrollRef.current.scrollTop = pendingDetailScrollTopRef.current;
        pendingDetailScrollTopRef.current = null;
      } else {
        detailScrollRef.current.scrollTop = 0;
      }
      syncDetailMetrics();
    }
  }, [isDesktopDetailOpen, currentSlide?.key, syncDetailMetrics]);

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

  // "/" focuses the search box (unless already typing, composing IME, or
  // the mobile deck modal owns the screen with an inert background).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== "/" ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.isComposing ||
        isMobileModalOpen
      ) {
        return;
      }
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
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isMobileModalOpen]);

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
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--line)] bg-[var(--bg-surface)] hover:border-[var(--accent-vivid)] hover:text-[var(--accent)] text-xs font-medium ui-ink-sub shrink-0 transition-colors"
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
              resultCount={hasQuery ? visibleItems.length : null}
              inputRef={searchInputRef}
            />
            <div
              className="hidden lg:inline-flex h-9 items-center rounded-lg border border-[var(--line)] bg-[var(--bg-inset-soft)] p-0.5 shrink-0"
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
                  <span
                    className={`mt-1.5 block truncate text-[0.9375rem] leading-[1.35] tracking-[-0.02em] ${
                      overviewOpen
                        ? "ui-ink font-bold"
                        : "ui-ink-sub font-semibold group-hover:ui-ink"
                    }`}
                  >
                    {patch.title}
                  </span>
                </button>
              )}
              <div className="relative flex min-h-0 flex-1">
                <div className="pointer-events-auto absolute -left-3 top-0 bottom-0 flex w-3">
                  <RailScrollSlider
                    scrollRef={railScrollRef}
                    metrics={railMetrics}
                    ariaLabel="패치 항목 목록 스크롤"
                    controlsId="detail-rail-list"
                    className="rail-slider-edge-right"
                  />
                </div>
                <div
                  id="detail-rail-list"
                  ref={railScrollRef}
                  onScroll={syncRailMetrics}
                  data-fade-top={railMetrics.fadeTop ? "true" : "false"}
                  data-fade-bottom={railMetrics.fadeBottom ? "true" : "false"}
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
                        revision={revisionMap.get(slimItem.id) ?? null}
                        activeProfile={activeProfile}
                        isFocused={expandedItemId === slimItem.id}
                        onHoverChange={(hovered) => {
                          setHoveredItemId(hovered ? slimItem.id : null);
                        }}
                        onOpenDetail={() => {
                          setOverviewOpen(false);
                          setExpandedItemId(slimItem.id);
                        }}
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
                hasOverflow={detailMetrics.visible}
                onScroll={syncDetailMetrics}
                data-fade-top={detailMetrics.fadeTop ? "true" : "false"}
                data-fade-bottom={detailMetrics.fadeBottom ? "true" : "false"}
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
                metrics={detailMetrics}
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
              fallbackYear={fallbackYear}
              lifecycle={lifecycle}
              activeTestPatch={activeTestPatch}
              isFocused={overviewOpen || activeItemId === "__overview__"}
              onHoverChange={(hovered) => {
                setHoveredItemId(hovered ? "__overview__" : null);
              }}
              onOpen={() => {
                setOverviewOpen(true);
              }}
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
                ) : (
                  "선택한 카테고리에 해당하는 패치 항목이 없습니다."
                )}
              </div>
            ) : (
              visibleItems.map((item) => (
                <AxiosStoryItem
                  key={item.id}
                  item={item}
                  revision={revisionMap.get(item.id) ?? null}
                  activeProfile={activeProfile}
                  isFocused={activeItemId === item.id}
                  onHoverChange={(hovered) => {
                    setHoveredItemId(hovered ? item.id : null);
                  }}
                  onOpenDetail={() => {
                    setExpandedItemId(item.id);
                  }}
                />
              ))
            )}
          </section>
        </div>
      )}

      {/* Unified Directional 5-Slot Card Deck Modal (Overview + Detail Items).
          Mobile only: on desktop the inline master-detail pane above takes over. */}
      <ModalDialogShell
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
    </div>
  );
}
