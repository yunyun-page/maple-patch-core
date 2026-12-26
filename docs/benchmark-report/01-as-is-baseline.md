# 01. As-Is Baseline — 현재 프로젝트 정밀 진단 (`maple-patch-core`)

- 작성 기준: 코드베이스 실제 파일·모듈 경로 기반 (커밋 `83b49bb`, branch `docs/agents-readme`, base `289e22f`)
- 조사 방법: `src/`, `scripts/`, `tests/`, `.github/workflows/` 직접 리드 + 배포 페이지(https://maplepatch.yunyun.page) 실측(webfetch) + `package.json` 의존성 분석

---

## 1. 제품 정의 및 실제 기능 인벤토리

### 1.1 제품 정의 (README.md 5-8행 재확인)
메이플스토리 공식 패치노트(본섭·테섭·사후 수정 공지)를 **5-Tier 커뮤니티 가중치 루브릭**과 **10대 추출·판정 규칙**으로 구조화해, 장문 공지(수만 자)의 핵심 변화를 10초 안에 스캔할 수 있게 브리핑하는 정적 웹사이트. 설계 제약: **무로그인·정적 배포**(사용자 계정·서버 DB 없음, 정적 페이지 + `/version.json`만 제공, 방문 통계 Cloudflare Web Analytics 비식별).

### 1.2 현재 동작하는 기능 (파일 경로 근거)

| # | 기능 | 구현 파일 | 동작 근거 |
|---|---|---|---|
| 1 | 패치 카드 피드(본섭 LIVE 카드 그리드/분할 보기 토글) | `src/components/AxiosPatchFeed.tsx` 1280-1400행 (`showSplitPane` 분기, `grid-cols-1 lg:grid-cols-3`, 보기 방식 전환 `role="group"` `aria-pressed`) | 실측: 카드 그리드/분할 보기 버튼 존재 |
| 2 | 카테고리 필터 스트립(전체25 경제5 … 단일 출처 카운트) | `src/components/CategoryFilterStrip.tsx` + `AxiosPatchFeed.tsx` 1374-1379행 `counts={categoryCounts}` | 실측: `전체25경제5메소2…` 배지 열 |
| 3 | 즉시 검색(Ctrl+K) | `src/components/PatchSearchInput.tsx` 39-98행 (`aria-keyshortcuts="Control+K Meta+K"`, `shortcutLabel` Ctrl+K), `src/algorithms/search.ts` | README 12행: 공백·구분자 무시 AND 매칭, 필드 가중치, 초성 부분수열(`ㅂㅁ`→보우마스터), 직업·동의어 매핑 |
| 4 | 영향(Impact) 필터: 상향19 복합2 변동없음4 | `src/algorithms/personaFilter.ts` (`IMPACT_ORDER`, `filterByPersonaImpact`), `AxiosPatchFeed.tsx` 187-193행 | 실측: 영향 스트립 |
| 5 | 대상(persona group) 필터: 전체 유저7 단일월드2 저스펙·메린이5 … | `src/algorithms/personaFilter.ts` `PERSONA_GROUP_ORDER`, `src/lib/schema.ts` 30-39행 `PersonaGroupSchema` 8종 | 실측: 대상 스트립 |
| 6 | 직업 선택 필터(메카닉 (2) 제로 (1) 카운트) | `src/algorithms/personaFilter.ts` `splitJobLabels`, `AxiosPatchFeed.tsx` 189-190행 `job` 상태 | 실측: 직업 선택 (2) 배지 |
| 7 | 내 프로필 맞춤 정렬(플레이어 프로필 localStorage) | `src/components/PlayerProfileBar.tsx`, `src/lib/playerProfile.ts` (`PLAYER_PROFILE_STORAGE_KEY = "maple_patch_player_profile_v1"` 5행, `PROGRESSION_TIERS` low/mid/high_spec 5-8행, `PLAY_STYLE_TAGS` single_world/multi_world_boss/cosmetic 10-12행, `KNOWN_JOB_NAMES` 38-50행 히어로/팔라딘/… 자동완성 힌트) | 실측: 내 프로필 맞춤 정렬 버튼 |
| 8 | 가산적 persona 랭킹(커밋 f61f7bb "add player profile selector and additive persona ranking (#22)") | `src/algorithms/ranking.ts` `rankPatchItems` + `src/algorithms/personaImpact.ts` `aggregatePatchPersonaImpacts` | README 11행 baseScore 동점 입력 순서 보존 |
| 9 | 패치 전체 요약 모달(TLDR 3문장 + 자세히 보기) | `src/components/PatchOverviewModal.tsx` (`buildPatchOverviewSlide`), `src/lib/feedSummary.ts` tldr tuple | 실측: 패치 전체 요약 자세히 보기 |
| 10 | 항목 상세 모달(5-슬롯 스와이프·키보드 탐색) | `src/components/ModalDialogShell.tsx` 491행(바디 스크롤 락·백그라운드 inert·포커스 관리·키보드 단축키), `src/hooks/useModalSwipe.ts`, `src/components/PatchDetailModal.tsx` | README 13행 |
| 11 | 밸런스 중요도 판정(직업별 총딜 변동률) | `src/lib/schema.ts` 63-69행 `BalanceAnalysisSchema` (`theoretical_damage_delta_pct` nullable, `structural_tags` max50, verdict max2000) | 실측 카드: 이론 총딜 +14.5% 리마스터 구조 개편 선후딜 단축 태그 |
| 12 | 주의 조건 분리 & BM 총비용 추출 | `PatchItemSchema.warnings` max20×200자(113행), `BmCostBreakdownSchema` 71-79행(unit_price·max_milestone_count·total·maple_point_allowed·tradable·auction_note) | 실측 카드: 총 60,000원 30,000원 × 2회 · 메포 불가 · 교환 불가 |
| 13 | 사후 수정 Diff & 직업별 영향 카드 | `PatchSummarySchema.diff_from_prev` max50 DiffEntry(145행), `src/algorithms/revisions.ts` (`createDiffMatcher`, `inferRevisionKind`, `resolveDiffMeta` fallbackYear), `src/components/PatchOverviewCard.tsx` | README 15행 |
| 14 | OS 테마·다크모드(시스템/다크/화이트) | `src/styles/global.css` 8-72행(`color-scheme: light`, `:root.dark` 85행, `@custom-variant dark` 2행), `src/scripts/theme.ts` | 실측 헤더: 테마 시스템·다크·화이트 |
| 15 | 무배포 업데이트 감지(/version.json 폴링 5분+탭복귀) | `src/scripts/updatePoller.ts` 70-115행(`checkUpdate` 60s throttle lastCheck, fetch `/version.json?t=` cache no-store 82행, `window.setInterval(checkUpdate, 300000)` 115행, visibilitychange 112-114행), `src/pages/version.json.ts` | README 17행 |
| 16 | 업데이트 토스트(최신 패치 내용으로 업데이트되었습니다 3600ms) | `src/scripts/toast.ts` `showToast(...,3600)`, `updatePoller.ts` 59행 | 실측 코드 |
| 17 | 패치 선택 레일(본섭 진행 중 배지, v1.2.422 본섭 …) | `src/components/RailScrollSlider.tsx`, `src/lib/patchCycle.ts` (`resolvePatchLifecycle` status active/live_standing badgeLabel 1326-1341행) | 실측 헤더 |
| 18 | 공식 원문 링크 배지(notice title ↗ 외부링크) | `AxiosPatchFeed.tsx` 1347-1364행(target=_blank rel=noopener) | 실측: 클라이언트 1.2.422 업데이트 안내 (이벤트) ↗ |
| 19 | 정적 패치 상세 페이지(`/patches/[id]`) + 리디렉션 404 | `src/pages/patches/[id].astro` 15-28행(getStaticPaths, missing→Astro.redirect("/404")) | 코드 근거 |
| 20 | 상세 JSON lazy 로드(`/patch-data/[buildId]/[id].json.ts`, 로딩·에러 상태) | `src/pages/patch-data/[buildId]/[id].json.ts`, `src/lib/patchDetailLoader.ts` (`fetchFullPatch`, `getCachedFullPatch`), `AxiosPatchFeed.tsx` 204-206행 `detailLoadStatus idle|loading|error`, 875행 `key: "__overview__:loading"` 스켈레톤 로딩 키 | 코드 근거 |
| 21 | CSP·보안 헤더·버전 엔드포인트 엣지 처리 | `src/worker.ts` 223-242행(withSecurityHeaders nosniff/referrer/X-Frame/Permissions-Policy/HSTS/CSP), 260-271행 /version.json no-store, 276-288행 _astro+patch-data immutable success-only, 301-311행 HTML no-store | 코드 근거 |
| 22 | Cron 디스패치(30분 본섭 17,47 / 테섭 7,37 + 6시간 폴백) | `src/worker.ts` 24-27행 CRON_WORKFLOW_MAP, 91-221행 handleScheduled active-run 중복 체크(in_progress/queued per_page=1) 후 dispatch, MissingDispatchTokenError noRetry 338-343행 | 코드 근거 |
| 23 | 수집 CLI(ingest --latest 등) | `scripts/ingest.ts` 54KB, `.github/workflows/sync-live.yml` inputs url/version/prev/force/model, concurrency group sync-live cancel-in-progress false | 코드 근거 |
| 24 | 스코어 재채점·인덱스 재구축 CLI | `scripts/rescore.ts`, `scripts/rebuild-index.ts`, 워크플로 `rescore-latest.yml` | 코드 근거 |
| 25 | 접근성: 키보드 포커스 가시성(WCAG 2.4.11/C43 주석), 모달 포커스 트랩 | `AxiosPatchFeed.tsx` 1160행 주석, `ModalDialogShell.tsx` 491행 | 코드 근거 |
| 26 | 사이트맵(`sitemap-index.xml` README 77행) + og/twitter 메타 + JSON-LD Article | `BaseLayout.astro` 88-100행 og/twitter, 37-57행 articleJsonLd | 코드 근거 |
| 27 | 본문 바로가기(skip link) | 실측 페이지 최상단 "[본문 바로가기](#main-content)" | 실측 |
| 28 | 폰트 Pretendard Variable + JetBrains Mono 모노 | `global.css` 10-11행 | 코드 근거 |

### 1.3 미완성·임시 처리 영역 (코드/설정 근거)

- **Nexon Open API 미등록 시 HTML 크롤 폴백 의존**: README 34행 `NEXON_OPEN_API_KEY`(미등록 시 HTML 크롤 폴백), `src/pipeline/fetcher.ts` 1283행 주석 "Nexon Open API 실패 시 HTML 목록 크롤링으로 폴백하며, 점검/Cloudflare 오류를 그대로 전파", 1305·1355·1644행 폴백 로그. `NexonOpenApiMaintenanceError`(fetcher.ts 22-36행 OPENAPI00010 점검 중). **API 키 없이 크롤에 의존 시 Cloudflare 403 위험** → `INGEST_CRAWL_PROXY_URL`(.env.example) 폴백 설계.
- **LLM 폴백 체인 퇴화**: `src/pipeline/analyzer.ts` 161-174행 `fallbackModels` dedupePreserveOrder fullChain, 206행 "이전 버전 Diff 비교 포함 — 통합 4단계 폴백 체인", 1167행 포맷 폴백 downgraded 전환, 1184행 작동 불가/만료 → 다음 모델 즉시 폴백, 1212행 지속 429 폴백, 1789행 "남은 전체 시간 예산 부족(...)으로 2차 보정 생략 (1차 결과 보존)" **= Pass2 보정 생략 시 품질 저하 위험 내재**, 2665행 일일 할당량 소진 폴백.
- **결정론적 폴백 정책 다수**: `validator.ts` 516행 `[카테고리 폴백] 유효 카테고리 없음 → archive`, 625행 `[페르소나 그룹 폴백] 알 수 없는 그룹 → all`, 646행 `[페르소나 직업 누락 폴백] job_specific(빈 job) → all`, 888-893행 fallbackImpact `neutral`. **폴백 사일런트 처리 = 사용자 노출 데이터 품질 리스크.**
- **BM `auction_note` optional, cosmetic_meta image_urls max50** — 콘텐츠 완성도 모델 의존.
- **테섭 자동 수집 폴백 cron `7,37 * * * *` 6시간 fallback** worker.ts 48-50행 주석: 토큰 누락 시 "30분 주기 동기화가 6시간 폴백 스케줄로 퇴화" → 실시간성 저하 구조.
- **ingest-alert.ts** 수집 지연·차단 알림 Issue 생성 스크립트 존재(scripts/ingest-alert.ts 14KB) — 운영 자동화는 존재하나 **사용자 향 실시간 알림(예: 패치 공지 즉시 푸시) 부재**.
- `data/patches` 파일 4개 — 패치 이력 4건(v1.2.422 live 진행중 2026.12.17~, v1.2.209 test 종료, v1.2.421 live 종료 + 인덱스) **단일 게임 단일 서버 의존, 히스토리 볼륨 작음**.

### 1.4 빠져 있는 핵심 사용자 흐름 (기능 갭 후보)

1. **패치 간 비교(View diff between two versions)** — `/patches/[id]`는 단일 패치 페이지, diff_from_prev는 사후 수정 Diff 카드뿐. 버전 1.2.421 → 1.2.422 시즌 변화 비교 UI 없음.
2. **전체 패치 통합 검색** — `PatchSearchInput`은 현재 패치 items 검색(README 12행 "즉시 검색" 필드 가중치 스캔). 패치 인덱스(`src/lib/patchIndex.ts`) 교차 검색/필터 UI 없음.
3. **RSS/Atom 피드** — grep 결과 `src` 내 rss/atom 0건. 구독 흐름 없음.
4. **댓글/반응/공유** — 무로그인 설계 제약상 없음(README 7행). 소셜 공유 버튼도 og 메타만 존재.
5. **모바일 앱/PWA** — manifest 없음(grep 미확인), 설치 흐름 없음.
6. **히스토리 아카이브 브라우징(캘린더/타임라인)** — 레일은 최신 3개뿐(실측 헤더 rail 3개), 전체 패치 목록 페이지 없음(`patches` 인덱스 페이지 없음 — index.astro는 latest만).
7. **테섭↔본섭 병합 뷰** — activeTestPatch prop 존재(AxiosPatchFeed props 124-129행 lifecycle/activeTestPatch)하나 테섭 변경이 본섭 카드에 병합되어 표시되는 UI 확인 안 됨(미확인).
8. **사용자별 알림(내 직업 너프/상향 워치)** — localStorage 프로필 있으나 알림 불가(정적).

---

## 2. 아키텍처 및 기술 스택

### 2.1 스택 (package.json 19-46행 실측)
Astro 7.4.14 SSG(`astro.config.mjs` output static) + `@astrojs/react` 7.1.9 islands + React 19.1 + Tailwind CSS 4.3.5(`@tailwindcss/vite`) + Zod 4.6.7 + lucide-react 0.511 + `@astrojs/sitemap` 3.7.7. LLM: `@google/genai` 1.0.0(Gemini). 테스트 Vitest 5.1.2 + happy-dom 21 + cheerio 1.0(dev). 배포 wrangler 4.14. tsx 4.19.3. Node 24 고정(워크플로). overrides css-what ^8.1.0, parse5 ^8.1.1(보안 감사 해소).

### 2.2 데이터 모델 (src/lib/schema.ts 단일 출처)
- `PatchSummarySchema`(121-147행): id safeId, version regex, server live|test, title max500, publishedAt/updatedAt ISO date, periodEnd optional, sourceUrl NexonNoticeUrlSchema(maplestory.nexon.com https only port empty — 25-28행), sourceNotices max20, previousVersionId nullable, tldr tuple 3×max1000, diff_from_prev max50 DiffEntry, items min1 PatchItem.
- `PatchItemSchema`(99-119행): baseScore 0-100 default 50, categories min1, title max200, subtitle optional max200, summary max2000(120자 개괄·나열 금지 describe 108-110행), details max50×1000, persona_impacts max50, warnings max20×200, balance_analysis optional, bm_cost_breakdown optional, cosmetic_meta optional, changeType RevisionKind optional, diff_from_prev nullable.
- 보안 입력 검증: `isAllowedNexonNoticeUrl`(9-23행) 프로토콜·호스트·username/password/port 전부 체크, NexonNoticeUrlSchema max2000 refine. safeId sanitize 치환(`src/lib/safeId.ts` 22-32행 허용 불가 문자 연속 '-' 치환 fallback).
- **구조적 한계**: 모든 필드가 LLM 산출물 전제(max-cap 제약은 있으나 LLM 신뢰도에 종속), `previousVersionId nullable` 체인 끊김 시 Diff 매칭 fallbackYear 추론(revisions.ts 149-188행).

### 2.3 API/통신 계층
- 정적 사이트: 빌드 시 `patchRepository.listPatches()`(src/lib/repository.ts)로 data/patches JSON → SSG 페이지. 런타임 통신: `/patch-data/[buildId]/[id].json` lazy fetch(patchDetailLoader), `/version.json` 폴링(updatePoller), 외부 Nexon notice 링크는 target=_blank(사이트 자체 API 없음).
- 엣지: `src/worker.ts` ASSETS binding(`wrangler.jsonc` assets.directory ./dist binding ASSETS not_found_handling 404-page), `/version.json` ASSETS.fetch 재포장 no-store, cache 분기 276-311행, cron dispatch GitHub API(api.github.com/repos/yunyun-page/maple-patch-core) Bearer GITHUB_DISPATCH_TOKEN Accept application/vnd.github+json X-GitHub-Api-Version 2022-11-28(78-88행).
- 수집 파이프라인: Nexon Open API `open.api.nexon.com/maplestory/v1`(nexonApi.ts 1행) DEFAULT_FETCH_TIMEOUT_MS 15_000(2행), notice 카테고리 notice/notice-update/notice-event/notice-cashshop(4-9행), HTML 폴백 크롤(fetcher.ts), LLM Pass1 추출+Pass2 보정(analyzer.ts), Zod 검증+결정론적 보정(validator.ts), prompt.ts 채점 기준표(10대 추출·판정 규칙).
- 이벤트 패턴: 클라이언트 DOM 이벤트(`BEFORE_UPDATE_RELOAD_EVENT` viewStateRestore.ts, visibilitychange), React 상태 전부 useState/useRef props drilling(AxiosPatchFeed 단일 파일 59KB에 뷰모델 집중).

### 2.4 모듈 결합도 및 구조적 한계
- **`AxiosPatchFeed.tsx` 59,293바이트 단일 컴포넌트**: 필터·검색·랭킹·모달·프로필·URL 싱크·스크롤 복원 전부 1파일. 결합도 최상. 재사용/테스트 어려움(테스트 feedRenderPerf.test.tsx 15.9KB 존재하나 컴포넌트 분리 안 됨).
- **알고리즘 순수 정책은 분리 성공**: patchScoring.ts 단일 출처(CATEGORY_PRIORITY_ORDER 12-25행, CATEGORY_ALIASES 한글 라벨 매핑 30-68행, CATEGORY_CLASSIFICATION_RULES coexistRule), ranking/search/revisions/personaFilter/personaImpact 각각 순수 함수 + 테스트 파일 1:1(tests/algorithms.test.ts 등).
- **CSP 단일 출처 체계**: csp.ts buildContentSecurityPolicy(hashes) 1곳, public/_headers·dist/_headers·src/lib/csp-hashes.ts sync-csp.ts 동기화, tests/worker.test.ts 조건부 검사(AGENTS.md CSP 단일 출처). script-src 'unsafe-inline' 없음(해시). style-src 'unsafe-inline' https://cdn.jsdelivr.net(유지).
- **레이어**: pages(SSG) → components(React islands client:idle) → lib(도메인) → algorithms(순수) → pipeline(수집 CLI 전용, 브라우저 번들 미포함) 분리는 명확. 단, components 내 UI와 도메인 변환(feedSummary projectPatchFeedSummary) 혼재.
- **정적 빌드 산출물 동기화 리스크**: dist/_headers stale 시 tests/worker.test.ts 실패(AGENTS.md 주의) — 빌드 후 테스트 재실행 수동 프로세스.

---

## 3. UX/UI 현황

### 3.1 정보 구조(IA)
홈(latest patch feed) → `/patches/[id]` 정적 상세 → 모달(overview/detail) 5-슬롯 스와이프. 헤더: 사이트 로고·패치 레일(3개)·테마(시스템/다크/화이트). 푸터: 문의·개인정보처리방침·이용약관·©2026 윤윤(실측). 본문 바로가기 skip link 최상단(실측). IA 깊이 2단계 단순. **갭**: 전체 패치 목록/아카이브 페이지 부재(1.4-6), 검색 결과 페이지 부재(모달/인페이지 결과만).

### 3.2 주요 플로우
1. 진입 → 헤더 레일에서 패치 선택 → 카드 피드 스캔(번호 01/02/03 TLDR) → 카테고리/영향/대상/직업 필터 or Ctrl+K 검색 → 카드 클릭 → 상세 모달(스와이프/키보드) → 원문 링크 ↗.
2. 내 프로필 맞춤 정렬: 프로필 바 열기 → 스펙 티어·플레이스타일·직업 선택 → 가산 랭킹 재정렬(ranking.ts additive, 커밋 f61f7bb).
3. 사후 수정: 패치 헤더 `수정 반영 {displayUpdatedAt}` 배지(1318-1325행) → 항목 revision 배지 kind added/modified dateShort(feedSummary.ts 17-27행 PatchFeedRevisionBadge) → Diff 카드(PatchOverviewCard).
4. 업데이트 감지: 탭 복귀/5분 폴링 → 토스트(3600ms) → 캐시 클리어 bounded 150ms race → `_v` cache-bust 리로드 → replaceState 파라미터 제거(updatePoller 38-68행).

### 3.3 상태 피드백
- 로딩: 상세 lazy `:loading` 스켈레톤 키(875·897행), Suspense fallback null(1671행) **fallback null = 로딩 중 아무것도 안 그림**(1671행 `Suspense fallback={null}`) — 빈 공간 점프 리스크.
- 에러: detailLoadStatus error(205행) 처리 있으나 UI 문자열 미확인; worker 503 jsonError service unavailable(322행) + withSecurityHeaders catch(324-327행).
- 빈 상태: AxiosPatchFeed.tsx 1627행 `“{query.trim()}” 검색 결과가 없습니다.`, 1639행 "선택한 대상·영향 필터에 해당하는 패치 항목이 없습니다.", 1649행 "선택한 카테고리에 해당하는 패치 항목이 없습니다." 3종 분기 존재; index.astro 43-49행 "아직 등록된 패치가 없습니다" 빈 상태 페이지(공지 없음 케이스).
- 낙관적 업데이트: 정적 사이트 특성상 무관하나, 필터 전환 시 카드 재정렬 즉시 반영(useMemo hasSecondaryFilter). 스크롤 복원 pendingDetailScrollTopRef(220행, 1116-1153행) 상세 모달 스크롤 위치 복원.
- noscript 폴백: 1288-1293행 "카테고리 필터와 상세 보기는 JavaScript가 필요합니다. 핵심 요약과 항목 목록은 위에서 그대로 읽을 수 있습니다." — JS 꺼짐 환경 대응 존재.

### 3.4 디자인 일관성 및 마찰 지점
- 디자인 토큰: global.css Halftone Sun 팔레트(--bg-canvas #FFF4E0, --accent #A32D0C Deep Rust WCAG AA >=6.5:1 주석 46-48행, --accent-vivid #EF6F26 non-text 전용, halftone-dot rgba(239,111,38,0.06)), motion tokens cubic-bezier(0.22,1,0.36,1) 0.15/0.22/0.28s(63-67행), focus-ring-offset 2px(69행), --site-header-h 69px 계산 주석(70-71행 py-3 24+h-11 44+border 1). dark variant `&:where(.dark,.dark *)`(2행) + Forced Colors Mode 폴백(1131행 주석) + backdrop-filter 폴백(716행).
- 마찰 후보: 카드당 배지 과밀(카테고리 칩+[상향] persona 배지+주의+BM 가격+태그 chips) — 실측 카드에 5-8개 배지 중첩; 폰트 Pretendard Variable CDN jsdelivr(style-src/font-src) 서드파티 의존; 모바일 deck 모달 vs 데스크톱 split pane 이원 구조(showSplitPane)로 두 뷰 코드 분기 많음(1282-1287행).

---

## 4. 성능·안정성 병목 후보

### 4.1 렌더링/번들
- React islands client:idle(index.astro 35행, patches/[id].astro 44행) — 초기 HTML 완전 정적, hydration idle 후. 번들: React+lucide+feed 컴포넌트 1섬. 코드 스플리팅: lazy(()=>import ModalDialogShell)(85-87행) + slide builder module-level promise 캐시(94-118행) — 모달 코드 첫 오픈 시 로드(LCP 후) 좋음.
- Suspense fallback null(1671행) → 모달 lazy 로드 중 화면 변화 없음(UX 마찰).
- 59KB 단일 컴포넌트 재렌더 범위: 필터 상태 전부 상위 AxiosPatchFeed → children props drilling, 불필요 재렌더 후보(useMemo 부분 적용 visibleItems 등).
- RailScrollSlider/railStickyOffset 스크롤 동기화 DOM reads/writes 반복(syncRailStickyOffset lib/railStickyOffset.ts) 레이아웃 스래싱 후보.

### 4.2 쿼리/네트워크
- SSG 페이지 수: patches 4건 현재 소규모, 확장 시 getStaticPaths 전수 listPatches 빌드 시간 선형 증가(patches/[id].astro 15-20행).
- 상세 JSON lazy fetch: patchDetailLoader fetchFullPatch 캐시 getCachedFullPatch — 모달 열 때마다 같은 URL 재요청 방지 로직 확인 필요(미확인 세부). `/patch-data/[buildId]/[id].json` immutable 1년 캐시(worker.ts 276-288행 success-only) — buildId 변경 시에만 새 URL → 캐시 히트율 설계 양호.
- HTML no-store 매 요청 origin revalidation(301-311행) — 최신 패치 즉시 반영 vs 엣지 캐시 비효율 트레이드오프 의도적.
- version.json 폴링 5분+t? no-store — 클라이언트 요청 잦음(60s throttle checkUpdate 77행).

### 4.3 메모리/동시성
- slimRefs Map<string, HTMLElement> 카드 slim refs(218행) 해제 관리 mountedRef(221-227행) — 언마운트 후 setState 방지 패턴 존재.
- ModalDialogShell pendingNavFocusRef(147행) focus 큐 — 동시성 이슈 방지 설계 흔적.
- updatePoller clearBrowserCachesBounded 150ms race 타임아웃(29-35행) — Cache API 전체 삭제 race bounded 처리(무한 대기 방지) 양호.
- concurrency cancel-in-progress false(sync-live.yml 36-38행) — 중복 워크플로 큐잉, 취소 없음(오래된 sync 중복 실행 가능).

### 4.4 에러 복구 및 테스트 공백
- 테스트 31개 파일 단위+통합 happy-dom(Vitest). E2E(Playwright/Cypress) 0건(grep 0). 성능 테스트 feedRenderPerf.test.tsx 1건 존재.
- worker.test.ts CSP 조건부 검사; endpoint.test.ts; workflowGuards.test.ts 9.6KB — 워크플로 가드 테스트 존재.
- LLM 파이프라인 테스트 analyzer.test.ts 80.5KB mock 기반 — 실 LLM 호출 E2E(비용) 부재(미확인).
- 오류 복구: worker catch → 503 jsonError(317-328행) 전역 1곳; MissingDispatchTokenError noRetry 전파(338-343행) 실패 가시화 설계.
- 상세 JSON 로더: `src/lib/patchDetailLoader.ts` 3-4행 fullPatchPromiseCache/fullPatchValueCache 이중 캐시, 15-23행 inflight promise dedupe(동시 중복 요청 방지), 43-47행 실패 시 promise eviction으로 재시도 fresh request 보장, 53-57행 clearFullPatchCache 테스트 격리. 재시도 횟수 제한 없음(무제한 재시도 가능) — 서버 404 영구 에러도 재요청 반복 가능(worker.ts 290-299행 patch-data 실패 no-store). 모바일 스와이프 충돌(useModalSwipe 16KB) edge 테스트 modalSwipe.test.ts 15.9KB 존재.
