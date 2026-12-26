import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeItemRankingScore,
  matchesProfileJob,
  orderPersonaImpactsForProfile,
  rankPatchItems,
} from "@/algorithms/ranking";
import { EMPTY_PLAYER_PROFILE, type PlayerProfile } from "@/lib/playerProfile";
import type { PatchItem, PatchSummary } from "@/lib/schema";

const makeItem = (
  id: string,
  baseScore: number,
  overrides?: Partial<PatchItem>,
): PatchItem => ({
  id,
  baseScore,
  categories: ["economy"],
  title: id,
  summary: id,
  details: [],
  persona_impacts: [],
  warnings: [],
  diff_from_prev: null,
  ...overrides,
});

describe("Patch item ranking algorithm", () => {
  it("orders items strictly by baseScore descending", () => {
    const items = [
      makeItem("low", 30),
      makeItem("top", 92),
      makeItem("mid", 74),
    ];
    const ranked = rankPatchItems(items);
    expect(ranked.map((i) => i.id)).toEqual(["top", "mid", "low"]);
  });

  it("preserves original input order when baseScore values tie", () => {
    const items = [
      makeItem("first-80", 80),
      makeItem("second-80", 80),
      makeItem("third-80", 80),
      makeItem("top-90", 90),
    ];
    const ranked = rankPatchItems(items);
    expect(ranked.map((i) => i.id)).toEqual([
      "top-90",
      "first-80",
      "second-80",
      "third-80",
    ]);
  });

  it("does not mutate the input array", () => {
    const items = [makeItem("b", 40), makeItem("a", 85)];
    const ranked = rankPatchItems(items);
    expect(ranked.map((i) => i.id)).toEqual(["a", "b"]);
    expect(items.map((i) => i.id)).toEqual(["b", "a"]);
  });

  it("matches exact baseline baseScore order for null or empty profiles", () => {
    const items = [
      makeItem("cosmetic-item", 70, {
        persona_impacts: [{ group: "cosmetic", impact: "buff", reason: "코디" }],
      }),
      makeItem("high-item", 90, {
        persona_impacts: [{ group: "high_spec", impact: "nerf", reason: "고스펙" }],
      }),
      makeItem("tie-a", 80),
      makeItem("tie-b", 80),
    ];

    expect(rankPatchItems(items, null).map((i) => i.id)).toEqual([
      "high-item",
      "tie-a",
      "tie-b",
      "cosmetic-item",
    ]);
    expect(rankPatchItems(items, EMPTY_PLAYER_PROFILE).map((i) => i.id)).toEqual([
      "high-item",
      "tie-a",
      "tie-b",
      "cosmetic-item",
    ]);
  });

  it("promotes each single PersonaGroup deterministically without mutating input", () => {
    const items = [
      makeItem("base-high", 88, {
        persona_impacts: [{ group: "all", impact: "buff", reason: "전체" }],
      }),
      makeItem("low", 72, {
        persona_impacts: [{ group: "low_spec", impact: "buff", reason: "저스펙" }],
      }),
      makeItem("mid", 72, {
        persona_impacts: [{ group: "mid_spec", impact: "buff", reason: "중스펙" }],
      }),
      makeItem("high", 72, {
        persona_impacts: [{ group: "high_spec", impact: "buff", reason: "고스펙" }],
      }),
      makeItem("single", 72, {
        persona_impacts: [{ group: "single_world", impact: "buff", reason: "단일" }],
      }),
      makeItem("multi", 72, {
        persona_impacts: [{ group: "multi_world_boss", impact: "buff", reason: "보돌" }],
      }),
      makeItem("cosmetic", 72, {
        persona_impacts: [{ group: "cosmetic", impact: "neutral", reason: "코디" }],
      }),
    ];
    const originalIds = items.map((i) => i.id);

    const cases: Array<{ profile: PlayerProfile; expectedTop: string }> = [
      { profile: { tier: "low_spec", playStyles: [], mainJob: "" }, expectedTop: "low" },
      { profile: { tier: "mid_spec", playStyles: [], mainJob: "" }, expectedTop: "mid" },
      { profile: { tier: "high_spec", playStyles: [], mainJob: "" }, expectedTop: "high" },
      { profile: { tier: null, playStyles: ["single_world"], mainJob: "" }, expectedTop: "single" },
      { profile: { tier: null, playStyles: ["multi_world_boss"], mainJob: "" }, expectedTop: "multi" },
      { profile: { tier: null, playStyles: ["cosmetic"], mainJob: "" }, expectedTop: "cosmetic" },
    ];

    for (const { profile, expectedTop } of cases) {
      const ranked = rankPatchItems(items, profile);
      expect(ranked[0]?.id).toBe(expectedTop);
    }
    expect(items.map((i) => i.id)).toEqual(originalIds);
  });

  it("rewards multi-tag profiles and prioritizes job matches above tier matches", () => {
    const profile: PlayerProfile = {
      tier: "mid_spec",
      playStyles: ["cosmetic"],
      mainJob: "메카닉",
    };

    const items = [
      makeItem("tier-only", 75, {
        persona_impacts: [{ group: "mid_spec", impact: "buff", reason: "중간스펙" }],
      }),
      makeItem("multi-match", 75, {
        persona_impacts: [
          { group: "mid_spec", impact: "buff", reason: "중간스펙" },
          { group: "cosmetic", impact: "buff", reason: "코디" },
        ],
      }),
      makeItem("job-match", 75, {
        persona_impacts: [
          { group: "job_specific", job: "메카닉", impact: "buff", reason: "리마스터" },
        ],
      }),
    ];

    const ranked = rankPatchItems(items, profile);
    expect(ranked.map((i) => i.id)).toEqual([
      "job-match",
      "multi-match",
      "tier-only",
    ]);
  });

  it("matches Korean job abbreviations via SEARCH_SYNONYMS without false substring hits", () => {
    expect(matchesProfileJob("보마", "보우마스터")).toBe(true);
    expect(matchesProfileJob("메카", "메카닉")).toBe(true);
    expect(matchesProfileJob("윈브", "윈드브레이커")).toBe(true);
    expect(matchesProfileJob("불독", "아크메이지(불,독)")).toBe(true);
    expect(matchesProfileJob("아크메이지(불,독)", "불독")).toBe(true);
    expect(
      matchesProfileJob(
        "보마",
        "보우마스터/신궁/패스파인더/윈드브레이커/메르세데스",
      ),
    ).toBe(true);
    // Avoid substring false positives between distinct MapleStory jobs.
    expect(matchesProfileJob("아크", "아크메이지(불,독)")).toBe(false);
    expect(matchesProfileJob("카이", "카이저")).toBe(false);

    const items = [
      makeItem("other-job", 90, {
        persona_impacts: [
          { group: "job_specific", job: "라라", impact: "nerf", reason: "라라 조정" },
        ],
      }),
      makeItem("bowmaster-item", 70, {
        persona_impacts: [
          { group: "job_specific", job: "보우마스터", impact: "nerf", reason: "보마 조정" },
        ],
      }),
    ];

    const ranked = rankPatchItems(items, {
      tier: null,
      playStyles: [],
      mainJob: "보마",
    });
    expect(ranked[0]?.id).toBe("bowmaster-item");
  });

  it("prioritizes nerf and mixed severity warnings and keeps critical universal alerts above low-impact items", () => {
    const profile: PlayerProfile = {
      tier: null,
      playStyles: ["cosmetic"],
      mainJob: "",
    };

    const universalAlert = makeItem("universal-nerf", 88, {
      persona_impacts: [{ group: "all", impact: "nerf", reason: "전체 경제 너프" }],
    });
    const lowImpactCosmetic = makeItem("low-cosmetic", 45, {
      persona_impacts: [{ group: "cosmetic", impact: "buff", reason: "소소한 코디" }],
    });
    const cosmeticNerf = makeItem("cosmetic-nerf", 70, {
      persona_impacts: [{ group: "cosmetic", impact: "nerf", reason: "염색 불가" }],
    });
    const cosmeticBuff = makeItem("cosmetic-buff", 70, {
      persona_impacts: [{ group: "cosmetic", impact: "buff", reason: "신규 코디" }],
    });

    expect(computeItemRankingScore(cosmeticNerf, profile)).toBeGreaterThan(
      computeItemRankingScore(cosmeticBuff, profile),
    );
    expect(computeItemRankingScore(universalAlert, profile)).toBeGreaterThan(
      computeItemRankingScore(lowImpactCosmetic, profile),
    );

    const ranked = rankPatchItems(
      [lowImpactCosmetic, cosmeticBuff, universalAlert, cosmeticNerf],
      profile,
    );
    expect(ranked.map((i) => i.id)).toEqual([
      "cosmetic-nerf",
      "cosmetic-buff",
      "universal-nerf",
      "low-cosmetic",
    ]);
  });

  it("orders matching persona_impacts first (job_specific before group) for badge rendering", () => {
    const impacts: PatchItem["persona_impacts"] = [
      { group: "all", impact: "neutral", reason: "전체" },
      { group: "mid_spec", impact: "buff", reason: "중스펙" },
      { group: "job_specific", job: "보우마스터", impact: "nerf", reason: "보마" },
    ];

    const ordered = orderPersonaImpactsForProfile(impacts, {
      tier: "mid_spec",
      playStyles: [],
      mainJob: "보마",
    });

    expect(ordered.map((e) => e.impact.group)).toEqual([
      "job_specific",
      "mid_spec",
      "all",
    ]);
    expect(ordered.map((e) => e.matched)).toEqual([true, true, false]);
  });

  it("achieves at least 80% average top-5 recall and non-zero recall per segment on 1.2.422-live.json", () => {
    const patchPath = resolve(
      process.cwd(),
      "data/patches/1.2.422-live.json",
    );
    const patch = JSON.parse(readFileSync(patchPath, "utf8")) as PatchSummary;

    const segments: Array<{
      group: "low_spec" | "mid_spec" | "high_spec" | "cosmetic" | "single_world";
      profile: PlayerProfile;
    }> = [
      { group: "low_spec", profile: { tier: "low_spec", playStyles: [], mainJob: "" } },
      { group: "mid_spec", profile: { tier: "mid_spec", playStyles: [], mainJob: "" } },
      { group: "high_spec", profile: { tier: "high_spec", playStyles: [], mainJob: "" } },
      { group: "cosmetic", profile: { tier: null, playStyles: ["cosmetic"], mainJob: "" } },
      { group: "single_world", profile: { tier: null, playStyles: ["single_world"], mainJob: "" } },
    ];

    const recalls: number[] = [];
    for (const { group, profile } of segments) {
      const matchingItems = patch.items.filter((item) =>
        item.persona_impacts.some((pi) => pi.group === group),
      );
      expect(matchingItems.length).toBeGreaterThan(0);

      const top5 = rankPatchItems(patch.items, profile).slice(0, 5);
      const hits = top5.filter((item) =>
        item.persona_impacts.some((pi) => pi.group === group),
      ).length;

      expect(hits).toBeGreaterThan(0);
      recalls.push(hits / matchingItems.length);
    }

    const avgRecall =
      recalls.reduce((sum, r) => sum + r, 0) / recalls.length;
    expect(avgRecall).toBeGreaterThanOrEqual(0.8);
  });
});
