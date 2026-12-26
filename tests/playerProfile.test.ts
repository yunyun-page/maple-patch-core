import { describe, expect, it } from "vitest";
import {
  EMPTY_PLAYER_PROFILE,
  PLAYER_PROFILE_STORAGE_KEY,
  clearPlayerProfileState,
  hasActiveProfile,
  loadPlayerProfileState,
  sanitizePlayerProfile,
  savePlayerProfileState,
} from "@/lib/playerProfile";
import type { StorageLike } from "@/lib/viewStateRestore";

function createMemoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function createThrowingStorage(): StorageLike {
  return {
    getItem: () => {
      throw new Error("SecurityError: storage denied");
    },
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {
      throw new Error("SecurityError: storage denied");
    },
  };
}

describe("playerProfile storage and sanitization", () => {
  it("persists and restores a player profile and enabled toggle", () => {
    const storage = createMemoryStorage();
    savePlayerProfileState(
      {
        profile: {
          tier: "mid_spec",
          playStyles: ["cosmetic", "single_world"],
          mainJob: "  메카닉  ",
        },
        enabled: false,
      },
      storage,
    );

    const loaded = loadPlayerProfileState(storage);
    expect(loaded).toEqual({
      profile: {
        tier: "mid_spec",
        playStyles: ["cosmetic", "single_world"],
        mainJob: "메카닉",
      },
      enabled: false,
    });
    expect(hasActiveProfile(loaded.profile)).toBe(true);

    clearPlayerProfileState(storage);
    expect(storage.data.has(PLAYER_PROFILE_STORAGE_KEY)).toBe(false);
    expect(loadPlayerProfileState(storage).profile).toEqual(EMPTY_PLAYER_PROFILE);
  });

  it("removes storage entry when saving an empty profile", () => {
    const storage = createMemoryStorage();
    savePlayerProfileState(
      { profile: { tier: "high_spec", playStyles: [], mainJob: "" }, enabled: true },
      storage,
    );
    expect(storage.data.has(PLAYER_PROFILE_STORAGE_KEY)).toBe(true);

    savePlayerProfileState(
      { profile: EMPTY_PLAYER_PROFILE, enabled: true },
      storage,
    );
    expect(storage.data.has(PLAYER_PROFILE_STORAGE_KEY)).toBe(false);
  });

  it("sanitizes invalid or duplicated fields from corrupted payloads", () => {
    const storage = createMemoryStorage();
    storage.setItem(
      PLAYER_PROFILE_STORAGE_KEY,
      JSON.stringify({
        profile: {
          tier: "invalid_tier",
          playStyles: ["cosmetic", "cosmetic", "unknown", 123],
          mainJob: "  보마  ",
        },
        enabled: "not-a-boolean",
      }),
    );

    expect(loadPlayerProfileState(storage)).toEqual({
      profile: {
        tier: null,
        playStyles: ["cosmetic"],
        mainJob: "보마",
      },
      enabled: true,
    });

    storage.setItem(PLAYER_PROFILE_STORAGE_KEY, "{broken-json");
    expect(loadPlayerProfileState(storage)).toEqual({
      profile: EMPTY_PLAYER_PROFILE,
      enabled: true,
    });

    expect(sanitizePlayerProfile(null)).toEqual(EMPTY_PLAYER_PROFILE);
  });

  it("falls back silently without throwing when browser storage is unavailable", () => {
    const broken = createThrowingStorage();

    expect(() =>
      savePlayerProfileState(
        { profile: { tier: "low_spec", playStyles: [], mainJob: "" }, enabled: true },
        broken,
      ),
    ).not.toThrow();

    expect(loadPlayerProfileState(broken)).toEqual({
      profile: EMPTY_PLAYER_PROFILE,
      enabled: true,
    });

    expect(() => clearPlayerProfileState(broken)).not.toThrow();
    expect(loadPlayerProfileState(null)).toEqual({
      profile: EMPTY_PLAYER_PROFILE,
      enabled: true,
    });
  });
});
