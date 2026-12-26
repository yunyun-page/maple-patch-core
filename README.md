# 멮패치핵심 (`maple-patch-core`)

Last updated: 2026-12-26

메이플스토리 공식 패치노트(본섭·테섭·사후 수정 공지)를 **5-Tier 커뮤니티 가중치 루브릭**과 **10대 추출·판정 규칙**으로 구조화해, 장문 공지(수만 자)에서 핵심 변화를 10초 안에 스캔할 수 있도록 정리하는 브리핑 웹사이트입니다.

**설계 제약**: 무로그인·정적 배포 — 사용자 계정이나 서버 DB 없이 정적 페이지와 `/version.json`만 제공하며, 방문 통계는 Cloudflare Web Analytics(비식별)로 수집합니다.

## 핵심 기능

- **기본 중요도 채점**: 경제·밸런스·치명적 오류 수정을 `baseScore` 기반으로 우선 배치(동점은 입력 순서 보존)
- **즉시 검색**: 공백·구분자 무시 AND 매칭, 필드 가중치 스캔, 초성 부분수열 검색(`ㅂㅁ` → 보우마스터), 직업·동의어 매핑
- **카테고리 필터 & 5-슬롯 스와이프 모달**: 직업/영향/대상 필터와 패치·드래그·키보드 탐색
- **밸런스 중요도 판정**: 직업별 총딜 변동률로 너프/상향/즉발 구조 분리
- **주의 조건 분리 & BM 총비용 추출**: `메포 불가`, `교환 불가`, `기간제` 분리, BM 패키지 총비용 검수
- **사후 수정 Diff & 직업별 영향**: 이전 버전 대비 변경점 요약 카드, 멀티월드·보돌·구간·직업 영향 표시
- **OS 테마·다크모드 & 업데이트 감지**: OS 테마 자동, `/version.json` 기반 무배포 업데이트 안내

## Tech Stack

| 영역 | 스택 (package.json / 설정 파일 확인) |
| --- | --- |
| 사이트 | Astro 7 SSG (`astro.config.mjs`: `output: static`, site `https://maplepatch.yunyun.page`) + React islands (`@astrojs/react`) |
| 스타일 | Tailwind CSS 4 (`@tailwindcss/vite`), `src/styles/global.css` 테마 토큰 |
| 스키마·상태 | Zod (`src/lib/schema.ts` 단일 출처), React 19 |
| 엣지 | Cloudflare Workers (`wrangler.jsonc`: `main: src/worker.ts`, `assets` binding `ASSETS` ← `./dist`, 라우트 `maplepatch.yunyun.page` `custom_domain: true`, `compatibility_date: 2026-12-01`) |
| 수집·분석 | LLM Gemini Pass1·Pass2 (`@google/genai`) + 결정론적 검증·보정 파이프라인 |
| 테스트 | Vitest 5 (`tests/` 31개 파일), happy-dom |

## Prerequisites & Setup

- **Node 24** (모든 GitHub 워크플로 `node-version: 24` 기준)
- `npm ci` 후 개발: `npm run dev` (Astro 개발 서버)
- 환경 변수는 `.env.example` 참조 — 실제값 기재 금지. 주요 항목: `LLM_PROVIDER=gemini`, `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-4-hydrogen`, `GEMINI_FALLBACK_MODELS`, `GEMINI_LITE_MODEL`, `NEXON_OPEN_API_KEY`(미등록 시 HTML 크롤 폴백), `INGEST_CRAWL_PROXY_URL`(Cloudflare 403 폴백, 선택)
- Cloudflare Worker Secret: `GITHUB_DISPATCH_TOKEN` (cron 디스패치용, 누락 시 실패 전파)

## Commands

```bash
npm ci                     # 의존 설치
npm run dev                # Astro 개발 서버
npm run check              # 타입체크
npm test                   # Vitest 전체
npm run build              # 정적 빌드 + CSP 해시 동기화
npm run preview            # wrangler dev 로컬 프리뷰
npm run deploy             # 빌드 + wrangler deploy
npm run ingest -- --latest # 본섭 최신 공지 자동 수집
npm run ingest:alert       # 수집 지연·차단 알림 Issue
npm run rescore            # 기존 패치 재채점
npm run rebuild-index      # 패치 인덱스 재구축
npm run verify:live -- --sha <SHA> --server live --patch-id <ID>
```

## Project Structure

```text
src/
├── algorithms/   채점·검색·랭킹·리비전 정책 (patchScoring.ts 단일 출처)
├── components/   React UI (카드·필터·모달·프로필 바)
├── hooks/        useMediaQuery, useModalSwipe
├── layouts/      BaseLayout.astro
├── lib/          스키마·저장소·보안·도메인 로직
├── pages/        index/404/privacy/terms.astro, version.json.ts
├── pipeline/     수집(fetcher·nexonApi)·LLM(analyzer·prompt)·검증(validator)
├── scripts/      페이지용 바닐라 TS (headerMenus, theme, updatePoller…)
├── styles/       global.css
└── worker.ts     Workers 진입 (ASSETS 서빙·보안 헤더·/version.json·cron 디스패치)
scripts/           CLI (ingest, sync-csp, verify-live, ingest-alert…)
tests/             Vitest 31개 파일
data/              patches/ 구조화 JSON, raw/ 수집 원문
public/            정적 에셋 (_headers CSP, theme-init.js, favicon)
```

## Deployment

- `main` push 시 `.github/workflows/deploy.yml`이 `npm ci → npm test → npm run check → npm run build → npx wrangler deploy`를 실행해 **https://maplepatch.yunyun.page**에 배포합니다. PR은 `.github/workflows/pr.yml`(PR Checks: check/test/build)과 `security-audit.yml`(`npm audit --omit=dev --audit-level=high`, `npm audit --audit-level=high`)이 검사합니다.
- 사이트맵: `https://maplepatch.yunyun.page/sitemap-index.xml` (검색 콘솔·사이트 등록 기준)
- 본섭·테섭 수집은 Cloudflare Worker Cron Trigger(`wrangler.jsonc` crons `17,47 * * * *` / `7,37 * * * *`)가 30분마다 `Sync Live Patch Notes`(`sync-live.yml`)·`Sync Test Patch Notes`(`sync-test.yml`)를 `workflow_dispatch`로 호출하며, Worker 실패 복구용 폴백 cron(`17 */6 * * *` / `37 */6 * * *`)이 남습니다. 공용 로직은 `_sync-patch.yml`(workflow_call).
- **GitHub Secrets**: 배포 `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`; 수집·분석 `GEMINI_API_KEY`, `NEXON_OPEN_API_KEY`, `OPENROUTER_API_KEY`(롤백 보존).
- **배포 검증**: sync가 패치를 커밋·푸시해도 배포 시점이 다를 수 있으므로, 라이브 반영 확인은 `https://maplepatch.yunyun.page/version.json`의 `buildId`와 기대 커밋 SHA 비교(`npm run verify:live -- --sha <SHA> --server live --patch-id <ID>`). 중복 배포 방지를 위해 Cloudflare 대시보드 Workers Builds Git 연결은 제거된 상태입니다.
- 롤백은 Cloudflare 대시보드 Workers & Pages 배포 이력 100% 트래픽 롤백 또는 문제 커밋 `git revert` 후 push.

## 지원 브라우저 & 롤백 확인

- 최신 Chrome·Edge·Firefox·Safari(데스크톱), iOS Safari·Android Chrome 지원. Internet Explorer·구형 브라우저 미지원.
- 롤백 후 `https://maplepatch.yunyun.page/version.json`의 `buildId`와 주요 페이지 HTTP 200 응답으로 확인합니다.
