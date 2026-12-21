import { useEffect, useRef } from "react";
import type { RefObject } from "react";

export const SWIPE_CONFIG = {
  EDGE_GUARD_PX: 16,
  LOCK_DISTANCE_PX: 14,
  HORIZONTAL_LOCK_RATIO: 1.8,
  MIN_COMMIT_DISTANCE_PX: 88,
  MIN_COMMIT_WIDTH_RATIO: 0.24,
  FLICK_MIN_DISTANCE_PX: 64,
  FLICK_MIN_VELOCITY_PX_MS: 0.55,
  FLICK_HORIZONTAL_RATIO: 2.2,
} as const;

export type SwipeAxis = "horizontal" | "vertical" | null;
export type SwipeDirection = "prev" | "next";
export type SwipeCommitAction = SwipeDirection | "cancel";

export interface EvaluateSwipeParams {
  dx: number;
  dy: number;
  elapsedMs: number;
  containerWidth: number;
  axis: SwipeAxis;
  hasPrev: boolean;
  hasNext: boolean;
}

export function evaluateSwipeGesture({
  dx,
  dy,
  elapsedMs,
  containerWidth,
  axis,
  hasPrev,
  hasNext,
}: EvaluateSwipeParams): SwipeDirection | null {
  if (axis !== "horizontal" || dx === 0) return null;

  const direction: SwipeDirection = dx > 0 ? "prev" : "next";
  if (direction === "prev" && !hasPrev) return null;
  if (direction === "next" && !hasNext) return null;

  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  const distanceThreshold = Math.max(
    SWIPE_CONFIG.MIN_COMMIT_DISTANCE_PX,
    containerWidth * SWIPE_CONFIG.MIN_COMMIT_WIDTH_RATIO,
  );

  const isDistanceCommit = absX >= distanceThreshold;
  const velocity = elapsedMs > 0 ? absX / elapsedMs : 0;
  const isFlickCommit =
    absX >= SWIPE_CONFIG.FLICK_MIN_DISTANCE_PX &&
    velocity >= SWIPE_CONFIG.FLICK_MIN_VELOCITY_PX_MS &&
    absX > absY * SWIPE_CONFIG.FLICK_HORIZONTAL_RATIO;

  return isDistanceCommit || isFlickCommit ? direction : null;
}

export function computeDampedDragX(
  dx: number,
  hasPrev: boolean,
  hasNext: boolean,
  maxDistance = 420,
): number {
  const canMoveInDirection = (dx > 0 && hasPrev) || (dx < 0 && hasNext);
  if (canMoveInDirection) {
    return Math.max(-maxDistance, Math.min(maxDistance, dx));
  }
  return Math.max(-56, Math.min(56, dx * 0.22));
}

export function isInteractiveSwipeTarget(
  target: EventTarget | null,
  selector = "button, input, textarea, select",
): boolean {
  if (
    !target ||
    typeof (target as { closest?: unknown }).closest !== "function"
  ) {
    return false;
  }
  return Boolean((target as Element).closest(selector));
}

interface UseModalDeckSwipeOptions {
  enabled: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  stageRef: RefObject<HTMLElement | null>;
  gestureTargetRef?: RefObject<HTMLElement | null>;
  trackRef: RefObject<HTMLElement | null>;
  isAnimatingRef: RefObject<boolean>;
  onDragStart?: () => void;
  onCommit: (action: SwipeCommitAction) => void;
}

interface TouchTrackState {
  active: boolean;
  startX: number;
  startY: number;
  startTime: number;
  axis: SwipeAxis;
  lastDx: number;
  lastDy: number;
  stageWidth: number;
  slidingDir: SwipeDirection | null;
}

export interface AttachModalDeckSwipeParams {
  gestureTarget: HTMLElement;
  stageRef: RefObject<HTMLElement | null>;
  trackRef: RefObject<HTMLElement | null>;
  isAnimatingRef: RefObject<boolean>;
  navRef: RefObject<{ hasPrev: boolean; hasNext: boolean }>;
  callbacksRef: RefObject<{
    onDragStart?: () => void;
    onCommit: (action: SwipeCommitAction) => void;
  }>;
}

export function attachModalDeckSwipe({
  gestureTarget,
  stageRef,
  trackRef,
  isAnimatingRef,
  navRef,
  callbacksRef,
}: AttachModalDeckSwipeParams): () => void {
  const getStageWidth = () =>
    stageRef.current?.clientWidth || gestureTarget.clientWidth || 360;

  const state: TouchTrackState = {
    active: false,
    startX: 0,
    startY: 0,
    startTime: 0,
    axis: null,
    lastDx: 0,
    lastDy: 0,
    stageWidth: 360,
    slidingDir: null,
  };

  // Horizontal swipe/drag settles on pointerup/touchend, after which the
  // browser fires a compatibility click. Swallow that trailing click so
  // backdrop-click-to-close handlers do not close the modal mid-swipe.
  let suppressClickUntil = 0;
  const suppressNextClick = () => {
    suppressClickUntil = Date.now() + 500;
  };
  const onClickCapture = (e: MouseEvent) => {
    if (Date.now() <= suppressClickUntil) {
      suppressClickUntil = 0;
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    if (isInteractiveSwipeTarget(e.target)) {
      state.active = false;
      suppressClickUntil = 0;
      return;
    }
    if (isAnimatingRef.current || e.touches.length !== 1) {
      state.active = false;
      state.slidingDir = null;
      return;
    }
    const touch = e.touches[0];
    const vw = window.innerWidth;
    if (
      vw > 0 &&
      (touch.clientX < SWIPE_CONFIG.EDGE_GUARD_PX ||
        touch.clientX > vw - SWIPE_CONFIG.EDGE_GUARD_PX)
    ) {
      state.active = false;
      state.slidingDir = null;
      return;
    }
    state.active = true;
    state.startX = touch.clientX;
    state.startY = touch.clientY;
    state.startTime = Date.now();
    state.axis = null;
    state.lastDx = 0;
    state.lastDy = 0;
    state.stageWidth = getStageWidth();
    state.slidingDir = null;
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!state.active || isAnimatingRef.current) return;
    if (e.touches.length !== 1) {
      const wasHorizontal = state.axis === "horizontal";
      state.active = false;
      state.slidingDir = null;
      if (wasHorizontal) {
        suppressNextClick();
        callbacksRef.current.onCommit("cancel");
      }
      return;
    }

    const touch = e.touches[0];
    const dx = touch.clientX - state.startX;
    const dy = touch.clientY - state.startY;
    state.lastDx = dx;
    state.lastDy = dy;

    if (state.axis === null) {
      if (Math.hypot(dx, dy) < SWIPE_CONFIG.LOCK_DISTANCE_PX) {
        return;
      }
      state.axis =
        Math.abs(dx) > Math.abs(dy) * SWIPE_CONFIG.HORIZONTAL_LOCK_RATIO
          ? "horizontal"
          : "vertical";

      if (state.axis === "horizontal") {
        callbacksRef.current.onDragStart?.();
        if (trackRef.current) {
          trackRef.current.style.transition = "none";
        }
      }
    }

    if (state.axis === "vertical") {
      return;
    }

    if (e.cancelable) {
      e.preventDefault();
    }

    const track = trackRef.current;
    if (track) {
      const { hasPrev: canPrev, hasNext: canNext } = navRef.current;
      const offset = computeDampedDragX(
        dx,
        canPrev,
        canNext,
        state.stageWidth + 16,
      );
      const nextDir: SwipeDirection | null =
        offset < 0 ? "next" : offset > 0 ? "prev" : null;
      if (nextDir && nextDir !== state.slidingDir) {
        state.slidingDir = nextDir;
        track.setAttribute("data-sliding", nextDir);
      }
      track.style.transform = `translate3d(${offset}px, 0, 0)`;
    }
  };

  const onTouchEnd = () => {
    if (!state.active) return;
    const { axis, lastDx, lastDy, startTime, stageWidth } = state;
    state.active = false;
    state.slidingDir = null;

    if (axis !== "horizontal") return;
    suppressNextClick();

    const elapsedMs = Math.max(1, Date.now() - startTime);
    const { hasPrev: canPrev, hasNext: canNext } = navRef.current;
    const decision = evaluateSwipeGesture({
      dx: lastDx,
      dy: lastDy,
      elapsedMs,
      containerWidth: stageWidth,
      axis,
      hasPrev: canPrev,
      hasNext: canNext,
    });

    callbacksRef.current.onCommit(decision ?? "cancel");
  };

  const onTouchCancel = () => {
    if (!state.active) return;
    const wasHorizontal = state.axis === "horizontal";
    state.active = false;
    state.slidingDir = null;
    if (wasHorizontal) {
      suppressNextClick();
      callbacksRef.current.onCommit("cancel");
    }
  };

  // Desktop mouse horizontal drag swipe
  const mouseState: TouchTrackState = {
    active: false,
    startX: 0,
    startY: 0,
    startTime: 0,
    axis: null,
    lastDx: 0,
    lastDy: 0,
    stageWidth: 360,
    slidingDir: null,
  };

  const finishMouseDrag = () => {
    if (!mouseState.active) return;
    const { axis, lastDx, lastDy, startTime, stageWidth } = mouseState;
    mouseState.active = false;
    mouseState.axis = null;
    mouseState.slidingDir = null;
    if (axis !== "horizontal") return;
    suppressNextClick();

    const elapsedMs = Math.max(1, Date.now() - startTime);
    const { hasPrev: canPrev, hasNext: canNext } = navRef.current;
    const decision = evaluateSwipeGesture({
      dx: lastDx,
      dy: lastDy,
      elapsedMs,
      containerWidth: stageWidth,
      axis,
      hasPrev: canPrev,
      hasNext: canNext,
    });
    callbacksRef.current.onCommit(decision ?? "cancel");
  };

  const onMouseDown = (e: MouseEvent) => {
    if (mouseState.active) {
      finishMouseDrag();
    }
    if (isAnimatingRef.current || e.button !== 0 || e.detail > 1) return;
    if (
      isInteractiveSwipeTarget(
        e.target,
        "button, a, input, textarea, select",
      )
    ) {
      suppressClickUntil = 0;
      return;
    }
    mouseState.active = true;
    mouseState.startX = e.clientX;
    mouseState.startY = e.clientY;
    mouseState.startTime = Date.now();
    mouseState.axis = null;
    mouseState.lastDx = 0;
    mouseState.lastDy = 0;
    mouseState.stageWidth = getStageWidth();
    mouseState.slidingDir = null;
  };

  const onMouseMove = (e: MouseEvent) => {
    if (!mouseState.active) return;
    // Primary button already released (e.g. outside viewport, dragstart, or context menu)
    if ((e.buttons & 1) === 0) {
      finishMouseDrag();
      return;
    }
    if (isAnimatingRef.current) {
      mouseState.active = false;
      mouseState.axis = null;
      mouseState.slidingDir = null;
      return;
    }
    const dx = e.clientX - mouseState.startX;
    const dy = e.clientY - mouseState.startY;
    mouseState.lastDx = dx;
    mouseState.lastDy = dy;

    if (mouseState.axis === null) {
      if (Math.hypot(dx, dy) < SWIPE_CONFIG.LOCK_DISTANCE_PX) return;
      mouseState.axis =
        Math.abs(dx) > Math.abs(dy) * SWIPE_CONFIG.HORIZONTAL_LOCK_RATIO
          ? "horizontal"
          : "vertical";
      if (mouseState.axis === "vertical") {
        mouseState.active = false;
        mouseState.slidingDir = null;
        return;
      }
      window.getSelection()?.removeAllRanges();
      callbacksRef.current.onDragStart?.();
      if (trackRef.current) {
        trackRef.current.style.transition = "none";
      }
    }

    if (mouseState.axis !== "horizontal") return;
    e.preventDefault();

    const track = trackRef.current;
    if (track) {
      const { hasPrev: canPrev, hasNext: canNext } = navRef.current;
      const offset = computeDampedDragX(
        dx,
        canPrev,
        canNext,
        mouseState.stageWidth + 16,
      );
      const nextDir: SwipeDirection | null =
        offset < 0 ? "next" : offset > 0 ? "prev" : null;
      if (nextDir && nextDir !== mouseState.slidingDir) {
        mouseState.slidingDir = nextDir;
        track.setAttribute("data-sliding", nextDir);
      }
      track.style.transform = `translate3d(${offset}px, 0, 0)`;
    }
  };

  const onDragStart = (e: DragEvent) => {
    if (!mouseState.active) return;
    if (mouseState.axis === "horizontal") {
      e.preventDefault();
    }
    finishMouseDrag();
  };

  const onContextMenu = () => {
    if (mouseState.active) {
      finishMouseDrag();
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      if (mouseState.active) finishMouseDrag();
      if (state.active) onTouchCancel();
    }
  };

  // Trackpad horizontal wheel swipe
  let wheelAccumX = 0;
  let wheelResetTimer: number | null = null;
  let wheelCooldownUntil = 0;

  const onWheel = (e: WheelEvent) => {
    const absX = Math.abs(e.deltaX);
    const absY = Math.abs(e.deltaY);
    if (absX <= absY * 1.6 || absX < 8) return;

    if (e.cancelable) e.preventDefault();

    const now = Date.now();
    if (isAnimatingRef.current || now < wheelCooldownUntil) return;

    wheelAccumX += e.deltaX;
    if (wheelResetTimer !== null) window.clearTimeout(wheelResetTimer);
    wheelResetTimer = window.setTimeout(() => {
      wheelAccumX = 0;
      wheelResetTimer = null;
    }, 160);

    if (Math.abs(wheelAccumX) >= 70) {
      const direction: SwipeDirection = wheelAccumX > 0 ? "next" : "prev";
      wheelAccumX = 0;
      wheelCooldownUntil = now + 450;
      const { hasPrev: canPrev, hasNext: canNext } = navRef.current;
      if (
        (direction === "prev" && canPrev) ||
        (direction === "next" && canNext)
      ) {
        callbacksRef.current.onCommit(direction);
      }
    }
  };

  gestureTarget.addEventListener("touchstart", onTouchStart, { passive: true });
  gestureTarget.addEventListener("touchmove", onTouchMove, { passive: false });
  gestureTarget.addEventListener("touchend", onTouchEnd, { passive: true });
  gestureTarget.addEventListener("touchcancel", onTouchCancel, { passive: true });
  gestureTarget.addEventListener("mousedown", onMouseDown);
  gestureTarget.addEventListener("dragstart", onDragStart);
  gestureTarget.addEventListener("wheel", onWheel, { passive: false });
  gestureTarget.addEventListener("click", onClickCapture, {
    capture: true,
  });
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", finishMouseDrag);
  window.addEventListener("blur", finishMouseDrag);
  window.addEventListener("contextmenu", onContextMenu);
  document.addEventListener("visibilitychange", onVisibilityChange);

  return () => {
    if (wheelResetTimer !== null) window.clearTimeout(wheelResetTimer);
    const hadHorizontalDrag =
      (state.active && state.axis === "horizontal") ||
      (mouseState.active && mouseState.axis === "horizontal");
    state.active = false;
    state.axis = null;
    state.slidingDir = null;
    mouseState.active = false;
    mouseState.axis = null;
    mouseState.slidingDir = null;
    if (hadHorizontalDrag) {
      callbacksRef.current.onCommit("cancel");
    }
    gestureTarget.removeEventListener("touchstart", onTouchStart);
    gestureTarget.removeEventListener("touchmove", onTouchMove);
    gestureTarget.removeEventListener("touchend", onTouchEnd);
    gestureTarget.removeEventListener("touchcancel", onTouchCancel);
    gestureTarget.removeEventListener("mousedown", onMouseDown);
    gestureTarget.removeEventListener("dragstart", onDragStart);
    gestureTarget.removeEventListener("wheel", onWheel);
    gestureTarget.removeEventListener("click", onClickCapture, {
      capture: true,
    });
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", finishMouseDrag);
    window.removeEventListener("blur", finishMouseDrag);
    window.removeEventListener("contextmenu", onContextMenu);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}

export function useModalDeckSwipe({
  enabled,
  hasPrev,
  hasNext,
  stageRef,
  gestureTargetRef,
  trackRef,
  isAnimatingRef,
  onDragStart,
  onCommit,
}: UseModalDeckSwipeOptions) {
  const callbacksRef = useRef({ onDragStart, onCommit });
  callbacksRef.current = { onDragStart, onCommit };
  const navRef = useRef({ hasPrev, hasNext });
  navRef.current = { hasPrev, hasNext };

  useEffect(() => {
    const gestureTarget = gestureTargetRef?.current ?? stageRef.current;
    if (!enabled || !gestureTarget) return;

    return attachModalDeckSwipe({
      gestureTarget,
      stageRef,
      trackRef,
      isAnimatingRef,
      navRef,
      callbacksRef,
    });
  }, [
    enabled,
    stageRef,
    gestureTargetRef,
    trackRef,
    isAnimatingRef,
  ]);
}
