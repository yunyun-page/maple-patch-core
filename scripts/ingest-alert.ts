import path from "node:path";
import { fileURLToPath } from "node:url";
import { redactProxySecrets } from "@/pipeline/fetcher";
import { DEFAULT_FETCH_TIMEOUT_MS } from "@/pipeline/nexonApi";

export const ALERT_LABEL = "ingest-alert";

export interface GitHubIssue {
  number: number;
  title: string;
  body?: string | null;
  html_url?: string;
  pull_request?: unknown;
}

export interface AlertPayload {
  server: "live" | "test";
  errorType: string;
  reason?: string;
  consecutiveCount?: number;
  firstAt?: string;
  elapsedMinutes?: number;
  message?: string;
  runId?: string;
  runUrl?: string;
}

export interface RunIngestAlertOptions {
  ingestStatus: string;
  alertNeeded: boolean;
  server: "live" | "test";
  errorType?: string;
  reason?: string;
  consecutiveCount?: number;
  firstAt?: string;
  elapsedMinutes?: number;
  message?: string;
  repo?: string;
  token?: string;
  runId?: string;
  serverUrl?: string;
  webhookUrl?: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface IngestAlertResult {
  action: "created" | "updated" | "closed" | "noop";
  issueNumbers: number[];
  webhookSent: boolean;
}

export function getServerMarker(server: "live" | "test"): string {
  return `<!-- ingest-alert:server=${server} -->`;
}

export function buildAlertIssueTitle(
  server: "live" | "test",
  errorType: string,
): string {
  const serverLabel = server === "test" ? "테섭(test)" : "본섭(live)";
  const typeLabel =
    errorType === "game_maintenance"
      ? "게임 점검/폴백 장기 지연"
      : errorType === "cloudflare_403"
        ? "Cloudflare 403 크롤링 차단 지속"
        : "패치 수집 오류";
  return `[ingest-alert][${server}] ${serverLabel} ${typeLabel}`;
}

function formatRunReference(runId?: string, runUrl?: string): string {
  if (runUrl && runId) return `[#${runId}](${runUrl})`;
  if (runUrl) return runUrl;
  if (runId) return `#${runId}`;
  return "-";
}

function formatErrorDetailsTable(payload: AlertPayload): string {
  const safeMessage = redactProxySecrets(payload.message ?? "-").replace(
    /\|/g,
    "\\|",
  );
  const rows: Array<[string, string]> = [
    ["서버", `\`${payload.server}\``],
    ["오류 유형", `\`${payload.errorType || "unknown"}\``],
    ["중단 사유", `\`${payload.reason || "cap_breach"}\``],
    [
      "연속 실패 횟수",
      payload.consecutiveCount !== undefined
        ? `${payload.consecutiveCount}회`
        : "-",
    ],
    ["최초 차단 시각", payload.firstAt ? `\`${payload.firstAt}\`` : "-"],
    [
      "누적 경과 시간",
      payload.elapsedMinutes !== undefined ? `${payload.elapsedMinutes}분` : "-",
    ],
    ["워크플로 실행", formatRunReference(payload.runId, payload.runUrl)],
    ["오류 메시지", safeMessage],
  ];
  return [
    "| 항목 | 내용 |",
    "|---|---|",
    ...rows.map(([k, v]) => `| **${k}** | ${v} |`),
  ].join("\n");
}

export function buildAlertIssueBody(payload: AlertPayload): string {
  return [
    getServerMarker(payload.server),
    `자동 패치 수집(\`${payload.server}\`)이 허용된 유예 한도를 초과했습니다.`,
    "",
    formatErrorDetailsTable(payload),
    "",
    "> 이후 스케줄 실행이 정상 복구되면 이 이슈는 자동으로 종료됩니다.",
  ].join("\n");
}

export function buildAlertUpdateComment(payload: AlertPayload): string {
  return [
    `자동 패치 수집(\`${payload.server}\`) 장애가 계속되고 있습니다.`,
    "",
    formatErrorDetailsTable(payload),
  ].join("\n");
}

export function buildRecoveryComment(params: {
  server: "live" | "test";
  runId?: string;
  runUrl?: string;
}): string {
  return [
    `✅ 자동 패치 수집(\`${params.server}\`)이 정상 복구되었습니다.`,
    "",
    `- 복구 실행: ${formatRunReference(params.runId, params.runUrl)}`,
    "- 이 알림 이슈를 자동으로 닫습니다.",
  ].join("\n");
}

export function findMatchingAlertIssues(
  issues: GitHubIssue[],
  server: "live" | "test",
): GitHubIssue[] {
  const marker = getServerMarker(server);
  const titlePrefix = `[ingest-alert][${server}]`;
  return issues.filter((issue) => {
    if (issue.pull_request) return false;
    const bodyMatch = typeof issue.body === "string" && issue.body.includes(marker);
    const titleMatch =
      typeof issue.title === "string" && issue.title.startsWith(titlePrefix);
    return bodyMatch || titleMatch;
  });
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
    "User-Agent": "maple-patch-core-ingest-alert",
  };
}

async function listOpenAlertIssues(params: {
  apiBaseUrl: string;
  repo: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<GitHubIssue[]> {
  const url = `${params.apiBaseUrl}/repos/${params.repo}/issues?state=open&labels=${encodeURIComponent(ALERT_LABEL)}&per_page=100`;
  const res = await params.fetchImpl(url, {
    headers: githubHeaders(params.token),
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`GitHub 이슈 목록 조회 실패 (${res.status})`);
  }
  const data = (await res.json()) as unknown;
  return Array.isArray(data) ? (data as GitHubIssue[]) : [];
}

async function sendWebhookNotification(params: {
  webhookUrl: string;
  payload: AlertPayload;
  issueNumber?: number;
  issueUrl?: string;
  fetchImpl: typeof fetch;
}): Promise<boolean> {
  const safeMessage = redactProxySecrets(params.payload.message ?? "");
  const body = {
    event: "ingest_alert",
    server: params.payload.server,
    errorType: params.payload.errorType,
    reason: params.payload.reason ?? "cap_breach",
    consecutiveCount: params.payload.consecutiveCount,
    firstAt: params.payload.firstAt,
    elapsedMinutes: params.payload.elapsedMinutes,
    runId: params.payload.runId,
    runUrl: params.payload.runUrl,
    issueNumber: params.issueNumber,
    issueUrl: params.issueUrl,
    message: safeMessage,
    text: `[ingest-alert][${params.payload.server}] ${params.payload.errorType}: ${safeMessage}`,
  };
  const res = await params.fetchImpl(params.webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`알림 웹훅 전송 실패 (${res.status})`);
  }
  return true;
}

export async function runIngestAlert(
  options: RunIngestAlertOptions,
): Promise<IngestAlertResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(
    /\/+$/,
    "",
  );
  const serverUrl = (options.serverUrl ?? "https://github.com").replace(
    /\/+$/,
    "",
  );
  const runUrl =
    options.repo && options.runId
      ? `${serverUrl}/${options.repo}/actions/runs/${options.runId}`
      : undefined;

  if (!options.alertNeeded && options.ingestStatus !== "ok") {
    return { action: "noop", issueNumbers: [], webhookSent: false };
  }

  if (!options.token || !options.repo) {
    console.warn(
      "[ingest-alert] GITHUB_TOKEN 또는 GITHUB_REPOSITORY가 설정되지 않아 GitHub Issue 알림을 건너뜁니다.",
    );
    return { action: "noop", issueNumbers: [], webhookSent: false };
  }

  const openIssues = await listOpenAlertIssues({
    apiBaseUrl,
    repo: options.repo,
    token: options.token,
    fetchImpl,
  });
  const matching = findMatchingAlertIssues(openIssues, options.server);

  if (options.alertNeeded) {
    const payload: AlertPayload = {
      server: options.server,
      errorType: options.errorType || "ingest_error",
      reason: options.reason,
      consecutiveCount: options.consecutiveCount,
      firstAt: options.firstAt,
      elapsedMinutes: options.elapsedMinutes,
      message: redactProxySecrets(options.message ?? ""),
      runId: options.runId,
      runUrl,
    };

    let action: "created" | "updated";
    let issueNumber: number;
    let issueUrl: string | undefined;

    if (matching.length > 0) {
      const existing = matching[0];
      issueNumber = existing.number;
      issueUrl = existing.html_url;
      const commentRes = await fetchImpl(
        `${apiBaseUrl}/repos/${options.repo}/issues/${issueNumber}/comments`,
        {
          method: "POST",
          headers: githubHeaders(options.token),
          body: JSON.stringify({ body: buildAlertUpdateComment(payload) }),
          signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
        },
      );
      if (!commentRes.ok) {
        throw new Error(
          `GitHub 알림 이슈(#${issueNumber}) 코멘트 추가 실패 (${commentRes.status})`,
        );
      }
      action = "updated";
      console.log(
        `[ingest-alert] 기존 알림 이슈 #${issueNumber} 업데이트 완료 (server=${options.server})`,
      );
    } else {
      const createRes = await fetchImpl(
        `${apiBaseUrl}/repos/${options.repo}/issues`,
        {
          method: "POST",
          headers: githubHeaders(options.token),
          body: JSON.stringify({
            title: buildAlertIssueTitle(options.server, payload.errorType),
            body: buildAlertIssueBody(payload),
            labels: [ALERT_LABEL],
          }),
          signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
        },
      );
      if (!createRes.ok) {
        throw new Error(`GitHub 알림 이슈 생성 실패 (${createRes.status})`);
      }
      const created = (await createRes.json()) as GitHubIssue;
      issueNumber = created.number;
      issueUrl = created.html_url;
      action = "created";
      console.log(
        `[ingest-alert] 새 알림 이슈 #${issueNumber} 생성 완료 (server=${options.server})`,
      );
    }

    let webhookSent = false;
    const webhookUrl = options.webhookUrl?.trim();
    if (webhookUrl) {
      webhookSent = await sendWebhookNotification({
        webhookUrl,
        payload,
        issueNumber,
        issueUrl,
        fetchImpl,
      });
      console.log(`[ingest-alert] 알림 웹훅 전송 완료 (server=${options.server})`);
    }

    return { action, issueNumbers: [issueNumber], webhookSent };
  }

  // Recovery path: ingestStatus === "ok"
  if (matching.length === 0) {
    return { action: "noop", issueNumbers: [], webhookSent: false };
  }

  const closedNumbers: number[] = [];
  const recoveryComment = buildRecoveryComment({
    server: options.server,
    runId: options.runId,
    runUrl,
  });

  for (const issue of matching) {
    const commentRes = await fetchImpl(
      `${apiBaseUrl}/repos/${options.repo}/issues/${issue.number}/comments`,
      {
        method: "POST",
        headers: githubHeaders(options.token),
        body: JSON.stringify({ body: recoveryComment }),
        signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
      },
    );
    if (!commentRes.ok) {
      throw new Error(
        `GitHub 알림 이슈(#${issue.number}) 복구 코멘트 추가 실패 (${commentRes.status})`,
      );
    }
    const closeRes = await fetchImpl(
      `${apiBaseUrl}/repos/${options.repo}/issues/${issue.number}`,
      {
        method: "PATCH",
        headers: githubHeaders(options.token),
        body: JSON.stringify({ state: "closed", state_reason: "completed" }),
        signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
      },
    );
    if (!closeRes.ok) {
      throw new Error(
        `GitHub 알림 이슈(#${issue.number}) 종료 실패 (${closeRes.status})`,
      );
    }
    closedNumbers.push(issue.number);
    console.log(
      `[ingest-alert] 복구 확인 — 알림 이슈 #${issue.number} 자동 종료 완료 (server=${options.server})`,
    );
  }

  return { action: "closed", issueNumbers: closedNumbers, webhookSent: false };
}

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

async function main() {
  const server =
    process.env.ALERT_SERVER === "test" || process.env.INPUT_SERVER === "test"
      ? "test"
      : "live";
  const ingestStatus = (process.env.INGEST_STATUS ?? "").trim();
  const alertNeeded = process.env.ALERT_NEEDED === "true";

  await runIngestAlert({
    ingestStatus,
    alertNeeded,
    server,
    errorType: process.env.ALERT_ERROR_TYPE?.trim() || undefined,
    reason: process.env.ALERT_REASON?.trim() || undefined,
    consecutiveCount: parseOptionalInt(process.env.ALERT_CONSECUTIVE_COUNT),
    firstAt: process.env.ALERT_FIRST_AT?.trim() || undefined,
    elapsedMinutes: parseOptionalInt(process.env.ALERT_ELAPSED_MINUTES),
    message: process.env.ALERT_MESSAGE?.trim() || undefined,
    repo: process.env.GITHUB_REPOSITORY?.trim() || undefined,
    token: process.env.GITHUB_TOKEN?.trim() || undefined,
    runId: process.env.GITHUB_RUN_ID?.trim() || undefined,
    serverUrl: process.env.GITHUB_SERVER_URL?.trim() || undefined,
    webhookUrl: process.env.INGEST_ALERT_WEBHOOK_URL?.trim() || undefined,
  });
}

const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    const safeMsg = redactProxySecrets(
      err instanceof Error ? err.message : String(err),
    );
    console.error("[ingest-alert] 오류:", safeMsg);
    process.exit(1);
  });
}
