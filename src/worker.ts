import { CONTENT_SECURITY_POLICY } from "./lib/csp";

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  GITHUB_DISPATCH_TOKEN?: string;
}

export interface ScheduledController {
  cron: string;
  scheduledTime: number;
  noRetry(): void;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_REPO = "yunyun-page/maple-patch-core";
const GITHUB_REF = "main";
const GITHUB_USER_AGENT = "maple-patch-core-worker";

const CRON_WORKFLOW_MAP: Record<string, string> = {
  "17,47 * * * *": "sync-live.yml",
  "7,37 * * * *": "sync-test.yml",
};

const ACTIVE_RUN_STATUSES = ["in_progress", "queued"] as const;

type ActiveRunCheckResult =
  | "none"
  | "active_in_progress"
  | "active_queued"
  | "error"
  | "skipped";

type DispatchOutcome =
  | "dispatched"
  | "skipped_active_run"
  | "missing_token"
  | "unknown_cron"
  | "active_check_failed"
  | "dispatch_failed"
  | "error";

/**
 * GITHUB_DISPATCH_TOKEN이 없으면 30분 주기 cron 디스패치가 6시간 스케줄 폴백으로
 * 조용히 퇴화하므로, 에러 로그를 남긴 뒤 예외를 전파해 Cron 실행을 실패로 표시합니다.
 */
export class MissingDispatchTokenError extends Error {
  constructor(workflow: string) {
    super(
      `GITHUB_DISPATCH_TOKEN이 설정되지 않아 ${workflow} 디스패치를 수행할 수 없습니다. 30분 주기 동기화가 6시간 폴백 스케줄로 퇴화합니다.`,
    );
    this.name = "MissingDispatchTokenError";
  }
}

interface CronDispatchLog {
  event: "cron_dispatch";
  cron: string;
  workflow: string | null;
  activeRunCheck: ActiveRunCheckResult;
  activeRunStatus: number | null;
  dispatchStatus: number | null;
  outcome: DispatchOutcome;
  error?: string;
}

function logCronDispatch(
  level: "log" | "warn" | "error",
  entry: CronDispatchLog,
): void {
  console[level](JSON.stringify(entry));
}

function buildGitHubHeaders(token: string, withJsonBody = false): HeadersInit {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": GITHUB_USER_AGENT,
  };
  if (withJsonBody) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}

async function handleScheduled(
  controller: ScheduledController,
  env: Env,
): Promise<void> {
  const cron = controller.cron;
  const workflow = CRON_WORKFLOW_MAP[cron] ?? null;

  if (!workflow) {
    logCronDispatch("warn", {
      event: "cron_dispatch",
      cron,
      workflow: null,
      activeRunCheck: "skipped",
      activeRunStatus: null,
      dispatchStatus: null,
      outcome: "unknown_cron",
    });
    return;
  }

  const token = env.GITHUB_DISPATCH_TOKEN?.trim();
  if (!token) {
    logCronDispatch("error", {
      event: "cron_dispatch",
      cron,
      workflow,
      activeRunCheck: "skipped",
      activeRunStatus: null,
      dispatchStatus: null,
      outcome: "missing_token",
    });
    throw new MissingDispatchTokenError(workflow);
  }

  let lastActiveRunStatus: number | null = null;

  for (const status of ACTIVE_RUN_STATUSES) {
    const runsUrl = `${GITHUB_API_BASE}/repos/${GITHUB_REPO}/actions/workflows/${encodeURIComponent(workflow)}/runs?status=${status}&per_page=1`;
    const runsRes = await fetch(runsUrl, {
      method: "GET",
      headers: buildGitHubHeaders(token),
    });
    lastActiveRunStatus = runsRes.status;

    if (!runsRes.ok) {
      await runsRes.text().catch(() => "");
      logCronDispatch("error", {
        event: "cron_dispatch",
        cron,
        workflow,
        activeRunCheck: "error",
        activeRunStatus: runsRes.status,
        dispatchStatus: null,
        outcome: "active_check_failed",
      });
      return;
    }

    let payload: { total_count?: unknown; workflow_runs?: unknown };
    try {
      payload = (await runsRes.json()) as {
        total_count?: unknown;
        workflow_runs?: unknown;
      };
    } catch (err) {
      logCronDispatch("error", {
        event: "cron_dispatch",
        cron,
        workflow,
        activeRunCheck: "error",
        activeRunStatus: runsRes.status,
        dispatchStatus: null,
        outcome: "active_check_failed",
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const activeCount =
      typeof payload?.total_count === "number"
        ? payload.total_count
        : Array.isArray(payload?.workflow_runs)
          ? payload.workflow_runs.length
          : 0;

    if (activeCount > 0) {
      logCronDispatch("log", {
        event: "cron_dispatch",
        cron,
        workflow,
        activeRunCheck:
          status === "in_progress" ? "active_in_progress" : "active_queued",
        activeRunStatus: runsRes.status,
        dispatchStatus: null,
        outcome: "skipped_active_run",
      });
      return;
    }
  }

  const dispatchUrl = `${GITHUB_API_BASE}/repos/${GITHUB_REPO}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  const dispatchRes = await fetch(dispatchUrl, {
    method: "POST",
    headers: buildGitHubHeaders(token, true),
    body: JSON.stringify({ ref: GITHUB_REF }),
  });

  if (!dispatchRes.ok) {
    await dispatchRes.text().catch(() => "");
    logCronDispatch("error", {
      event: "cron_dispatch",
      cron,
      workflow,
      activeRunCheck: "none",
      activeRunStatus: lastActiveRunStatus,
      dispatchStatus: dispatchRes.status,
      outcome: "dispatch_failed",
    });
    return;
  }

  logCronDispatch("log", {
    event: "cron_dispatch",
    cron,
    workflow,
    activeRunCheck: "none",
    activeRunStatus: lastActiveRunStatus,
    dispatchStatus: dispatchRes.status,
    outcome: "dispatched",
  });
}

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  headers.set(
    "Strict-Transport-Security",
    "max-age=15552000; includeSubDomains",
  );
  headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonError(message: string, status: number): Response {
  return Response.json(
    { error: message },
    {
      status,
      headers: { "Cache-Control": "no-store" },
    },
  );
}

async function handleWorkerFetch(
  request: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/version.json" && request.method === "GET") {
    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    return withSecurityHeaders(
      new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers,
      }),
    );
  }

  const assetRes = await env.ASSETS.fetch(request);
  // 해시 파일명(_astro/*)과 빌드 버전 경로(patch-data/*)는 배포 시 URL이 바뀌므로 장기 불변 캐시 적용.
  // 단, 404 등 실패 응답까지 immutable로 캐시하면 누락된 상세 JSON이 영구 캐시되므로 성공 응답에만 적용합니다.
  const isBuildScopedAsset =
    url.pathname.startsWith("/_astro/") ||
    url.pathname.startsWith("/patch-data/");
  if (isBuildScopedAsset && assetRes.ok) {
    const headers = new Headers(assetRes.headers);
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    return withSecurityHeaders(
      new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      }),
    );
  }
  if (url.pathname.startsWith("/patch-data/") && !assetRes.ok) {
    const headers = new Headers(assetRes.headers);
    headers.set("Cache-Control", "no-store");
    return withSecurityHeaders(
      new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      }),
    );
  }
  // HTML 문서는 배포 직후 최신 패치 내용을 즉시 반영하도록 캐시 금지
  if ((assetRes.headers.get("Content-Type") ?? "").includes("text/html")) {
    const headers = new Headers(assetRes.headers);
    headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    return withSecurityHeaders(
      new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      }),
    );
  }
  return withSecurityHeaders(assetRes);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleWorkerFetch(request, env);
    } catch (err) {
      console.error("[worker] unhandled fetch error:", err);
      const errorResponse = jsonError("service unavailable", 503);
      try {
        return withSecurityHeaders(errorResponse);
      } catch {
        return errorResponse;
      }
    }
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    _ctx?: ExecutionContext,
  ): Promise<void> {
    try {
      await handleScheduled(controller, env);
    } catch (err) {
      if (err instanceof MissingDispatchTokenError) {
        // 토큰 누락은 재시도해도 해결되지 않으므로 재시도를 막고 실패를 그대로 전파합니다.
        controller.noRetry();
        throw err;
      }
      logCronDispatch("error", {
        event: "cron_dispatch",
        cron: controller.cron,
        workflow: CRON_WORKFLOW_MAP[controller.cron] ?? null,
        activeRunCheck: "error",
        activeRunStatus: null,
        dispatchStatus: null,
        outcome: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
};
