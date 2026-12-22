import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FilePatchRepository } from "@/lib/repository";
import { PatchSummarySchema } from "@/lib/schema";
import { validateAndNormalizePatch } from "@/pipeline/validator";

describe("PatchRepository & patch dataset integrity", () => {
  it("loads and validates index.json and every indexed patch file dynamically", async () => {
    const repo = new FilePatchRepository();
    const list = await repo.listPatches();
    expect(list.length).toBeGreaterThanOrEqual(1);

    // Ensure descending publishedAt ordering
    for (let i = 1; i < list.length; i++) {
      expect(list[i - 1].publishedAt >= list[i].publishedAt).toBe(true);
    }

    for (const entry of list) {
      const patch = await repo.getPatchById(entry.id);
      expect(patch).not.toBeNull();
      expect(patch?.id).toBe(entry.id);
      expect(patch?.version).toBe(entry.version);
      expect(patch?.server).toBe(entry.server);
      expect(patch?.title).toBe(entry.title);
      expect(patch?.publishedAt).toBe(entry.publishedAt);
      expect(patch?.updatedAt).toBe(entry.updatedAt);
      expect(patch?.items.length).toBe(entry.totalItems);
      expect(patch?.tldr).toHaveLength(3);
      expect(patch?.items.every((i) => typeof i.baseScore === "number")).toBe(
        true,
      );
    }

    const latest = await repo.getLatestPatch();
    expect(latest).not.toBeNull();
    expect(latest?.id).toBe(list[0].id);
  });

  it("validates structural integrity of the 1.2.421-live patch dataset", async () => {
    const repo = new FilePatchRepository();
    const seed = await repo.getPatchById("1.2.421-live");
    expect(seed).not.toBeNull();
    expect(seed?.version).toBe("1.2.421");
    expect(seed?.items.length).toBeGreaterThanOrEqual(1);
    expect(
      seed?.items.every(
        (i) =>
          i.categories.length >= 1 &&
          i.baseScore >= 0 &&
          i.baseScore <= 100,
      ),
    ).toBe(true);
    expect(() => validateAndNormalizePatch(seed)).not.toThrow();
  });

  it("rejects path traversal and invalid patch IDs safely", async () => {
    const repo = new FilePatchRepository();
    expect(await repo.getPatchById("../package")).toBeNull();
    expect(await repo.getPatchById("../../etc/passwd")).toBeNull();
    expect(await repo.getPatchById("1.2.421-live/../index")).toBeNull();
    expect(await repo.getPatchById("")).toBeNull();
  });

  it("rejects unsafe ids and malformed dates at the schema layer", async () => {
    const repo = new FilePatchRepository();
    const seed = await repo.getPatchById("1.2.421-live");
    expect(seed).not.toBeNull();
    const clone = structuredClone(seed!);

    expect(() =>
      PatchSummarySchema.parse({ ...clone, id: "../evil" }),
    ).toThrow();
    expect(() =>
      PatchSummarySchema.parse({
        ...clone,
        items: [{ ...clone.items[0], id: "has space/slash" }],
      }),
    ).toThrow();
    expect(() =>
      PatchSummarySchema.parse({ ...clone, publishedAt: "2026-13-40" }),
    ).toThrow();
    expect(() =>
      PatchSummarySchema.parse({ ...clone, publishedAt: "2026-1-1" }),
    ).toThrow();
  });

  it("returns null for missing files but throws on corrupt patch JSON", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "maple-patch-"));
    const repo = new FilePatchRepository(dir);
    expect(await repo.getPatchById("missing-1")).toBeNull();

    await writeFile(
      path.join(dir, "broken-1.json"),
      JSON.stringify({ id: "broken-1", nope: true }),
      "utf-8",
    );
    await expect(repo.getPatchById("broken-1")).rejects.toThrow();
  });

  it("enforces HTTPS maplestory.nexon.com allowlist on sourceUrl and sourceNotices[].url", async () => {
    const repo = new FilePatchRepository();
    const seed = await repo.getPatchById("1.2.421-live");
    expect(seed).not.toBeNull();
    const base = structuredClone(seed!);

    expect(() =>
      PatchSummarySchema.parse({
        ...base,
        sourceUrl: "https://maplestory.nexon.com/news/update/816",
        sourceNotices: [
          {
            title: "공식 업데이트 공지",
            url: "https://MAPLESTORY.NEXON.COM/testworld/news/all/213",
          },
        ],
      }),
    ).not.toThrow();

    const invalidUrls = [
      "http://maplestory.nexon.com/news/update/816",
      "https://example.invalid/inert-notice",
      "https://evil.maplestory.nexon.com/news/update/816",
      "https://maplestory.nexon.com.evil.com/news/update/816",
      "https://user:pass@maplestory.nexon.com/news/update/816",
      "https://maplestory.nexon.com:8443/news/update/816",
      "javascript:alert(1)",
      "not-a-url",
    ];

    for (const url of invalidUrls) {
      expect(
        () => PatchSummarySchema.parse({ ...base, sourceUrl: url }),
        `sourceUrl should reject ${url}`,
      ).toThrow();
      expect(
        () =>
          PatchSummarySchema.parse({
            ...base,
            sourceNotices: [{ title: "Official Notice", url }],
          }),
        `sourceNotices[].url should reject ${url}`,
      ).toThrow();
    }
  });
});
