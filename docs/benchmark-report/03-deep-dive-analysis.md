# 03. Deep Dive Analysis — 색인 (현재 프로젝트 vs 외부 레퍼런스 6대 축)

분량 관계로 대상별 하위 파일로 분할 저장했습니다. 각 파일은 **6대 축**(기능 완성도·엣지 케이스 / UX·UI·인터랙션 / 아키텍처·코드베이스 / 성능·최적화 / 안정성·보안·운영 / 실사용자 피드백·이탈 트리거) 기준으로 현재 프로젝트와 1:1 대조합니다.

| 파일 | 대상 | 핵심 발견 요약 |
|---|---|---|
| [03a-direct-competitors-deep-dive.md](./03a-direct-competitors-deep-dive.md) | 된다·휴메·메애기·너의패치노트·인벤/만렙노트 요약 | 된다의 "다가오는 일정·주목 배지·RSS·같은 업데이트 그룹핑", 휴메의 "공백기 비교·내 직업 이력", 메애기의 "결정론 diff·정량 배지", 너의패치노트의 "전후 수치 검증 954건" 대비 현재 프로젝트의 우위(persona 정밀도·검증 계층)와 공백(RSS·기간 비교·미래 일정·히스토리 검색) 확인 |
| [03b-opensource-architecture-deep-dive.md](./03b-opensource-architecture-deep-dive.md) | Pagefind·llm-release-action·releasesmith·changeweave·MapleDpm·기타 | Pagefind 청크 lazy 인덱스(10k 페이지 300kB)가 전 아카이브 검색 확장의 정답. llm-release-action의 멀티 오디언스(user_benefit)는 기존 `PersonaImpact.reason` 필드로 즉시 해소 가능. releasesmith의 완전 오프라인 모드는 LLM 전면 장애 대응의 Gap으로 확인 |
| [03c-ux-briefing-patterns-deep-dive.md](./03c-ux-briefing-patterns-deep-dive.md) | Axios Smart Brevity·NNG·TLDR·Wowhead·딜표 생태계 | 26초/17ms/350단어 이탈/79% 스캔/+124% 등 정량 근거로 본 현재 요약 규격의 정합성 확인. 최대 UX Gap = persona reason("왜 나에게 중요한가") 미노출, 배지 과밀(F-pattern 위험), RSS 부재, Today 뷰 부재, 밸런스 카드 기준 라벨 부재 |
| [03d-failure-cases-and-feedback-deep-dive.md](./03d-failure-cases-and-feedback-deep-dive.md) | Artifact·Surrender at 20·SmartNews·Baekdal 논문·경쟁자 불만 Top 5 | 포커스 희석·원문 경험 방치·AI 품질 무감지 저하·수작업 번아웃 4대 안티패턴 확정. 실사용자 이탈은 "요약(된다)→정리(인벤)→수치(딜표)" 3분할 워크플로우로 갈리며, 이를 한 곳에서 흡수하는 것이 포지셔닝 전략 |

## 6대 축 교차 요약표

| 축 | 현재 프로젝트의 강점 | 현재 프로젝트의 Gap | 벤치마크 출처 |
|---|---|---|---|
| 1. 기능 완성도 | baseScore 루브릭·persona 가산 랭킹·사후 수정 Diff·BM 비용 추출·마이너 수정 반영(updatedAt) | 기간 비교 뷰·미래 일정 추출·RSS·전 아카이브 검색·오늘/이번 주 뷰 | 휴메, 된다, Wowhead, Pagefind, patchnotes |
| 2. UX/UI | 카드 그리드/분할·모달 5슬롯·키보드·초성 검색·다크모드·noscript·skip link·WCAG 주석 | persona reason 미노출(Why-it-matters), 배지 과밀, 로딩 Suspense fallback null | Axios, NNG, BP 증언 |
| 3. 아키텍처 | 스키마 단일 출처·algorithms 순수 분리·CSP 단일 출처·무인 cron 파이프라인 | AxiosPatchFeed 59KB 단일 컴포넌트 결합도, 오프라인(무LLM) 폴백 부재 | releasesmith, changeweave |
| 4. 성능 | immutable buildId 캐시·lazy 모달·deferred 검색 인덱스 | 아카이브 확장 시 검색 비용 선형 증가(현재 구조), Suspense fallback null | Pagefind(청크 lazy) |
| 5. 안정성·운영 | validator 결정론 보정·active-run 방지·ingest-alert Issue·MissingDispatchToken 전파 | Pass2 생략·폴백 발생률 등 품질 메트릭 미시각화, E2E 테스트 부재 | Artifact(품질 무감지), llm-release-action(usage 출력) |
| 6. 사용자 피드백 | (신생·직접 피드백 축적 전) | 실사용자 워크플로우가 요약→정리→수치 3분할로 갈라짐 — 흡수 전략 필요 | 인벤·딜표·op.gg 포럼·GameFAQS |
