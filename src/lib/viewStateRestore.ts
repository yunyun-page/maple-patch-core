export const BEFORE_UPDATE_RELOAD_EVENT = "maple:before-update-reload";
export const VIEW_STATE_STORAGE_KEY = "maple_patch_restore_view_v1";
export const VIEW_STATE_TTL_MS = 30_000;

export interface SavedFeedViewState {
  patchId: string;
  expandedItemId: string | null;
  overviewOpen: boolean;
  category: string;
  query: string;
  personaGroup?: string | null;
  job?: string | null;
  impact?: string | null;
  scrollY: number;
  detailScrollTop: number;
  savedAt: number;
}

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function saveFeedViewState(
  state: Omit<SavedFeedViewState, "savedAt">,
  storage: StorageLike | null = getDefaultStorage(),
  now: number = Date.now(),
): void {
  if (!storage) return;
  try {
    const payload: SavedFeedViewState = {
      ...state,
      savedAt: now,
    };
    storage.setItem(VIEW_STATE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // sessionStorage unavailable (private mode / quota) — skip silently.
  }
}

export function consumeFeedViewState(
  expectedPatchId: string,
  storage: StorageLike | null = getDefaultStorage(),
  now: number = Date.now(),
): SavedFeedViewState | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(VIEW_STATE_STORAGE_KEY);
    storage.removeItem(VIEW_STATE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<SavedFeedViewState>;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.patchId !== expectedPatchId) return null;
    if (typeof parsed.savedAt !== "number" || !Number.isFinite(parsed.savedAt)) {
      return null;
    }
    const age = now - parsed.savedAt;
    if (age < 0 || age > VIEW_STATE_TTL_MS) return null;

    const restored: SavedFeedViewState = {
      patchId: parsed.patchId,
      expandedItemId:
        typeof parsed.expandedItemId === "string" && parsed.expandedItemId.length > 0
          ? parsed.expandedItemId
          : null,
      overviewOpen: parsed.overviewOpen === true,
      category: typeof parsed.category === "string" ? parsed.category : "all",
      query: typeof parsed.query === "string" ? parsed.query : "",
      scrollY:
        typeof parsed.scrollY === "number" && Number.isFinite(parsed.scrollY) && parsed.scrollY >= 0
          ? parsed.scrollY
          : 0,
      detailScrollTop:
        typeof parsed.detailScrollTop === "number" &&
        Number.isFinite(parsed.detailScrollTop) &&
        parsed.detailScrollTop >= 0
          ? parsed.detailScrollTop
          : 0,
      savedAt: parsed.savedAt,
    };

    if (typeof parsed.personaGroup === "string" && parsed.personaGroup.length > 0) {
      restored.personaGroup = parsed.personaGroup;
    } else if (parsed.personaGroup === null) {
      restored.personaGroup = null;
    }

    if (typeof parsed.job === "string" && parsed.job.length > 0) {
      restored.job = parsed.job;
    } else if (parsed.job === null) {
      restored.job = null;
    }

    if (typeof parsed.impact === "string" && parsed.impact.length > 0) {
      restored.impact = parsed.impact;
    } else if (parsed.impact === null) {
      restored.impact = null;
    }

    return restored;
  } catch {
    return null;
  }
}
