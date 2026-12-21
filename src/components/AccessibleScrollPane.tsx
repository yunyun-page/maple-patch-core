import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
} from "react";

const DEFAULT_OVERFLOW_ROLE_DESCRIPTION = "스크롤 가능한 영역";
const OVERFLOW_TOLERANCE_PX = 2;

export interface AccessibleScrollPaneProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "tabIndex" | "role"> {
  /**
   * When false (e.g. off-screen deck preview slides), omits tabIndex,
   * role="region", and accessible name so inactive panes stay unfocusable
   * and excluded from screen reader landmark lists.
   * Defaults to true.
   */
  active?: boolean;
  /** ID of the heading element labelling this scroll region. */
  labelledBy?: string;
  /** Accessible label fallback when `labelledBy` is not provided. */
  label?: string;
  /**
   * Optional controlled overflow state (e.g. from `useScrollIndicator`).
   * When omitted and `active` is true, vertical overflow is measured via
   * `ResizeObserver`.
   */
  hasOverflow?: boolean;
  /**
   * Custom `aria-roledescription` announced when active and overflowing.
   * Defaults to `"스크롤 가능한 영역"`.
   */
  roleDescription?: string;
}

export const AccessibleScrollPane = forwardRef<
  HTMLDivElement,
  AccessibleScrollPaneProps
>(function AccessibleScrollPane(
  {
    active = true,
    labelledBy,
    label,
    hasOverflow,
    roleDescription = DEFAULT_OVERFLOW_ROLE_DESCRIPTION,
    className,
    children,
    ...rest
  },
  forwardedRef,
) {
  const localRef = useRef<HTMLDivElement | null>(null);
  const [measuredOverflow, setMeasuredOverflow] = useState(false);

  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      localRef.current = node;
      if (typeof forwardedRef === "function") {
        forwardedRef(node);
      } else if (forwardedRef) {
        forwardedRef.current = node;
      }
    },
    [forwardedRef],
  );

  useEffect(() => {
    if (!active || hasOverflow !== undefined) return;
    const el = localRef.current;
    if (!el) return;

    const measure = () => {
      const next = el.scrollHeight - el.clientHeight > OVERFLOW_TOLERANCE_PX;
      setMeasuredOverflow((prev) => (prev === next ? prev : next));
    };

    measure();
    const rafId = window.requestAnimationFrame(measure);
    if (typeof ResizeObserver === "undefined") {
      return () => window.cancelAnimationFrame(rafId);
    }

    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) {
      ro.observe(el.firstElementChild);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [active, hasOverflow]);

  const isOverflowing = active
    ? (hasOverflow ?? measuredOverflow)
    : false;

  const combinedClassName = active
    ? className
      ? `accessible-scroll-pane ${className}`
      : "accessible-scroll-pane"
    : className;

  return (
    <div
      {...rest}
      ref={setRefs}
      tabIndex={active ? 0 : undefined}
      role={active ? "region" : undefined}
      aria-labelledby={active ? labelledBy : undefined}
      aria-label={active && !labelledBy ? label : undefined}
      aria-roledescription={
        active && isOverflowing && roleDescription ? roleDescription : undefined
      }
      data-scroll-pane={active ? "true" : undefined}
      data-overflow={active ? (isOverflowing ? "true" : "false") : undefined}
      className={combinedClassName}
    >
      {children}
    </div>
  );
});
