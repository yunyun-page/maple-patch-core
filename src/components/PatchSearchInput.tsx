import { Search, X } from "lucide-react";
import { useEffect, useState, type KeyboardEvent, type RefObject } from "react";

interface PatchSearchInputProps {
  value: string;
  onChange: (next: string) => void;
  onFocus?: () => void;
  /** Result count shown while a query is active; null hides it. */
  resultCount?: number | null;
  inputRef?: RefObject<HTMLInputElement | null>;
}

export interface NavigatorPlatformLike {
  userAgentData?: { platform?: string };
  platform?: string;
  userAgent?: string;
}

export function isApplePlatform(
  navigatorLike?: NavigatorPlatformLike | null,
): boolean {
  if (!navigatorLike) return false;
  const platform =
    navigatorLike.userAgentData?.platform ||
    navigatorLike.platform ||
    navigatorLike.userAgent ||
    "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function PatchSearchInput({
  value,
  onChange,
  onFocus,
  resultCount,
  inputRef,
}: PatchSearchInputProps) {
  const hasQuery = value.trim() !== "";
  const [shortcutLabel, setShortcutLabel] = useState("Ctrl+K");

  useEffect(() => {
    if (isApplePlatform(window.navigator as NavigatorPlatformLike)) {
      setShortcutLabel("⌘K");
    }
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Escape") return;
    // Layered Escape: clear the query first, then blur. Stop propagation so
    // the detail pane's Escape-to-close shortcut does not also fire.
    e.preventDefault();
    e.stopPropagation();
    if (value) {
      onChange("");
    } else {
      inputRef?.current?.blur();
    }
  };

  return (
    <div className="flex items-center gap-2">
      <div className="relative w-full sm:w-56 lg:w-[220px] xl:w-[260px]">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
        />
        <input
          ref={inputRef}
          type="search"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={onFocus}
          onKeyDown={handleKeyDown}
          placeholder="직업·상향/하향·스펙 검색"
          aria-label="패치 항목 검색"
          aria-keyshortcuts="Control+K Meta+K"
          className={`h-9 w-full rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] pl-9 ${
            hasQuery ? "pr-9" : "pr-9 sm:pr-16"
          } text-sm ui-ink outline-none placeholder:text-[var(--ink-muted)] transition-colors focus:border-[var(--accent)] focus:shadow-[0_0_0_2px_var(--accent-glow)] [&::-webkit-search-cancel-button]:hidden`}
        />
        {hasQuery ? (
          <button
            type="button"
            aria-label="검색어 지우기"
            onClick={() => {
              onChange("");
              inputRef?.current?.focus();
            }}
            className="absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-[var(--ink-muted)] transition-colors hover:bg-[var(--pill-bg)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : (
          <kbd
            aria-hidden="true"
            className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 whitespace-nowrap rounded border border-[var(--line)] bg-[var(--pill-bg)] px-1.5 py-0.5 text-[11px] font-semibold leading-none ui-ink-sub sm:block"
          >
            {shortcutLabel}
          </kbd>
        )}
      </div>
      {hasQuery && resultCount !== null && resultCount !== undefined && (
        <span
          role="status"
          aria-live="polite"
          className="shrink-0 text-xs font-semibold tabular-nums ui-ink-sub"
        >
          {resultCount}건
        </span>
      )}
    </div>
  );
}
