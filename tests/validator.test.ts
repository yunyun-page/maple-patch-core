import { describe, expect, it } from "vitest";
import { validateAndNormalizePatch } from "@/pipeline/validator";

const basePatch = {
  id: "1.2.999-live",
  version: "1.2.999",
  server: "live" as const,
  title: "테스트 패치",
  publishedAt: "2026-12-01",
  updatedAt: "2026-12-01",
  sourceUrl: "https://maplestory.nexon.com/news/update/999",
  previousVersionId: null,
  tldr: ["요약1", "요약2", "요약3"] as [string, string, string],
  diff_from_prev: [],
  items: [
    {
      id: "bm-test",
      baseScore: 70,
      categories: ["cash", "bm", "cash"] as const,
      title: "테스트 컬렉션",
      summary: "누적 보상 테스트",
      details: [],
      persona_impacts: [],
      warnings: [" 메포 불가 ", "메포 불가", "염색 불가"],
      bm_cost_breakdown: {
        item_name: "컬렉션",
        unit_price: 9900,
        max_milestone_count: 15,
        max_milestone_total: 99999,
        maple_point_allowed: false,
        tradable: true,
      },
      diff_from_prev: null,
    },
    {
      id: "bugfix-hidden",
      baseScore: 20,
      categories: ["archive"] as const,
      title: "오류 수정",
      summary: "특정 스킬 타수 감소 및 크리티컬 확률 미적용 현상 수정",
      details: [],
      persona_impacts: [],
      warnings: [],
      diff_from_prev: null,
    },
  ],
};

describe("validateAndNormalizePatch", () => {
  it("corrects mismatched BM milestone total and deduplicates warnings without keyword-forcing bugfix score", () => {
    const { patch, notes } = validateAndNormalizePatch(basePatch);

    const bm = patch.items.find((i) => i.id === "bm-test")!;
    expect(bm.categories).toEqual(["cash", "bm"]);
    expect(bm.bm_cost_breakdown?.max_milestone_total).toBe(148500);
    expect(bm.warnings).toEqual(["메포 불가", "염색 불가"]);

    // 키워드 강제 승격이 제거되어 LLM 점수와 카테고리가 그대로 유지됩니다.
    const bugfix = patch.items.find((i) => i.id === "bugfix-hidden")!;
    expect(bugfix.baseScore).toBe(20);
    expect(bugfix.categories).toEqual(["archive"]);

    expect(notes.length).toBe(1);
  });

  it("strips verbose detail parentheticals from title and moves price parentheticals to subtitle", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      items: [
        {
          id: "balance-verbose",
          baseScore: 85,
          categories: ["balance"] as const,
          title: "보우마스터 스킬 하향 (공격력 -40 · 애로우 레인 -20%)",
          summary: "스킬 하향",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
        {
          id: "bm-price",
          baseScore: 74,
          categories: ["cash", "bm"] as const,
          title: "블루 아카이브 코디·굿즈 컬렉션 Vol.1 (누적 보상 풀수령 총 247,500원)",
          summary: "누적 보상",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    const bal = patch.items.find((i) => i.id === "balance-verbose")!;
    expect(bal.title).toBe("보우마스터 스킬 하향");
    expect(bal.subtitle).toBeUndefined();

    const bm = patch.items.find((i) => i.id === "bm-price")!;
    expect(bm.title).toBe("블루 아카이브 코디·굿즈 컬렉션 Vol.1");
    expect(bm.subtitle).toBe("누적 보상 풀수령 총 247,500원");
  });

  it("does not misclassify non-bugfix event items mentioning meso as bugfix_impact", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      items: [
        {
          id: "event-meso",
          baseScore: 50,
          categories: ["event_routine"] as const,
          title: "출석 체크 이벤트 보상",
          summary: "일일 출석 시 메소 주머니와 코인을 지급합니다.",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    const item = patch.items[0];
    expect(item.categories).toEqual(["event_routine"]);
    expect(item.baseScore).toBe(50);
  });

  it("does not misclassify balance skill-modification items as bugfix_impact", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      items: [
        {
          id: "balance-skill-mod",
          baseScore: 70,
          categories: ["balance"] as const,
          title: "신궁 스킬 수정 사항",
          summary: "스킬 타수 및 최종 데미지 발동 조건이 조정되었습니다.",
          details: ["타수 10회 → 8회 압축"],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    const item = patch.items[0];
    expect(item.categories).toEqual(["balance"]);
    expect(item.baseScore).toBe(70);
  });

  it("respects LLM S~D scores without forcing archive/economy/bugfix overrides", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      items: [
        {
          id: "bugfix-freeze",
          baseScore: 65,
          categories: ["bugfix_impact"] as const,
          title: "보스전 클라이언트 프리징 현상 수정",
          summary: "파티원 이탈 시 강제 종료 및 데스카운트 손실 오류 수정",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
        {
          id: "minor-potion-nerf",
          baseScore: 52,
          categories: ["meso", "economy"] as const,
          title: "일반 몬스터 드롭 물약 상점가 1메소 하향",
          summary: "드롭 물약 상점 판매가가 하향되었습니다.",
          details: [],
          persona_impacts: [
            { group: "all" as const, impact: "nerf" as const, reason: "경미한 감소" },
          ],
          warnings: [],
          diff_from_prev: null,
        },
        {
          id: "winter-burning",
          baseScore: 84,
          categories: ["reward", "event_routine"] as const,
          title: "챌린저스 월드 시즌5 및 HEXA 버닝",
          summary: "시즌 핵심 성장 지원 이벤트",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    expect(patch.items.map((i) => i.id)).toEqual([
      "winter-burning",
      "bugfix-freeze",
      "minor-potion-nerf",
    ]);
    expect(patch.items[0].baseScore).toBe(84);
    expect(patch.items[1].baseScore).toBe(65);
    expect(patch.items[2].baseScore).toBe(52);
  });

  it("syncs structured fields to categories, strips archive when mixed, sorts categories, removes redundant BM subtitle, and handles free-model fallbacks", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      tldr: ["요약1", "요약2", "요약3", "초과요약"],
      diff_from_prev: [
        {
          categories: ["이벤트", "캐시"],
          summary: "수정 안내",
          detail: "상세 내용",
          severity: "minor" as const,
        },
      ],
      items: [
        {
          id: "dup-item",
          baseScore: "72.4" as unknown as number,
          categories: ["코디", "기타"] as unknown as readonly ["cosmetic"],
          title: "콜라보 패스",
          subtitle: "49,800원 · 중복 부제",
          summary: "유료 코디 패스",
          details: [],
          persona_impacts: [
            {
              group: "job_specific" as const,
              job: "   ",
              impact: "buff" as const,
              reason: "직업 누락 테스트",
            },
          ],
          warnings: [],
          bm_cost_breakdown: {
            item_name: "콜라보 패스",
            unit_price: 49800,
            max_milestone_count: 1,
            max_milestone_total: 49800,
            maple_point_allowed: false,
            tradable: false,
          },
          cosmetic_meta: {
            image_urls: [],
            dyeable: false,
            tradable: false,
          },
          diff_from_prev: null,
        },
        {
          id: "dup-item",
          baseScore: 52,
          categories: ["캐시"] as unknown as readonly ["cash"],
          title: "코스모 확성기",
          subtitle: "1,500캐시 · 메포 불가 · 계정당 1회 구매 가능합니다.",
          summary: "확성기",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    expect(patch.tldr).toEqual(["요약1", "요약2", "요약3"]);
    expect(patch.diff_from_prev[0].categories).toEqual(["event_routine", "cash"]);

    const first = patch.items[0];
    expect(first.id).toBe("dup-item");
    expect(first.baseScore).toBe(72);
    expect(first.categories).toEqual(["cash", "bm", "cosmetic"]);
    expect(first.subtitle).toBeUndefined();
    expect(first.persona_impacts[0].group).toBe("cosmetic");
    expect(first.persona_impacts[0].job).toBeUndefined();

    const second = patch.items[1];
    expect(second.id).toBe("dup-item-2");
    expect(second.subtitle).toBe("1,500캐시 · 메포 불가");
  });

  it("coerces non-string item.diff_from_prev objects/arrays, missing arrays, and Korean impact labels", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      diff_from_prev: null,
      items: [
        {
          id: "obj-diff-item",
          baseScore: 60,
          categories: ["cash"],
          title: "코스모 확성기",
          summary: "확성기 변경",
          details: undefined,
          warnings: "메포 불가",
          persona_impacts: [
            {
              group: "all",
              impact: "상향",
              reason: "편의성 개선",
            },
          ],
          diff_from_prev: {
            summary: "전송 범위 축소",
            detail: "옥션 그룹 월드로 제한",
          },
        },
        {
          id: "empty-obj-diff-item",
          baseScore: 50,
          categories: ["event_routine"],
          title: "손자국 메달",
          summary: "이벤트 안내",
          diff_from_prev: {},
        },
        {
          id: "arr-diff-item",
          baseScore: 45,
          categories: ["qol"],
          title: "전투분석",
          summary: "자동 시작",
          diff_from_prev: ["11/24 수정", "12/3 추가"],
        },
      ],
    });

    expect(patch.diff_from_prev).toEqual([]);
    const first = patch.items.find((i) => i.id === "obj-diff-item")!;
    expect(first.diff_from_prev).toBe("전송 범위 축소 (옥션 그룹 월드로 제한)");
    expect(first.details).toEqual([]);
    expect(first.warnings).toEqual(["메포 불가"]);
    expect(first.persona_impacts[0].impact).toBe("buff");

    const second = patch.items.find((i) => i.id === "empty-obj-diff-item")!;
    expect(second.diff_from_prev).toBeNull();
    expect(second.persona_impacts).toEqual([]);

    const third = patch.items.find((i) => i.id === "arr-diff-item")!;
    expect(third.diff_from_prev).toBe("11/24 수정 · 12/3 추가");
  });

  it("infers diff changeType/updatedAt and links matching items when item.diff_from_prev is null", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      publishedAt: "2026-11-19",
      diff_from_prev: [
        {
          categories: ["event_routine"],
          summary: "12/3(목) 손자국메달 이벤트 내용 추가됨",
          detail: "경험치 4배 쿠폰 2장 및 영구 훈장 지급",
          severity: "minor" as const,
        },
        {
          categories: ["cash"],
          summary: "11/24(화) 코스모 확성기 월드 범위 수정",
          detail: "동일 옥션 그룹 월드로 전송 범위 축소",
          severity: "major" as const,
        },
      ],
      items: [
        {
          id: "handprint",
          baseScore: 50,
          categories: ["event_routine"] as const,
          title: "손자국 메달 이벤트",
          summary: "이벤트 안내",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
        {
          id: "cosmo",
          baseScore: 55,
          categories: ["cash"] as const,
          title: "코스모 확성기 판매",
          summary: "확성기 안내",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    expect(patch.diff_from_prev[0]).toMatchObject({
      changeType: "added",
      updatedAt: "2026-12-03",
    });
    expect(patch.diff_from_prev[1]).toMatchObject({
      changeType: "modified",
      updatedAt: "2026-11-24",
    });

    const handprint = patch.items.find((i) => i.id === "handprint")!;
    expect(handprint.changeType).toBe("added");
    expect(handprint.diff_from_prev).toContain("손자국메달");

    const cosmo = patch.items.find((i) => i.id === "cosmo")!;
    expect(cosmo.changeType).toBe("modified");
    expect(cosmo.diff_from_prev).toContain("코스모 확성기");
  });

  it("sanitizes unsafe LLM item ids and pads diff updatedAt dates", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      diff_from_prev: [
        {
          categories: ["qol"],
          summary: "편의성 수정",
          detail: "상세",
          severity: "minor" as const,
          updatedAt: "2026-12-3",
        },
      ],
      items: [
        {
          id: "Bad Item ID/with slash",
          baseScore: 50,
          categories: ["qol"] as const,
          title: "아이템",
          summary: "요약",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
        {
          id: "스킬 변경 안내",
          baseScore: 50,
          categories: ["qol"] as const,
          title: "아이템2",
          summary: "요약2",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    expect(patch.items.map((i) => i.id)).toEqual([
      "Bad-Item-ID-with-slash",
      "item",
    ]);
    expect(patch.diff_from_prev[0].updatedAt).toBe("2026-12-03");
  });

  it("preserves LLM baseScore without code-side score post-processing while clamping 0..100", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      items: [
        {
          id: "minor-bugs",
          baseScore: 10,
          categories: ["archive"] as const,
          title: "길라잡이·치장·사운드 잡다한 오류 수정",
          summary: "경미한 표시 오류 30건 수정",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
        {
          id: "single-job-local",
          baseScore: 78,
          categories: ["balance"] as const,
          title: "아델 일부 스킬 쿨타임 조정",
          summary: "단일 직업 스킬 수치 소폭 조정",
          details: [],
          persona_impacts: [
            {
              group: "job_specific" as const,
              job: "아델",
              impact: "buff" as const,
              reason: "소폭 상향",
            },
          ],
          warnings: [],
          diff_from_prev: null,
        },
        {
          id: "over-max-clamped",
          baseScore: 120,
          categories: ["economy"] as const,
          title: "상한 초과 점수 테스트",
          summary: "클램핑 확인",
          details: [],
          persona_impacts: [],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    expect(patch.items.map((i) => i.id)).toEqual([
      "over-max-clamped",
      "single-job-local",
      "minor-bugs",
    ]);
    expect(patch.items.find((i) => i.id === "over-max-clamped")!.baseScore).toBe(100);
    expect(patch.items.find((i) => i.id === "single-job-local")!.baseScore).toBe(78);
    expect(patch.items.find((i) => i.id === "minor-bugs")!.baseScore).toBe(10);
  });

  it("strips redundant job field from non-job_specific persona_impacts while preserving job_specific", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      items: [
        {
          id: "persona-job-cleanup",
          baseScore: 70,
          categories: ["qol"] as const,
          title: "대상별 영향 job 필드 정리",
          summary: "비직업 그룹의 불필요한 job 값을 제거합니다.",
          details: [],
          persona_impacts: [
            {
              group: "high_spec" as const,
              job: "공통",
              impact: "buff" as const,
              reason: "고스펙 전반 개선",
            },
            {
              group: "job_specific" as const,
              job: "  메카닉  ",
              impact: "buff" as const,
              reason: "리마스터 상향",
            },
          ],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    const impacts = patch.items[0].persona_impacts;
    expect(impacts[0]).toEqual({
      group: "high_spec",
      impact: "buff",
      reason: "고스펙 전반 개선",
    });
    expect("job" in impacts[0]).toBe(false);
    expect(impacts[1]).toEqual({
      group: "job_specific",
      job: "메카닉",
      impact: "buff",
      reason: "리마스터 상향",
    });
  });

  it("ignores Object.prototype keys in category, changeType, and diff_from_prev alias lookups", () => {
    const { patch } = validateAndNormalizePatch({
      ...basePatch,
      diff_from_prev: [
        {
          categories: ["toString", "constructor"],
          summary: "수정 공지 테스트",
          detail: "상세 내역",
          severity: "minor" as const,
          changeType: "valueOf",
        },
      ],
      items: [
        {
          id: "proto-key-item",
          baseScore: 50,
          categories: ["constructor"] as unknown as readonly ["archive"],
          title: "프로토타입 키 방어 테스트",
          summary: "alias 조회가 Object.prototype을 타지 않아야 합니다.",
          details: [],
          persona_impacts: [],
          warnings: [],
          changeType: "toString" as unknown as "modified",
          diff_from_prev: null,
        },
      ],
    });

    expect(patch.items[0].categories).toEqual(["archive"]);
    expect(patch.items[0].changeType).toBeUndefined();
    expect(patch.diff_from_prev[0].categories).toEqual([
      "toString",
      "constructor",
    ]);
    expect(typeof patch.diff_from_prev[0].categories[0]).toBe("string");
    expect(["added", "modified"]).toContain(patch.diff_from_prev[0].changeType);
  });

  it("does not replace persona_impacts.impact with Object.prototype methods when given prototype keys", () => {
    let caught: unknown;
    try {
      validateAndNormalizePatch({
        ...basePatch,
        items: [
          {
            id: "proto-impact-item",
            baseScore: 50,
            categories: ["archive"] as const,
            title: "영향도 프로토타입 키 테스트",
            summary: "valueOf가 함수로 치환되지 않아야 합니다.",
            details: [],
            persona_impacts: [
              {
                group: "all" as const,
                impact: "valueOf" as unknown as "neutral",
                reason: "프로토타입 키 테스트",
              },
            ],
            warnings: [],
            diff_from_prev: null,
          },
        ],
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(String(caught)).not.toContain("received function");
  });
});


describe("persona group aliases and cosmetic sync", () => {
  it("maps Korean and variant persona group aliases to canonical PersonaGroup values", () => {
    const { patch, notes } = validateAndNormalizePatch({
      ...basePatch,
      items: [
        {
          id: "persona-aliases",
          baseScore: 70,
          categories: ["qol"] as const,
          title: "페르소나 별칭 정규화 테스트",
          summary: "한글 및 영문 변형 페르소나 그룹을 정규화합니다.",
          details: [],
          persona_impacts: [
            { group: "코디", impact: "buff", reason: "코디 유저 혜택" },
            { group: "고스펙", impact: "buff", reason: "엔드스펙 혜택" },
            { group: "저스펙", impact: "buff", reason: "메린이 지원" },
            { group: "중간스펙", impact: "buff", reason: "중스펙 지원" },
            { group: "단일월드", impact: "buff", reason: "단일월드 개선" },
            { group: "멀티월드", impact: "nerf", reason: "보돌 수익 감소" },
            { group: "직업", job: "비숍", impact: "mixed", reason: "직업별 조정" },
            { group: "High-Spec", impact: "buff", reason: "영문 변형 테스트" },
          ],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    const impacts = patch.items[0].persona_impacts;
    expect(impacts.map((pi) => pi.group)).toEqual([
      "cosmetic",
      "high_spec",
      "low_spec",
      "mid_spec",
      "single_world",
      "multi_world_boss",
      "job_specific",
      "high_spec",
    ]);
    expect(impacts[6].job).toBe("비숍");
    expect(
      notes.some(
        (n) => n.includes("[페르소나 그룹 별칭 정규화]") && n.includes("코디"),
      ),
    ).toBe(true);
  });

  it("emits a validation note when an unrecognized persona group falls back to all", () => {
    const { patch, notes } = validateAndNormalizePatch({
      ...basePatch,
      items: [
        {
          id: "persona-unknown-group",
          baseScore: 60,
          categories: ["qol"] as const,
          title: "알 수 없는 페르소나 그룹 폴백 테스트",
          summary: "미등록 그룹은 all로 폴백하고 검증 노트를 남깁니다.",
          details: [],
          persona_impacts: [
            {
              group: "guild_master",
              job: "삭제되어야 함",
              impact: "neutral",
              reason: "미등록 그룹 테스트",
            },
          ],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    const impacts = patch.items[0].persona_impacts;
    expect(impacts).toEqual([
      {
        group: "all",
        impact: "neutral",
        reason: "미등록 그룹 테스트",
      },
    ]);
    expect("job" in impacts[0]).toBe(false);
    expect(
      notes.some(
        (n) =>
          n.includes("[페르소나 그룹 폴백]") &&
          n.includes("persona-unknown-group") &&
          n.includes("guild_master"),
      ),
    ).toBe(true);
  });

  it("synchronizes cosmetic persona impact for cosmetic category or cosmetic_meta and drops redundant all-only entry", () => {
    const { patch, notes } = validateAndNormalizePatch({
      ...basePatch,
      items: [
        {
          id: "cosmetic-all-only",
          baseScore: 55,
          categories: ["event_routine", "cosmetic"] as const,
          title: "코디 이벤트 (all 단독 오분류)",
          summary: "치장 보상 이벤트",
          details: [],
          persona_impacts: [
            {
              group: "all" as const,
              impact: "buff" as const,
              reason: "한정 코디 세트 획득 가능",
            },
          ],
          warnings: [],
          diff_from_prev: null,
        },
        {
          id: "cosmetic-meta-only",
          baseScore: 52,
          categories: ["event_routine"] as const,
          title: "cosmetic_meta만 존재하는 항목",
          summary: "외형 보상 포함",
          details: [],
          persona_impacts: [
            {
              group: "single_world" as const,
              impact: "buff" as const,
              reason: "챌린저스 전용 보상",
            },
          ],
          warnings: [],
          cosmetic_meta: {
            image_urls: [],
            dyeable: false,
            tradable: false,
          },
          diff_from_prev: null,
        },
        {
          id: "cosmetic-already-tagged",
          baseScore: 50,
          categories: ["cosmetic"] as const,
          title: "이미 cosmetic 페르소나가 있는 항목",
          summary: "로얄 스타일",
          details: [],
          persona_impacts: [
            {
              group: "cosmetic" as const,
              impact: "buff" as const,
              reason: "신규 로얄 스타일 출시",
            },
          ],
          warnings: [],
          diff_from_prev: null,
        },
      ],
    });

    const allOnly = patch.items.find((i) => i.id === "cosmetic-all-only")!;
    expect(allOnly.persona_impacts).toEqual([
      {
        group: "cosmetic",
        impact: "buff",
        reason: "한정 코디 세트 획득 가능",
      },
    ]);
    expect(
      notes.some(
        (n) =>
          n.includes("[페르소나 동기화]") && n.includes("cosmetic-all-only"),
      ),
    ).toBe(true);

    const metaOnly = patch.items.find((i) => i.id === "cosmetic-meta-only")!;
    expect(metaOnly.categories).toContain("cosmetic");
    expect(metaOnly.persona_impacts.map((pi) => pi.group)).toEqual([
      "single_world",
      "cosmetic",
    ]);

    const alreadyTagged = patch.items.find(
      (i) => i.id === "cosmetic-already-tagged",
    )!;
    expect(alreadyTagged.persona_impacts).toHaveLength(1);
    expect(alreadyTagged.persona_impacts[0].group).toBe("cosmetic");
  });
});
