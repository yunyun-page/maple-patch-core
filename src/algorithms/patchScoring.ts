import type { Category, PatchItem } from "../lib/schema";

/**
 * 업데이트 패치 요약·분류 및 기본 중요도(baseScore) 채점 정책 단일 설정.
 * prompt.ts(LLM 채점 기준표)와 validator.ts(결정론적 정규화·안전망)가 모두 이 파일만 참조합니다.
 */

/**
 * 사이트 카테고리 필터(CATEGORY_FILTER_ORDER)와 1:1 일치하는 대표 카테고리 우선순위.
 * 카드 헤더·모달 목차 배지 정렬의 단일 기준입니다.
 */
export const CATEGORY_PRIORITY_ORDER: readonly Category[] = [
  "economy",
  "meso",
  "balance",
  "bugfix_impact",
  "qol",
  "reward",
  "cash",
  "bm",
  "event_routine",
  "cosmetic",
  "pcbang",
  "archive",
] as const;

/**
 * OpenRouter 무료 모델 폴백 등에서 출력될 수 있는 한글 라벨·영문 약칭 → 표준 Category 매핑.
 */
export const CATEGORY_ALIASES: Record<string, Category> = {
  economy: "economy",
  경제: "economy",
  meso: "meso",
  메소: "meso",
  balance: "balance",
  밸런스: "balance",
  스킬: "balance",
  bugfix_impact: "bugfix_impact",
  "오류 수정": "bugfix_impact",
  오류수정: "bugfix_impact",
  버그수정: "bugfix_impact",
  버그: "bugfix_impact",
  bugfix: "bugfix_impact",
  bug: "bugfix_impact",
  qol: "qol",
  편의성: "qol",
  개선: "qol",
  ui: "qol",
  reward: "reward",
  보상: "reward",
  cash: "cash",
  캐시: "cash",
  bm: "bm",
  과금: "bm",
  event_routine: "event_routine",
  이벤트: "event_routine",
  event: "event_routine",
  cosmetic: "cosmetic",
  코디: "cosmetic",
  치장: "cosmetic",
  pcbang: "pcbang",
  pc방: "pcbang",
  피시방: "pcbang",
  archive: "archive",
  기타: "archive",
  참고: "archive",
  misc: "archive",
  other: "archive",
};

export interface CategoryClassificationRule {
  category: Category;
  label: string;
  criteria: string;
  coexistRule: string;
}

export const CATEGORY_CLASSIFICATION_RULES: readonly CategoryClassificationRule[] = [
  {
    category: "economy",
    label: "경제",
    criteria: "경매장(옥션)·거래·시세·할인·마일리지 등 인게임 경제 시스템 변경",
    coexistRule:
      "메소 직접 수급·소모 변경 시 meso 동반, 캐시 결제·마일리지 관련 시 cash 동반, 옥션 환불 오류 시 bugfix_impact 동반",
  },
  {
    category: "meso",
    label: "메소",
    criteria: "결정석·필드 드롭·유니온 메소박스·메소샵 등 메소 직접 수급·소모·차감 변경",
    coexistRule: "인게임 경제 파급이 있으면 economy 동반",
  },
  {
    category: "balance",
    label: "밸런스",
    criteria: "직업 리마스터·신규 직업·스킬 퍼뎀·타수·쿨타임·선후딜·구조 개선 등 전투 밸런스 조정",
    coexistRule:
      "밸런스 후속 초기화 스크롤 등 지원 보상은 qol·reward 동반 가능, 단순 밸런스 패치는 bugfix_impact와 혼용 금지",
  },
  {
    category: "bugfix_impact",
    label: "오류 수정",
    criteria: "전투 수치·생존·클라이언트 튕김/프리징·보스 패턴·메소/옥션 환불에 영향 주는 치명적 오류 수정",
    coexistRule:
      "메소·옥션 환불 오류는 economy/meso 동반, 수치·생존 영향 없는 오타·툴팁·이펙트 오류는 archive로 분리",
  },
  {
    category: "qol",
    label: "편의성",
    criteria: "UI·동선·시간 단축·프리셋·전투분석·파티 모집 등 플레이 편의 개선",
    coexistRule: "밸런스 연계 지원·보상과 결합된 경우 관련 태그 동반 가능",
  },
  {
    category: "reward",
    label: "보상",
    criteria: "솔 에르다·조각·상급 EXP·큐브·성장의 비약 등 1티어 성장 재화 지급",
    coexistRule: "출석·미션 기반 이벤트면 event_routine 동반, PC방 접속 보상이면 pcbang 동반",
  },
  {
    category: "cash",
    label: "캐시",
    criteria: "넥슨캐시·캐시샵·마일리지 결제·기능성 캐시 아이템(확성기 등) 변경",
    coexistRule: "유료 패스·확률형 상자는 bm 동반, 외형·치장 상품은 cosmetic 동반",
  },
  {
    category: "bm",
    label: "BM",
    criteria: "유료 패스·확률형 상자·누적 결제 천장·마일스톤 등 과금 비즈니스 모델 구조",
    coexistRule: "반드시 cash 동반, 외형·코디 중심 과금 상품이면 cosmetic 동반",
  },
  {
    category: "event_routine",
    label: "이벤트",
    criteria: "챌린저스 월드·버닝·출석·사냥 미션·코인샵·미니게임·콜라보 진행 등 기간 한정 이벤트",
    coexistRule: "1티어 성장 재화 지급이 핵심이면 reward 동반",
  },
  {
    category: "cosmetic",
    label: "코디",
    criteria: "로얄 스타일·헤어/성형·외형 세트·치장·염색·교환 가능 여부 중심 항목",
    coexistRule: "캐시 판매 상품이면 cash 동반, 확률형/누적 천장 구조면 bm 추가 동반",
  },
  {
    category: "pcbang",
    label: "PC방",
    criteria: "프리미엄 PC방 접속 시간·누적 보상 전용 항목",
    coexistRule: "1티어 성장 재화 포함 시 reward 동반 가능",
  },
  {
    category: "archive",
    label: "기타",
    criteria: "수치·메커니즘 변화 없는 스토리(차원의 도서관), 오디오/엔진, 단순 이펙트·툴팁·경미한 오류 수정 묶음",
    coexistRule: "단독 사용 전용 — 다른 실질 카테고리가 1개라도 있으면 archive를 함께 넣지 않음",
  },
] as const;

export interface ImportanceTierRule {
  range: string;
  label: string;
  description: string;
}

export const IMPORTANCE_TIERS: readonly ImportanceTierRule[] = [
  {
    range: "88~96",
    label: "S · 패치 헤드라인",
    description:
      "신규 보스, 단일 직업 리마스터·신규 직업, 6차 HEXA 신규 코어·스펙업/강화 시스템, 만렙 확장·신규 지역, 전 유저 경제 대격변(옥션 통합·결정석·마일리지 폐지 등)",
  },
  {
    range: "76~87",
    label: "A · 시즌·메타 핵심",
    description:
      "챌린저스 월드, 하이퍼/HEXA/아이템 버닝, 다수 직업 밸런스 패치, 보스·UI 대형 편의성 개편, 아티팩트·보조무기 전승·직변권 등 핵심 스펙·메타 변화",
  },
  {
    range: "58~75",
    label: "B · 주요 변화·BM",
    description:
      "단일 직업 국소 밸런스 조정(수치·쿨타임·구조 일부 수정), 유료 패스·확률형 상자·콜라보 BM, 1티어 성장 재화 이벤트, 소규모 경제·드롭 조정, 치명적 전투·보스·튕김 오류 수정",
  },
  {
    range: "38~57",
    label: "C · 일반 업데이트",
    description:
      "일반 이벤트·출석·코인샵, 코디·로얄·헤어/성형, PC방 접속 보상, 일반 오류 수정 묶음",
  },
  {
    range: "10~34",
    label: "D · 단순 참고",
    description:
      "수치·메커니즘 변화 없는 스토리 콘텐츠, 오디오·엔진, 단순 이펙트·툴팁·오타 수정 (archive 단독)",
  },
] as const;

export const SCORE_GUARDRAILS = {
  minScore: 0,
  maxScore: 100,
} as const;

export interface ScoringAxisGuide {
  tierBand: string;
  criteria: string;
}

/**
 * Pass 1 3축 교차 검증 기준 (영향 범위 Reach × 파급력 Impact × 지속성 Permanence).
 */
export const SCORING_AXES: readonly ScoringAxisGuide[] = [
  {
    tierBand: "높음 (S~A)",
    criteria:
      "전 유저 공통 / 스펙업·경제 구조·메타 변화 / 영구 시스템·대형 시즌(2~3개월)",
  },
  {
    tierBand: "중간 (B)",
    criteria:
      "특정 구간·다수 직업 / 편의성 개편·유료 BM·치명적 버그 / 중기 변화",
  },
  {
    tierBand: "낮음 (C~D)",
    criteria:
      "단일 직업·소수 콘텐츠 / 단순 보상·코디·오타·사운드 / 단기 이벤트(2~4주)·일회성",
  },
] as const;

/**
 * Pass 1 경계 사례 앵커 (Anti-Pattern — 오분류·과대평가 방지).
 */
export const BOUNDARY_ANCHORS: readonly string[] = [
  "경제: 결정석·옥션·마일리지 등 재화 순환 구조 변경(S) ≠ 물약 상점가·잡템 드롭 조정(C)",
  "직업: 신규 직업·직업 리마스터(S) ≠ 다수 직업 광역 밸패(A) ≠ 단일 직업 수치·쿨타임 국소 조정(B)",
  "이벤트: 챌린저스 월드·하이퍼/HEXA/아이템 버닝(A) ≠ 일반 코인샵·출석·미니게임(C)",
  "오류 수정: 보스 패턴·클라이언트 종료 등 플레이 불가급 치명 오류(B) ≠ 길라잡이·치장·사운드·툴팁·오타(D)",
] as const;

export const BALANCE_STRUCTURAL_TAG_GUIDE: readonly string[] = [
  "리마스터",
  "신규_직업",
  "수치_상향",
  "수치_하향",
  "선후딜_단축",
  "즉발화",
  "타수_압축",
  "사출기_발동률_상향",
  "보스_사냥_분리",
  "패시브_공격력_감소",
  "최종데미지_감소",
  "구조_개편",
  "쿨타임_감소",
  "생존기_개선",
  "시너지_삭제",
  "스킬_삭제",
  "공격주기_단축",
  "극딜_압축",
  "기동성_개선",
  "유틸_하향",
] as const;

export const EXTRACTION_RULES: readonly string[] = [
  `[밸런스 이중 판정 및 리마스터 구분]: 단발 퍼뎀×타수 이론 총합 변화율(theoretical_damage_delta_pct)과 별개로 시전/생성 시간 단축, 선후딜, 즉발화, 사출기 발동 보전 여부를 structural_tags에 추출하세요(가급적 표준 태그 사용: ${BALANCE_STRUCTURAL_TAG_GUIDE.join(", ")}). 신규 직업·직업 리마스터는 S티어(88~96점, "리마스터"·"신규_직업" 태그 포함), 다수 직업 광역 밸패는 A티어(76~87점), 단일 직업 수치·쿨타임 국소 조정은 B티어(58~75점)로 명확히 구분하세요.`,
  `[묶음 카드 점수 상승 방지 원칙]: 여러 항목을 묶은 카드는 항목 개수에 따른 가산점·합산을 절대 금지하고, 반드시 묶음 내 가장 중요한 단일 항목 1개의 점수(max)와 동일하게 책정하세요(예: 10점짜리 잡오류 30개 묶음 = 10점, 60점 보스 튕김 오류 + 10점 잡오류 15개 묶음 = 60점). 또한 일반 스킬 밸런스 조정은 "balance"로만 분류하고 "bugfix_impact"와 혼용하지 마세요.`,
  `[제약 조건 분리]: 괄호·각주의 '메포 불가, 마일리지 불가, 교환 불가, 카르마, 기간제, 염색 불가, 추경 미적용, 당일 완료 버튼 클릭 필수' 등을 warnings[]에 분리하세요. 공지의 '넥슨캐시로만 구매 가능'은 '메포 불가'로, '마일리지 사용 불가'는 '마일리지 불가'로, '창고/월드 내 이동 불가'는 '교환 불가'로 표준화해 카드 1줄 요약(line-clamp-1)에서 잘리지 않도록 각 항목을 15자 이내 명사형 제약 키워드로 작성하고, 가장 치명적인 제약을 맨 앞(0번 인덱스)에 배치하세요.`,
  `[BM 총비용 산출 & subtitle 상호배타]: 고정가 유료 패스(max_milestone_count: 1 포함)와 확률형 상자(최대 누적 천장 횟수 기준) 모두 bm_cost_breakdown에 단가·최대 횟수·총액(unit_price × max_milestone_count = max_milestone_total)을 기재하세요. 단가가 서로 다른 상품(예: 코디 컬렉션 vs 굿즈 컬렉션)은 반드시 별도 카드로 분리하고, 본품+애드온 연계 BM(예: 직업 변경권 + 체인지 스크롤, 제네시스 패스 / PLUS)은 details 0번 불릿에 합산 최대 총비용을 병기하세요. bm_cost_breakdown을 기재한 항목은 subtitle을 반드시 null로 두고, bm_cost_breakdown을 채울 수 없는 단순 캐시 가격 안내만 subtitle에 1줄 개조식 태그(예: '1,500캐시 · 메포 불가 · 1회 교환', 서술형 종결어미 금지)로 작성하세요.`,
  `[코디 메타 추출]: categories에 "cosmetic"이 포함되는 항목(코디 컬렉션, 로얄 스타일, 헤어/성형, 콜라보 치장 등)은 cosmetic_meta(dyeable, tradable, shared_scope, image_urls: 원문 URL이 없으면 [])를 필수 작성하세요.`,
  `[카드·모달 분량 계약]: title은 15~32자 개조식 핵심 주제명만 간결히 적고 괄호 안에 스킬 수치·세부 목록을 나열하지 마세요(삭제·종료·축소·하향은 사실대로 병기). summary는 반드시 1~2문장(최대 120자 이내)의 개괄적인 핵심 요약으로만 작성하세요. 오류 수정·편의성 등 여러 잡다한 항목을 묶은 카드에서는 개별 수정 내역을 쉼표(,)나 슬래시(/)로 3개 이상 나열하는 것을 엄격히 금지합니다. 단순 이펙트·툴팁·오타·위치 조정 같은 사소한 내역은 누락해도 되며 "외 자잘한 오류 다수 수정"처럼 압축해 표현하세요. 유저 체감도가 높은 핵심 항목만 추려 최대 5~6개를 details 불릿에 정리하고, 그중 가장 중요한 핵심 수치·사실 3개를 앞쪽(0~2번 인덱스)에 1~2줄 개조식으로 배치하세요.`,
  `[원자적 분리 & 목차 커버리지]: 원문 주요 목차(경제·밸런스·오류수정·편의성·이벤트·코디·PC방·캐시)가 통째로 누락되지 않도록 영향 대상이나 도메인이 다른 변경점은 1주제·1대상군 개별 카드로 분리하세요. 단, 수치·메커니즘 변화 없는 단순 참고 항목(스토리·오디오·단순 툴팁/이펙트)은 카드를 남발하지 말고 1~2개 "archive" 묶음 카드로 압축하세요.`,
  `[다중 태그 독립 분류 & 배타 규칙]: 하나의 항목이 복수 카테고리에 해당하면 해당하는 태그를 모두 categories 배열에 중복 없이 넣으세요(예: 결정석 제한 → ["economy", "meso"], 콜라보 코디 가챠 → ["cash", "bm", "cosmetic"], 성장 재화 이벤트 → ["reward", "event_routine"]). "archive"는 다른 실질 카테고리와 절대 공존시키지 마세요.`,
  `[대상별 영향(persona_impacts)]: 단일월드(single_world), 멀티월드 보돌(multi_world_boss), 저스펙·메린이(low_spec), 중간스펙(mid_spec), 고스펙(high_spec), 코디 유저(cosmetic), 특정 직업(job_specific) 중 핵심 대상 1~3개만 선별해 작성하세요. "all"은 전 유저 공통 편의성(qol), 전 월드 공통 경제·재화 개편(economy/meso), 단순 참고(archive)처럼 특정 세그먼트에 국한되지 않는 보편 변경에만 사용하세요. 챌린저스 월드(single_world·low_spec 등), 엔드게임·고레벨 제한 시스템(high_spec·mid_spec), PC방 접속 보상(low_spec·mid_spec·high_spec 등), 코디·치장 항목(cosmetic)에는 "all" 단독 태깅을 금지하고 해당하는 구체적 대상군을 지정하세요. 특히 categories에 "cosmetic"이 있거나 cosmetic_meta가 있는 항목은 반드시 "cosmetic" 그룹을 포함하세요. group이 "job_specific"이면 반드시 구체적 직업명(job)을 기입하고, 비숍 시너지 삭제처럼 특정 직업 변경이 파티 메타 전체에 파급되면 high_spec 등 공통 대상도 함께 태깅하세요.`,
  `[TL;DR 3줄 구성 & 사후 수정 Diff]: tldr은 정확히 3줄로 01=경제·재화·시스템 핵심, 02=밸런스·오류수정·편의 핵심, 03=이벤트·BM·코디 핵심 순으로 요약하세요. 이전 버전 원문(prevRawText)이 없더라도 공지 상단·본문에 포함된 사후 수정·추가 안내('(20xx년 ... 수정)', '기존/수정' 등)를 diff_from_prev[](changeType: "added"|"modified", updatedAt: "YYYY-MM-DD" 포함)와 해당 카드의 item.diff_from_prev·changeType에 빠짐없이 반영하세요.`,
] as const;

/**
 * 뷰어쉽(체류·조회)과 무관하게 순수 기본 중요도(baseScore) 내림차순으로 정렬합니다.
 */
export function sortPatchItemsByBaseScore(items: PatchItem[]): PatchItem[] {
  return [...items].sort((a, b) => b.baseScore - a.baseScore);
}
