import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as searchModule from "@/algorithms/search";
import { resolveItemRevisionMap } from "@/algorithms/revisions";
import { AxiosPatchFeed } from "@/components/AxiosPatchFeed";
import {
  buildPatchDataUrl,
  projectPatchFeedSummary,
} from "@/lib/feedSummary";
import {
  clearFullPatchCache,
  fetchFullPatch,
  getCachedFullPatch,
} from "@/lib/patchDetailLoader";
import type { PatchSummary } from "@/lib/schema";

function loadFixturePatch(id: string): PatchSummary {
  const raw = readFileSync(
    path.resolve(process.cwd(), "data/patches", `${id}.json`),
    "utf-8",
  );
  return JSON.parse(raw) as PatchSummary;
}

describe("projectPatchFeedSummary", () => {
  it("strips detail-only fields, pre-ranks items, and truncates details to 2 preview bullets", () => {
    const full: PatchSummary = {
      id: "1.2.999-live",
      version: "1.2.999",
      server: "live",
      title: "테스트 패치",
      publishedAt: "2026-06-01",
      updatedAt: "2026-06-01",
      sourceUrl: "https://example.com/notice/1",
      previousVersionId: "1.2.998-live",
      tldr: ["요약 1", "요약 2", "요약 3"],
      diff_from_prev: [
        {
          categories: ["balance"],
          summary: "보우마스터 수정 (6월 2일 수정)",
          detail: "장문의 상세 수정 내역 텍스트",
          severity: "major",
          updatedAt: "2026-06-02",
        },
      ],
      items: [
        {
          id: "low-score",
          baseScore: 40,
          categories: ["cosmetic"],
          title: "코디 신규 추가",
          subtitle: "로얄 스타일",
          summary: "신규 치장 아이템이 추가됩니다.",
          details: ["세부 1", "세부 2", "세부 3", "세부 4"],
          persona_impacts: [
            {
              group: "cosmetic",
              impact: "neutral",
              reason: "이 장문의 사유는 상세 뷰에서만 필요합니다.",
            },
          ],
          warnings: [],
          cosmetic_meta: {
            image_urls: ["https://example.com/a.png"],
            dyeable: false,
            tradable: true,
            shared_scope: "동일 직업군",
          },
          diff_from_prev: null,
        },
        {
          id: "high-score",
          baseScore: 90,
          categories: ["balance", "bm"],
          title: "보우마스터 스킬 개편 및 패키지",
          subtitle: "숨겨질 부제",
          summary: "보우마스터 애로우 스트림 상향 및 패키지 출시.",
          details: ["1번 항목", "2번 항목", "3번 항목"],
          persona_impacts: [
            {
              group: "job_specific",
              job: "보우마스터",
              impact: "buff",
              reason: "총딜 8% 상승으로 최상위권 진입",
            },
          ],
          warnings: ["메포 불가"],
          balance_analysis: {
            job: "보우마스터",
            skill: "애로우 스트림",
            theoretical_damage_delta_pct: 8,
            structural_tags: ["시전_시간_단축"],
            verdict: "긴 밸런스 판정 텍스트는 상세 뷰 전용",
          },
          bm_cost_breakdown: {
            item_name: "스페셜 패키지",
            unit_price: 9900,
            max_milestone_count: 5,
            max_milestone_total: 49500,
            maple_point_allowed: false,
            tradable: false,
            auction_note: "경매장 거래 불가 상세 설명",
          },
          diff_from_prev: "6월 2일 수치 상향 수정",
        },
      ],
    };

    const summary = projectPatchFeedSummary(full);

    // Pre-ranked by baseScore descending
    expect(summary.items.map((i) => i.id)).toEqual(["high-score", "low-score"]);
    // Pre-resolved updatedAt from diff_from_prev
    expect(summary.updatedAt).toBe("2026-06-02");
    expect("previousVersionId" in summary).toBe(false);

    // Top-level diff drops detail & severity
    expect(summary.diff_from_prev).toEqual([
      {
        categories: ["balance"],
        summary: "보우마스터 수정 (6월 2일 수정)",
        kind: "modified",
        dateShort: "06/02",
      },
    ]);

    const [first, second] = summary.items;
    // Details truncated to 2
    expect(first.details).toEqual(["1번 항목", "2번 항목"]);
    expect(second.details).toEqual(["세부 1", "세부 2"]);

    // Subtitle omitted when bm_cost_breakdown is present, preserved otherwise
    expect(first.subtitle).toBeUndefined();
    expect(second.subtitle).toBe("로얄 스타일");

    // Detail-only nested fields stripped
    expect(first.balance_analysis).toEqual({
      theoretical_damage_delta_pct: 8,
      structural_tags: ["시전_시간_단축"],
    });
    expect("verdict" in (first.balance_analysis ?? {})).toBe(false);
    expect("job" in (first.balance_analysis ?? {})).toBe(false);

    expect(first.bm_cost_breakdown).toEqual({
      unit_price: 9900,
      max_milestone_count: 5,
      max_milestone_total: 49500,
      maple_point_allowed: false,
      tradable: false,
    });
    expect("item_name" in (first.bm_cost_breakdown ?? {})).toBe(false);
    expect("auction_note" in (first.bm_cost_breakdown ?? {})).toBe(false);

    // Persona reasons are now kept (clamped to one line) for the card's
    // "Why it matters" text; full-length reasons live in the detail view.
    expect(first.persona_impacts).toEqual([
      {
        group: "job_specific",
        job: "보우마스터",
        impact: "buff",
        reason: "총딜 8% 상승으로 최상위권 진입",
      },
    ]);
    expect("cosmetic_meta" in (second.persona_impacts?.[0] ?? {})).toBe(false);

    // Cosmetic meta, baseScore, empty warnings omitted
    expect("cosmetic_meta" in second).toBe(false);
    expect("baseScore" in first).toBe(false);
    expect(second.warnings).toBeUndefined();

    // Revision badge pre-resolved without full diff text
    expect(first.revision).toEqual({ kind: "modified", dateShort: "06/02" });
    expect("diff_from_prev" in first).toBe(false);
  });

  it("substantially reduces serialized JSON payload on real patch fixtures", () => {
    for (const id of ["1.2.421-live", "1.2.209-test"]) {
      const full = loadFixturePatch(id);
      const trimmed = projectPatchFeedSummary(full);
      const fullBytes = Buffer.byteLength(JSON.stringify(full), "utf-8");
      const trimmedBytes = Buffer.byteLength(JSON.stringify(trimmed), "utf-8");
      // Budget allows persona reasons (≤120 chars each) for the card
      // "Why it matters" line; heavy fields (details>2, verdicts,
      // cosmetic_meta, baseScore) are still stripped.
      expect(trimmedBytes).toBeLessThan(fullBytes * 0.9);
    }
  });
});

describe("deferred search indexing regression", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not invoke buildSearchIndex during initial SSR/hydration render when query is empty", () => {
    const full = loadFixturePatch("1.2.209-test");
    const trimmed = projectPatchFeedSummary(full);
    const spy = vi.spyOn(searchModule, "buildSearchIndex");

    const html = renderToStaticMarkup(
      createElement(AxiosPatchFeed, {
        patch: trimmed,
        detailDataUrl: buildPatchDataUrl(full.id, "test-build"),
      }),
    );

    expect(spy).toHaveBeenCalledTimes(0);
    // Complete initial masthead, overview, category filter strip, and story cards rendered in SSR HTML
    expect(html).toContain(full.title);
    expect(html).toContain(full.tldr[0]);
    expect(html).toContain("카테고리 필터");
    expect(html).toContain(`item-${trimmed.items[0].id}`);
  });

  it("produces identical Korean, choseong, and synonym search results once full patch is indexed", () => {
    const full = loadFixturePatch("1.2.209-test");
    const trimmed = projectPatchFeedSummary(full);
    const revisionMap = resolveItemRevisionMap(full);
    const fullIndex = searchModule.buildSearchIndex(full, revisionMap);

    for (const q of ["메소", "ㅂㅁ", "결정석", "메포"]) {
      const fromFull = searchModule
        .searchItems(full.items, q, fullIndex)
        .map((i) => i.id)
        .sort();
      const fromTrimmedIds = searchModule
        .searchItems(trimmed.items, q, fullIndex)
        .map((i) => i.id)
        .sort();
      expect(fromTrimmedIds).toEqual(fromFull);
    }
  });
});

describe("fetchFullPatch lazy loader cache & retry", () => {
  afterEach(() => {
    clearFullPatchCache();
  });

  it("deduplicates concurrent requests and caches resolved patch in memory", async () => {
    const full = loadFixturePatch("1.2.421-live");
    const url = buildPatchDataUrl(full.id, "build-1");
    const fetcher = vi.fn(
      async () =>
        new Response(JSON.stringify(full), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    const [a, b] = await Promise.all([
      fetchFullPatch(url, full.id, fetcher),
      fetchFullPatch(url, full.id, fetcher),
    ]);
    const c = await fetchFullPatch(url, full.id, fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a.id).toBe(full.id);
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(getCachedFullPatch(url)).toBe(a);
  });

  it("evicts failed fetch promises so subsequent retry succeeds", async () => {
    const full = loadFixturePatch("1.2.421-live");
    const url = buildPatchDataUrl(full.id, "build-retry");
    let attempt = 0;
    const fetcher = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response("server error", { status: 503 });
      }
      return new Response(JSON.stringify(full), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await expect(fetchFullPatch(url, full.id, fetcher)).rejects.toThrow("503");
    expect(getCachedFullPatch(url)).toBeNull();

    const loaded = await fetchFullPatch(url, full.id, fetcher);
    expect(loaded.id).toBe(full.id);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
