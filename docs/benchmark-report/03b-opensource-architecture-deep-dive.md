# 03b. 심층 해부 — 오픈소스 아키텍처 (Pagefind·llm-release-action·releasesmith·changeweave·MapleDpm)

> 현재 프로젝트의 실제 파일·모듈 경로와 1:1 대조하여 **도입 가능 패턴**만 추출.

---

## A. Pagefind (CloudCannon/pagefind, MIT) vs 현재 검색 구현

### A1. 현재 구조 (실측)
- `src/algorithms/search.ts` (17,352B): 현재 패치의 items에 대해 `buildSearchIndex` → `tokenizeSearchQuery` → `searchItems`. 초성 부분수열(`ㅂㅁ`→보우마스터)·직업 동의어 매핑 포함.
- 검색 인덱스는 **페이지 메모리상** 구축. 대상 = 렌더링된 패치 1개(`AxiosPatchFeed.tsx` 470행 "Deferred search index: never built during initial hydration while query is empty" — 빈 쿼리 시 미구축 최적화 있음).
- 패치 데이터: 피드 요약은 HTML에 인라인, 상세는 `/patch-data/[buildId]/[id].json` lazy fetch.

### A2. Pagefind 핵심 메커니즘 (1차 출처: 공식 블로그 2022-07-15, pagefind.app, DeepWiki, 실제 소스)
1. **빌드 후 크롤링**: `pagefind` CLI가 렌더된 HTML을 스캔(Rust + rayon `into_par_iter` 병렬 파싱, lib.rs 85-87행), 정적 파일로 검색 번들 출력 — **SSG 후처리로 무인프라**.
2. **청크 분할 인덱스**: 단어를 정렬된 청크(기본 20,000 word-entry 단위, index/mod.rs `chunk_index`)로 나눠 저장. 브라우저는 쿼리 토큰에 해당하는 청크만 fetch(`throttledFetch`). "CloudCannon" 검색이 "Jamstack" 청크를 로드하지 않음.
3. **페이로드**: 10,000페이지 사이트에서 라이브러리 포함 300kB 미하(보통 100kB).
4. **WASM BM25 변형**(`pagefind_web/src/search.rs` 137-176행): 용어 빈도·문서 길이·메타데이터 부스트.
5. **구조 기반 가중치**: 헤딩 vs 본문 토큰 가중치 계산(fossick/mod.rs weight_stack), `data-pagefind-weight` 수동 지원.
6. **필터 인덱스**: 필터값→페이지번호 배열(minicbor 이진 인코딩, index/mod.rs filter_map) — **카테고리·persona 필터가 인덱스에 내장**.
7. **다국어**: HTML lang 기반 언어 그룹 분리 + 언어별 stemming. 한국어 지원.
8. **프래그먼트 lazy**: 결과 렌더링 시점에 `.pf_fragment` 개별 fetch(`result.data()`) — 페이지 스니펫만 그때 로드.

### A3. 대조 분석
| 축 | Pagefind | 현재 구현 | 시사점 |
|---|---|---|---|
| 검색 범위 | 사이트 전체(수만 페이지) | 현재 패치 1개 items | 전 패치 크로스 검색("전 직업 밸런스 이력 검색") 시 현재 구조로는 전 패치 JSON을 전부 받아야 함 → **비용 폭발**. Pagefind 청크 모델이 정답 |
| 한국어 초성 | 미지원 | 지원(차별점) | **하이브리드**: 초성 검색은 현재 로직 유지(당해 패치), 전체 아카이브 검색은 Pagefind 위임 |
| 필터 | 인덱스 내장 | useMemo 계산 | 당해 패치 필터는 현재 방식이 더 유연(persona 가산 랭킹과 결합) |
| 인프라 | 없음(정적 파일) | 없음 | 동일 — Cloudflare Workers ASSETS로 그대로 서빙 가능(worker.ts 276-288행 immutable 정책이 pagefind/*에도 적용되도록 경로만 추가) |
| 빌드 통합 | `astro build` 후 실행 | `astro build && sync-csp.ts` | `npm run build` 체인에 `pagefind --site dist` 한 줄 추가. **주의**: dist/_headers와 CSP 스크립트 해시에 pagefind JS가 추가되면 sync-csp.ts 재실행 필요(기존 파이프라인이 자동 처리하는 범위 확인 필요 — pagefind는 파일 참조형이라 `script-src 'self'`로 커버, 인라인 없음 → CSP 충돌 없음으로 판단, `미확인`: pagefind UI 인라인 스크립트 유무) |

### A4. 도입 시나리오 (Phase 4 Track C 소재)
- 각 패치 상세 정적 페이지(`/patches/[id]`)가 이미 존재 → Pagefind가 이 HTML들을 자동 인덱싱 → "메카닉 리마스터가 언제였지?" 전 아카이브 검색 가능.
- 라이선스 MIT — 상용 호환 무료. 유지 활성도: 지속 릴리스(버전·최신 커밋 `미확인`).

---

## B. llm-release-action (nosovj) — 3-Phase + 멀티 오디언스 파이프라인

### B1. 메커니즘 (README 실측)
```
Phase 0 Flatten: 추가→되돌림 제거, 관련 변경 통합(순서 분석으로 net state 산출)
Phase 1 Semantic Analysis: 카테고리·중요도·user_benefit 추출, >8000토큰 시 map/reduce(청크 병렬→중복제거→병합)
Phase 2 Changelog Generation: 오디언스(개발자/고객/임원/마케팅/보안/운영) × 언어별 병렬 변환, 톤·섹션·필터 적용
```
- 구조화 출력: `Change { id, category, title, importance(high/medium/low), user_benefit, breaking {severity, migration[]} }`.
- 토큰·레이턴시 추적 출력(`usage`) — 관측성 내장.

### B2. 대조: 현재 파이프라인 (실측)
- `src/pipeline/analyzer.ts`(108,551B): Pass1 추출 → Pass2 규칙 보정, 모델 폴백 체인(4단계), 시간 예산 부족 시 Pass2 생략(1789·3119행).
- `src/pipeline/prompt.ts`(29,823B): 10대 추출·판정 규칙 + 채점 기준표.
- `src/pipeline/validator.ts`: Zod 정규화·결정론 보정(카테고리 폴백 516행, persona 폴백 625·646행).
- **구조 유사도**: Phase0 Flatten ≈ 현재 diff_from_prev/revisions(되돌림·사후 수정 추적), Phase1 ≈ Pass1, Phase2 ≈ Pass2 보정. **차이: 멀티 오디언스 변환 계층이 현재 없음.**
- **핵심 차용**: persona(저스펙/고스펙/코디/보돌)별 `user_benefit`(="이 변경이 해당 유저에게 주는 실익")을 Pass2 산출물에 추가하고 카드의 "왜 중요한가" 문장으로 렌더. 현재 `PersonaImpactSchema`는 `reason`(max1000) 필드가 이미 있음(schema.ts 60행) — **스키마는 이미 준비됨, prompt가 reason을 persona별 실익 문장으로 채우도록 채점표를 확장하는 것이 전부**. 즉 낮은 비용·높은 임팩트.

### B3. 검증된 이점의 근거
- BP(영국 석유) 사례(Axios 인터뷰): "영어가 모국어가 아닌 직원들이 'why it matters'가 없어 혼란 → Smart Brevity 도입 후 이해도 급상승" — Why-it-matters 문장의 가치에 대한 실사용자 증언.

---

## C. releasesmith (JToSound) + changeweave (Sangaibisi) — 결정론 우선·토큰 예산·revert 탐지

### C1. releasesmith 원칙 (README 실측)
- "Offline-first: no API key? --no-llm still produces a useful changelog"
- "Deterministic-first: rules classify commits; LLM is only an enhancer"
- 2계층: 오프라인 규칙이 분류 → 못 푼 것만 배치 LLM(tenacity 재시도 + 안전 결정론 폴백)
- 원자적 출력 쓰기(atomic writes) — 부분 실패 시 파일 오염 방지.

### C2. 대조: 현재 파이프라인
- 현재: LLM Pass1이 주 생성자, validator가 결정론 보정. **LLM API 전면 장애 시 대체 생성 경로 없음**(ingest 실패 → 알림 Issue뿐). Gemini 폴백 체인이 OpenRouter까지 있으나 "LLM 0" 시나리오는 미구비.
- **차용(Track B/C 사이)**: `--no-llm` 모드 — 공지 HTML에서 제목·날짜·목차 구조만으로 **카드 골격(제목/카테고리 규칙 매칭/원문 링크)**을 생성하는 결정론 전용 폴백. 완전 요약은 아니어도 "업데이트 감지·골격 공개"가 LLM 장애 시에도 지속됨. 이미 `fetcher.ts` HTML 크롤 파싱(cheerio)이 있어 실현 가능성 높음.
- 원자적 쓰기: 현재 ingest가 data/patches JSON을 커밋 단위로 쓰는데, 부분 쓰기(스키마 일부 필드만 갱신) 시 validator 단계 보전 여부 `미확인` — 검토 권장.

### C3. changeweave 토큰 예산 (README 실측)
- "Tiered context engine — smart token budgeting across 3 tiers (summary → diffs → full files), only pay for depth where it matters."
- noise-filter·revert-detector·impact-scorer(HIGH/MEDIUM/LOW)·breaking-detector — 규칙 폴백("LLM 실패 → 룰 엔진, 흐름 중단 없음").
- **대조**: 현재 `GEMINI_SHORT_NOTICE_MAX_CHARS=12000`(짧은 공지 경로)·Pass2 시간 예산(analyzer.ts 1789행) 등 이미 티어링 존재. 추가 차용 가치: **impact-scorer의 3단계(H/M/L)** — 현재 `severity: critical|major|minor`(DiffEntrySchema)가 이미 동일. 결론: changeweave에서 가져올 잔여 아이디어는 "revert-detector"(공지 되돌림 사후 수정 감지 시 이전 diff와 비교해 실제 되돌림인지 판별) 정도 — revisions.ts의 `changeKind added/modified`에 `reverted` 확장 검토.

---

## D. MapleDpm (MaPM-git) — 시뮬레이션 교차 검증

- 메피엠 블로그: xlsx 기반 48직업, 680초(11분 20초) 딜량, 극딜 6회, "소스코드는 GitHub에서 확인 가능".
- 활성도·라이선스 `미확인`(repo "init project"라 설명 부실).
- **대조**: `BalanceAnalysisSchema.theoretical_damage_delta_pct`(nullable)의 값이 커뮤니티 딜표(환산주스탭 Q3, 메피엠)와 얼마나 일치하는지 **ingest 시점 교차 검증**은 불가(외부 데이터 수집 필요·빈도 낮음). 현실적 차용: 밸런스 카드에 **"커뮤니티 딜표 보기" 외부 링크**(maplescanner.com/job/{직업}) — 0비용으로 수치 신뢰도 보강 + 커뮤니티 연결. KNOWN_JOB_NAMES(playerProfile.ts 39-50행)에 slug 매핑만 추가하면 됨.

---

## E. 정적 사이트 검색·필터 관련 잔여 오픈소스 (chlog·tagdiff·patchnotes·scalar)

| 저장소 | 차용 포인트 | 현재 프로젝트 적용 |
|---|---|---|
| patchnotes (Londopy) | Keep a Changelog → **RSS/HTML 렌더 기본 제공**, CI에서 스키마 검증(`cl.validate()`) | RSS 엔드포인트를 Astro 정적 파일(`/rss.xml`)로 만드는 관례 + `rescore`/`rebuild-index` CLI에 `--validate` 관행 |
| tagdiff (PrismorSec) | "What changed in auth?" **자연어 질문→버전 범위 분석**, GitHub API 로컬 캐시 | 장기(Track C): 패치 아카이브에 대한 자연어 질의(클라이언트 사이드 필터+Pagefind로 MVP 가능) |
| chlog | 커밋→JSON 체인지로그, 스키마 고정 | 현재 Zod 단일 스키마와 동일 — 참고 종료 |
| scalar/release-notes | RELEASE_NOTES.json **스키마 공개**(`@scalar/release-notes/schema`) | `/patch-data/` JSON에 `$schema` 필드/공개 JSON Schema 문서 — API적 정합성·확장성 신호 (저비용) |

---

## F. 아키텍처 종합 비교 매트릭스

| 축 | 멮패치핵심 (현재) | Pagefind | llm-release-action | releasesmith/changeweave |
|---|---|---|---|---|
| 검색/브라우징 | 메모리 인덱스(당해 패치), 초성 ✅ | 청크 lazy WASM(전 사이트), 초성 ❌ | — | — |
| 생성 파이프라인 | LLM Pass1+2, 결정론 validator, 4단 모델 폴백 | — | 3-Phase + 멀티 오디언스 | 결정론 우선 + LLM 증강, 토큰 티어 |
| LLM 장애 대응 | 모델 체인 폴백(프로바이더 내) | — | map/reduce로 입력 초과 대응 | **완전 오프라인 모드** (Gap) |
| 출력 검증 | Zod + 카테고리/persona 폴백 | — | schema 검증 후 쓰기 | 원자적 쓰기, CI 검증 |
| 오디언스/persona | persona 8종 + 가산 랭킹 | 필터 인덱스 | **오디언스별 별도 changelog** (Gap→reason 필드로 해소) | impact H/M/L(이미 critical/major/minor 보유) |
| 관측성 | cron_dispatch 로그(JSON), ingest-alert Issue | — | 토큰·레이턴시 출력 | 에러 why-how 설명 원칙 |
