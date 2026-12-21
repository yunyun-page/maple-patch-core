import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sortPatchIndexEntries } from "@/lib/patchIndex";
import { PatchIndexSchema, type PatchIndexEntry } from "@/lib/schema";
import { evaluateLiveVerification } from "@/lib/verifyLive";

const execFileAsync = promisify(execFile);

export interface VerifyArgs {
  baseUrl: string;
  expectedSha: string;
  indexPath: string;
  server?: "live" | "test";
  patchId?: string;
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
  };
}

async function fetchText(url: string): Promise<{ status: number; text: string }> {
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
 * 판정할 수 없으면 null을 반환하고 내용 검사로 대체합니다.
 */
export async function buildIdCoversExpectedSha(
  expectedSha: string,
  buildId: string | null,
): Promise<boolean | null> {
  if (!buildId || !expectedSha) return null;
  if (!isValidCommitSha(expectedSha) || !isValidCommitSha(buildId)) {
    return null;
  }
  if (buildId === expectedSha) return true;
  try {
    await execFileAsync("git", ["fetch", "--no-tags", "origin", "main"], {
      timeout: 30_000,
    });
    await execFileAsync(
      "git",
      ["merge-base", "--is-ancestor", "--", expectedSha, buildId],
      { timeout: 15_000 },
    );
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

  console.log(
    `[verify-live] base=${args.baseUrl} expectedSha=${args.expectedSha.slice(0, 12)} target=${target.id} (v${target.version}, ${target.server})`,
  );

  // 다른 워크플로의 배포가 진행 중일 수 있어, 명백히 오래된 빌드/미반영일 때만 잠깐 재시도합니다.
  const maxAttempts = 3;
  let buildId: string | null = null;
  let errors: string[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const versionRes = await fetchText(`${args.baseUrl}/version.json`);
    buildId = parseBuildIdFromVersionJson(versionRes.text);

    const covers = await buildIdCoversExpectedSha(args.expectedSha, buildId);
    if (buildId && buildId !== args.expectedSha) {
      console.log(
        covers === true
          ? `[verify-live] 라이브 buildId(${buildId.slice(0, 12)})가 기대 커밋보다 최신입니다. (다른 워크플로 배포 선행)`
          : covers === false
            ? `[verify-live] 라이브 buildId(${buildId.slice(0, 12)})가 기대 커밋보다 오래됐습니다.`
            : `[verify-live] 라이브 buildId(${buildId.slice(0, 12)})가 기대 커밋과 다릅니다. 조상 판정 불가로 내용 검사를 우선합니다.`,
      );
    }

    const patchRes = await fetchText(
      `${args.baseUrl}/patches/${encodeURIComponent(target.id)}/`,
    );

    errors = evaluateLiveVerification({
      expectedSha: args.expectedSha,
      buildId,
      buildIdCoversExpected: covers,
      server: target.server,
      targetPatchId: target.id,
      targetVersion: target.version,
      targetTitle: target.title,
      patchPageStatus: patchRes.status,
      patchPageHtml: patchRes.text,
    });

    const retryable =
      covers === false || patchRes.status !== 200;
    if (errors.length === 0 || !retryable || attempt === maxAttempts) {
      break;
    }
    console.log(
      `[verify-live] 아직 반영 전으로 보입니다. ${attempt}/${maxAttempts}회차 실패, 15초 후 재확인합니다.`,
    );
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }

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
