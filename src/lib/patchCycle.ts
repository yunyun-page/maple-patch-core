import type { PatchIndexEntry } from "./schema";

export type PatchLifecycleStatus = "active" | "live_standing" | "ended";

export interface PatchLifecycleInfo {
  status: PatchLifecycleStatus;
  badgeLabel: string;
  startDate: string;
  endDate: string | null;
  periodLabel: string;
  isCurrentMainWeek: boolean;
}

export function formatDotDate(iso: string): string {
  return iso.replace(/-/g, ".");
}

export function subtractOneIsoDay(iso: string): string {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return iso;
  const dt = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - 1),
  );
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * 발행일 내림차순 → 동일 발행일이면 본섭(live) 우선 → ID 오름차순으로 정렬합니다.
 * 새 테섭 메인 패치가 올라온 주간에는 테섭이 1순위(메인 페이지)가 되며,
 * 차주 본섭 정식 패치가 올라오면 즉시 본섭으로 넘어갑니다.
 */
export function comparePatchRecency(
  a: Pick<PatchIndexEntry, "id" | "server" | "publishedAt">,
  b: Pick<PatchIndexEntry, "id" | "server" | "publishedAt">,
): number {
  const dateDiff = b.publishedAt.localeCompare(a.publishedAt);
  if (dateDiff !== 0) return dateDiff;
  if (a.server !== b.server) {
    return a.server === "live" ? -1 : 1;
  }
  return a.id.localeCompare(b.id);
}

/**
 * 현재 진행 중인 테스트월드 메인 패치 주간이 있는지 판별합니다.
 * 최신 테섭 발행일이 최신 본섭 발행일보다 뒤이고,
 * 공식 운영 종료일(periodEnd)이 지나지 않았을 때만 활성 상태로 봅니다.
 */
export function findActiveTestworldPatch(
  entries: PatchIndexEntry[],
  referenceDate?: string,
): PatchIndexEntry | null {
  const sorted = [...entries].sort(comparePatchRecency);
  const latestTest = sorted.find((e) => e.server === "test") ?? null;
  if (!latestTest) return null;
  const latestLive = sorted.find((e) => e.server === "live") ?? null;
  if (latestLive && latestTest.publishedAt <= latestLive.publishedAt) {
    return null;
  }
  if (
    referenceDate &&
    latestTest.periodEnd &&
    referenceDate > latestTest.periodEnd
  ) {
    return null;
  }
  return latestTest;
}

/**
 * 대상 본섭 패치에 대응하는 직전 테스트월드 패치를 찾습니다.
 * 직전 본섭 패치 발행일보다 엄격히 이후이면서 대상 본섭 발행일 이하(동일 날짜 포함)인
 * 최신 테섭 엔트리를 선택합니다. 테섭 공식 운영 종료일(periodEnd) 경과 여부는 무시합니다.
 */
export function findPrecedingTestworldPatch(params: {
  targetLivePatchId?: string;
  targetLivePublishedAt: string;
  existingEntries: PatchIndexEntry[];
}): PatchIndexEntry | null {
  const sorted = [...params.existingEntries].sort(comparePatchRecency);
  const priorLive =
    sorted.find(
      (entry) =>
        entry.server === "live" &&
        entry.id !== params.targetLivePatchId &&
        entry.publishedAt <= params.targetLivePublishedAt,
    ) ?? null;

  return (
    sorted.find(
      (entry) =>
        entry.server === "test" &&
        entry.publishedAt <= params.targetLivePublishedAt &&
        (!priorLive || entry.publishedAt > priorLive.publishedAt),
    ) ?? null
  );
}

/**
 * 테섭 메인 패치가 올라온 주간에는 이전 본섭 패치의 자동 갱신을 정지합니다.
 * 단, 새 본섭 정식 패치(publishedAt >= activeTest.publishedAt)가 올라오거나,
 * 테섭 공식 운영기간(periodEnd)이 종료되었거나, --force가 지정되면 정상 수집을 허용합니다.
 */
export function shouldPauseLiveSyncDuringTestWeek(params: {
  fetchedLivePatchId: string;
  fetchedLivePublishedAt: string;
  existingEntries: PatchIndexEntry[];
  force?: boolean;
  todayIso?: string;
}): {
  paused: boolean;
  activeTestPatch: PatchIndexEntry | null;
  reason?: string;
} {
  if (params.force) {
    return { paused: false, activeTestPatch: null };
  }
  const todayIso = params.todayIso ?? new Date().toISOString().slice(0, 10);
  const activeTest = findActiveTestworldPatch(params.existingEntries, todayIso);
  if (!activeTest) {
    return { paused: false, activeTestPatch: null };
  }
  if (params.fetchedLivePublishedAt < activeTest.publishedAt) {
    const periodText = activeTest.periodEnd
      ? `${activeTest.publishedAt}~${activeTest.periodEnd}`
      : activeTest.publishedAt;
    return {
      paused: true,
      activeTestPatch: activeTest,
      reason: `테섭 메인 패치 주간(${activeTest.id}, ${periodText}) 진행 중이므로 이전 본섭(${params.fetchedLivePatchId}, ${params.fetchedLivePublishedAt}) 자동 갱신을 정지합니다.`,
    };
  }
  return { paused: false, activeTestPatch: activeTest };
}

/**
 * 각 패치의 상태(진행 중 / 본섭 적용 중 / 종료)와 진행 기간 문자열을 계산합니다.
 */
export function resolvePatchLifecycle(
  patch: Pick<PatchIndexEntry, "id" | "server" | "publishedAt" | "periodEnd">,
  allEntries: PatchIndexEntry[],
  referenceDate?: string,
): PatchLifecycleInfo {
  const sorted = [...allEntries].sort(comparePatchRecency);
  const currentMainId = sorted[0]?.id ?? patch.id;
  const isCurrentMainWeek = patch.id === currentMainId;
  const startDate = patch.publishedAt;

  if (patch.server === "test") {
    const nextEntry = [...allEntries]
      .filter(
        (entry) =>
          entry.id !== patch.id &&
          ((entry.server === "live" && entry.publishedAt >= patch.publishedAt) ||
            (entry.server === "test" && entry.publishedAt > patch.publishedAt)),
      )
      .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt))[0];

    const endedByDate = Boolean(
      referenceDate && patch.periodEnd && referenceDate > patch.periodEnd,
    );

    if (nextEntry || endedByDate) {
      const endDate =
        patch.periodEnd ??
        (nextEntry
          ? nextEntry.publishedAt > patch.publishedAt
            ? subtractOneIsoDay(nextEntry.publishedAt)
            : nextEntry.publishedAt
          : null);
      return {
        status: "ended",
        badgeLabel: "테섭 종료",
        startDate,
        endDate,
        periodLabel: endDate
          ? `${formatDotDate(startDate)} ~ ${formatDotDate(endDate)}`
          : formatDotDate(startDate),
        isCurrentMainWeek,
      };
    }

    const officialEnd = patch.periodEnd ?? null;
    return {
      status: "active",
      badgeLabel: "테섭 진행 중",
      startDate,
      endDate: officialEnd,
      periodLabel: officialEnd
        ? `${formatDotDate(startDate)} ~ ${formatDotDate(officialEnd)}`
        : `${formatDotDate(startDate)} ~ 진행 중`,
      isCurrentMainWeek,
    };
  }

  // server === "live"
  const nextLive = [...allEntries]
    .filter(
      (entry) =>
        entry.server === "live" && entry.publishedAt > patch.publishedAt,
    )
    .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt))[0];

  if (nextLive) {
    const endDate = subtractOneIsoDay(nextLive.publishedAt);
    return {
      status: "ended",
      badgeLabel: "종료",
      startDate,
      endDate,
      periodLabel: `${formatDotDate(startDate)} ~ ${formatDotDate(endDate)}`,
      isCurrentMainWeek,
    };
  }

  const activeTest = findActiveTestworldPatch(allEntries, referenceDate);
  if (activeTest && activeTest.publishedAt > patch.publishedAt) {
    return {
      status: "live_standing",
      badgeLabel: "본섭 적용 중",
      startDate,
      endDate: null,
      periodLabel: `${formatDotDate(startDate)} ~ 차기 패치 전`,
      isCurrentMainWeek,
    };
  }

  return {
    status: "active",
    badgeLabel: "본섭 진행 중",
    startDate,
    endDate: null,
    periodLabel: `${formatDotDate(startDate)} ~ 진행 중`,
    isCurrentMainWeek,
  };
}
