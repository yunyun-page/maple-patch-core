import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  useModalDeckSwipe,
  type SwipeCommitAction,
} from "@/hooks/useModalSwipe";
import { AccessibleScrollPane } from "./AccessibleScrollPane";

const CARD_GAP_PX = 16;
const SLIDE_DURATION_MS = 280;
const CANCEL_DURATION_MS = 220;

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface ModalScrollMetrics {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
}

export interface ModalRingTarget {
  style: Pick<CSSStyleDeclaration, "setProperty">;
}

export function scheduleModalScrollUpdate(
  scrollRafRef: { current: number | null },
  scrollRef: { current: ModalScrollMetrics | null },
  ringRef: { current: ModalRingTarget | null },
  requestFrame: (cb: FrameRequestCallback) => number = (cb) =>
    window.requestAnimationFrame(cb),
): void {
  if (scrollRafRef.current !== null) return;
  scrollRafRef.current = requestFrame(() => {
    scrollRafRef.current = null;
    const ring = ringRef.current;
    const el = scrollRef.current;
    if (!ring || !el) return;
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 0) {
      ring.style.setProperty("--scroll-ratio", "0");
      return;
    }
    const ratio =
      max - el.scrollTop <= 2
        ? 1
        : Math.min(1, Math.max(0, el.scrollTop / max));
    ring.style.setProperty(
      "--scroll-ratio",
      String(ratio >= 1 ? 1.005 : ratio),
    );
  });
}

export function cancelModalScrollUpdate(
  scrollRafRef: { current: number | null },
  cancelFrame: (id: number) => void = (id) => window.cancelAnimationFrame(id),
): void {
  if (scrollRafRef.current !== null) {
    cancelFrame(scrollRafRef.current);
    scrollRafRef.current = null;
  }
}

export type PostNavFocusTarget = "prev" | "next" | "close";

export function resolvePostNavFocusTarget(
  direction: "prev" | "next",
  hasPrev: boolean,
  hasNext: boolean,
): PostNavFocusTarget {
  if (direction === "prev") {
    if (hasPrev) return "prev";
    if (hasNext) return "next";
    return "close";
  }
  if (hasNext) return "next";
  if (hasPrev) return "prev";
  return "close";
}

export interface ModalSlideData {
  key: string;
  labelledBy: string;
  header: ReactNode;
  body: ReactNode;
}

interface ModalDialogShellProps {
  open: boolean;
  currentSlide: ModalSlideData | null;
  prevPrevSlide?: ModalSlideData | null;
  prevSlide?: ModalSlideData | null;
  nextSlide?: ModalSlideData | null;
  nextNextSlide?: ModalSlideData | null;
  totalCount?: number;
  /**
   * When the viewport crosses into desktop while the mobile modal is open,
   * the shell unmounts by gate (expanded state lives on in the inline pane).
   * Suppress the cleanup `history.back()` in that case so the selection is
   * not torn down unexpectedly.
   */
  suppressHistoryConsume?: boolean;
  onClose: () => void;
  onCommitPrev?: () => void;
  onCommitNext?: () => void;
}

export function ModalDialogShell({
  open,
  currentSlide,
  prevPrevSlide = null,
  prevSlide = null,
  nextSlide = null,
  nextNextSlide = null,
  totalCount,
  suppressHistoryConsume = false,
  onClose,
  onCommitPrev,
  onCommitNext,
}: ModalDialogShellProps) {
  const [showSwipeHint, setShowSwipeHint] = useState(false);

  const overlayRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const isAnimatingRef = useRef(false);
  const animTimerRef = useRef<number | null>(null);
  const cancelHideTimerRef = useRef<number | null>(null);
  const transitionCleanupRef = useRef<(() => void) | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  // Modal history / focus management refs
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const prevBtnRef = useRef<HTMLButtonElement>(null);
  const nextBtnRef = useRef<HTMLButtonElement>(null);
  const pendingNavFocusRef = useRef<"prev" | "next" | null>(null);
  const prevSlideKeyRef = useRef<string | null>(null);
  const openRef = useRef(false);
  const pushedStateRef = useRef(false);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const suppressHistoryConsumeRef = useRef(suppressHistoryConsume);
  suppressHistoryConsumeRef.current = suppressHistoryConsume;

  const hasNav = Boolean(totalCount && totalCount > 1);
  const hasPrev = Boolean(onCommitPrev && prevSlide);
  const hasNext = Boolean(onCommitNext && nextSlide);

  const currentSlideKeyRef = useRef<string | null>(currentSlide?.key ?? null);
  currentSlideKeyRef.current = currentSlide?.key ?? null;

  const commitCallbacksRef = useRef({
    hasPrev,
    hasNext,
    onCommitPrev,
    onCommitNext,
  });
  commitCallbacksRef.current = {
    hasPrev,
    hasNext,
    onCommitPrev,
    onCommitNext,
  };

  const navStateRef = useRef({
    hasPrev,
    hasNext,
    animateTo: (_action: SwipeCommitAction) => {},
  });

  const setTrackSliding = useCallback((direction: "prev" | "next" | null) => {
    const track = trackRef.current;
    if (!track) return;
    if (direction) {
      track.setAttribute("data-sliding", direction);
    } else {
      track.removeAttribute("data-sliding");
    }
  }, []);

  const clearPendingAnimation = useCallback(() => {
    if (animTimerRef.current !== null) {
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }
    if (cancelHideTimerRef.current !== null) {
      window.clearTimeout(cancelHideTimerRef.current);
      cancelHideTimerRef.current = null;
    }
    if (transitionCleanupRef.current) {
      transitionCleanupRef.current();
      transitionCleanupRef.current = null;
    }
  }, []);

  const snapTrackHome = useCallback(() => {
    const track = trackRef.current;
    if (track) {
      track.style.transition = "none";
      track.style.transform = "translate3d(0, 0, 0)";
    }
    setTrackSliding(null);
  }, [setTrackSliding]);

  const animateTo = useCallback(
    (action: SwipeCommitAction) => {
      const track = trackRef.current;
      const stage = stageRef.current;
      if (!track || !stage) return;

      const prefersReducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

      const scheduleCancelHide = () => {
        if (cancelHideTimerRef.current !== null) {
          window.clearTimeout(cancelHideTimerRef.current);
        }
        if (prefersReducedMotion) {
          snapTrackHome();
          return;
        }
        cancelHideTimerRef.current = window.setTimeout(() => {
          cancelHideTimerRef.current = null;
          snapTrackHome();
        }, CANCEL_DURATION_MS + 40);
      };

      const {
        hasPrev: canPrev,
        hasNext: canNext,
        onCommitPrev: commitPrev,
        onCommitNext: commitNext,
      } = commitCallbacksRef.current;

      if (action === "cancel") {
        pendingNavFocusRef.current = null;
        clearPendingAnimation();
        isAnimatingRef.current = false;
        track.style.transition = prefersReducedMotion
          ? "none"
          : `transform ${CANCEL_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
        track.style.transform = "translate3d(0, 0, 0)";
        scheduleCancelHide();
        return;
      }

      if (isAnimatingRef.current) return;
      if ((action === "prev" && !canPrev) || (action === "next" && !canNext)) {
        pendingNavFocusRef.current = null;
        clearPendingAnimation();
        track.style.transition = prefersReducedMotion
          ? "none"
          : `transform ${CANCEL_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
        track.style.transform = "translate3d(0, 0, 0)";
        scheduleCancelHide();
        return;
      }

      setShowSwipeHint(false);

      if (prefersReducedMotion) {
        snapTrackHome();
        if (action === "prev") commitPrev?.();
        else commitNext?.();
        return;
      }

      clearPendingAnimation();
      setTrackSliding(action);
      // Force layout flush so the adjacent cards in the target direction are painted before the slide starts
      void track.offsetWidth;
      isAnimatingRef.current = true;

      const stageWidth = stage.clientWidth || 360;
      const targetX =
        action === "next"
          ? -(stageWidth + CARD_GAP_PX)
          : stageWidth + CARD_GAP_PX;
      const committedFromKey = currentSlideKeyRef.current;

      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearPendingAnimation();
        isAnimatingRef.current = false;
        const latest = commitCallbacksRef.current;
        if (action === "prev") latest.onCommitPrev?.();
        else latest.onCommitNext?.();
        // Self-healing guard: if a boundary race prevented the slide key from changing, snap back home
        window.requestAnimationFrame(() => {
          if (
            !isAnimatingRef.current &&
            currentSlideKeyRef.current === committedFromKey
          ) {
            snapTrackHome();
          }
        });
      };

      const onEnd = (e: TransitionEvent) => {
        if (e.target === track && e.propertyName === "transform") {
          finish();
        }
      };

      track.addEventListener("transitionend", onEnd);
      transitionCleanupRef.current = () => {
        track.removeEventListener("transitionend", onEnd);
      };
      animTimerRef.current = window.setTimeout(finish, SLIDE_DURATION_MS + 60);

      track.style.transition = `transform ${SLIDE_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      track.style.transform = `translate3d(${targetX}px, 0, 0)`;
    },
    [clearPendingAnimation, setTrackSliding, snapTrackHome],
  );

  navStateRef.current = { hasPrev, hasNext, animateTo };

  const handleNavClick = useCallback(
    (direction: "prev" | "next") => {
      if (isAnimatingRef.current) return;
      if (direction === "prev" && !hasPrev) return;
      if (direction === "next" && !hasNext) return;
      pendingNavFocusRef.current = direction;
      animateTo(direction);
    },
    [hasPrev, hasNext, animateTo],
  );

  // Synchronously reset track position, adjacent slot visibility, scroll position, and progress ring before paint when slide commits
  useIsomorphicLayoutEffect(() => {
    clearPendingAnimation();
    cancelModalScrollUpdate(scrollRafRef);
    isAnimatingRef.current = false;
    if (trackRef.current) {
      trackRef.current.style.transition = "none";
      trackRef.current.style.transform = "translate3d(0, 0, 0)";
    }
    setTrackSliding(null);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
    if (ringRef.current) {
      ringRef.current.style.setProperty("--scroll-ratio", "0");
    }

    if (!open) {
      prevSlideKeyRef.current = null;
      pendingNavFocusRef.current = null;
      return;
    }

    const nextKey = currentSlide?.key ?? null;
    const prevKey = prevSlideKeyRef.current;
    prevSlideKeyRef.current = nextKey;

    if (prevKey !== null && nextKey !== null && prevKey !== nextKey) {
      const pendingDirection = pendingNavFocusRef.current;
      pendingNavFocusRef.current = null;

      if (pendingDirection) {
        const target = resolvePostNavFocusTarget(
          pendingDirection,
          commitCallbacksRef.current.hasPrev,
          commitCallbacksRef.current.hasNext,
        );
        const targetEl =
          target === "prev"
            ? prevBtnRef.current
            : target === "next"
              ? nextBtnRef.current
              : closeBtnRef.current;
        if (targetEl && !targetEl.disabled) {
          targetEl.focus();
        } else {
          closeBtnRef.current?.focus();
        }
      } else if (
        overlayRef.current &&
        !overlayRef.current.contains(document.activeElement)
      ) {
        closeBtnRef.current?.focus();
      }
    }
  }, [currentSlide?.key, open, clearPendingAnimation, setTrackSliding]);

  // Brief swipe hint on initial modal open
  useEffect(() => {
    if (!open || !hasNav) {
      setShowSwipeHint(false);
      return;
    }
    setShowSwipeHint(true);
    const timer = window.setTimeout(() => {
      setShowSwipeHint(false);
    }, 2400);
    return () => window.clearTimeout(timer);
  }, [open, hasNav]);

  // Native non-passive touch, mouse-drag, and trackpad swipe across entire overlay (card + side backdrop)
  useModalDeckSwipe({
    enabled: open && Boolean(currentSlide),
    hasPrev,
    hasNext,
    stageRef,
    gestureTargetRef: overlayRef,
    trackRef,
    isAnimatingRef,
    onDragStart: () => {
      pendingNavFocusRef.current = null;
      if (cancelHideTimerRef.current !== null) {
        window.clearTimeout(cancelHideTimerRef.current);
        cancelHideTimerRef.current = null;
      }
      setShowSwipeHint(false);
    },
    onCommit: animateTo,
  });

  // Close request that keeps browser history in sync (X / ESC / backdrop click)
  const requestClose = useCallback(() => {
    if (pushedStateRef.current) {
      // Consume the history entry we pushed on open; popstate will call onClose.
      pushedStateRef.current = false;
      history.back();
    } else {
      onCloseRef.current();
    }
  }, []);

  // History integration: push a state on open, close on browser back (popstate)
  useEffect(() => {
    if (!open) {
      openRef.current = false;
      return;
    }
    openRef.current = true;
    if (!pushedStateRef.current) {
      try {
        history.pushState(
          { ...(history.state || {}), __mapleModal: true },
          "",
        );
        pushedStateRef.current = true;
      } catch {
        pushedStateRef.current = false;
      }
    }

    const onPopState = () => {
      if (!openRef.current) return;
      pushedStateRef.current = false;
      onCloseRef.current();
    };
    window.addEventListener("popstate", onPopState);

    return () => {
      window.removeEventListener("popstate", onPopState);
      openRef.current = false;
      // If the modal closed without consuming the pushed entry, remove it.
      // Skipped when the open->desktop breakpoint crossing suppresses the
      // consume (the inline pane keeps the selection alive instead).
      if (pushedStateRef.current) {
        pushedStateRef.current = false;
        if (!suppressHistoryConsumeRef.current) {
          try {
            history.back();
          } catch {
            /* ignore */
          }
        }
      }
    };
  }, [open]);

  // Body scroll lock, background inert, focus management & keyboard shortcuts
  useEffect(() => {
    if (!open) return;

    lastFocusedRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const overlay = overlayRef.current;
    const backgroundEls = overlay
      ? Array.from(document.body.children).filter(
          (el) => el !== overlay && !el.contains(overlay),
        )
      : [];
    backgroundEls.forEach((el) => el.setAttribute("inert", ""));

    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 0);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
        return;
      }

      if (e.key === "Tab") {
        const root = overlayRef.current;
        if (!root) return;
        const focusable = Array.from(
          root.querySelectorAll(
            'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
          ),
        ).filter(
          (el) =>
            el instanceof HTMLElement &&
            !el.closest("[inert]") &&
            !el.closest('[aria-hidden="true"]') &&
            window.getComputedStyle(el).visibility !== "hidden" &&
            (el.offsetParent !== null || el === document.activeElement),
        );
        if (focusable.length === 0) return;
        const first = focusable[0] as HTMLElement;
        const last = focusable[focusable.length - 1] as HTMLElement;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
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

      const {
        hasPrev: canPrev,
        hasNext: canNext,
        animateTo: runAnimate,
      } = navStateRef.current;

      if (e.key === "ArrowLeft" && canPrev) {
        e.preventDefault();
        pendingNavFocusRef.current = null;
        runAnimate("prev");
      } else if (e.key === "ArrowRight" && canNext) {
        e.preventDefault();
        pendingNavFocusRef.current = null;
        runAnimate("next");
      }
    };

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      backgroundEls.forEach((el) => el.removeAttribute("inert"));
      clearPendingAnimation();
      cancelModalScrollUpdate(scrollRafRef);
      const last = lastFocusedRef.current;
      if (last && document.contains(last)) {
        try {
          last.focus();
        } catch {
          /* ignore */
        }
      }
    };
  }, [open, clearPendingAnimation, requestClose]);

  if (!open || !currentSlide || typeof document === "undefined") return null;

  const handleScroll = () => {
    scheduleModalScrollUpdate(scrollRafRef, scrollRef, ringRef);
  };

  const renderCard = (
    slide: ModalSlideData,
    mode: "prev2" | "prev" | "current" | "next" | "next2",
  ) => {
    const isCurrent = mode === "current";

    const slotStyle =
      mode === "prev2"
        ? { transform: `translate3d(calc(-200% - ${CARD_GAP_PX * 2}px), 0, 0)` }
        : mode === "prev"
          ? { transform: `translate3d(calc(-100% - ${CARD_GAP_PX}px), 0, 0)` }
          : mode === "next"
            ? { transform: `translate3d(calc(100% + ${CARD_GAP_PX}px), 0, 0)` }
            : mode === "next2"
              ? {
                  transform: `translate3d(calc(200% + ${CARD_GAP_PX * 2}px), 0, 0)`,
                }
              : undefined;

    const previewDirClass = isCurrent
      ? ""
      : `pointer-events-none select-none modal-deck-slot-preview modal-deck-slot-${mode}`;

    return (
      <div
        key={`${mode}-${slide.key}`}
        aria-hidden={!isCurrent || undefined}
        inert={!isCurrent ? true : undefined}
        style={slotStyle}
        className={`absolute inset-0 w-full h-full ${previewDirClass}`}
      >
        <div
          ref={isCurrent ? ringRef : undefined}
          className="modal-perimeter-ring w-full h-full"
          style={{ ["--scroll-ratio" as string]: 0 }}
        >
          <div className="modal-shell relative w-full h-full flex flex-col overflow-hidden">
            {/* Fixed Dock Header */}
            <div className="modal-dock-top shrink-0 px-5 sm:px-8 pt-5 pb-4 sm:pt-6 sm:pb-5 flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">{slide.header}</div>
              <button
                type="button"
                ref={isCurrent ? closeBtnRef : undefined}
                tabIndex={isCurrent ? 0 : -1}
                onClick={isCurrent ? requestClose : undefined}
                className="h-10 w-10 -mr-2 -mt-1.5 inline-flex items-center justify-center rounded-lg ui-ink-muted hover:ui-ink hover:bg-[var(--pill-bg)] transition-colors cursor-pointer shrink-0"
                aria-label="닫기"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <AccessibleScrollPane
              ref={isCurrent ? scrollRef : undefined}
              active={isCurrent}
              labelledBy={slide.labelledBy}
              onScroll={isCurrent ? handleScroll : undefined}
              className={`modal-scroll-hidden flex-1 min-h-0 ${
                isCurrent
                  ? "overflow-y-auto overscroll-contain touch-pan-y rounded-b-[15px]"
                  : "overflow-hidden"
              }`}
            >
              {slide.body}
            </AccessibleScrollPane>

            {/* Fixed Bottom Navigation Bar */}
            {hasNav && (
              <div className="shrink-0 bg-[var(--dock-bg)] border-t border-[var(--dock-border)] px-5 sm:px-8 py-2.5 flex items-center justify-between gap-3">
                <button
                  type="button"
                  ref={isCurrent ? prevBtnRef : undefined}
                  tabIndex={isCurrent ? 0 : -1}
                  disabled={!hasPrev}
                  onClick={isCurrent ? () => handleNavClick("prev") : undefined}
                  className="min-h-10 min-w-10 px-3 inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium ui-ink-muted enabled:hover:ui-ink enabled:hover:bg-[var(--pill-bg)] transition-colors enabled:cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                  aria-label="이전 항목"
                >
                  <ChevronLeft
                    className="h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                  <span>이전</span>
                </button>
                <button
                  type="button"
                  ref={isCurrent ? nextBtnRef : undefined}
                  tabIndex={isCurrent ? 0 : -1}
                  disabled={!hasNext}
                  onClick={isCurrent ? () => handleNavClick("next") : undefined}
                  className="min-h-10 min-w-10 px-3 inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium ui-ink-muted enabled:hover:ui-ink enabled:hover:bg-[var(--pill-bg)] transition-colors enabled:cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                  aria-label="다음 항목"
                >
                  <span>다음</span>
                  <ChevronRight
                    className="h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                </button>
              </div>
            )}

            {/* Brief swipe hint pill on initial open */}
            {isCurrent && hasNav && (
              <div
                role="status"
                aria-live="polite"
                className={`lg:hidden absolute bottom-20 left-1/2 -translate-x-1/2 z-20 pointer-events-none transition-all duration-300 ${
                  showSwipeHint
                    ? "opacity-100 translate-y-0"
                    : "opacity-0 translate-y-2"
                }`}
              >
                <div className="ui-surface-strong px-3.5 py-1.5 rounded-full text-[11px] font-medium ui-ink flex items-center gap-2 whitespace-nowrap shadow-lg">
                  <span className="text-[var(--accent)]" aria-hidden="true">
                    ⇄
                  </span>
                  <span>좌우로 스와이프해 글을 넘길 수 있어요</span>
                </div>
              </div>
            )}

          </div>
        </div>
      </div>
    );
  };

  return createPortal(
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={currentSlide.labelledBy}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-[var(--bg-canvas)]/55 dark:bg-black/78 backdrop-blur-sm px-3 sm:px-6 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:py-10"
    >
      {/* Fixed-height 3-slot Deck Stage (unclipped so adjacent cards glide across backdrop during transitions) */}
      <div
        ref={stageRef}
        className="modal-card-open relative w-full max-w-3xl h-full"
      >
        <div
          ref={trackRef}
          className="modal-deck-track relative w-full h-full will-change-transform"
        >
          {prevPrevSlide && renderCard(prevPrevSlide, "prev2")}
          {prevSlide && renderCard(prevSlide, "prev")}
          {renderCard(currentSlide, "current")}
          {nextSlide && renderCard(nextSlide, "next")}
          {nextNextSlide && renderCard(nextNextSlide, "next2")}
        </div>
      </div>
    </div>,
    document.body,
  );
}
