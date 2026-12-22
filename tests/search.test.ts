import { describe, expect, it } from "vitest";
import {
  JOB_ALIASES,
  buildSearchIndex,
  decomposeChoseong,
  expandSearchSynonyms,
  normalizeSearchText,
  searchItems,
  tokenizeSearchQuery,
} from "@/algorithms/search";
import type { PatchItem, PatchSummary } from "@/lib/schema";

function makeItem(overrides: Partial<PatchItem> & { id: string }): PatchItem {
  return {
    baseScore: 50,
    categories: ["balance"],
    title: "",
    summary: "",
    details: [],
    persona_impacts: [],
    warnings: [],
    diff_from_prev: null,
    ...overrides,
  };
}

function makePatch(items: PatchItem[]): PatchSummary {
  return {
    id: "test-patch",
    version: "1.2.421",
    server: "live",
    title: "테스트 패치",
    publishedAt: "2026-01-01",
    updatedAt: "2026-01-01",
    sourceUrl: "https://example.com/patch",
    previousVersionId: null,
    tldr: ["하나", "둘", "셋"],
    diff_from_prev: [],
    items,
  };
}

describe("normalizeSearchText / tokenizeSearchQuery", () => {
  it("lowercases and strips whitespace and separators", () => {
    expect(normalizeSearchText("보우 마스터, 프리징!")).toBe("보우마스터프리징");
    expect(normalizeSearchText("12/17 · 확정")).toBe("1217확정");
  });

  it("splits the query into normalized tokens", () => {
    expect(tokenizeSearchQuery("카링  프리징")).toEqual(["카링", "프리징"]);
    expect(tokenizeSearchQuery("   ")).toEqual([]);
  });
});

describe("decomposeChoseong", () => {
  it("extracts initial jamo from Hangul syllables", () => {
    expect(decomposeChoseong("보우마스터")).toBe("ㅂㅇㅁㅅㅌ");
    expect(decomposeChoseong("ㅂㅁ")).toBe("ㅂㅁ");
  });

  it("handles ASCII alphanumerics, punctuation, non-choseong jamo, and emoji", () => {
    expect(decomposeChoseong("XAudio2 · Vol.1 (보마!)")).toBe("xaudio2vol1ㅂㅁ");
    expect(decomposeChoseong("가힣 ㄱㅎ ㅏㄳ 09AZaz ✨")).toBe("ㄱㅎㄱㅎ09azaz");
    expect(decomposeChoseong("")).toBe("");
  });
});

describe("searchItems", () => {
  const items = [
    makeItem({
      id: "a",
      title: "카링 프리징 강화",
      summary: "프리징 표식이 변경됩니다.",
    }),
    makeItem({
      id: "b",
      title: "카링 스킬 개편",
      summary: "다른 스킬이 바뀝니다.",
    }),
    makeItem({
      id: "c",
      title: "일반 조정 안내",
      summary: "프리징 관련 표기만 정리합니다.",
    }),
  ];
  const index = buildSearchIndex(makePatch(items), new Map());

  it("returns items in original order for an empty query", () => {
    expect(searchItems(items, "", index).map((i) => i.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(searchItems(items, "   ", index).map((i) => i.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("matches multi-token AND across the whole item", () => {
    expect(searchItems(items, "카링 프리징", index).map((i) => i.id)).toEqual([
      "a",
    ]);
    // Whitespace-insensitive: no-space query hits the spaced title too.
    expect(searchItems(items, "카링프리징", index).map((i) => i.id)).toEqual([
      "a",
    ]);
  });

  it("ranks title matches above summary matches", () => {
    const ranked = [
      makeItem({ id: "summary-hit", title: "일반 노트", summary: "보우마스터 상향" }),
      makeItem({ id: "title-hit", title: "보우마스터 상향", summary: "일반 요약" }),
    ];
    const rankedIndex = buildSearchIndex(makePatch(ranked), new Map());
    expect(
      searchItems(ranked, "보우마스터", rankedIndex).map((i) => i.id),
    ).toEqual(["title-hit", "summary-hit"]);
  });

  it("matches Hangul choseong queries", () => {
    const jobs = [
      makeItem({ id: "bow", title: "보우마스터 패치" }),
      makeItem({ id: "sniper", title: "신궁 패치" }),
    ];
    const jobIndex = buildSearchIndex(makePatch(jobs), new Map());
    expect(searchItems(jobs, "ㅂㅁ", jobIndex).map((i) => i.id)).toEqual([
      "bow",
    ]);
    expect(searchItems(jobs, "ㅂㅁㅅㅌ", jobIndex).map((i) => i.id)).toEqual([
      "bow",
    ]);
    // A single choseong jamo is too broad to use as a search path.
    expect(searchItems(jobs, "ㅂ", jobIndex).map((i) => i.id)).toEqual([]);
  });

  it("expands job abbreviation aliases", () => {
    const jobs = [
      makeItem({
        id: "archer",
        title: "스킬 조정",
        balance_analysis: {
          job: "보우마스터",
          skill: "애로우 스트림",
          theoretical_damage_delta_pct: 5,
          structural_tags: [],
          verdict: "소폭 상향",
        },
      }),
      makeItem({
        id: "wind",
        title: "스킬 조정",
        balance_analysis: {
          job: "윈드브레이커",
          skill: "사일런트",
          theoretical_damage_delta_pct: null,
          structural_tags: [],
          verdict: "변동",
        },
      }),
    ];
    const jobIndex = buildSearchIndex(makePatch(jobs), new Map());
    expect(searchItems(jobs, "보마", jobIndex).map((i) => i.id)).toEqual([
      "archer",
    ]);
    expect(searchItems(jobs, "윈브", jobIndex).map((i) => i.id)).toEqual([
      "wind",
    ]);
  });

  it("matches tokens across different fields of the same item", () => {
    const cross = [
      makeItem({
        id: "x",
        title: "카링 개편",
        summary: "프리징 표식이 변경됩니다.",
      }),
    ];
    const crossIndex = buildSearchIndex(makePatch(cross), new Map());
    expect(searchItems(cross, "카링 프리징", crossIndex).map((i) => i.id)).toEqual(
      ["x"],
    );
  });

  it("searches warnings and Korean category labels", () => {
    const misc = [
      makeItem({
        id: "w",
        title: "판매 조건 안내",
        categories: ["qol"],
        warnings: ["메포 불가"],
      }),
    ];
    const miscIndex = buildSearchIndex(makePatch(misc), new Map());
    expect(searchItems(misc, "메포 불가", miscIndex).map((i) => i.id)).toEqual([
      "w",
    ]);
    expect(searchItems(misc, "편의성", miscIndex).map((i) => i.id)).toEqual([
      "w",
    ]);
  });

  it("returns no matches when nothing hits", () => {
    expect(searchItems(items, "존재하지않는토큰", index)).toEqual([]);
  });

  it("expands MapleStory domain synonyms including SELECTION terms", () => {
    const domainItems = [
      makeItem({ id: "crystal", title: "강렬한 힘의 결정 개편" }),
      makeItem({
        id: "ba",
        title: "블루 아카이브 코디 컬렉션 Vol.1",
        warnings: ["메포 불가", "1회 교환"],
      }),
      makeItem({ id: "job-change", title: "전 직업 자유 전직 직업 변경권 출시" }),
      makeItem({ id: "scroll", title: "데스티니 체인지 스크롤 안내" }),
      makeItem({ id: "bishop", title: "비숍 파티 시너지 삭제 및 리워크" }),
    ];
    const domainIndex = buildSearchIndex(makePatch(domainItems), new Map());

    expect(searchItems(domainItems, "결정석", domainIndex)[0]?.id).toBe("crystal");
    expect(searchItems(domainItems, "블아 메포", domainIndex)[0]?.id).toBe("ba");
    expect(searchItems(domainItems, "직변", domainIndex)[0]?.id).toBe("job-change");
    expect(searchItems(domainItems, "체스", domainIndex)[0]?.id).toBe("scroll");
    expect(searchItems(domainItems, "숍", domainIndex)[0]?.id).toBe("bishop");
  });

  it("blocks cross-word 2-jamo choseong noise while keeping curated abbreviations", () => {
    const sample = [
      makeItem({
        id: "bowmaster",
        title: "스킬 수정 사항 (보우마스터·섀도어)",
        summary: "보우마스터 애로우 레인 오류 수정",
      }),
      makeItem({
        id: "blue-archive",
        title: "블루 아카이브 코디 컬렉션",
        summary: "출석 미션 달성 시 전용 코디 아이템 지급",
      }),
      makeItem({
        id: "meso",
        title: "필드 메소 페널티 조정",
        summary: "메소 드롭량 변경",
      }),
      makeItem({
        id: "xaudio",
        title: "XAudio2 오디오 엔진 교체",
        summary: "사운드 출력 모드 변경 및 안정화",
      }),
    ];
    const sampleIndex = buildSearchIndex(makePatch(sample), new Map());

    expect(searchItems(sample, "ㅂㅁ", sampleIndex).map((i) => i.id)).toEqual([
      "bowmaster",
    ]);
    // "ㅁㅅ" ranks meso first via curated choseong alias and excludes unrelated cards without contiguous "ㅁㅅ".
    const msIds = searchItems(sample, "ㅁㅅ", sampleIndex).map((i) => i.id);
    expect(msIds[0]).toBe("meso");
    expect(msIds).not.toContain("xaudio");
  });

  it("handles Object.prototype property names safely without throwing", () => {
    const protoTokens = [
      "constructor",
      "__proto__",
      "toString",
      "hasOwnProperty",
      "prototype",
      "Constructor",
      "ToString",
    ];

    for (const token of protoTokens) {
      expect(expandSearchSynonyms(token)).toEqual([normalizeSearchText(token)]);
      expect(searchItems(items, token, index)).toEqual([]);
      // Multi-token AND query mixing a prototype property name with a valid term
      expect(searchItems(items, `카링 ${token}`, index)).toEqual([]);
    }

    // Literal substring matching still works when an item actually contains the term
    const literalItems = [
      makeItem({
        id: "literal",
        title: "Constructor 패턴 안내",
        summary: "toString 및 hasOwnProperty 예시",
      }),
    ];
    const literalIndex = buildSearchIndex(makePatch(literalItems), new Map());
    expect(searchItems(literalItems, "constructor", literalIndex).map((i) => i.id)).toEqual([
      "literal",
    ]);
    expect(searchItems(literalItems, "toString", literalIndex).map((i) => i.id)).toEqual([
      "literal",
    ]);
    expect(searchItems(literalItems, "hasOwnProperty", literalIndex).map((i) => i.id)).toEqual([
      "literal",
    ]);
  });

  it("expands impact and persona segment synonyms against persona_impacts labels", () => {
    const taggedItems = [
      makeItem({
        id: "nerf-boss",
        title: "주간 보스 리워드 조정",
        persona_impacts: [
          {
            group: "multi_world_boss",
            impact: "nerf",
            reason: "주간 결정석 수익 감소",
          },
        ],
      }),
      makeItem({
        id: "buff-newbie",
        title: "성장 구간 지원 개편",
        persona_impacts: [
          {
            group: "low_spec",
            impact: "buff",
            reason: "초반 육성 부담 완화",
          },
        ],
      }),
      makeItem({
        id: "mixed-mid",
        title: "사냥터 효율 재조정",
        persona_impacts: [
          {
            group: "mid_spec",
            impact: "mixed",
            reason: "일부 구간 상승, 일부 감소",
          },
        ],
      }),
      makeItem({
        id: "neutral-high",
        title: "최상위 보스 입장 UI 변경",
        persona_impacts: [
          {
            group: "high_spec",
            impact: "neutral",
            reason: "전투 난이도 변동 없음",
          },
        ],
      }),
      makeItem({
        id: "bow-nerf",
        title: "보우마스터 스킬 조정",
        persona_impacts: [
          {
            group: "job_specific",
            job: "보우마스터",
            impact: "nerf",
            reason: "일부 스킬 계수 조정",
          },
        ],
      }),
    ];
    const taggedIndex = buildSearchIndex(makePatch(taggedItems), new Map());

    // Impact synonyms
    expect(searchItems(taggedItems, "너프", taggedIndex).map((i) => i.id)).toEqual([
      "nerf-boss",
      "bow-nerf",
    ]);
    expect(searchItems(taggedItems, "버프", taggedIndex).map((i) => i.id)).toEqual([
      "buff-newbie",
    ]);
    expect(searchItems(taggedItems, "복합영향", taggedIndex).map((i) => i.id)).toEqual([
      "mixed-mid",
    ]);
    expect(searchItems(taggedItems, "유지", taggedIndex).map((i) => i.id)).toEqual([
      "neutral-high",
    ]);

    // Player segment synonyms
    expect(searchItems(taggedItems, "중스펙", taggedIndex).map((i) => i.id)).toEqual([
      "mixed-mid",
    ]);
    expect(searchItems(taggedItems, "뉴비", taggedIndex).map((i) => i.id)).toEqual([
      "buff-newbie",
    ]);
    expect(searchItems(taggedItems, "복귀", taggedIndex).map((i) => i.id)).toEqual([
      "buff-newbie",
    ]);
    expect(searchItems(taggedItems, "초보", taggedIndex).map((i) => i.id)).toEqual([
      "buff-newbie",
    ]);
    expect(searchItems(taggedItems, "보스돌이", taggedIndex).map((i) => i.id)).toEqual([
      "nerf-boss",
    ]);
    expect(searchItems(taggedItems, "주보돌이", taggedIndex).map((i) => i.id)).toEqual([
      "nerf-boss",
    ]);
    expect(searchItems(taggedItems, "엔드스펙", taggedIndex).map((i) => i.id)).toEqual([
      "neutral-high",
    ]);

    // Pure-choseong shortcuts
    expect(searchItems(taggedItems, "ㄴㅍ", taggedIndex).map((i) => i.id)).toEqual([
      "nerf-boss",
      "bow-nerf",
    ]);
    expect(searchItems(taggedItems, "ㅂㅍ", taggedIndex).map((i) => i.id)).toEqual([
      "buff-newbie",
    ]);
    expect(searchItems(taggedItems, "ㄴㅂ", taggedIndex).map((i) => i.id)).toEqual([
      "buff-newbie",
    ]);
    expect(searchItems(taggedItems, "ㅁㄹㅇ", taggedIndex).map((i) => i.id)).toEqual([
      "buff-newbie",
    ]);

    // Multi-token AND queries combining synonyms and choseong shortcuts
    expect(searchItems(taggedItems, "뉴비 버프", taggedIndex).map((i) => i.id)).toEqual([
      "buff-newbie",
    ]);
    expect(searchItems(taggedItems, "보스돌이 너프", taggedIndex).map((i) => i.id)).toEqual([
      "nerf-boss",
    ]);
    expect(searchItems(taggedItems, "보마 너프", taggedIndex).map((i) => i.id)).toEqual([
      "bow-nerf",
    ]);
    expect(searchItems(taggedItems, "ㄴㅂ ㅂㅍ", taggedIndex).map((i) => i.id)).toEqual([
      "buff-newbie",
    ]);
    expect(searchItems(taggedItems, "ㅂㅁ ㄴㅍ", taggedIndex).map((i) => i.id)).toEqual([
      "bow-nerf",
    ]);
  });

  it("ranks literal 버프 prose hits above 상향 persona_impacts synonym hits", () => {
    const mixedBuffItems = [
      makeItem({
        id: "impact-only",
        title: "사냥 경험치 조정",
        summary: "사냥 효율이 올라갑니다.",
        persona_impacts: [
          {
            group: "all",
            impact: "buff",
            reason: "전반적인 경험치 획득량 증가",
          },
        ],
      }),
      makeItem({
        id: "literal-summary",
        title: "파티 스킬 개편",
        summary: "공용 버프 지속시간이 연장됩니다.",
      }),
      makeItem({
        id: "literal-title",
        title: "버프 프리저 시스템 개선",
        summary: "편의성이 개선됩니다.",
      }),
    ];
    const mixedIndex = buildSearchIndex(makePatch(mixedBuffItems), new Map());

    expect(searchItems(mixedBuffItems, "버프", mixedIndex).map((i) => i.id)).toEqual([
      "literal-title",
      "literal-summary",
      "impact-only",
    ]);
  });

  it("exposes JOB_ALIASES as a null-prototype dictionary", () => {
    expect(Object.getPrototypeOf(JOB_ALIASES)).toBeNull();
    expect(JOB_ALIASES["constructor"]).toBeUndefined();
    expect(JOB_ALIASES["__proto__"]).toBeUndefined();
    expect(JOB_ALIASES["toString"]).toBeUndefined();
    expect(JOB_ALIASES["hasOwnProperty"]).toBeUndefined();
    expect(JOB_ALIASES["보마"]).toBe("보우마스터");
  });

  it("stores fields in non-increasing weight order and normalizes title/summary consistently", () => {
    const richItem = makeItem({
      id: "rich",
      title: "보우 마스터 스킬 개편",
      subtitle: "전투 밸런스 조정",
      summary: "애로우 스트림·프리징 개선!",
      warnings: ["메포 불가"],
      details: ["데미지 5% 상향"],
      categories: ["balance", "qol"],
      persona_impacts: [
        {
          group: "job_specific",
          job: "보우마스터",
          impact: "buff",
          reason: "주력기 상향",
        },
      ],
      balance_analysis: {
        job: "보우마스터",
        skill: "애로우 스트림",
        theoretical_damage_delta_pct: 5,
        structural_tags: ["dpm_up"],
        verdict: "소폭 상향",
      },
      bm_cost_breakdown: {
        item_name: "코디 패키지",
        unit_price: 9900,
        max_milestone_count: 3,
        max_milestone_total: 29700,
        maple_point_allowed: true,
        tradable: false,
        auction_note: "교환 불가",
      },
      cosmetic_meta: {
        image_urls: [],
        shared_scope: "캐시 보관함 공유",
        dyeable: true,
        tradable: false,
      },
      diff_from_prev: "수치 상향",
    });

    const revisionMap = new Map([
      [
        "rich",
        {
          kind: "modified" as const,
          dateIso: "2026-12-17",
          dateShort: "12/17",
          text: "테스트 서버 2차 변경",
        },
      ],
    ]);

    const richIndex = buildSearchIndex(makePatch([richItem]), revisionMap);
    const entry = richIndex.get("rich");
    expect(entry).toBeDefined();
    expect(entry!.title).toBe(normalizeSearchText(richItem.title));
    expect(entry!.summary).toBe(normalizeSearchText(richItem.summary));
    expect(entry!.fields.length).toBeGreaterThanOrEqual(10);

    for (let i = 1; i < entry!.fields.length; i++) {
      expect(entry!.fields[i].weight).toBeLessThanOrEqual(
        entry!.fields[i - 1].weight,
      );
    }
  });

  it("preserves exact ranking parity across all match tiers and weight short-circuiting", () => {
    // Compare direct (1.0x), synonym (0.9x), choseong alias (0.85x),
    // contiguous choseong (0.5x), bounded subsequence (0.5x), and mixed choseong (0.5x).
    const tierItems = [
      makeItem({ id: "direct-title", title: "보마 안내" }), // 100 * 1.0 = 100
      makeItem({ id: "syn-title", title: "보우마스터 안내" }), // 100 * 0.9 = 90
      makeItem({ id: "direct-job", title: "개편", balance_analysis: { job: "보마", skill: "스킬", theoretical_damage_delta_pct: null, structural_tags: [], verdict: "변동" } }), // 60 * 1.0 = 60
      makeItem({ id: "syn-job", title: "개편", balance_analysis: { job: "보우마스터", skill: "스킬", theoretical_damage_delta_pct: null, structural_tags: [], verdict: "변동" } }), // 60 * 0.9 = 54
      makeItem({ id: "syn-summary", title: "개편", summary: "보우마스터 조정" }), // 35 * 0.9 = 31.5
    ];
    const tierIndex = buildSearchIndex(makePatch(tierItems), new Map());
    expect(searchItems(tierItems, "보마", tierIndex).map((i) => i.id)).toEqual([
      "direct-title",
      "syn-title",
      "direct-job",
      "syn-job",
      "syn-summary",
    ]);

    // Pure choseong tiers: direct (100) > alias (85) > contiguous/bounded (50) > summary alias (29.75)
    const choseongItems = [
      makeItem({ id: "alias-summary", title: "일반 안내", summary: "보우마스터 조정" }), // 35 * 0.85 = 29.75
      makeItem({ id: "contiguous-title", title: "부문 개편" }), // 100 * 0.5 = 50
      makeItem({ id: "alias-title", title: "보우마스터 조정" }), // 100 * 0.85 = 85
      makeItem({ id: "literal-title", title: "ㅂㅁ 약어 정리" }), // 100 * 1.0 = 100
    ];
    const choseongIndex = buildSearchIndex(makePatch(choseongItems), new Map());
    expect(
      searchItems(choseongItems, "ㅂㅁ", choseongIndex).map((i) => i.id),
    ).toEqual(["literal-title", "alias-title", "contiguous-title", "alias-summary"]);

    // Verify short-circuit does NOT stop prematurely when a title choseong hit (50)
    // can still be beaten by a higher-scoring job field direct hit (60).
    const shortCircuitItems = [
      makeItem({ id: "title-choseong-only", title: "부문 조정" }), // 100 * 0.5 = 50
      makeItem({
        id: "title-choseong-plus-job-direct",
        title: "부문 조정", // 100 * 0.5 = 50
        balance_analysis: {
          job: "ㅂㅁ", // 60 * 1.0 = 60 > 50
          skill: "스킬",
          theoretical_damage_delta_pct: null,
          structural_tags: [],
          verdict: "변동",
        },
      }),
    ];
    const scIndex = buildSearchIndex(makePatch(shortCircuitItems), new Map());
    expect(
      searchItems(shortCircuitItems, "ㅂㅁ", scIndex).map((i) => i.id),
    ).toEqual(["title-choseong-plus-job-direct", "title-choseong-only"]);

    // Mixed choseong token ("보우ㅁㅅㅌ" -> decomposed "ㅂㅇㅁㅅㅌ")
    const mixedItems = [
      makeItem({ id: "mixed-summary", title: "일반 안내", summary: "보우마스터 상향" }),
      makeItem({ id: "mixed-title", title: "보우마스터 상향" }),
    ];
    const mixedIndex = buildSearchIndex(makePatch(mixedItems), new Map());
    expect(
      searchItems(mixedItems, "보우ㅁㅅㅌ", mixedIndex).map((i) => i.id),
    ).toEqual(["mixed-title", "mixed-summary"]);

    // Single-character choseong still matches literal text, but not choseong decomposition.
    const singleItems = [
      makeItem({ id: "syllable-only", title: "보우마스터" }),
      makeItem({ id: "literal-jamo", title: "ㅂ 테스트" }),
    ];
    const singleIndex = buildSearchIndex(makePatch(singleItems), new Map());
    expect(searchItems(singleItems, "ㅂ", singleIndex).map((i) => i.id)).toEqual([
      "literal-jamo",
    ]);
  });
});
