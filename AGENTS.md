Last updated: 2026-12-26 | Base commit: 289e22f

# maple-patch-core 에이전트 지도

## Project Overview

메이플스토리 공식 패치노트(본섭·테섭·사후 수정 공지)를 **5-Tier 커뮤니티 가중치 루브릭**과 **10대 추출·판정 규칙**으로 구조화해 장문 공지의 핵심 변화를 빠르게 브리핑하는 정적 웹사이트. Astro SSG(정적) + Cloudflare Workers(에셋 서빙·보안 헤더·`/version.json`) + LLM Pass1·Pass2 + 결정론적 검증·보정 하이브리드 수집 파이프라인.

## Directory Map

| 경로 | 역할 (1줄) |
| --- | --- |
| `src/algorithms/` | 채점·검색·랭킹·리비전 순수 정책 로직(`patchScoring.ts` 채점정책 단일 출처) |
| `src/components/` | React UI 컴포넌트 13개 (카드·필터·모달·프로필 바) |
| `src/hooks/` | React 훅 2개 (`useMediaQuery.ts`, `useModalSwipe.ts`) |
| `src/layouts/` | `BaseLayout.astro` 공통 레이아웃 (테마·Pretendard·CSP 링크) |
| `src/lib/` | 도메인 로직·Zod 스키마·저장소·보안 유틸 16개 (`schema.ts` 단일 출처 스키마) |
| `src/pages/` | Astro 정적 페이지 + `version.json.ts` 정적 엔드포인트 |
| `src/pipeline/` | 수집(`fetcher`, `nexonApi`)·LLM 분석(`analyzer`, `prompt`)·검증(`validator`) |
| `src/scripts/` | 정적 페이지용 바닐라 TS 6개 (`headerMenus.ts`, `theme.ts`, `updatePoller.ts` 등) |
| `src/styles/` | `global.css` CSS 변수·테마·유틸리티 |
| `src/worker.ts` | Cloudflare Workers 진입 (`ASSETS`, `env.GITHUB_DISPATCH_TOKEN`) |
| `scripts/` | CLI 6개 (`ingest.ts`, `sync-csp.ts`, `verify-live.ts` 등) |
| `tests/` | Vitest 31개 파일 (단위·통합) |
| `data/` | `patches/` 구조화 JSON, `raw/` 수집 원문 — **대용량, 스캔 금지** |
| `public/` | 정적 에셋 (`_headers` CSP, `theme-init.js`, favicon, `robots.txt`) |
| `.github/workflows/` | 배포·PR 체크·보안 감사·싱크 워크플로 7개 |

## Core Entry Points

- `src/worker.ts` — Cloudflare Workers 메인 (`wrangler.jsonc`의 `main`). 정적 에셋 서빙·보안 헤더·`/version.json`, cron 디스패치용 `GITHUB_DISPATCH_TOKEN`.
- `src/pages/index.astro` — 루트 페이지. `404.astro`, `privacy.astro`, `terms.astro`, `version.json.ts` 병행.
- `src/layouts/BaseLayout.astro` — 공통 헤더·푸터·CSP 스타일시트 링크.
- `scripts/ingest.ts` — 수집 CLI 진입 (`--latest`, `--server live|test`, `--url`, `--notice-id`, `--prev`, `--no-auto-prev`, `--force`).
- `scripts/sync-csp.ts` — `npm run build` 후 CSP SHA-256 해시 동기화(자동 실행).
- `src/pipeline/{fetcher,validator,analyzer}.ts` — 수집→검증→분석 파이프라인 핵심.

## Commands (package.json scripts에서 확인)

```bash
npm ci                     # 의존 설치
npm run dev                # Astro 개발 서버
npm run check              # 타입체크 (astro check)
npm test                   # Vitest 전체
npm run build              # astro build && tsx scripts/sync-csp.ts
npm run preview            # wrangler dev (로컬 Workers 프리뷰)
npm run deploy             # npm run build && wrangler deploy
npm run ingest -- --latest # 본섭 최신 공지 자동 수집 (옵션: --server test, --url, --prev, --no-auto-prev)
npm run ingest:alert       # 수집 지연·차단 알림 Issue 생성 스크립트
npm run rescore            # 기존 패치 재채점
npm run rebuild-index      # 패치 인덱스 재구축
npm run verify:live -- --sha <SHA> --server live|test --patch-id <ID>
```

## Do Not Scan / Do Not Edit

- `node_modules/`, `.git/`, `dist/`, `.astro/`, `.wrangler/`, `coverage/` — 캐시·산출물
- `data/raw/`, `data/patches/` — 대용량 JSON·원문 (스크립트로만 접근)
- `public/*.png` 등 바이너리/미디어
- `.env`, `.env.*` — 비밀값(`.env.example`만 참조)
- `package-lock.json` — lockfile, `npm install`으로만 갱신
- `src/lib/csp-hashes.ts` — 빌드 산출물, `scripts/sync-csp.ts`가 재생성 (직접 수정 금지)

## Key Conventions & Gotchas

- **CSP 단일 출처**: `src/lib/csp.ts`의 `buildContentSecurityPolicy(hashes)` 1곳. `public/_headers`, `dist/_headers`, `src/lib/csp-hashes.ts`는 `scripts/sync-csp.ts`로 동기화하고 `tests/worker.test.ts`가 조건부 검사. `script-src`에 `'unsafe-inline'` 없음(해시).
- **stale `dist/_headers` 주의**: 예전 빌드 잔재가 있으면 `tests/worker.test.ts`가 실패함 → `npm run build` 후 `npm test` 재실행.
- **npm audit 게이트**: `.github/workflows/security-audit.yml`이 PR(main)·`package.json`/`package-lock.json` push·월 03:23 UTC 스케줄에서 `npm audit --omit=dev --audit-level=high` + `npm audit --audit-level=high` 실행. `overrides`에 `css-what ^8.1.0`, `parse5 ^8.1.1` 유지(해소 완료).
- **Node 24** 고정 (모든 워크플로 `node-version: 24`). `cheerio`·`happy-dom`은 devDependencies.
- **환경 변수** (`.env.example`): `LLM_PROVIDER=gemini`, `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-4-hydrogen`, `GEMINI_FALLBACK_MODELS`, `GEMINI_LITE_MODEL`, `GEMINI_SHORT_NOTICE_MAX_CHARS=12000`, `GEMINI_OVERLOAD_BASE_DELAY_MS=15000`, `GEMINI_OVERLOAD_MAX_RETRIES=3`, `GEMINI_ENABLE_REFINEMENT=true`; OpenRouter 롤백(`OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OPENROUTER_FREE_ONLY`); `NEXON_OPEN_API_KEY`; `INGEST_CRAWL_PROXY_URL`; `INGEST_CF_MAX_DEFERRAL_HOURS=2`; `INGEST_MAINTENANCE_MAX_DEFERRAL_HOURS=6`; `INGEST_ALERT_WEBHOOK_URL`(주석 해제 시).
- **Worker Secret**: `GITHUB_DISPATCH_TOKEN` (`src/worker.ts` cron 디스패치, 누락 시 실패 전파). **GitHub Secrets**: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`(배포), `GEMINI_API_KEY`, `NEXON_OPEN_API_KEY`, `OPENROUTER_API_KEY`(수집·분석).
- **커밋 컨벤션**: Conventional Commits 스코프(`feat:`, `fix:`, `perf:`, `chore:`, `docs:`), 메시지 한글/영어 혼용(히스토리 기준).
- **배포 도메인**: `maplepatch.yunyun.page` (`wrangler.jsonc` routes `custom_domain: true`, `workers_dev: false`, `assets` binding `ASSETS` ← `./dist`, `compatibility_date: 2026-12-01`).
