import { describe, expect, it } from "vitest";
import {
  isSearchShortcutEvent,
  type SearchShortcutEventLike,
} from "@/components/AxiosPatchFeed";
import { isApplePlatform } from "@/components/PatchSearchInput";

function makeKeyEvent(
  overrides: Partial<SearchShortcutEventLike> = {},
): SearchShortcutEventLike {
  return {
    key: "k",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    target: { tagName: "BODY", isContentEditable: false },
    ...overrides,
  };
}

describe("isSearchShortcutEvent", () => {
  it("rejects unmodified '/' and unmodified 'k'", () => {
    expect(isSearchShortcutEvent(makeKeyEvent({ key: "/" }), false)).toBe(
      false,
    );
    expect(isSearchShortcutEvent(makeKeyEvent({ key: "k" }), false)).toBe(
      false,
    );
  });

  it("matches Ctrl+K and Cmd+K regardless of key casing", () => {
    expect(
      isSearchShortcutEvent(makeKeyEvent({ key: "k", ctrlKey: true }), false),
    ).toBe(true);
    expect(
      isSearchShortcutEvent(makeKeyEvent({ key: "K", ctrlKey: true }), false),
    ).toBe(true);
    expect(
      isSearchShortcutEvent(makeKeyEvent({ key: "k", metaKey: true }), false),
    ).toBe(true);
    expect(
      isSearchShortcutEvent(makeKeyEvent({ key: "K", metaKey: true }), false),
    ).toBe(true);
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({ key: "k", ctrlKey: true, target: null }),
        false,
      ),
    ).toBe(true);
  });

  it("rejects shortcuts with extra Alt or Shift modifiers", () => {
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({ key: "k", ctrlKey: true, altKey: true }),
        false,
      ),
    ).toBe(false);
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({ key: "k", metaKey: true, altKey: true }),
        false,
      ),
    ).toBe(false);
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({ key: "k", ctrlKey: true, shiftKey: true }),
        false,
      ),
    ).toBe(false);
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({ key: "k", metaKey: true, shiftKey: true }),
        false,
      ),
    ).toBe(false);
  });

  it("rejects events during IME composition", () => {
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({ key: "k", ctrlKey: true, isComposing: true }),
        false,
      ),
    ).toBe(false);
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({ key: "k", metaKey: true, isComposing: true }),
        false,
      ),
    ).toBe(false);
  });

  it("rejects events targeting editable elements", () => {
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({
          key: "k",
          ctrlKey: true,
          target: { tagName: "INPUT" },
        }),
        false,
      ),
    ).toBe(false);
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({
          key: "k",
          metaKey: true,
          target: { tagName: "TEXTAREA" },
        }),
        false,
      ),
    ).toBe(false);
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({
          key: "k",
          ctrlKey: true,
          target: { tagName: "SELECT" },
        }),
        false,
      ),
    ).toBe(false);
    expect(
      isSearchShortcutEvent(
        makeKeyEvent({
          key: "k",
          ctrlKey: true,
          target: { tagName: "DIV", isContentEditable: true },
        }),
        false,
      ),
    ).toBe(false);
  });

  it("rejects events when the mobile modal is open", () => {
    expect(
      isSearchShortcutEvent(makeKeyEvent({ key: "k", ctrlKey: true }), true),
    ).toBe(false);
    expect(
      isSearchShortcutEvent(makeKeyEvent({ key: "k", metaKey: true }), true),
    ).toBe(false);
  });
});

describe("isApplePlatform", () => {
  it("detects Apple platforms from userAgentData, platform, or userAgent", () => {
    expect(isApplePlatform({ userAgentData: { platform: "macOS" } })).toBe(
      true,
    );
    expect(isApplePlatform({ platform: "MacIntel" })).toBe(true);
    expect(isApplePlatform({ platform: "iPhone" })).toBe(true);
    expect(
      isApplePlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)" }),
    ).toBe(true);
  });

  it("returns false for non-Apple platforms or missing navigator", () => {
    expect(isApplePlatform({ userAgentData: { platform: "Windows" } })).toBe(
      false,
    );
    expect(isApplePlatform({ platform: "Linux x86_64" })).toBe(false);
    expect(isApplePlatform(null)).toBe(false);
    expect(isApplePlatform(undefined)).toBe(false);
  });
});
