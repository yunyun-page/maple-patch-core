# 00. 최종 검토물 — 벤치마킹 종합 및 고도화 청사진 (To-Be Upgrade Plan)

- 대상: 의사결정자(프로젝트 소유자) 검토용 최종 문서
- 기준 스냅샷: 커밋 `83b49bb` / branch `docs/agents-readme` (2026-12-26)
- 조사 계층: Phase 1 코드 직접 진단(01) → Phase 2 전수 발굴(02) → Phase 3 6대 축 심층(03a~03d) → 본 문서

---

## 1. Executive Summary

### 1.1 현재 프로젝트의 객관적 위치
**멮패치핵심은 "장문 공지 → 10초 스캔" 시장에서 기술적으로 가장 정교한 구조를 가진 신생 사이트다.** 구체적 근거:
- **유일하게 3계층 검증을 갖춤**: LLM Pass1 추출 → Pass2 규칙 보정 → Zod 결정론 validator(카테고리/persona 폴백). 경쟁자 중 휴메는 "자동 분류라 틀릴 수 있다"고 자체 경고, 메애기는 결정론이지만 서버 수치 불가, 된다·만렙노트는 검증 계층 미공개.
- **persona 가산 랭킹은 시장 유일**: 8종 persona × 영향 극성 × 직업 매칭(localStorage 프로필) 조합은 4개 직접 경쟁 서비스 어디에도 없음(02 §1, 03a §F).
- **Smart Brevity 규격 자체는 완성**: TLDR 3문장·summary 120자·카드 소제목·원문 링크 — Axios(26초/17ms 기준)·NNG(79% 스캔) 원칙과 정합(03c §A2).

### 1.2 가장 치명적인 격차 5가지 (Gap → 위험)
| # | 격차 | 근거 | 방치 시 위험 |
|---|---|---|---|
| 1 | **persona `reason`(왜 나에게 중요한가)이 데이터로 존재(schema.ts 60행)하나 카드에 미노출** | Axios Why-it-matters + BP 실사용자 증언("왜 중요한지 없어서 이해 못했다") | 핵심 차별 자산인 persona가 배지(극성 표기) 수준으로 소비됨 — 17ms 관련성 판단에서 "나와 관계없음"으로 처리됨 |
| 2 | **재방문 채널 부재(RSS/구독)** | 된다 RSS "디스코드 봇용" 실증, TLDR 700만 구독 시장, patchnotes 오픈소스의 RSS 기본 내용 | 패치가 나온 순간만 유입되는 이벤트형 트래픽 — 검색 엔진·커뮤니티 링크에만 의존 |
| 3 | **기간 비교(공백기) 뷰 부재** — `previousVersionId`·`periodEnd` 데이터는 이미 보유 | 휴메가 복귀 유저 시나리오로 커뮤니티 즉시 소구(인벤 당일 4,560+ 조회)를 증명 | 복귀 유저라는 가장 큰 자연 수요를 휴메에 양보 |
| 4 | **LLM 전면 장애 시 무LLM 폴백 부재** — 모델 체인(Gemini 4단+OpenRouter)은 프로바이더 내 폴백뿐 | releasesmith "--no-llm still produces a useful changelog", S@20 11년 인간 의존 붕괴 사례 | API 정책 변화/키 소진 시 패치 감지 자체가 중단 — Artifact式 신뢰 붕괴 경로 |
| 5 | **품질 저하 무감지 리스크** — Pass2 생략(analyzer.ts 1789·3119행)·validator 폴백(archive/all 전환)이 사일런트함 | Daring Fireball의 Artifact 증언 "추천 품질이 절벽처럼 떨어졌다" | 요약 품질이 서서히 나빠도 아무도 모름 — 유일 우위인 '검증된 요약'이 무너짐 |

### 1.3 가장 강력한 벤치마크 Top 3
1. **된다 (doenda.com/patch/maplestory)** — 동일 원본·동일 30분 주기. "주목 배지·다가오는 일정 자동 추출·같은 업데이트 그룹핑·RSS·FAQ SEO"의 구체적 UX를 전부 실증. persona 깊이 없음이 우리의 공간.
2. **휴메 (maplelog.kr)** — 공백기 비교·내 직업 이력·월별 변경량 차트·Open API 캐릭터 추정. 복귀 유저 시니오 포지셔닝의 시장 검증.
3. **Axios Smart Brevity + NNG** — Why-it-matters/17ms/79% 스캔/+124% 등 UX 원칙의 정량 원천. Track A의 모든 우선순위가 여기서 도출됨.

### 1.4 자동 결정 내역 (사용자 확인 없이 에이전트가 결정한 항목과 근거)
| 결정 | 선택 | 근거 |
|---|---|---|
| 벤치마킹 대상 범위 | 메이플 직접 경쟁 8 + 타 게임 5 + 뉴스 3 + 오픈소스 9 + 실패 4 = 후보 25, 심층 12 선정 | 문제 일치도·1차 출처 확보도 기준. 스타 수 아닌 설계 품질 우선(미션 지시 §2.2) |
| Genshin/Warframe/FFXIV 서드파티 | 후보 발굴에서 제외(미확인 처리) | 검색 API rate limit으로 1차 출처 직접 확인 불가 — 추측 대신 미확인 표기 원칙(미션 §5) |
| 리서치 병렬화 | 서브에이전트 4개 시도 → 모델 동시 제한(429) 반복 실패 → **직접 순차 리서치로 전환** | 논스톱 주행 규칙(질문·중단 금지) — 대안 실행이 미션상 최선 |
| 기본 뷰(전체 카드 vs 내 맞춤) | **현행(전체) 유지 + 프로필 설정 시 맞춤 강조만** | Baekdal JOMO 논리로 맞춤이 맞으나, 신규 방문자 온보딩 보호가 커뮤니티 사이트 관례(된다·휴메 모두 기본 전체) |
| 분량이 큰 03 | 03a~03d 4파일 분할 + 인덱스 | 미션 지시 §Phase 3 권고 그대로 |
| 검색 확장 기술 | 전용 인덱스(Pagefind) 채택, Algolia 등 SaaS 불채택 | 무로그인·정적·Cloudflare 기본 정책(deploy-defaults)과 SaaS 의존 최소화 |

---

## 2. 종합 비교 매트릭스 (현재 프로젝트 고정, 1열)

| 비교 축 | **멮패치핵심 (현재)** | 된다 | 휴메 | 메애기 | 너의패치노트 | Wowhead | Pagefind | Axios/TLDR (원칙) |
|---|---|---|---|---|---|---|---|---|
| 핵심 문제 | 장문 공지→10초 스캔+persona | 공지→요약 모음+일정 | 공백기→변경 요약 | 클라 diff→변경 목록 | 패치→수치 위키 | 게임 데이터+뉴스 | SSG 전체 검색 | 뉴스→스캔 |
| 수집 | Nexon Open API+HTML 폴백, 30분 자동 | 30분 자동(추정 동일 원본) | Open API(캐릭터)+공지 | 클라 diff+Open API 1일 | 인게임 확인+공지 | Client 크라우드소싱+datamine | — | — |
| 검증 계층 | **LLM 2-Pass+Zod validator** | 미공개 | 자체 경고("틀릴 수 있음") | 결정론(파일)이나 서버值 불가 | 인간 검증 | 승인 워크플로(~1주) | — | — |
| persona/오디언스 | **8종×직업×가산랭킹** (reason 미노출) | 없음 | 내 직업 필터 | 없음 | 직업별 문서 | — | — | 오디언스별 변환(llm-release-action) |
| 중요도 표시 | baseScore+severity 3단 | "주목" 배지 | 없음 | 변경량 숫자 | 상/하/구조 분리 | Feature Box+headline-only | BM25 랭킹 | What's new 우선 |
| 미래 일정 | ❌ (periodEnd 보유) | ✅ 60일 내 날짜 문장 추출 | ✅ 기간 차트 | ❌ | ❌ | ✅ Today in WoW | — | — |
| 구독 채널 | ❌ | ✅ RSS(디스코드 명시) | ❌ | ❌ | ❌ | 핀 알림(유료) | — | 이메일 700만 구독 |
| 기간 비교 | ❌ (이전ID 보유) | ❌ | ✅ 핵심 기능 | ❌ | 버전 간 diff | — | — | — |
| 전체 검색 | 당해 패치(초성 ✅) | ❌ | ✅(2015~) | ❌ | 부분 | ✅ | **10k 페이지 300kB** | — |
| 히스토리 | 4건(신생) | ~2개월(그 이전 없음) | 2015~ | 2023~ 소급 | 8버전 심층 | 12년+ | — | — |
| 인프라 | Astro SSG+Workers(무동적비용) | 동적 추정 | 동적(Open API) | 정적 추정 | 동적 | 대형 동적 | 무(정적) | — |
| 라이선스/가격 | 무료·무로그인 | 무료+광고 예정(휴메 글에서 언급) | 무료(광고 계획 언급) | 무료 | 무료 | 광고+Premium | MIT | TLDR 유료광고 $30K/일 |
| 최대 강점 | 검증된 persona 브리핑 파이프라인 | 신선도+채널+구조화된 목록 | 시나리오 명명력(복귀) | 결정론·정량 | 수치 깊이 | 데이터 축적 | 검색 효율 | 원칙의 과학 |
| 최대 약점 | 노출(채널·뷰)·이벤트형 트래픽 | 요약 깊이·persona 없음 | 수치 미검증 고지 | 서버 값 불가 | 브리핑(요약) 없음 | 브리핑 특화 아님 | 초성·한국어 랭킹 커스텀 | — |

---

## 3. 차용할 베스트 프랙티스 vs 절대 피해야 할 안티패턴

### 3.1 영역별 베스트 프랙티스 (채택 권장)
| 영역 | 원칙 | 출처·근거 |
|---|---|---|
| 카드 정보 위계 | "What's new(제목·수치) → Why it matters(persona reason 1줄) → Bottom line(summary)" 3행 구조 | Axios 17ms/350단어·BP 증언 |
| 스캔 스타일링 | 배지는 극성·카테고리로 2~3개로 제한, 세부 정보는 모달로 | NNG layer-cake·F-pattern 해독제 |
| 신뢰 신호 | 원문 링크를 "검증 원문" 프레임으로, 자동 검증 사실 표현 | NNG "아웃바운드 링크가 신뢰 증가"·휴메 자기 경고의 반대 길 |
| 정량 배지 | "이번 패치: 스킬 12직업·신규 코디 178" 식 변경 규모 숫자 | 메애기 실측·된다 "모은 공지 24건" |
| 미래 일정 | 공지 내 날짜 문장 자동 추출 → 오늘 기준 만료 임박 표시 | 된다(60일 규칙)·Wowhead Today |
| 채널 | RSS 정적 파일 발행, "피드 리더·디스코드 RSS 봇" 용도 명시 | 된다·patchnotes(오픈소스 관례) |
| 수치 신뢰 | 밸런스 수치에 기준(이론값)+시점+커뮤니티 실측 링크 | 딜표 생태계 표준(Q3·표본·시점) |
| 파이프라인 | 결정론 우선(오프라인 모드 보유)·품질 메트릭(폴백률) 공개 | releasesmith·llm-release-action usage 출력 |
| 검색 확장 | 빌드 후 인덱싱·청크 lazy(전 아카이브 검색) | Pagefind(300kB/10k) |

### 3.2 절대 피해야 할 안티패턴 (금지)
| 안티패턴 | 사례·근거 |
|---|---|
| **핵심 외 기능으로 정체성 희석** (계정·소셜·장소·댓글 확장) | Artifact가 뉴스→Pinterest→X→추천 엔진으로 표류하며 11개월 만에 종료(TechCrunch) |
| **수작업 큐레이터에 의존하는 구조** | S@20 11년 무급 데드라인 → 예고 없는 중단 → 커뮤니티 공백. 마빡도로시 "물리적으로 시간이 부족" |
| **AI 품질 저하를 감지 없이 방치** | Artifact "추천이 절벽처럼 떨어졌다"(1년 파워유저 이탈 증언) — Pass2 생략·폴백이 조용히 쌓이는 것과 동일 구조 |
| **"모든 것 다 보기" 기본 뷰 고집** | Baekdal JOMO: "모든 뉴스를 한곳에"는 잘못된 문제 정의. 니치·맞춤만 생존(SmartNews도 축소) |
| **원문 링크를 요약의 대체물이 아니라 보조로 오해** | Krieger: 원문 클릭스루 열화가 앱 실패 요인. 요약이 진실이 아니라는 한 줄(원문으로 확인) 명문화 유지(휴메 관행과 정합) |
| **단일 LLM 프로바이더·단일 수집 경로 폴백 없이 운영** | releasesmith "no API key에도 동작"이 업계 표준 수준으로 확산 중. 현재 구조는 Gemini 체인+OpenRouter뿐 |

---

## 4. To-Be Upgrade Plan — 고도화 청사진

> 각 항목: [벤치마크 출처 / 현재 문제점·파일 경로 / 구현 방안 / 기대 효과 / 리스크·Breaking Change 여부]

### Track A — 즉시 투입·고임팩트 (기존 구조 유지, 1~2일 규모)

**A-1. persona `reason`("왜 중요한가") 카드 1줄 노출**
- 출처: Axios Smart Brevity(Why it matters) + BP 실사용자 증언 + llm-release-action `user_benefit`
- 문제: `src/lib/schema.ts` 60행 `PersonaImpact.reason`(max 1000) 데이터 존재 → `feedSummary.ts` `PatchFeedPersonaBadge`(29-33행)에서 **reason 누락** → 카드에 극성 배지만 렌더
- 구현: ① `PatchFeedPersonaBadge`에 `reason` 옵셔널 추가 ② 프로필 매칭 persona의 reason을 `AxiosStoryItem.tsx` 카드 하단 1줄("왜 나에게: …")로 렌더(프로필 미설정 시 최상위 persona reason) ③ `buildSearchIndex` 필드 가중치에 reason 포함(검색 잡히도록)
- 효과: 17ms 관련성 판단 통과율↑, persona 차별화 자산의 소비 완결, 휴메·된다 불가능 영역 강화
- 리스크: LLM이 reason을 채우지 않은 기존 패치는 미표시(옵셔널이라 Breaking 없음). 카드 높이 증가 → 그리드 재배열 확인 필요

**A-2. 밸런스 카드 "기준+시점" 라벨·커뮤니티 실측 링크**
- 출처: 딜표 생태계 표준(Q3·표본·시점 명시 관행) + 너의패치노트(가동률 재계산 분리 검증)
- 문제: `BalanceAnalysisSchema`의 `theoretical_damage_delta_pct`가 기준·시점 메타 없이 표시됨 — 커뮤니티 표준 위반("표본·기준 불명" 불만 Top 5 중 3위)
- 구현: 카드 배지에 "이론 추정(공지 수치 기반)" 라벨 + `KNOWN_JOB_NAMES`(playerProfile.ts 39-50행)에 직업 slug 매핑 → maplescanner.com/job 등 외부 실측 링크 버튼
- 효과: 수치 신뢰도 방어 + 커뮤니티 사이트 인바운드/아웃바운드 연결(워크플로우 흡수 전략)
- 리스크: 외부 링크 사망 가능성 — noopener + title로 완화. Breaking 없음

**A-3. RSS 피드 발행**
- 출처: 된다(디스코드 RSS 봇 명시) + patchnotes 오픈소스(RSS 기본 관례) + TLDR 채널 교훈
- 문제: 재방문 채널 부재 — 패치 시점 유입 외 방법 없음
- 구현: `src/pages/rss.xml.ts` Astro 정적 엔드포인트(최신 패치 TLDR 3문장+Top 3 카드 제목·링크·카테고리) + 헤더에 RSS 링크 + worker.ts 캐시 정책에 rss.xml은 배포 시 갱신(`max-age` 짧게)
- 효과: 디스코드 서버·피드 리더 재방문 채널 확보 — 무비용(정적)
- 리스크: CSP `connect-src` 무관(클라이언트 fetch 아님). Breaking 없음

**A-4. "다가오는 일정" 배지(periodEnd 활용)**
- 출처: 된다(60일 내 오늘 이후 날짜 문장 추출) + Wowhead Today in WoW
- 문제: `PatchSummarySchema.periodEnd`·`DiffEntry.updatedAt` 데이터 보유하나 시간 기반 소비 UI 없음
- 구현: 피드 헤더 스트립 아래 "D-day" 칩 행 — 오늘 기준 만료 임박 이벤트(예: "미라클 타임 ~12/30") — 빌드 시점 기준 SSG라 갱신은 배포 주기에 의존(한계 명시). 향후 version.json 폴링과 함께 client-side 보정 가능
- 효과: "오늘 봐야 할 것" 재방문 이유 창출
- 리스크: SSG 정적 한계(기간 만료 후 배포 전 오류 표시) — `resolvePatchLifecycle` 로직 재사용으로 완화. Breaking 없음

**A-5. 카드 배지 과밀 정리(정보 위계 3행 규칙)**
- 출처: NNG(F-pattern은 나쁘다·포맷팅이 해독제) + Wowhead headline-only 격리
- 문제: 카드당 배지 5~8개 중첩(AxiosPatchFeed.tsx 카드 렌더) — 좌측 stem 스캔 시 summary 놓침
- 구현: 카드 내 3행 규칙(1행: 제목·수치/2행: reason/3행: summary) 배치, 세부 배지는 모달로 이동. 저 baseScore 카드는 이미 존재하는 slim 모드(slimRefs, 218행)로 1행 강제
- 효과: 스캔 효율 — NNG 결합 실험(+124%)의 실내 적용
- 리스크: 시각적 변화 사용자 적응 필요 — Breaking 아님, A/B 권장

**A-6. ingest 품질 리포트(Pass2 생략·폴백 메트릭)**
- 출처: llm-release-action(`usage` 토큰·레이턴시 출력) + Artifact(품질 무감지 실패)
- 문제: Pass2 생략(analyzer.ts 1789·3119행)·validator 폴백(validator.ts 516·625·646행)이 로그에만 존재
- 구현: `scripts/ingest.ts` 종료 시 요약(모델 체인 경로·Pass2 성공/생략·카테고리/persona 폴백 건수)을 data/patches에 메타 필드로 저장 + ingest-alert Issue에 첨부
- 효과: "품질 절벽" 조기 감지(안티패턴 3 방지)
- 리스크: 스키마 확장(validator 정합 확인 필요) — 기존 필드 옵셔널 추가라 Breaking 없음

### Track B — 핵심 기능·UX 고도화·차별화 (경쟁 Gap 공략, 주 단위)

**B-1. 공백기 비교 뷰("쉬는 동안 바뀐 것")**
- 출처: 휴메(핵심 기능·인벤 소개글 반응 증명)
- 문제: `previousVersionId` 체인·전 패치 JSON이 이미 저장되나 단일 패치 뷰만 존재
- 구현: ① `src/algorithms`에 `comparePatches(fromId, toId)` 순수 함수(카테고리·persona별 집계 diff — 기존 ranking/personaImpact 재활용) ② `/patches/compare/[from]/[to]` SSG 경로(대표 조합만 정적 생성 + 클라이언트에서 patch-data JSON 조합으로 동적 비교) ③ 헤더에 "내 공백기 비교" 진입점
- 효과: 복귀 유저 시나리오를 휴메와 동일하게(단, 검증 계층 포함으로 우위) — 가장 큰 자연 수요 흡수
- 리스크: 패치 수 증가 시 경로 조합 폭발 → 동적 조합으로 제한. Breaking 없음(신규 경로)

**B-2. 직업 이력 뷰(전 패치 밸런스 타임라인)**
- 출처: 너의패치노트(1,415개 스킬 이력·954건 수치 비교) + 휴메(내 직업 상·하향 내역)
- 문제: 직업별 변경은 당해 패치 persona_impacts에만 존재 — "메카닉이 최근 1년간 언제 상향됐나" 불가
- 구현: ingest 시 직업별 이력 인덱스(`data/patches/job-history.json`) 생성(rebuild-index 확장) → `/jobs/[job]` 정적 페이지(해당 직업 패치 이력 타임라인 + 이론 총딜 변화) — KNOWN_JOB_NAMES 48직업이라 SSG 48페이지로 저렴
- 효과: "전 직업 밸런스 검색"을 우리 데이터로 선점 — SEO 장기 자산(직업명 검색 유입)
- 리스크: ingest 파이프라인 확장 필요(기존 CLI 확장). Breaking 없음

**B-3. 무LLM 오프라인 폴백 모드**
- 출처: releasesmith("--no-llm still produces a useful changelog")
- 문제: LLM API 전면 장애 시 수집 중단(모델 체인은 프로바이더 내 폴백뿐)
- 구현: fetcher HTML 크롤 결과에서 제목·목차·날짜만으로 카드 골격(제목/카테고리 규칙 매칭 CATEGORY_ALIASES 재사용/원문 링크) 생성 모드 + "요약 대기 중" 상태 표시 후 LLM 복구 시 재분석(rescore 재활용)
- 효과: S@20식 중단(정보 공급 단절)의 구조적 방지
- 리스크: 미완성 카드 노출 품질 논란 → "자동 감지·골격 공개" 상태 배지로 정직하게 표시. Breaking 없음(신규 경로 모드)

**B-4. Pagefind 전 아카이브 검색 도입**
- 출처: Pagefind(청크 lazy, 10k 페이지 300kB, MIT)
- 문제: `search.ts`는 당해 패치 한정 — "그 업데이트가 언제였지?"(휴메 수요) 불가. 전 패치 JSON 전송은 비용 폭발
- 구현: `npm run build` 체인에 `pagefind --site dist` 추가(`astro build && pagefind --site dist && tsx sync-csp.ts`) → `/patches/[id]` 정적 페이지들이 자동 색인 → 헤더 검색에 "전체 아카이브에서 찾기" 탭. 한국어 초성은 당해 패치 기존 로직 유지(하이브리드)
- 효과: 히스토리 축적에 따른 복리 효과 — 되다(2개월 기록)·휴메(2015~) 대비 정교한 문서 스캔
- 리스크: 빌드 시간 증가(소규모 현재엔 무시 가능), CSP 해시에 pagefind 인라인 스크립트 유무 확인 필요(sync-csp 파이프라인이 처리) — 검증 후 도입. Breaking 없음

**B-5. 직업 관심 저장(로컬) + 패치 배지 강조**
- 출처: Wowhead 핀 알림(무로그인 로컬 버전)
- 문제: 프로필에 직업을 저장해도 새 패치의 내 직업 항목이 특별 강조되지 않음(랭킹만 가산)
- 구현: 프로필 mainJob과 매칭되는 items에 "내 직업" 링 + 피드 상단 "이번 패치 나에게 온 변화 N건" 요약 스트립
- 효과: 재방문 시 "내 것 먼저" 경험 완성(JOMO 원칙)
- 리스크: 없음(localStorage 기존 구조 활용)

### Track C — 구조적 리팩터링·성능 스케일링 (장기)

**C-1. AxiosPatchFeed.tsx(59KB 단일) 컴포넌트 책임 분리**
- 출처: 오픈소스 전반(관심사 분리 관례) + 현재 테스트(feedRenderPerf 15.9KB)의 유지 난이도
- 문제: 필터·검색·랭킹·모달·프로필·URL 싱크·스크롤 복원 전부 1개 파일 — 코드 리뷰·기능 추가 병목
- 구현: 훅으로 추출(useFeedFilters·useDetailLoader·useViewState) + 컴포넌트 그룹화(feed/ header/ detail/ profile/) — props drilling 제거, 테스트는 훅 단위로 전환. **점진적 마이그레이션**(신규 기능부터 신규 훅에)
- 효과: Track B 기능(B-1·B-2·B-5)의 구현 속도 자체가 빨라짐
- 리스크: 대규모 리팩터 — **Breaking 위험 최고**. 단, 외부 동작 불변 목표 + 31개 테스트 파일이 안전망. 점진적 원칙 필수

**C-2. 웹 푸시 알림(Workers) — "내 직업 너프/상향 알림"**
- 출처: Wowhead 핀 알림 + TLDR 재방문 모델 + 딜표 "표 공개 다음 날 너프" 시점 민감성
- 문제: 무로그인 정적 제약상 알림 불가(사용자 핵심 흐름 1.4-8)
- 구현: Cloudflare Workers Web Push(표준 API) + localStorage 프로필과 별도 구독 토큰(이메일 없이 익명 구독) — ingest 완료 후 직업 매칭 시 푸시 발송. Workers는 이미 존재(worker.ts) — 엔드포인트·키 관리만 추가
- 효과: "패치 나온 순간" 접점 확보 — 경쟁 전무(된다·휴메 알림 없음 확인)
- 리스크: 푸시 구독은 개인정보·약관 갱신 필요(privacy.astro 검토) — 점진적 검증 필요. 배포 규정상 Cloudflare Workers 사용은 기본 정책 준수

**C-3. 정적→부분 동적 전환의 최소화 원칙 (안티 확장 방어)**
- 출처: Artifact(동적 기능 확장 → 실패) vs 현재 정적 우위
- 지침: B/C 계획 중 동적이 필요한 곳(캐릭터 조회·푸시)만 Workers 엣지로 최소 추가하고 **피드·카드·검색은 SSG 유지** — 동적 전환 유혹(Artifact식 확장)을 구조적으로 차단하는 원칙 선언
- 효과: 비용 0 유지·CDN 성능 유지
- 리스크: 없음(원칙)

**C-4. 자연어 패치 질의(장기 실험)**
- 출처: tagdiff("What SSL changes happened between v2.31 and v2.32?")
- 문제: "이번에 비숍 상향했어?" → 필터·검색 조작 필요
- 구현: B-4 Pagefind + B-2 직업 이력 위에 클라이언트 사이드 질의 파서(직업명·카테고리·기간 추출 → 필터 자동 적용) — LLM 호출 없이 정규식·동의어 맵(search.ts 자산 재활용)으로 MVP
- 효과: 검색 바가 "질문 바"로 진화 — 17ms 관련성 문제의 종단 해결
- 리스크: 파싱 실패 시 검색으로 우아하게 폴백. 장기 실험 위치

---

## 5. 검증된 1차 출처 목록 (전체)

### 직접 경쟁·메이플 생태계 (실측 webfetch)
1. 된다 — https://doenda.com/patch/maplestory/ (2026-12-26 실측: 24건/주목 배지/다가오는 일정/RSS/같은 업데이트 그룹핑)
2. 휴메(maplelog) — https://maplelog.kr (공백기 찾기 3모드/차트/내 직업/신뢰성 고지 실측)
3. 메애기 — https://meaegi.com/patch (클라 diff 기준 명시/정량 배지/Open API 1일 실측)
4. 너의 패치 노트 — https://maple.dwjeong.com/tools/patch-review (954건 비교/21종 보스 도감/8버전 실측)
5. 만렙노트 — https://manlepnote.com/maplestory/news/update (테섭→본섭 플로우 실측)
6. 메이플 인벤 마빡도로시 정리 글 — https://www.inven.co.kr/board/maple/5974/7547650 (목차 스캔/메할일/"시간 부족" 증언 실측)
7. 메이플 인벤 휴메 소개글 — https://www.inven.co.kr/board/maple/5974/7560063 (2026-12-17, 복귀 시나리오 소구 실측)
8. 메이플 공식 업데이트 목록 — https://maplestory.nexon.com/News/Update · 상세 816 (목차 구조·수정 관행 실측)
9. 메이플 공식 공지 — https://maplestory.nexon.com/News/Notice/Notice/150670 (마이너 패치 형식 실측)
10. maple.gg — https://maple.gg + 나무위키 Maple.gg 문서(2026-11-09 갱신): 기능 목록·PlayXP·Open API 기반 실측
11. 메이플 스캐너 — https://maplescanner.com/job/ (2,038건/표본 표기/Q3 실측)
12. mapledpm — https://mapledpm.com/ (닉네임→Open API 직행 실측)
13. 메피엠 — https://mapm.tistory.com/132 (MapleDpm GitHub 공개 실측)
14. 훈재연구소 DPM 해설 — https://hoonjaelab.com/maplestory-dpm-dps-hexa-stat-bands-guide/ (Q3·기준·시점 관행 실측)
15. API 사이트 모음(인벤) — https://www.inven.co.kr/board/maple/2304/40093 (생태계 목록 실측)

### 타 게임·뉴스·UX 연구 (1차 문서)
16. Surrender at 20 — https://www.surrenderat20.net/p/about.html + rip.so 오비추어리 https://rip.so/surrender-at-20.html (2011-2022, 종료 경위 인터뷰 실측)
17. GameFAQS 대안 탐색 스레드 — https://gamefaqs.gamespot.com/boards/954437-league-of-legends/80317405 (이탈 실측)
18. lolinsider 패치노트 사이트 가이드 — https://lolinsider.com/websites-that-show-lol-patch-notes-quickly/ (op.gg/u.gg/Mobalytics 특성 실측)
19. op.gg 포럼 워크플로 증언 — https://talk.op.gg/s/lol/free/806625/
20. Wowhead — https://www.wowhead.com/faq · /news/introducing-wowhead-news-187831 · /latest-dev-updates (Feature Box/Blue Tracker/Client/정확도 정책 실측)
21. Wowhead 포럼 7.2 속도vs정확도 — https://www.wowhead.com/forums/topic/non-issue-259461 (공식 응답 실측)
22. Axios Smart Brevity — https://www.axios.com/2022/09/23/our-secret-sauce-for-better-communication-axios-smart-brevity · https://axioshq.com/smart-brevity (26초/17ms/40% 실측)
23. Axios HQ Smart Brevity 101 PDF — https://www.axioshq.com/hubfs/smart-brevity-101.pdf (60자 헤드라인/스캔 전략)
24. Forbes Axios 인터뷰 — https://www.forbes.com/sites/stevenaquino/2024/09/13/... (80%/350단어)
25. NNG How Users Read — https://www.nngroup.com/articles/how-users-read-on-the-web/ (79%/+124% 실측)
26. NNG F-pattern — https://www.nngroup.com/articles/f-shaped-pattern-reading-web-content-discovered/ · 2017 재검증 · 2019 4패턴
27. TLDR Inc. 인터뷰 — https://www.inc.com/rob-verger/how-dan-ni-founded-tldr-the-definitive-silicon-valley-tech-newsletter/91231833 (700만/$30K/포워딩 테스트 실측)
28. TLDR 창업자 회고 — https://www.indiehackers.com/post/how-i-grew-my-newsletter-to-130k-subs-in-20-months-4MTat0bB990YIuW12SlF

### 실패 사례 (1차 뉴스·증언)
29. Artifact 종료 공식 발표 보도 — https://techcrunch.com/2024/01/12/instagram-co-founders-news-aggregation-startup-artifact-to-shut-down/
30. Artifact 실패 분석 — https://techcrunch.com/2024/01/18/why-artifact-from-instagrams-founders-failed-shut-down/ (444K/미국 44%)
31. Appfigures 다운로드 분석 — https://appfigures.com/resources/insights/20240119/2-bye-bye-artifact-the-ai-news-feed-that-couldnt
32. Mike Krieger 회고(Lenny's Podcast 전문) — https://realalpha.app/s/artifact-closed-after-growth-failed-to-justify-the-effort/
33. Daring Fireball Artifact 평 — https://daringfireball.net/linked/2024/01/12/artifact-becomes-an-artifact
34. Baekdal 애그리게이터 실패론 — https://baekdal.com/newsletter/why-do-news-aggregator-apps-keep-failing/ (JOMO)

### 오픈소스 (GitHub·공식 문서 실측)
35. Pagefind — https://github.com/CloudCannon/pagefind · https://pagefind.app · CloudCannon 블로그 https://cloudcannon.com/blog/introducing-pagefind/ (청크/300kB) · 소스 fossick/mod.rs·index/mod.rs
36. llm-release-action — https://github.com/nosovj/llm-release-action (3-Phase/멀티 오디언스/8000토큰 map-reduce)
37. releasesmith — https://github.com/JToSound/releasesmith (deterministic-first/--no-llm)
38. changeweave — https://github.com/Sangaibasi/changeweave (3단 토큰 예산/revert-detector)
39. MapleDpm — https://github.com/MaPM-git/MapleDpm (메이플 DPM 시뮬)
40. chlog — https://github.com/ammar-ahmed22/chlog
41. tagdiff — https://github.com/PrismorSec/tagdiff (자연어 질의)
42. patchnotes — https://github.com/Londopy/patchnotes (RSS/CI 검증)
43. scalar release-notes — https://github.com/scalar/scalar/tree/main/packages/release-notes (스키마 공개)

### 현재 프로젝트 내부 근거 (Phase 1 실측)
44. `src/lib/schema.ts`(persona reason 60행 등) · `src/algorithms/*` · `src/components/AxiosPatchFeed.tsx`·`AxiosStoryItem.tsx` · `src/worker.ts` · `src/pipeline/{analyzer,validator,fetcher,prompt}.ts` · `src/lib/{feedSummary,patchDetailLoader,playerProfile}.ts` · `scripts/ingest.ts` · `.github/workflows/sync-live.yml` · `wrangler.jsonc` · `astro.config.mjs` · 배포 페이지 https://maplepatch.yunyun.page (2026-12-26 실측)

### 미확인 항목 (추측 금지 명시)
- 된다·휴메의 내부 스택(LLM 사용 여부), SmartNews 2026년 현재 상태, Pagefind 최신 커밋 일자, releasesmith/changeweave 라이선스 표기, MapleDpm 활성도, 푸터 "NEXON과 무관" 문구 존재 여부, ingest 부분 쓰기 원자성, pagefind UI 인라인 스크립트 유무(도입 시 확인), 마이너 버전 패치 수집 여부, Genshin/FFXIV/Warframe 서드파티(조사 미완)
