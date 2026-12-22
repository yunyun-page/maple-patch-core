import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import {
  createDiffMatcher,
  extractLatestRevisionDate,
  extractRevisionDateIso,
  extractRevisionTimestampKey,
  findMatchingDiffForItem,
  inferRevisionKind,
  resolveDiffMeta,
  resolveItemRevisionMap,
  resolvePatchUpdatedAt,
  scoreDiffToItem,
} from "@/algorithms/revisions";
import * as searchModule from "@/algorithms/search";
import { revisionKindLabel, revisionToneClass } from "@/lib/labels";
import type { DiffEntry, PatchSummary } from "@/lib/schema";
import { validateAndNormalizePatch } from "@/pipeline/validator";

const SAMPLE_PATCH: PatchSummary = {
  id: "1.2.421-live",
  version: "1.2.421",
  server: "live",
  title: "ver 1.2.421 업데이트",
  publishedAt: "2026-11-19",
  updatedAt: "2026-12-07",
  sourceUrl: "https://maplestory.nexon.com/news/update/816",
  previousVersionId: null,
  tldr: ["요약 1", "요약 2", "요약 3"],
  diff_from_prev: [
    {
      categories: ["event_routine", "reward"],
      summary: "12/3(목) 오전 10시 손자국메달 이벤트 내용 추가됨",
      detail: "경험치 4배 쿠폰 2개·손자국메달(영구, 교환불가)",
      severity: "minor",
    },
    {
      categories: ["cash", "qol"],
      summary: "11/24(화) 코스모 확성기 월드 범위 수정: 전체 월드 → 메이플 옥션 동일 그룹 월드만",
      detail: "동일 그룹 내 월드 간만 메시지 전송 가능",
      severity: "major",
    },
  ],
  items: [
    {
      id: "handprint-medal",
      baseScore: 50,
      categories: ["event_routine"],
      title: "손자국 메달 이벤트",
      summary: "지그문트 의뢰 완료 보상",
      details: [],
      persona_impacts: [],
      warnings: [],
      diff_from_prev: null,
    },
    {
      id: "cosmo-megaphone",
      baseScore: 55,
      categories: ["cash"],
      title: "코스모 확성기 판매",
      summary: "동일 옥션 그룹 확성기",
      details: [],
      persona_impacts: [],
      warnings: [],
      diff_from_prev: null,
    },
    {
      id: "skill-changes-bowmaster",
      baseScore: 90,
      categories: ["balance"],
      title: "보우마스터 스킬 수치 하향",
      summary: "애로우 레인 하향",
      details: [],
      persona_impacts: [],
      warnings: [],
      diff_from_prev: null,
    },
    {
      id: "boss-crystal-limit",
      baseScore: 95,
      categories: ["economy", "meso"],
      title: "강렬한 힘의 결정 주간 판매 제한 메이플ID 통합",
      summary: "메이플ID당 90개 제한",
      details: [],
      persona_impacts: [],
      warnings: [],
      diff_from_prev: null,
    },
  ],
};

describe("revisions helper", () => {
  it("extracts Korean, ISO, and fallback-year short dates and selects the latest", () => {
    expect(
      extractRevisionDateIso(
        "12/3(목) 손자국메달 이벤트 내용이 추가되었습니다.(2026년 12월 3일(목) 오전 10시 수정)",
      ),
    ).toBe("2026-12-03");
    expect(
      extractRevisionDateIso("11/24(화) 코스모 확성기 월드 범위 수정", "2026"),
    ).toBe("2026-11-24");
    expect(
      extractLatestRevisionDate([
        "(2026년 11월 24일(화) 오후 12시 45분 수정)",
        "(2026년 12월 3일(목) 오전 10시 수정)",
      ]),
    ).toBe("2026-12-03");
  });

  it("distinguishes added vs modified revisions accurately", () => {
    expect(
      inferRevisionKind("12/3(목) 오전 10시 손자국메달 이벤트 내용 추가됨"),
    ).toBe("added");
    expect(
      inferRevisionKind(
        "11/24(화) 코스모 확성기 월드 범위 수정: 전체 월드 → 옥션 동일 그룹",
      ),
    ).toBe("modified");
    expect(inferRevisionKind("텍스트 무관", "added")).toBe("added");
  });

  it("matches diff_from_prev entries to corresponding items without false positives", () => {
    const map = resolveItemRevisionMap(SAMPLE_PATCH);
    expect(map.get("handprint-medal")).toMatchObject({
      kind: "added",
      dateIso: "2026-12-03",
      dateShort: "12/03",
    });
    expect(map.get("cosmo-megaphone")).toMatchObject({
      kind: "modified",
      dateIso: "2026-11-24",
      dateShort: "11/24",
    });

    // Unrelated items must not be falsely matched
    expect(map.has("skill-changes-bowmaster")).toBe(false);
    expect(map.has("boss-crystal-limit")).toBe(false);

    // Real official latest revision date should override ingest run date
    expect(resolvePatchUpdatedAt(SAMPLE_PATCH)).toBe("2026-12-03");
  });

  it("maps revision kinds to labels and tone classes", () => {
    expect(revisionKindLabel("added")).toBe("추가");
    expect(revisionKindLabel("modified")).toBe("수정");
    expect(revisionToneClass("added")).toContain("--tone-positive");
    expect(revisionToneClass("modified")).toContain("--tone-warning");
  });

  it("avoids fraction and future event-end date false positives and parses short/dot dates with HH:mm", () => {
    expect(
      extractRevisionDateIso(
        "공격 횟수 6/12 타수 변경 및 쿨타임 1/2 축소",
        "2026",
      ),
    ).toBeNull();

    expect(
      extractRevisionDateIso(
        "2026년 11월 19일(목) ~ 2027년 1월 20일(수) 판매 기간 중 11/24(화) 오류 수정",
        "2026",
        "2026-11-19",
      ),
    ).toBe("2026-11-24");

    expect(
      extractRevisionDateIso("(11월 24일 오후 4시 수정)", "2026"),
    ).toBe("2026-11-24");

    expect(extractRevisionDateIso("(2026.11.24 수정)")).toBe("2026-11-24");

    expect(
      extractRevisionTimestampKey(
        "(2026년 12월 12일(토) 오후 8시 27분 수정)",
        "2026",
      ),
    ).toBe("2026-12-12T20:27");
  });

  it("matches auction/body diffs accurately and avoids event vs cosmetic cross-matching", () => {
    const auctionDiff = {
      categories: ["economy", "bugfix_impact"],
      summary: "11/24(화) 메이플 옥션 환불 오류 수정",
      detail: "옥션 환불 지연 수정",
      severity: "major" as const,
    };
    const eventDiff = {
      categories: ["event_routine"],
      summary: "11/24(화) 블루 아카이브 이벤트 보상 추가",
      detail: "합동 임무 드론 스킬 발동 오류 수정 포함",
      severity: "minor" as const,
    };

    const auctionItem = {
      title: "경매장(옥션) 수수료 및 환불 오류 수정",
      categories: ["economy", "bugfix_impact"] as ("economy" | "bugfix_impact")[],
    };
    expect(findMatchingDiffForItem(auctionItem, [auctionDiff])).toEqual(
      auctionDiff,
    );

    const cosmeticItem = {
      title: "블루 아카이브 코디 컬렉션 Vol.1",
      categories: ["cash", "cosmetic"] as ("cash" | "cosmetic")[],
    };
    const eventItem = {
      title: "메이플스토리 X 블루 아카이브 이벤트",
      summary: "출석 및 합동 임무 진행",
      details: ["합동 임무 드론 스킬 지원"],
      categories: ["event_routine"] as "event_routine"[],
    };
    expect(findMatchingDiffForItem(cosmeticItem, [eventDiff])).toBeNull();
    expect(findMatchingDiffForItem(eventItem, [eventDiff])).toEqual(eventDiff);
  });

  it("produces exact output parity between prepared matcher and pairwise scoreDiffToItem across real patch fixtures", () => {
    const patchFiles = [
      "1.2.209-test.json",
      "1.2.421-live.json",
      "1.2.422-live.json",
    ];
    const patchesDir = path.resolve(process.cwd(), "data/patches");

    const pairwiseFindMatch = (
      item: PatchSummary["items"][number],
      diffs: DiffEntry[],
    ): DiffEntry | null => {
      let bestDiff: DiffEntry | null = null;
      let bestScore = 0;
      for (const diff of diffs) {
        const score = scoreDiffToItem(diff, item);
        if (score >= 4.0 && score > bestScore) {
          bestScore = score;
          bestDiff = diff;
        }
      }
      return bestDiff;
    };

    for (const file of patchFiles) {
      const patch = JSON.parse(
        fs.readFileSync(path.join(patchesDir, file), "utf8"),
      ) as PatchSummary;
      const matcher = createDiffMatcher(patch.diff_from_prev, {
        fallbackYear: patch.publishedAt.slice(0, 4),
        referenceDateIso: patch.publishedAt,
        resolveMeta: true,
      });

      for (const item of patch.items) {
        const expected = pairwiseFindMatch(item, patch.diff_from_prev);
        expect(matcher.findMatch(item)).toBe(expected);
        expect(findMatchingDiffForItem(item, patch.diff_from_prev)).toBe(
          expected,
        );
      }

      // Also verify full resolveItemRevisionMap parity when all items are unlinked
      const unlinkedPatch: PatchSummary = {
        ...patch,
        items: patch.items.map((item) => ({ ...item, diff_from_prev: null })),
      };
      const resolvedMap = resolveItemRevisionMap(unlinkedPatch);
      const fallbackYear = unlinkedPatch.publishedAt.slice(0, 4);

      for (const item of unlinkedPatch.items) {
        const expectedDiff = pairwiseFindMatch(
          item,
          unlinkedPatch.diff_from_prev,
        );
        if (!expectedDiff) {
          expect(resolvedMap.has(item.id)).toBe(false);
          continue;
        }
        const meta = resolveDiffMeta(
          expectedDiff,
          fallbackYear,
          unlinkedPatch.publishedAt,
        );
        expect(resolvedMap.get(item.id)).toEqual({
          kind: item.changeType ?? meta.kind,
          dateIso: meta.dateIso,
          dateShort: meta.dateShort,
          text: expectedDiff.summary,
        });
      }
    }

    // Verify first-max tie-breaking order and zero-token diff handling
    const tiedDiffs: DiffEntry[] = [
      {
        categories: ["event_routine"],
        summary: "12/3(목) 이벤트 내용 수정",
        detail: "토큰 없음",
        severity: "minor",
      },
      {
        categories: ["event_routine"],
        summary: "12/3(목) 손자국메달 첫 번째 수정",
        detail: "첫 번째",
        severity: "minor",
      },
      {
        categories: ["event_routine"],
        summary: "12/4(금) 손자국메달 두 번째 수정",
        detail: "두 번째",
        severity: "minor",
      },
    ];
    const tieMatcher = createDiffMatcher(tiedDiffs);
    expect(tieMatcher.findMatch(SAMPLE_PATCH.items[0])).toBe(tiedDiffs[1]);
  });

  it("precomputes diff token synonyms once per diff in resolveItemRevisionMap and validateAndNormalizePatch", () => {
    const spy = vi.spyOn(searchModule, "expandSearchSynonyms");
    try {
      const oneItemPatch: PatchSummary = {
        ...SAMPLE_PATCH,
        items: [SAMPLE_PATCH.items[0]],
      };
      const manyItemsPatch: PatchSummary = {
        ...SAMPLE_PATCH,
        items: Array.from({ length: 25 }, (_, i) => ({
          ...SAMPLE_PATCH.items[i % SAMPLE_PATCH.items.length],
          id: `item-${i}`,
          diff_from_prev: null,
        })),
      };

      spy.mockClear();
      resolveItemRevisionMap(oneItemPatch);
      const callsForOneItem = spy.mock.calls.length;
      expect(callsForOneItem).toBeGreaterThan(0);

      spy.mockClear();
      resolveItemRevisionMap(manyItemsPatch);
      const callsForManyItems = spy.mock.calls.length;
      expect(callsForManyItems).toBe(callsForOneItem);

      spy.mockClear();
      validateAndNormalizePatch(manyItemsPatch);
      const callsInValidator = spy.mock.calls.length;
      expect(callsInValidator).toBe(callsForOneItem);
    } finally {
      spy.mockRestore();
    }
  });

  it("meets the 200-item and 30-diff performance target (>70% faster than 111.17ms baseline)", () => {
    const base = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), "data/patches/1.2.209-test.json"),
        "utf8",
      ),
    ) as PatchSummary;

    const items = Array.from({ length: 200 }, (_, i) => {
      const src = base.items[i % base.items.length];
      return { ...src, id: `bench-item-${i}`, diff_from_prev: null };
    });
    const diffs = Array.from({ length: 30 }, (_, i) => {
      const src = base.diff_from_prev[i % base.diff_from_prev.length];
      return { ...src, summary: `${src.summary} #${i}` };
    });
    const bigPatch: PatchSummary = {
      ...base,
      items,
      diff_from_prev: diffs,
    };

    // Warmup
    resolveItemRevisionMap(bigPatch);

    const runs = 5;
    const durations: number[] = [];
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      const map = resolveItemRevisionMap(bigPatch);
      durations.push(performance.now() - start);
      expect(map.size).toBeGreaterThan(0);
    }

    durations.sort((a, b) => a - b);
    const medianMs = durations[Math.floor(runs / 2)];
    const baselineMs = 111.17;
    const maxAllowedMs = baselineMs * 0.3; // >= 70% reduction

    expect(medianMs).toBeLessThan(maxAllowedMs);
  });

  it("handles Object.prototype property names in diff_from_prev summaries safely", () => {
    const patchWithProtoSummaries: PatchSummary = {
      ...SAMPLE_PATCH,
      diff_from_prev: [
        {
          categories: ["bugfix_impact"],
          summary: "12/3(목) constructor __proto__ toString hasOwnProperty 오류 수정",
          detail: "prototype 관련 내부 예외 처리",
          severity: "minor",
        },
      ],
    };

    expect(() => resolveItemRevisionMap(patchWithProtoSummaries)).not.toThrow();
    const map = resolveItemRevisionMap(patchWithProtoSummaries);
    expect(map.size).toBe(0);
  });
});
