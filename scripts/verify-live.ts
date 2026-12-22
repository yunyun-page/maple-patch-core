import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sortPatchIndexEntries } from "@/lib/patchIndex";
import { PatchIndexSchema, type PatchIndexEntry } from "@/lib/schema";
import { evaluateLiveVerification } from "@/lib/verifyLive";

const execFileAsync = promisify(execFile);

export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_INTERVAL_SECONDS = 15;

export interface VerifyArgs {
  baseUrl: string;
  expectedSha: string;
  indexPath: string;
  server?: "live" | "test";
  patchId?: string;
  maxAttempts: number;
  intervalSeconds: number;
}

function parsePositiveIntArg(
  map: Map<string, string | boolean>,
  key: string,
  fallback: number,
): number {
  if (!map.has(key)) return fallback;
  const raw = map.get(key);
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    throw new Error(`--${key}는 1 이상의 정수여야 합니다: ${String(raw)}`);
  }
  const parsed = Number(raw.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`--${key}는 1 이상의 정수여야 합니다: ${raw}`);
  }
  return parsed;
}

function parsePositiveNumberArg(
  map: Map<string, string | boolean>,
  key: string,
  fallback: number,
): number {
  if (!map.has(key)) return fallback;
  const raw = map.get(key);
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(`--${key}는 0보다 큰 숫자여야 합니다: ${String(raw)}`);
  }
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`--${key}는 0보다 큰 숫자여야 합니다: ${raw}`);
  }
  return parsed;
}

export function parseVerifyArgs(argv: string[]): VerifyArgs {
  const map = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      map.set(key, true);
    } else {
      map.set(key, next);
      i++;
    }
  }
  const str = (key: string): string | undefined => {
    const value = map.get(key);
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  const serverRaw = str("server");
  const server =
    serverRaw === "live" || serverRaw === "test" ? serverRaw : undefined;
  if (serverRaw !== undefined && !server) {
    throw new Error(`--server는 live 또는 test여야 합니다: ${serverRaw}`);
  }
  return {
    baseUrl: (str("base-url") ?? "https://maplepatch.yunyun.page").replace(/\/$/, ""),
    expectedSha: str("sha") ?? process.env.EXPECTED_SHA ?? "",
    indexPath: str("index") ?? "data/patches/index.json",
    server,
    patchId: str("patch-id"),
    maxAttempts: parsePositiveIntArg(map, "max-attempts", DEFAULT_MAX_ATTEMPTS),
    intervalSeconds: parsePositiveNumberArg(
      map,
      "interval-seconds",
      DEFAULT_INTERVAL_SECONDS,
    ),
  };
}

export interface FetchTextResult {
  status: number;
  text: string;
}

export type TextFetcher = (url: string) => Promise<FetchTextResult>;

export type GitCommandRunner = (
  args: string[],
  options: { timeout: number },
) => Promise<unknown>;

export interface BuildIdAncestryOptions {
  runGit?: GitCommandRunner;
  fetchedBuildIds?: Set<string>;
}

const defaultGitRunner: GitCommandRunner = (args, options) =>
  execFileAsync("git", args, options);

async function fetchText(url: string): Promise<FetchTextResult> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  return { status: res.status, text: await res.text() };
}

const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
// Date.now() 등 타임스탬프 폴백(10~14자리 숫자)은 커밋 SHA가 아니므로 git 호출 전 제외합니다.
const NUMERIC_TIMESTAMP_RE = /^\d{10,14}$/;

export function isValidCommitSha(value: string): boolean {
  return COMMIT_SHA_RE.test(value) && !NUMERIC_TIMESTAMP_RE.test(value);
}

export function parseBuildIdFromVersionJson(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      !("buildId" in parsed)
    ) {
      return null;
    }
    const raw = (parsed as { buildId?: unknown }).buildId;
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * 라이브 buildId가 기대 커밋을 포함(동일하거나 후손)하는지 git 이력으로 판정합니다.
 * 로컬 이력을 먼저 확인하고, 커밋 객체가 없을 때(exit 128)에만 buildId당 최대 1회 fetch합니다.
 * 판정할 수 없으면 null을 반환하고 내용 검사로 대체합니다.
 */
export async function buildIdCoversExpectedSha(
  expectedSha: string,
  buildId: string | null,
  options: BuildIdAncestryOptions = {},
): Promise<boolean | null> {
  if (!buildId || !expectedSha) return null;
  if (!isValidCommitSha(expectedSha) || !isValidCommitSha(buildId)) {
    return null;
  }
  if (buildId === expectedSha) return true;

  const runGit = options.runGit ?? defaultGitRunner;
  const fetchedBuildIds = options.fetchedBuildIds;

  try {
    await runGit(["merge-base", "--is-ancestor", "--", expectedSha, buildId], {
      timeout: 15_000,
    });
    return true;
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    // merge-base가 exit 1이면 buildId가 기대 커밋의 조상이 아닙니다(오래된 빌드).
    if (code === 1) return false;
    if (code !== 128) {
      console.warn(
        `[verify-live] buildId 조상 판정 실패(${String(err)}) — 내용 검사만으로 판단합니다.`,
      );
      return null;
    }
  }

  if (fetchedBuildIds?.has(buildId)) {
    console.warn(
      `[verify-live] buildId(${buildId.slice(0, 12)}) 커밋을 로컬에서 찾지 못했습니다(이미 fetch 시도함) — 내용 검사만으로 판단합니다.`,
    );
    return null;
  }

  fetchedBuildIds?.add(buildId);
  try {
    await runGit(["fetch", "--no-tags", "origin", "main"], {
      timeout: 30_000,
    });
  } catch (err) {
    console.warn(
      `[verify-live] buildId 조상 판정용 git fetch 실패(${String(err)}) — 내용 검사만으로 판단합니다.`,
    );
    return null;
  }

  try {
    await runGit(["merge-base", "--is-ancestor", "--", expectedSha, buildId], {
      timeout: 15_000,
    });
    return true;
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    // merge-base가 exit 1이면 buildId가 기대 커밋의 조상이 아닙니다(오래된 빌드).
    if (code === 1) return false;
    console.warn(
      `[verify-live] buildId 조상 판정 실패(${String(err)}) — 내용 검사만으로 판단합니다.`,
    );
    return null;
  }
}

export interface VerifyLiveTargetOptions {
  baseUrl: string;
  expectedSha: string;
  target: Pick<PatchIndexEntry, "id" | "version" | "server" | "title">;
  maxAttempts?: number;
  retryDelayMs?: number;
  fetchText?: TextFetcher;
  runGit?: GitCommandRunner;
  sleep?: (ms: number) => Promise<void>;
}

export interface VerifyLiveTargetResult {
  buildId: string | null;
  errors: string[];
  attempts: number;
}

export async function verifyLiveTarget(
  options: VerifyLiveTargetOptions,
): Promise<VerifyLiveTargetResult> {
  const {
    baseUrl,
    expectedSha,
    target,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    retryDelayMs = DEFAULT_INTERVAL_SECONDS * 1000,
    fetchText: fetchUrl = fetchText,
    runGit = defaultGitRunner,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = options;

  const versionUrl = `${baseUrl}/version.json`;
  const patchUrl = `${baseUrl}/patches/${encodeURIComponent(target.id)}/`;
  const fetchedBuildIds = new Set<string>();

  let buildId: string | null = null;
  let errors: string[] = [];
  let attempts = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attempts = attempt;
    const [versionRes, patchRes] = await Promise.all([
      fetchUrl(versionUrl),
      fetchUrl(patchUrl),
    ]);

    buildId = parseBuildIdFromVersionJson(versionRes.text);

    const covers = await buildIdCoversExpectedSha(expectedSha, buildId, {
      runGit,
      fetchedBuildIds,
    });
    if (buildId && buildId !== expectedSha) {
      console.log(
        covers === true
          ? `[verify-live] 라이브 buildId(${buildId.slice(0, 12)})가 기대 커밋보다 최신입니다. (다른 워크플로 배포 선행)`
          : covers === false
            ? `[verify-live] 라이브 buildId(${buildId.slice(0, 12)})가 기대 커밋보다 오래됐습니다.`
            : `[verify-live] 라이브 buildId(${buildId.slice(0, 12)})가 기대 커밋과 다릅니다. 조상 판정 불가로 내용 검사를 우선합니다.`,
      );
    }

    errors = evaluateLiveVerification({
      expectedSha,
      buildId,
      buildIdCoversExpected: covers,
      server: target.server,
      targetPatchId: target.id,
      targetVersion: target.version,
      targetTitle: target.title,
      patchPageStatus: patchRes.status,
      patchPageHtml: patchRes.text,
    });

    const retryable = covers !== true || patchRes.status !== 200;
    if (errors.length === 0 || !retryable || attempt === maxAttempts) {
      break;
    }
    console.log(
      `[verify-live] 아직 반영 전으로 보입니다. ${attempt}/${maxAttempts}회차 실패, ${retryDelayMs / 1000}초 후 재확인합니다.`,
    );
    await sleep(retryDelayMs);
  }

  return { buildId, errors, attempts };
}

function selectTargetEntry(
  index: PatchIndexEntry[],
  args: VerifyArgs,
): PatchIndexEntry {
  if (args.patchId) {
    const byId = index.find((entry) => entry.id === args.patchId);
    if (!byId) {
      throw new Error(
        `인덱스에서 대상 패치를 찾지 못했습니다: ${args.patchId}`,
      );
    }
    if (args.server && byId.server !== args.server) {
      throw new Error(
        `대상 패치(${byId.id})의 서버가 --server ${args.server}와 일치하지 않습니다.`,
      );
    }
    return byId;
  }
  if (args.server) {
    const latestForServer = index.find(
      (entry) => entry.server === args.server,
    );
    if (!latestForServer) {
      throw new Error(
        `인덱스에 ${args.server} 서버 패치가 없습니다: ${args.indexPath}`,
      );
    }
    return latestForServer;
  }
  const latest = index[0];
  if (!latest) {
    throw new Error(`패치 인덱스가 비어 있습니다: ${args.indexPath}`);
  }
  return latest;
}

async function main(): Promise<void> {
  const args = parseVerifyArgs(process.argv.slice(2));
  if (!args.expectedSha) {
    throw new Error("배포 커밋 SHA가 필요합니다: --sha <SHA> 또는 EXPECTED_SHA 환경변수");
  }

  const indexPath = path.resolve(process.cwd(), args.indexPath);
  const index = sortPatchIndexEntries(
    PatchIndexSchema.parse(
      JSON.parse(await readFile(indexPath, "utf-8")) as unknown,
    ),
  );
  const target = selectTargetEntry(index, args);

  const maxWaitSeconds = (args.maxAttempts - 1) * args.intervalSeconds;
  console.log(
    `[verify-live] base=${args.baseUrl} expectedSha=${args.expectedSha.slice(0, 12)} target=${target.id} (v${target.version}, ${target.server}) maxAttempts=${args.maxAttempts} interval=${args.intervalSeconds}s (maxWait=${maxWaitSeconds}s)`,
  );

  // 다른 워크플로의 배포가 진행 중일 수 있어, 기대 커밋 커버가 확인되지 않거나 페이지가 미반영일 때 재시도합니다.
  const { buildId, errors } = await verifyLiveTarget({
    baseUrl: args.baseUrl,
    expectedSha: args.expectedSha,
    target,
    maxAttempts: args.maxAttempts,
    retryDelayMs: args.intervalSeconds * 1000,
  });

  if (errors.length > 0) {
    for (const error of errors) {
      console.error(`[verify-live] 불일치: ${error}`);
    }
    process.exit(1);
  }

  console.log(
    `[verify-live] 통과: buildId=${buildId?.slice(0, 12)} target=${target.id} (v${target.version}, ${target.server})`,
  );
}

const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    console.error("[verify-live] 오류:", err);
    process.exit(1);
  });
}
