import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  IMPACT_LABEL,
  formatDiffCategoryLabel,
  formatPersonaBadgeText,
  selectSlimPersonaBadge,
} from "@/lib/labels";
import type { PatchSummary, PersonaImpact } from "@/lib/schema";

describe("selectSlimPersonaBadge", () => {
  it("returns empty summary when persona_impacts is empty", () => {
    const result = selectSlimPersonaBadge([]);
    expect(result).toEqual({
      primary: null,
      extraCount: 0,
      hiddenHasNerf: false,
      hiddenHasMixed: false,
      overflowToneClass: IMPACT_LABEL.neutral.toneClass,
      summaryText: "",
      orderedImpacts: [],
    });
  });

  it("handles a single impact with no overflow pill", () => {
    const single: PersonaImpact[] = [
      {
        group: "job_specific",
        job: "아크메이지(불,독)",
        impact: "buff",
        reason: "주력기 퍼뎀 상향",
      },
    ];

    const result = selectSlimPersonaBadge(single);
    expect(result.primary).toEqual(single[0]);
    expect(result.extraCount).toBe(0);
    expect(result.hiddenHasNerf).toBe(false);
    expect(result.hiddenHasMixed).toBe(false);
    expect(result.overflowToneClass).toBe(IMPACT_LABEL.neutral.toneClass);
    expect(result.summaryText).toBe("[상향] 아크메이지(불,독)");
  });

  it("sorts by severity (nerf > mixed > buff > neutral) and preserves source order on ties", () => {
    const impacts: PersonaImpact[] = [
      { group: "all", impact: "neutral", reason: "변동 없음" },
      { group: "high_spec", impact: "buff", reason: "고스펙 상향" },
      { group: "mid_spec", impact: "buff", reason: "중간스펙 상향" },
      { group: "single_world", impact: "mixed", reason: "단일월드 복합" },
      { group: "cosmetic", impact: "mixed", reason: "코디 복합" },
      { group: "low_spec", impact: "nerf", reason: "저스펙 하향" },
      { group: "multi_world_boss", impact: "nerf", reason: "멀티월드 하향" },
    ];
    const snapshot = structuredClone(impacts);

    const result = selectSlimPersonaBadge(impacts);

    // Input array is not mutated.
    expect(impacts).toEqual(snapshot);

    expect(result.orderedImpacts.map((pi) => pi.group)).toEqual([
      "low_spec",
      "multi_world_boss",
      "single_world",
      "cosmetic",
      "high_spec",
      "mid_spec",
      "all",
    ]);
    expect(result.primary?.group).toBe("low_spec");
    expect(result.extraCount).toBe(6);
    expect(result.hiddenHasNerf).toBe(true);
    expect(result.hiddenHasMixed).toBe(true);
    expect(result.overflowToneClass).toBe(IMPACT_LABEL.nerf.toneClass);
    expect(result.summaryText).toBe(
      "[하향] 저스펙·메린이 · [하향] 멀티월드 보돌 · [복합] 단일월드 · [복합] 코디 유저 · [상향] 고스펙 · [상향] 중간스펙 · [변동없음] 전체",
    );
  });

  it("promotes the low_spec nerf ahead of index-0 mid_spec buff on item-scissor-potion-price-change", () => {
    const patchPath = path.resolve(
      process.cwd(),
      "data/patches/1.2.209-test.json",
    );
    const patch = JSON.parse(fs.readFileSync(patchPath, "utf8")) as PatchSummary;
    const item = patch.items.find(
      (entry) => entry.id === "item-scissor-potion-price-change",
    );
    expect(item).toBeDefined();

    const result = selectSlimPersonaBadge(item!.persona_impacts);
    expect(result.primary?.group).toBe("low_spec");
    expect(result.primary?.impact).toBe("nerf");
    expect(result.extraCount).toBe(1);
    expect(result.hiddenHasNerf).toBe(false);
    expect(result.hiddenHasMixed).toBe(false);
    expect(result.overflowToneClass).toBe(IMPACT_LABEL.neutral.toneClass);
    expect(result.summaryText).toBe("[하향] 저스펙·메린이 · [상향] 중간스펙");
  });

  it("applies mixed tone to overflow pill when hidden entries include mixed but no nerf", () => {
    const impacts: PersonaImpact[] = [
      { group: "high_spec", impact: "buff", reason: "상향" },
      { group: "mid_spec", impact: "mixed", reason: "복합" },
      { group: "low_spec", impact: "nerf", reason: "하향" },
    ];

    const result = selectSlimPersonaBadge(impacts);
    expect(result.primary?.group).toBe("low_spec");
    expect(result.extraCount).toBe(2);
    expect(result.hiddenHasNerf).toBe(false);
    expect(result.hiddenHasMixed).toBe(true);
    expect(result.overflowToneClass).toBe(IMPACT_LABEL.mixed.toneClass);
    expect(result.summaryText).toBe(
      "[하향] 저스펙·메린이 · [복합] 중간스펙 · [상향] 고스펙",
    );
  });

  it("promotes matching preferredGroup while flagging hidden severe impacts", () => {
    const impacts: PersonaImpact[] = [
      { group: "mid_spec", impact: "buff", reason: "중간스펙 상향" },
      { group: "low_spec", impact: "nerf", reason: "저스펙 하향" },
      { group: "mid_spec", impact: "mixed", reason: "중간스펙 복합" },
    ];

    const result = selectSlimPersonaBadge(impacts, "mid_spec");
    expect(result.primary).toEqual(impacts[2]);
    expect(result.orderedImpacts.map(formatPersonaBadgeText)).toEqual([
      "[복합] 중간스펙",
      "[상향] 중간스펙",
      "[하향] 저스펙·메린이",
    ]);
    expect(result.extraCount).toBe(2);
    expect(result.hiddenHasNerf).toBe(true);
    expect(result.hiddenHasMixed).toBe(false);
    expect(result.overflowToneClass).toBe(IMPACT_LABEL.nerf.toneClass);
  });
});

describe("formatDiffCategoryLabel", () => {
  it("maps known category keys to Korean labels and returns unknown keys unchanged", () => {
    expect(formatDiffCategoryLabel("bm")).toBe("BM");
    expect(formatDiffCategoryLabel("economy")).toBe("경제");
    expect(formatDiffCategoryLabel("custom_tag")).toBe("custom_tag");
  });

  it("returns Object.prototype key names unchanged instead of leaking inherited properties", () => {
    for (const key of ["toString", "constructor", "valueOf", "__proto__"]) {
      const label = formatDiffCategoryLabel(key);
      expect(typeof label).toBe("string");
      expect(label).toBe(key);
    }
  });
});
