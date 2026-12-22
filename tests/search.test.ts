import { describe, expect, it } from "vitest";
import {
  JOB_ALIASES,
  SEARCH_SYNONYMS,
  buildSearchIndex,
  decomposeChoseong,
  expandSearchSynonyms,
  normalizeSearchText,
  searchItems,
  tokenizeSearchQuery,
} from "@/algorithms/search";
import {
  CANONICAL_JOBS,
  GENERIC_MULTI_JOB_LABELS,
  JOB_SEARCH_SYNONYMS,
  resolveCanonicalJobs,
} from "@/lib/jobs";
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

  it("exposes JOB_ALIASES as a null-prototype dictionary", () => {
    expect(Object.getPrototypeOf(JOB_ALIASES)).toBeNull();
    expect(JOB_ALIASES["constructor"]).toBeUndefined();
    expect(JOB_ALIASES["__proto__"]).toBeUndefined();
    expect(JOB_ALIASES["toString"]).toBeUndefined();
    expect(JOB_ALIASES["hasOwnProperty"]).toBeUndefined();
    expect(JOB_ALIASES["보마"]).toBe("보우마스터");
  });
});

describe("canonical job registry & SEARCH_SYNONYMS parity", () => {
  it("keeps SEARCH_SYNONYMS and JOB_ALIASES in sync with JOB_SEARCH_SYNONYMS", () => {
    for (const [alias, targets] of Object.entries(JOB_SEARCH_SYNONYMS)) {
      expect(SEARCH_SYNONYMS[alias]).toEqual(targets);
      expect(JOB_ALIASES[alias]).toBe(targets[0]);
      expect(CANONICAL_JOBS).toContain(targets[0]);
    }
    expect(CANONICAL_JOBS).toContain("아크메이지(불,독)");
    expect(CANONICAL_JOBS).toContain("아크메이지(썬,콜)");
    expect(GENERIC_MULTI_JOB_LABELS).toContain("다수 직업");
    expect(GENERIC_MULTI_JOB_LABELS).toContain("공통");
  });

  it("resolves delimited strings, aliases, and parenthesized canonical job names", () => {
    expect(
      resolveCanonicalJobs("보우마스터/신궁/패스파인더/윈드브레이커/메르세데스"),
    ).toEqual(["보우마스터", "신궁", "패스파인더", "윈드브레이커", "메르세데스"]);
    expect(
      resolveCanonicalJobs("아크메이지(불,독), 아크메이지(썬,콜)"),
    ).toEqual(["아크메이지(불,독)", "아크메이지(썬,콜)"]);
    expect(resolveCanonicalJobs("보마 · 불독 · 썬콜 · 숍")).toEqual([
      "보우마스터",
      "아크메이지(불,독)",
      "아크메이지(썬,콜)",
      "비숍",
    ]);
    expect(resolveCanonicalJobs("다수 직업")).toEqual([]);
    expect(resolveCanonicalJobs("공통")).toEqual([]);
  });
});
