import { describe, expect, it } from "vitest";
import { GET } from "@/pages/version.json";
import {
  GET as GET_PATCH_DATA,
  getStaticPaths as getPatchDataStaticPaths,
} from "@/pages/patch-data/[buildId]/[id].json";
import { BUILD_ID } from "@/lib/buildVersion";
import type { PatchSummary } from "@/lib/schema";

describe("GET /version.json endpoint", () => {
  it("returns the current buildId as no-store JSON", async () => {
    const res = await GET({} as Parameters<typeof GET>[0]);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as { buildId: string };
    expect(body.buildId).toBe(BUILD_ID);
    expect(body.buildId.length).toBeGreaterThan(0);
  });
});

describe("GET /patch-data/[buildId]/[id].json endpoint", () => {
  it("emits build-scoped static paths for all patches and serves full immutable JSON", async () => {
    const paths = (await getPatchDataStaticPaths({} as never)) as Array<{
      params: { buildId: string; id: string };
    }>;
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((p) => p.params.buildId === BUILD_ID)).toBe(true);

    const sampleId = paths[0].params.id;
    const res = await GET_PATCH_DATA({
      params: { buildId: BUILD_ID, id: sampleId },
    } as unknown as Parameters<typeof GET_PATCH_DATA>[0]);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    const body = (await res.json()) as PatchSummary;
    expect(body.id).toBe(sampleId);
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.items.length).toBeGreaterThan(0);
  });

  it("returns 404 with no-store for unknown patch ids", async () => {
    const res = await GET_PATCH_DATA({
      params: { buildId: BUILD_ID, id: "nonexistent-patch" },
    } as unknown as Parameters<typeof GET_PATCH_DATA>[0]);
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});
