import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { aggregatePatchPersonaImpacts } from "@/algorithms/personaImpact";
import { IMPACT_LABEL, selectPersonaBadges } from "@/lib/labels";
import type { PatchItem, PatchSummary, PersonaImpact } from "@/lib/schema";

function loadPatch(filename: string): PatchSummary {
  const patchPath = path.resolve(process.cwd(), "data/patches", filename);
  return JSON.parse(fs.readFileSync(patchPath, "utf8")) as PatchSummary;
}

function makeItem(id: string, persona_impacts: PersonaImpact[]): PatchItem {
  return {
    id,
    baseScore: 50,
    categories: ["balance"],
    title: id,
    summary: id,
    details: [],
    persona_impacts,
    warnings: [],
    diff_from_prev: null,
  };
}

describe("aggregatePatchPersonaImpacts", () => {
  it("returns empty totals, segments, and topJobs for empty items", () => {
    const result = aggregatePatchPersonaImpacts([]);
    expect(result).toEqual({
      totals: { buff: 0, nerf: 0, mixed: 0, neutral: 0, total: 0 },
      segments: [],
      topJobs: [],
    });
  });

  it("orders segments nerf-first, then mixed, then buff, omitting zero-entry segments", () => {
    const items: PatchItem[] = [
      makeItem("item-1", [
        { group: "low_spec", impact: "buff", reason: "저스펙 상향" },
        { group: "mid_spec", impact: "mixed", reason: "중간스펙 복합" },
        { group: "high_spec", impact: "nerf", reason: "고스펙 하향" },
        { group: "job_specific", job: "보우마스터", impact: "nerf", reason: "하향" },
        { group: "job_specific", job: "보우마스터", impact: "buff", reason: "상향" },
        { group: "job_specific", job: "라라", impact: "mixed", reason: "복합" },
      ]),
    ];

    const result = aggregatePatchPersonaImpacts(items);
    expect(result.totals).toEqual({
      buff: 2,
      nerf: 2,
      mixed: 2,
      neutral: 0,
      total: 6,
    });
    expect(result.segments.map((s) => s.group)).toEqual([
      "job_specific",
      "high_spec",
      "mid_spec",
      "low_spec",
    ]);
    expect(result.segments.find((s) => s.group === "single_world")).toBeUndefined();
    expect(result.topJobs).toEqual(["보우마스터", "라라"]);
  });

  it("matches exact counts for 1.2.421-live.json (49 entries: 40 buff, 9 nerf)", () => {
    const patch = loadPatch("1.2.421-live.json");
    const result = aggregatePatchPersonaImpacts(patch.items);

    expect(result.totals).toEqual({
      buff: 40,
      nerf: 9,
      mixed: 0,
      neutral: 0,
      total: 49,
    });

    const byGroup = new Map(result.segments.map((s) => [s.group, s]));
    expect(byGroup.get("high_spec")).toMatchObject({ buff: 8, nerf: 3, total: 11 });
    expect(byGroup.get("job_specific")).toMatchObject({ buff: 4, nerf: 2, total: 6 });
    expect(byGroup.get("multi_world_boss")).toMatchObject({ buff: 2, nerf: 2, total: 4 });
    expect(byGroup.get("cosmetic")).toMatchObject({ buff: 9, nerf: 1, total: 10 });
    expect(byGroup.get("all")).toMatchObject({ buff: 7, nerf: 1, total: 8 });
    expect(byGroup.get("mid_spec")).toMatchObject({ buff: 6, nerf: 0, total: 6 });
    expect(byGroup.get("low_spec")).toMatchObject({ buff: 4, nerf: 0, total: 4 });
    expect(byGroup.has("single_world")).toBe(false);

    // Nerf-bearing segments appear ahead of buff-only segments.
    const firstZeroNerfIdx = result.segments.findIndex((s) => s.nerf === 0);
    expect(firstZeroNerfIdx).toBe(5);
    expect(result.segments[0].group).toBe("high_spec");
    expect(result.topJobs).toContain("보우마스터");
    expect(result.topJobs).toContain("라라");
  });

  it("hides zero-entry segments and surfaces mixed counts for 1.2.422-live.json", () => {
    const patch = loadPatch("1.2.422-live.json");
    const result = aggregatePatchPersonaImpacts(patch.items);

    expect(result.totals).toEqual({
      buff: 26,
      nerf: 0,
      mixed: 2,
      neutral: 4,
      total: 32,
    });
    expect(result.segments.some((s) => s.group === "multi_world_boss")).toBe(false);
    expect(result.segments[0].mixed).toBeGreaterThan(0);
    expect(result.topJobs).toEqual(["제로", "메카닉"]);
  });

  it("surfaces nerf, mixed, buff, and neutral counts accurately for 1.2.209-test.json", () => {
    const patch = loadPatch("1.2.209-test.json");
    const result = aggregatePatchPersonaImpacts(patch.items);

    expect(result.totals).toEqual({
      buff: 58,
      nerf: 1,
      mixed: 6,
      neutral: 7,
      total: 72,
    });
    expect(result.segments[0].group).toBe("low_spec");
    expect(result.segments[0].nerf).toBe(1);
    const segmentSum = result.segments.reduce((acc, s) => acc + s.total, 0);
    expect(segmentSum).toBe(result.totals.total);
  });
});

describe("selectPersonaBadges", () => {
  it("caps visible badges at maxVisible (2) and reports +N overflow tone", () => {
    const impacts: PersonaImpact[] = [
      { group: "all", impact: "buff", reason: "전체 상향" },
      { group: "high_spec", impact: "nerf", reason: "고스펙 하향" },
      { group: "mid_spec", impact: "mixed", reason: "중간스펙 복합" },
      { group: "low_spec", impact: "mixed", reason: "저스펙 복합" },
    ];

    const result = selectPersonaBadges(impacts, 2);
    expect(result.visible).toHaveLength(2);
    expect(result.visible[0].group).toBe("high_spec");
    expect(result.visible[1].group).toBe("mid_spec");
    expect(result.extraCount).toBe(2);
    expect(result.hiddenHasNerf).toBe(false);
    expect(result.hiddenHasMixed).toBe(true);
    expect(result.overflowToneClass).toBe(IMPACT_LABEL.mixed.toneClass);
  });
});
