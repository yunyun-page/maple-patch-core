import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  EMPTY_PERSONA_IMPACT_FILTER,
  computePersonaImpactFacets,
  extractPatchJobs,
  filterByPersonaImpact,
  hasPersonaOrImpactFilter,
  matchesPersonaImpactFilter,
  splitJobLabels,
} from "@/algorithms/personaFilter";
import { buildSearchIndex, searchItems } from "@/algorithms/search";
import type { PatchItem, PatchSummary } from "@/lib/schema";

function loadPatch(filename: string): PatchSummary {
  const fullPath = path.resolve(process.cwd(), "data/patches", filename);
  return JSON.parse(fs.readFileSync(fullPath, "utf8")) as PatchSummary;
}

function makeItem(
  id: string,
  personaImpacts: PatchItem["persona_impacts"],
  categories: PatchItem["categories"] = ["balance"],
): PatchItem {
  return {
    id,
    baseScore: 50,
    categories,
    title: `항목 ${id}`,
    summary: `요약 ${id}`,
    details: [],
    persona_impacts: personaImpacts,
    warnings: [],
    diff_from_prev: null,
  };
}

describe("personaFilter", () => {
  it("splits slash-delimited multi-job strings into unique trimmed labels", () => {
    expect(
      splitJobLabels("보우마스터/신궁/패스파인더/윈드브레이커/메르세데스"),
    ).toEqual(["보우마스터", "신궁", "패스파인더", "윈드브레이커", "메르세데스"]);

    expect(splitJobLabels(" 제로 / 메카닉 / 제로 /  ")).toEqual([
      "제로",
      "메카닉",
    ]);
    expect(splitJobLabels("아크메이지(불,독)")).toEqual(["아크메이지(불,독)"]);
    expect(splitJobLabels("")).toEqual([]);
    expect(splitJobLabels(undefined)).toEqual([]);
  });

  it("matches an item only when a single persona_impacts entry satisfies both persona and impact", () => {
    const splitImpactItem = makeItem("mixed-targets", [
      { group: "high_spec", impact: "nerf", reason: "고스펙 하향" },
      { group: "low_spec", impact: "buff", reason: "저스펙 상향" },
    ]);

    expect(
      matchesPersonaImpactFilter(splitImpactItem, {
        personaGroup: "high_spec",
        job: null,
        impact: "nerf",
      }),
    ).toBe(true);

    expect(
      matchesPersonaImpactFilter(splitImpactItem, {
        personaGroup: "low_spec",
        job: null,
        impact: "buff",
      }),
    ).toBe(true);

    // Cross-entry mismatch must NOT match
    expect(
      matchesPersonaImpactFilter(splitImpactItem, {
        personaGroup: "high_spec",
        job: null,
        impact: "buff",
      }),
    ).toBe(false);

    expect(
      matchesPersonaImpactFilter(splitImpactItem, {
        personaGroup: "low_spec",
        job: null,
        impact: "nerf",
      }),
    ).toBe(false);
  });

  it("matches compound slash-delimited job strings in 1.2.421-live.json", () => {
    const patch = loadPatch("1.2.421-live.json");
    const jobs = extractPatchJobs(patch.items);

    expect(jobs).toContain("보우마스터");
    expect(jobs).toContain("신궁");
    expect(jobs).toContain("패스파인더");
    expect(jobs).toContain("윈드브레이커");
    expect(jobs).toContain("메르세데스");
    expect(jobs).not.toContain(
      "보우마스터/신궁/패스파인더/윈드브레이커/메르세데스",
    );

    const marksmanMatches = filterByPersonaImpact(patch.items, {
      personaGroup: "job_specific",
      job: "신궁",
      impact: null,
    });
    expect(marksmanMatches.length).toBeGreaterThan(0);
    for (const item of marksmanMatches) {
      expect(
        item.persona_impacts.some(
          (pi) =>
            pi.group === "job_specific" && splitJobLabels(pi.job).includes("신궁"),
        ),
      ).toBe(true);
    }
  });

  it("exposes only persona groups and impact polarities present in each patch with live faceted counts", () => {
    const patch421 = loadPatch("1.2.421-live.json");
    const facets421 = computePersonaImpactFacets(
      patch421.items,
      patch421.items,
      EMPTY_PERSONA_IMPACT_FILTER,
    );
    expect(facets421.availableImpacts).toEqual(["buff", "nerf"]);
    expect(facets421.impactCounts.nerf).toBeGreaterThan(0);
    expect(facets421.impactCounts.buff).toBeGreaterThan(0);
    expect(facets421.availableGroups).not.toContain("single_world");

    const patch422 = loadPatch("1.2.422-live.json");
    const facets422 = computePersonaImpactFacets(
      patch422.items,
      patch422.items,
      EMPTY_PERSONA_IMPACT_FILTER,
    );
    expect(facets422.availableImpacts).toEqual(["buff", "mixed", "neutral"]);
    expect(facets422.availableImpacts).not.toContain("nerf");

    // Live faceted count updates when an impact filter is active
    const patch209 = loadPatch("1.2.209-test.json");
    const nerfFilter = {
      personaGroup: null,
      job: null,
      impact: "nerf" as const,
    };
    const facets209Nerf = computePersonaImpactFacets(
      patch209.items,
      patch209.items,
      nerfFilter,
    );
    const highSpecNerfs = filterByPersonaImpact(patch209.items, {
      personaGroup: "high_spec",
      job: null,
      impact: "nerf",
    });
    expect(facets209Nerf.groupCounts.high_spec).toBe(highSpecNerfs.length);
  });

  it("combines category, persona, impact, and search query with AND logic", () => {
    const patch = loadPatch("1.2.209-test.json");
    const index = buildSearchIndex(patch, new Map());

    const categoryItems = patch.items.filter((i) =>
      i.categories.includes("balance"),
    );
    const searched = searchItems(categoryItems, "제로", index);
    const combined = filterByPersonaImpact(searched, {
      personaGroup: "job_specific",
      job: "제로",
      impact: "mixed",
    });

    expect(hasPersonaOrImpactFilter(EMPTY_PERSONA_IMPACT_FILTER)).toBe(false);
    expect(combined.length).toBeGreaterThan(0);
    for (const item of combined) {
      expect(item.categories).toContain("balance");
      expect(
        item.persona_impacts.some(
          (pi) =>
            pi.group === "job_specific" &&
            splitJobLabels(pi.job).includes("제로") &&
            pi.impact === "mixed",
        ),
      ).toBe(true);
    }
  });
});
