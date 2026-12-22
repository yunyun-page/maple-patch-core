import type { PatchSummary } from "@/lib/schema";

const fullPatchPromiseCache = new Map<string, Promise<PatchSummary>>();
const fullPatchValueCache = new Map<string, PatchSummary>();

export function getCachedFullPatch(url: string): PatchSummary | null {
  return fullPatchValueCache.get(url) ?? null;
}

export function fetchFullPatch(
  url: string,
  expectedPatchId: string,
  fetcher: typeof fetch = fetch,
): Promise<PatchSummary> {
  const cachedValue = fullPatchValueCache.get(url);
  if (cachedValue) {
    return Promise.resolve(cachedValue);
  }

  const inflight = fullPatchPromiseCache.get(url);
  if (inflight) {
    return inflight;
  }

  const promise = (async () => {
    const res = await fetcher(url, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch patch data (HTTP ${res.status})`);
    }
    const data = (await res.json()) as PatchSummary;
    if (
      !data ||
      typeof data !== "object" ||
      data.id !== expectedPatchId ||
      !Array.isArray(data.items)
    ) {
      throw new Error("Invalid patch detail payload");
    }
    fullPatchValueCache.set(url, data);
    return data;
  })().catch((err) => {
    // Evict failed promise so subsequent retries perform a fresh request.
    fullPatchPromiseCache.delete(url);
    throw err;
  });

  fullPatchPromiseCache.set(url, promise);
  return promise;
}

/** Exposed for unit tests to isolate cache state between test cases. */
export function clearFullPatchCache(): void {
  fullPatchPromiseCache.clear();
  fullPatchValueCache.clear();
}
