import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import { extractLatestRevisionDate } from "../algorithms/revisions";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  extractNoticeIdFromUrl,
  extractVersionFromTitle,
  fetchUpdateNoticeDetail,
  isNexonMaintenanceError,
  listUpdateNotices,
  type NexonUpdateNoticeItem,
} from "./nexonApi";

export class GameMaintenanceError extends Error {
  readonly apiError: unknown;
  readonly fallbackError?: unknown;

  constructor(apiError: unknown, fallbackError?: unknown) {
    const fallbackMessage =
      fallbackError instanceof Error
        ? fallbackError.message
        : fallbackError !== undefined
          ? String(fallbackError)
          : "알 수 없는 오류";
    super(
      `Nexon Open API 점검 중(OPENAPI00010)이며 HTML 폴백도 실패했습니다: ${fallbackMessage}`,
    );
    this.name = "GameMaintenanceError";
    this.apiError = apiError;
    this.fallbackError = fallbackError;
  }
}

export function isGameMaintenanceError(
  err: unknown,
): err is GameMaintenanceError {
  return err instanceof GameMaintenanceError;
}

export class CloudflareBlockError extends Error {
  readonly status = 403;
  readonly url: string;
  readonly cfRay?: string;

  constructor(label: string, url: string, cfRay?: string) {
    super(
      `${label} (403): ${url} — Cloudflare WAF/IP 차단 응답 (GitHub Actions 해외 클라우드 IP 제한 또는 점검 중 보안 강화 가능성)`,
    );
    this.name = "CloudflareBlockError";
    this.url = url;
    this.cfRay = cfRay;
  }
}

export function isCloudflareBlockError(
  err: unknown,
): err is CloudflareBlockError {
  return err instanceof CloudflareBlockError;
}

function formatCrawlHttpError(label: string, res: Response, url: string): Error {
  const base = `${label} (${res.status}): ${url}`;
  if (res.status !== 403) {
    return new Error(base);
  }
  const isCloudflare =
    (res.headers.get("server") ?? "").toLowerCase().includes("cloudflare") ||
    res.headers.has("cf-ray");
  if (isCloudflare) {
    return new CloudflareBlockError(
      label,
      url,
      res.headers.get("cf-ray") ?? undefined,
    );
  }
  return new Error(`${base} — 접근 차단 응답 (403)`);
}

export type PreservedNoticeRef = { title: string; url: string };
export type LoadPreservedNoticesFn = (
  version: string,
) => Promise<PreservedNoticeRef[]>;

const LIVE_NON_PATCH_RE =
  /감사|보상\s*지급|당첨|선정|설문|점검\s*안내|오픈\s*안내|종료\s*안내|미리보기|사전\s*안내|쇼케이스/;

/**
 * 본섭 업데이트 공지 목록 중 실제 버전이 포함된 패치 공지만 선별합니다.
 * 상단 고정 비버전 공지, 미리보기·사전 안내·점검·보상 지급 등 비패치 공지는 제외합니다.
 */
export function isLivePatchNoticeTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return false;
  if (!extractVersionFromTitle(trimmed)) return false;
  if (LIVE_NON_PATCH_RE.test(trimmed)) return false;
  return true;
}

function normalizeNoticeUrl(url: string): string {
  try {
    const parsed = new URL(url.trim());
    parsed.pathname = parsed.pathname.replace(/\/+$/, "").toLowerCase();
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url.trim().replace(/\/+$/, "").toLowerCase();
  }
}

function getLiveNoticeSortId(notice: FetchedPatchNotice): number | null {
  if (
    typeof notice.noticeId === "number" &&
    Number.isSafeInteger(notice.noticeId) &&
    notice.noticeId > 0
  ) {
    return notice.noticeId;
  }
  return extractNoticeIdFromUrl(notice.sourceUrl);
}

function compareLiveSplitNotices(
  a: FetchedPatchNotice,
  b: FetchedPatchNotice,
): number {
  const idA = getLiveNoticeSortId(a);
  const idB = getLiveNoticeSortId(b);
  if (idA !== null && idB !== null && idA !== idB) {
    return idB - idA;
  }
  if (idA !== null && idB === null) return -1;
  if (idA === null && idB !== null) return 1;
  return a.sourceUrl.localeCompare(b.sourceUrl);
}

export function combineLiveSplitNotices(
  fetched: FetchedPatchNotice[],
  version: string,
): FetchedPatchNotice {
  const sorted = [...fetched].sort(compareLiveSplitNotices);
  const primary = sorted[0];
  const bodyText = sorted
    .map((notice) => `## ${notice.title}\n\n${notice.bodyText}`)
    .join("\n\n");
  const imageUrls = [...new Set(sorted.flatMap((notice) => notice.imageUrls))];
  const revisionNotes = [
    ...new Set(sorted.flatMap((notice) => notice.revisionNotes)),
  ];
  const publishedDates = sorted
    .map((notice) => notice.publishedAt)
    .filter((date): date is string => Boolean(date))
    .sort();
  const earliestPublishedAt = publishedDates[0];
  const latestRevisionDate = [
    ...sorted.map((notice) => notice.latestRevisionDate),
    ...publishedDates,
  ]
    .filter((date): date is string => Boolean(date))
    .sort()
    .at(-1);

  return {
    ...primary,
    title: `클라이언트 ${version} 업데이트 안내`,
    bodyText,
    imageUrls,
    revisionNotes,
    sha256: computeSha256(bodyText),
    sourceNotices: sorted.map(({ title, sourceUrl }) => ({
      title,
      url: sourceUrl,
    })),
    ...(earliestPublishedAt ? { publishedAt: earliestPublishedAt } : {}),
    ...(latestRevisionDate ? { latestRevisionDate } : {}),
  };
}

export type NoticeSource = "nexon-api" | "html-crawl" | "local-file";

export interface FetchedPatchNotice {
  sourceUrl: string;
  title: string;
  bodyText: string;
  revisionNotes: string[];
  imageUrls: string[];
  sha256: string;
  fetchedAt: string;
  publishedAt?: string;
  periodStart?: string;
  periodEnd?: string;
  latestRevisionDate?: string;
  noticeId?: number;
  source?: NoticeSource;
  sourceNotices?: Array<{ title: string; url: string }>;
}

export interface ParsePatchHtmlOptions {
  titleOverride?: string;
  publishedAt?: string;
  noticeId?: number;
  source?: NoticeSource;
}

const CRAWL_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ko-KR,ko;q=0.9",
};

const REVISION_NOTE_RE = /^\[?(수정|추가|변경|안내)/;
const DATED_REVISION_RE =
  /\(20\d{2}년\s*\d{1,2}월\s*\d{1,2}일(?:\([^)]*\))?[^)]*(?:수정|추가|변경)\)/;
const DATED_REVISION_SPLIT_RE =
  /(?<=\(20\d{2}년\s*\d{1,2}월\s*\d{1,2}일(?:\([^)]*\))?[^)]*(?:수정|추가|변경)\))\s*/;

export function extractRevisionNotes(rawText: string): string[] {
  const seen = new Set<string>();
  const results: string[] = [];

  const pushUnique = (entry: string) => {
    const cleaned = entry
      .replace(/^\|+\s*/, "")
      .replace(/\s*\|+$/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length <= 6 || /^[-:\s|]+$/.test(cleaned)) return;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      results.push(cleaned);
    }
  };

  for (const rawLine of rawText.split("\n")) {
    const line = rawLine.trim();
    if (!line || /^\|?\s*[-:\s|]+\s*\|?$/.test(line)) continue;

    if (DATED_REVISION_RE.test(line)) {
      const stripped = line.replace(/^\|+\s*/, "").replace(/\s*\|+$/, "").trim();
      const chunks = stripped.split(DATED_REVISION_SPLIT_RE);
      for (const chunk of chunks) {
        if (DATED_REVISION_RE.test(chunk)) {
          pushUnique(chunk);
        }
      }
      continue;
    }

    if (REVISION_NOTE_RE.test(line)) {
      pushUnique(line);
    }
  }

  return results;
}

const SKIPPED_TAG_NAMES = new Set(["script", "style", "noscript", "iframe"]);
const BLOCK_TAG_NAMES = new Set([
  "p",
  "div",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);
const TR_TAG_NAMES = new Set(["tr"]);
const CELL_TAG_NAMES = new Set(["th", "td"]);
const QS_INFO_WRAP_RE = /(?:^|\s)qs_info_wrap(?:\s|$)/;

function isElementNode(node: AnyNode): node is Element {
  return node.type === "tag" || node.type === "script" || node.type === "style";
}

function shouldSkipElement(node: Element): boolean {
  if (SKIPPED_TAG_NAMES.has(node.name)) return true;
  const className = node.attribs?.class;
  return Boolean(className && QS_INFO_WRAP_RE.test(className));
}

function collectPlainText(node: AnyNode, out: string[]): void {
  if (node.type === "text") {
    out.push(node.data);
    return;
  }
  if (node.type === "comment") {
    return;
  }
  if (isElementNode(node) && shouldSkipElement(node)) {
    return;
  }
  if ("children" in node && Array.isArray(node.children)) {
    for (const child of node.children) {
      collectPlainText(child, out);
    }
  }
}

function collectDescendantElements(
  parent: Element,
  tagNames: ReadonlySet<string>,
  out: Element[],
): void {
  for (const child of parent.children) {
    if (!isElementNode(child) || shouldSkipElement(child)) {
      continue;
    }
    if (tagNames.has(child.name)) {
      out.push(child);
    }
    if (child.children.length > 0) {
      collectDescendantElements(child, tagNames, out);
    }
  }
}

function tableNodeToMarkdown(tableEl: Element): string {
  const rows: string[][] = [];
  const trElements: Element[] = [];
  collectDescendantElements(tableEl, TR_TAG_NAMES, trElements);

  for (const tr of trElements) {
    const cellElements: Element[] = [];
    collectDescendantElements(tr, CELL_TAG_NAMES, cellElements);
    const cells: string[] = [];
    for (const cell of cellElements) {
      const parts: string[] = [];
      collectPlainText(cell, parts);
      const text = parts.join("").replace(/\s+/g, " ").trim();
      cells.push(text.replace(/\|/g, "\\|"));
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }

  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((r) => r.length));
  const padded = rows.map((r) => [
    ...r,
    ...Array(Math.max(0, colCount - r.length)).fill(""),
  ]);
  const header = `| ${padded[0].join(" | ")} |`;
  const sep = `| ${Array(colCount).fill("---").join(" | ")} |`;
  const body = padded.slice(1).map((r) => `| ${r.join(" | ")} |`);
  return ["", header, sep, ...body, ""].join("\n");
}

function walkPatchNodes(nodes: AnyNode[], out: string[]): void {
  for (const node of nodes) {
    if (node.type === "text") {
      out.push(node.data);
      continue;
    }
    if (node.type === "comment") {
      continue;
    }
    if (isElementNode(node)) {
      if (shouldSkipElement(node)) {
        continue;
      }
      const tag = node.name;
      if (tag === "table") {
        const md = tableNodeToMarkdown(node);
        out.push("\n", md, "\n");
        continue;
      }
      if (tag === "br") {
        out.push("\n");
        continue;
      }
      if (node.children.length > 0) {
        walkPatchNodes(node.children, out);
      }
      if (BLOCK_TAG_NAMES.has(tag)) {
        out.push("\n");
      }
      continue;
    }
    if ("children" in node && Array.isArray(node.children)) {
      walkPatchNodes(node.children, out);
    }
  }
}

function extractRootText(rootNodes: AnyNode[]): string {
  const out: string[] = [];
  for (const rootNode of rootNodes) {
    if ("children" in rootNode && Array.isArray(rootNode.children)) {
      walkPatchNodes(rootNode.children, out);
    } else if (rootNode.type === "text") {
      out.push(rootNode.data);
    }
  }
  return out.join("");
}

function resolveUrl(src: string, baseUrl: string): string {
  try {
    return new URL(src, baseUrl).toString();
  } catch {
    return src;
  }
}

export function computeSha256(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

/**
 * 게시판 헤더의 조회수는 열람할 때마다 늘어 본문 해시가 매 sync 달라집니다
 * (실측: 테섭 공지 조회수 50,481 → 50,689만 바뀌어 재분석이 트리거됨).
 * 본문 첫 날짜 줄 바로 앞의 숫자만 줄(조회수)을 제거해 해시를 안정화합니다.
 */
function stripTransientBoardMeta(text: string): string {
  const lines = text.split("\n");
  const dateIndex = lines.findIndex((line) =>
    /^\s*\d{4}\.\d{2}\.\d{2}\s*$/.test(line),
  );
  if (dateIndex < 0) return text;
  for (let i = dateIndex - 1; i >= 0; i--) {
    if (/^\s*$/.test(lines[i])) continue;
    if (/^\s*\d{1,3}(?:,\d{3})*\s*$/.test(lines[i])) {
      lines.splice(i, 1);
    }
    break;
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function parsePatchHtml(
  html: string,
  sourceUrl: string,
  options: ParsePatchHtmlOptions = {},
): FetchedPatchNotice {
  const $ = cheerio.load(html);
  $("script, style, noscript, iframe").remove();
  // 게시판 헤더(조회수·작성일·바로가기)를 본문에서 제거하기 전에 작성일(YYYY.MM.DD)을 먼저 추출합니다.
  // 실측 DOM: .contents_wrap > .qs_title + .qs_info_wrap(조회수/날짜) + .qs_text > .new_board_con
  const infoDateMatch = $(".qs_info_wrap")
    .text()
    .match(/(\d{4})\.(\d{2})\.(\d{2})/);
  const extractedPublishedAt = infoDateMatch
    ? `${infoDateMatch[1]}-${infoDateMatch[2]}-${infoDateMatch[3]}`
    : undefined;
  const publishedAt = options.publishedAt ?? extractedPublishedAt;
  $(".qs_info_wrap").remove();

  // 제목도 문서 순서가 아니라 우선순위 순으로 찾습니다 (.qs_title이 h1보다 뒤에 있어도 제목이 우선).
  let extractedTitle = "";
  for (const selector of [".qs_title", ".notice_title", ".board_title", "h1", "title"]) {
    extractedTitle = $(selector)
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim();
    if (extractedTitle) break;
  }
  const title =
    options.titleOverride?.trim() ||
    extractedTitle ||
    "메이플스토리 업데이트 공지";

  // 셀렉터 리스트의 .first()는 문서 순서 기준이라 조상(.contents_wrap)이 본문(.new_board_con)보다
  // 먼저 잡혀 헤더 메타가 섞입니다. 우선순위대로 하나씩 찾습니다.
  const rootSelectors = [
    ".new_board_con",
    ".se-contents",
    ".board_view_con",
    ".contents_wrap",
    "article",
    "main",
  ];
  const root = ((): ReturnType<typeof $> => {
    for (const selector of rootSelectors) {
      const found = $(selector).first();
      if (found.length > 0) return found;
    }
    return $("body");
  })();

  const imageUrls: string[] = [];
  const seenImages = new Set<string>();
  root.find("img").each((_, img) => {
    const src = $(img).attr("src") || $(img).attr("data-src");
    if (!src) return;
    const resolved = resolveUrl(src.trim(), sourceUrl);
    if (!seenImages.has(resolved)) {
      seenImages.add(resolved);
      imageUrls.push(resolved);
    }
  });

  // Read-only DOM traversal preserving markdown tables and block/line breaks
  const rawText = stripTransientBoardMeta(
    extractRootText(root.toArray())
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );

  const revisionNotes = extractRevisionNotes(rawText);
  const latestRevisionDate = extractLatestRevisionDate(
    revisionNotes,
    publishedAt?.slice(0, 4),
  );

  return {
    sourceUrl,
    title,
    bodyText: rawText,
    revisionNotes,
    imageUrls,
    sha256: computeSha256(rawText),
    fetchedAt: new Date().toISOString(),
    ...(publishedAt ? { publishedAt } : {}),
    ...(latestRevisionDate ? { latestRevisionDate } : {}),
    ...(options.noticeId !== undefined ? { noticeId: options.noticeId } : {}),
    source: options.source ?? "html-crawl",
  };
}

export interface CrawlProxyOptions {
  /** Optional HTTP(S) egress proxy URL (defaults to INGEST_CRAWL_PROXY_URL env var). */
  proxyUrl?: string;
  /** Optional custom proxy fetch transport (primarily for unit testing). */
  proxyFetchImpl?: typeof fetch;
}

const ALLOWED_CRAWL_PROXY_HOST = "maplestory.nexon.com";
const MAX_PROXY_REDIRECTS = 5;

/**
 * Restricts crawl proxy routing strictly to maplestory.nexon.com HTTPS HTML fetches.
 * Never routes open.api.nexon.com, Gemini API, or arbitrary hosts through the crawl proxy.
 */
export function isAllowedCrawlProxyTarget(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === ALLOWED_CRAWL_PROXY_HOST
    );
  } catch {
    return false;
  }
}

/**
 * Redacts proxy URLs, embedded credentials, and proxy hostnames from logs,
 * error messages, step summaries, and GitHub Issue bodies.
 */
export function redactProxySecrets(text: string, proxyUrl?: string): string {
  let sanitized = text;
  const candidate = (proxyUrl ?? process.env.INGEST_CRAWL_PROXY_URL ?? "").trim();
  if (candidate) {
    sanitized = sanitized.split(candidate).join("[redacted-proxy]");
    try {
      const parsed = new URL(candidate);
      const tokens = new Set<string>();
      if (parsed.username) {
        tokens.add(parsed.username);
        try {
          tokens.add(decodeURIComponent(parsed.username));
        } catch {
          // ignore malformed percent encoding
        }
      }
      if (parsed.password) {
        tokens.add(parsed.password);
        try {
          tokens.add(decodeURIComponent(parsed.password));
        } catch {
          // ignore malformed percent encoding
        }
      }
      if (parsed.host) tokens.add(parsed.host);
      if (parsed.hostname) tokens.add(parsed.hostname);
      for (const token of [...tokens].sort((a, b) => b.length - a.length)) {
        if (token.length >= 3) {
          sanitized = sanitized.split(token).join("[redacted-proxy]");
        }
      }
    } catch {
      // candidate was not a valid URL; raw string replacement already applied
    }
  }
  // Redact any generic credential-bearing URLs (e.g. http://user:pass@host:port)
  sanitized = sanitized.replace(
    /\bhttps?:\/\/[^\s/@]+:[^\s/@]*@[^\s/]+/gi,
    "[redacted-proxy]",
  );
  return sanitized;
}

function sanitizeProxyError(err: unknown, proxyUrl: string): Error {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const redacted = redactProxySecrets(rawMessage, proxyUrl);
  const wrapped = new Error(`egress 프록시 요청 실패: ${redacted}`);
  if (err instanceof Error && err.name === "AbortError") {
    wrapped.name = "AbortError";
  } else if (err instanceof Error && err.name === "TimeoutError") {
    wrapped.name = "TimeoutError";
  }
  return wrapped;
}

function toPlainHeaders(headersInit?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  const headers = new Headers(headersInit);
  for (const [key, value] of headers.entries()) {
    out[key] = value;
  }
  return out;
}

function decodeResponseBuffer(
  buffer: Buffer,
  contentEncoding: string | undefined,
): Buffer {
  const enc = (contentEncoding ?? "").toLowerCase().trim();
  if (!enc || enc === "identity") return buffer;
  try {
    if (enc === "gzip") return gunzipSync(buffer);
    if (enc === "deflate") return inflateSync(buffer);
    if (enc === "br") return brotliDecompressSync(buffer);
  } catch {
    return buffer;
  }
  return buffer;
}

function requestViaHttpConnectProxy(
  targetUrl: string,
  proxy: URL,
  proxyRaw: string,
  headers: Record<string, string>,
  signal?: AbortSignal | null,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) {
      reject(sanitizeProxyError(signal.reason ?? new Error("Aborted"), proxyRaw));
      return;
    }

    const target = new URL(targetUrl);
    const targetPort = target.port ? Number(target.port) : 443;
    const proxyPort = proxy.port
      ? Number(proxy.port)
      : proxy.protocol === "https:"
        ? 443
        : 80;

    const connectHeaders: Record<string, string> = {
      Host: `${target.hostname}:${targetPort}`,
    };
    if (proxy.username || proxy.password) {
      const user = decodeURIComponent(proxy.username);
      const pass = decodeURIComponent(proxy.password);
      connectHeaders["Proxy-Authorization"] =
        `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
    }

    let settled = false;
    let activeTunnelSocket: tls.TLSSocket | null = null;
    let activeTargetReq: http.ClientRequest | null = null;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      activeTargetReq?.destroy();
      activeTunnelSocket?.destroy();
      connectReq.destroy();
      reject(sanitizeProxyError(err, proxyRaw));
    };

    const onAbort = () => {
      fail(signal?.reason ?? new Error("Request aborted"));
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const connectOptions: http.RequestOptions = {
      host: proxy.hostname,
      port: proxyPort,
      method: "CONNECT",
      path: `${target.hostname}:${targetPort}`,
      headers: connectHeaders,
    };

    const connectReq =
      proxy.protocol === "https:"
        ? https.request(connectOptions)
        : http.request(connectOptions);

    connectReq.on("error", fail);

    connectReq.on("connect", (proxyRes, socket) => {
      if (settled) {
        socket.destroy();
        return;
      }
      if (proxyRes.statusCode !== 200) {
        socket.destroy();
        fail(
          new Error(
            `프록시 CONNECT 터널 실패 (HTTP ${proxyRes.statusCode ?? "unknown"})`,
          ),
        );
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        servername: target.hostname,
      });
      activeTunnelSocket = tlsSocket;
      tlsSocket.on("error", fail);

      const targetReq = https.request(
        {
          host: target.hostname,
          port: targetPort,
          method: "GET",
          path: `${target.pathname}${target.search}`,
          headers: {
            ...headers,
            Host: target.host,
          },
          agent: false,
          createConnection: () => tlsSocket,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer | string) => {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
          });
          res.on("error", fail);
          res.on("end", () => {
            if (settled) return;
            settled = true;
            cleanup();
            const rawBuffer = Buffer.concat(chunks);
            const contentEncoding =
              typeof res.headers["content-encoding"] === "string"
                ? res.headers["content-encoding"]
                : undefined;
            const decoded = decodeResponseBuffer(rawBuffer, contentEncoding);
            const responseHeaders = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (k.toLowerCase() === "content-encoding") continue;
              if (Array.isArray(v)) {
                for (const item of v) responseHeaders.append(k, item);
              } else if (typeof v === "string") {
                responseHeaders.set(k, v);
              }
            }
            resolve(
              new Response(new Uint8Array(decoded), {
                status: res.statusCode ?? 502,
                statusText: res.statusMessage ?? "",
                headers: responseHeaders,
              }),
            );
          });
        },
      );

      activeTargetReq = targetReq;
      targetReq.on("error", fail);
      targetReq.end();
    });

    connectReq.end();
  });
}

/**
 * Creates a fetch-compatible HTTP(S) proxy transport restricted strictly to
 * maplestory.nexon.com HTTPS requests with credential redaction on all errors.
 */
export function createCrawlProxyFetch(proxyUrl: string): typeof fetch {
  let parsedProxy: URL;
  try {
    parsedProxy = new URL(proxyUrl);
  } catch {
    throw new Error("INGEST_CRAWL_PROXY_URL 형식이 올바르지 않습니다.");
  }
  if (parsedProxy.protocol !== "http:" && parsedProxy.protocol !== "https:") {
    throw new Error(
      "INGEST_CRAWL_PROXY_URL은 http:// 또는 https:// 프로토콜만 지원합니다.",
    );
  }

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    let currentUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const headers = toPlainHeaders(init?.headers);

    for (let redirectCount = 0; redirectCount <= MAX_PROXY_REDIRECTS; redirectCount++) {
      if (!isAllowedCrawlProxyTarget(currentUrl)) {
        throw new Error(
          `크롤링 egress 프록시는 ${ALLOWED_CRAWL_PROXY_HOST} HTTPS 요청에만 사용할 수 있습니다.`,
        );
      }

      const res = await requestViaHttpConnectProxy(
        currentUrl,
        parsedProxy,
        proxyUrl,
        headers,
        init?.signal,
      );

      const location = res.headers.get("location");
      if (
        location &&
        (res.status === 301 ||
          res.status === 302 ||
          res.status === 303 ||
          res.status === 307 ||
          res.status === 308)
      ) {
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      return res;
    }

    throw new Error("egress 프록시 요청 실패: 최대 리다이렉트 횟수를 초과했습니다.");
  }) as typeof fetch;
}

async function crawlFetchWithProxyFallback(params: {
  url: string;
  label: string;
  fetchImpl?: typeof fetch;
  proxyOptions?: CrawlProxyOptions;
}): Promise<Response> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const directRes = await fetchImpl(params.url, {
    headers: CRAWL_HEADERS,
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });

  if (directRes.ok) {
    return directRes;
  }

  const directErr = formatCrawlHttpError(params.label, directRes, params.url);
  if (!isCloudflareBlockError(directErr)) {
    throw directErr;
  }

  const configuredProxyUrl = (
    params.proxyOptions?.proxyUrl ??
    process.env.INGEST_CRAWL_PROXY_URL ??
    ""
  ).trim();
  const hasProxyTransport = Boolean(
    params.proxyOptions?.proxyFetchImpl || configuredProxyUrl,
  );
  if (!hasProxyTransport || !isAllowedCrawlProxyTarget(params.url)) {
    throw directErr;
  }

  const proxyFetch =
    params.proxyOptions?.proxyFetchImpl ??
    createCrawlProxyFetch(configuredProxyUrl);

  console.warn(
    `[fetcher] 직접 크롤링 403 차단 감지 — egress 프록시로 1회 재시도합니다: ${params.url}`,
  );

  let proxyRes: Response;
  try {
    proxyRes = await proxyFetch(params.url, {
      headers: CRAWL_HEADERS,
      signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    throw sanitizeProxyError(err, configuredProxyUrl);
  }

  if (!proxyRes.ok) {
    throw formatCrawlHttpError(params.label, proxyRes, params.url);
  }

  return proxyRes;
}

export async function fetchPatchNotice(
  url: string,
  fetchImpl: typeof fetch = fetch,
  proxyOptions?: CrawlProxyOptions,
): Promise<FetchedPatchNotice> {
  const res = await crawlFetchWithProxyFallback({
    url,
    label: "공지 페이지 요청 실패",
    fetchImpl,
    proxyOptions,
  });

  const html = await res.text();
  return parsePatchHtml(html, url, { source: "html-crawl" });
}

export interface LiveNoticeLink {
  noticeId: number;
  url: string;
  title: string;
}

export interface LiveNoticeApiCandidate {
  source: "nexon-api";
  version: string | null;
  primaryTitle: string;
  publishedAt?: string;
  notices: NexonUpdateNoticeItem[];
}

export interface LiveNoticeCrawlCandidate {
  source: "html-crawl";
  version: string | null;
  primaryTitle: string;
  publishedAt?: string;
  notices: LiveNoticeLink[];
}

export type LiveNoticeCandidate =
  | LiveNoticeApiCandidate
  | LiveNoticeCrawlCandidate;

export interface InspectLatestLiveNoticeOptions extends CrawlProxyOptions {
  preferCrawl?: boolean;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

export async function inspectLatestLiveNoticeFromApi(options?: {
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<LiveNoticeApiCandidate> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const notices = await listUpdateNotices(options?.apiKey, fetchImpl);
  if (notices.length === 0) {
    throw new Error("Nexon Open API 업데이트 공지 목록이 비어 있습니다.");
  }

  const qualifyingNotices = notices.filter((notice) =>
    isLivePatchNoticeTitle(notice.title),
  );
  if (qualifyingNotices.length === 0) {
    throw new Error(
      "Nexon Open API 업데이트 공지 목록에서 버전이 포함된 패치 공지를 찾지 못했습니다.",
    );
  }

  const latestVersion = extractVersionFromTitle(qualifyingNotices[0].title)!;
  const sameVersionNotices = qualifyingNotices.filter(
    (notice) => extractVersionFromTitle(notice.title) === latestVersion,
  );

  const publishedDates = sameVersionNotices
    .map((item) => (item.date ? item.date.slice(0, 10) : undefined))
    .filter((date): date is string => Boolean(date))
    .sort();
  const publishedAt = publishedDates[0];

  return {
    source: "nexon-api",
    version: latestVersion,
    primaryTitle: sameVersionNotices[0].title,
    ...(publishedAt ? { publishedAt } : {}),
    notices: sameVersionNotices,
  };
}

async function mergePreservedLiveApiNotices(
  notices: NexonUpdateNoticeItem[],
  version: string | null,
  loadPreservedNotices?: LoadPreservedNoticesFn,
): Promise<NexonUpdateNoticeItem[]> {
  if (!version || !loadPreservedNotices) return notices;

  const merged = [...notices];
  const seenIds = new Set<number>();
  const seenUrls = new Set<string>();
  for (const item of merged) {
    seenIds.add(item.notice_id);
    if (item.url) {
      seenUrls.add(normalizeNoticeUrl(item.url));
    }
  }

  const preserved = await loadPreservedNotices(version);
  for (const prev of preserved) {
    if (!prev?.title || !prev?.url) continue;
    if (!isLivePatchNoticeTitle(prev.title)) continue;
    if (extractVersionFromTitle(prev.title) !== version) continue;

    const noticeId = extractNoticeIdFromUrl(prev.url);
    if (noticeId === null) continue;
    const normalizedUrl = normalizeNoticeUrl(prev.url);
    if (seenIds.has(noticeId) || seenUrls.has(normalizedUrl)) continue;

    seenIds.add(noticeId);
    seenUrls.add(normalizedUrl);
    merged.push({
      title: prev.title,
      url: prev.url,
      notice_id: noticeId,
      date: "",
    });
  }

  return merged;
}

async function loadLiveApiNoticeDetails(
  candidate: LiveNoticeApiCandidate,
  options?: {
    apiKey?: string;
    fetchImpl?: typeof fetch;
    loadPreservedNotices?: LoadPreservedNoticesFn;
  },
): Promise<FetchedPatchNotice> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const targetNotices = await mergePreservedLiveApiNotices(
    candidate.notices,
    candidate.version,
    options?.loadPreservedNotices,
  );

  if (targetNotices.length === 1 || !candidate.version) {
    const targetId = targetNotices[0].notice_id;
    const detail = await fetchUpdateNoticeDetail(
      targetId,
      options?.apiKey,
      fetchImpl,
    );
    const publishedAt = detail.date ? detail.date.slice(0, 10) : undefined;
    return parsePatchHtml(detail.contents, detail.url, {
      titleOverride: detail.title,
      publishedAt,
      noticeId: targetId,
      source: "nexon-api",
    });
  }

  const fetched = await Promise.all(
    targetNotices.map(async (item) => {
      const detail = await fetchUpdateNoticeDetail(
        item.notice_id,
        options?.apiKey,
        fetchImpl,
      );
      const publishedAt = detail.date ? detail.date.slice(0, 10) : undefined;
      return parsePatchHtml(detail.contents, detail.url, {
        titleOverride: detail.title,
        publishedAt,
        noticeId: item.notice_id,
        source: "nexon-api",
      });
    }),
  );

  return combineLiveSplitNotices(fetched, candidate.version);
}

export async function fetchPatchNoticeFromApi(options?: {
  noticeId?: number;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  loadPreservedNotices?: LoadPreservedNoticesFn;
}): Promise<FetchedPatchNotice> {
  const fetchImpl = options?.fetchImpl ?? fetch;

  if (options?.noticeId !== undefined) {
    const detail = await fetchUpdateNoticeDetail(
      options.noticeId,
      options.apiKey,
      fetchImpl,
    );
    const publishedAt = detail.date ? detail.date.slice(0, 10) : undefined;
    return parsePatchHtml(detail.contents, detail.url, {
      titleOverride: detail.title,
      publishedAt,
      noticeId: options.noticeId,
      source: "nexon-api",
    });
  }

  const candidate = await inspectLatestLiveNoticeFromApi({
    apiKey: options?.apiKey,
    fetchImpl,
  });
  return loadLiveApiNoticeDetails(candidate, {
    apiKey: options?.apiKey,
    fetchImpl,
    loadPreservedNotices: options?.loadPreservedNotices,
  });
}

async function listLatestLiveNoticeLinksViaCrawl(
  fetchImpl: typeof fetch = fetch,
  proxyOptions?: CrawlProxyOptions,
): Promise<LiveNoticeLink[]> {
  const listUrl = "https://maplestory.nexon.com/News/Update";
  const res = await crawlFetchWithProxyFallback({
    url: listUrl,
    label: "업데이트 목록 페이지 요청 실패",
    fetchImpl,
    proxyOptions,
  });

  const html = await res.text();
  const $ = cheerio.load(html);
  const byId = new Map<number, LiveNoticeLink>();

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    const resolved = resolveUrl(href.trim(), listUrl);
    const noticeId = extractNoticeIdFromUrl(resolved);
    if (noticeId === null) return;
    const title = $(el).text().replace(/\s+/g, " ").trim();
    const existing = byId.get(noticeId);
    if (!existing) {
      byId.set(noticeId, { noticeId, url: resolved, title });
    } else if (!existing.title && title) {
      existing.title = title;
    }
  });

  const links = [...byId.values()];
  if (links.length === 0) {
    throw new Error("업데이트 목록 페이지에서 최신 공지 링크를 찾지 못했습니다.");
  }
  return links;
}

export async function inspectLatestLiveNoticeViaCrawl(
  fetchImpl: typeof fetch = fetch,
  proxyOptions?: CrawlProxyOptions,
): Promise<LiveNoticeCrawlCandidate> {
  const links = await listLatestLiveNoticeLinksViaCrawl(fetchImpl, proxyOptions);
  const qualifyingLinks = links.filter((link) =>
    isLivePatchNoticeTitle(link.title),
  );
  if (qualifyingLinks.length === 0) {
    throw new Error(
      "업데이트 목록 페이지에서 버전이 포함된 패치 공지를 찾지 못했습니다.",
    );
  }

  const latestVersion = extractVersionFromTitle(qualifyingLinks[0].title)!;
  const targetLinks = qualifyingLinks.filter(
    (link) => extractVersionFromTitle(link.title) === latestVersion,
  );

  return {
    source: "html-crawl",
    version: latestVersion,
    primaryTitle: targetLinks[0].title,
    notices: targetLinks,
  };
}

export interface FetchLatestLiveCrawlOptions extends CrawlProxyOptions {
  /** 기존 메타에 저장된 동일 버전 공지 목록을 불러와 1페이지에서 밀려난 분리 공지를 보존합니다. */
  loadPreservedNotices?: LoadPreservedNoticesFn;
}

async function mergePreservedLiveCrawlNotices(
  links: LiveNoticeLink[],
  version: string | null,
  loadPreservedNotices?: LoadPreservedNoticesFn,
): Promise<LiveNoticeLink[]> {
  if (!version || !loadPreservedNotices) return links;

  const merged = [...links];
  const seenIds = new Set<number>();
  const seenUrls = new Set<string>();
  for (const link of merged) {
    if (Number.isSafeInteger(link.noticeId) && link.noticeId > 0) {
      seenIds.add(link.noticeId);
    }
    seenUrls.add(normalizeNoticeUrl(link.url));
  }

  const preserved = await loadPreservedNotices(version);
  for (const prev of preserved) {
    if (!prev?.title || !prev?.url) continue;
    if (!isLivePatchNoticeTitle(prev.title)) continue;
    if (extractVersionFromTitle(prev.title) !== version) continue;
    if (!isAllowedCrawlProxyTarget(prev.url)) continue;

    const noticeId = extractNoticeIdFromUrl(prev.url);
    const normalizedUrl = normalizeNoticeUrl(prev.url);
    if ((noticeId !== null && seenIds.has(noticeId)) || seenUrls.has(normalizedUrl)) {
      continue;
    }

    if (noticeId !== null) seenIds.add(noticeId);
    seenUrls.add(normalizedUrl);
    merged.push({
      noticeId: noticeId ?? 0,
      url: prev.url,
      title: prev.title,
    });
  }

  return merged;
}

async function loadLiveCrawlNoticeDetails(
  candidate: LiveNoticeCrawlCandidate,
  fetchImpl: typeof fetch = fetch,
  options?: FetchLatestLiveCrawlOptions,
): Promise<FetchedPatchNotice> {
  const targetLinks = await mergePreservedLiveCrawlNotices(
    candidate.notices,
    candidate.version,
    options?.loadPreservedNotices,
  );

  if (targetLinks.length === 1 || !candidate.version) {
    return fetchPatchNotice(targetLinks[0].url, fetchImpl, options);
  }

  const fetched = await Promise.all(
    targetLinks.map((link) => fetchPatchNotice(link.url, fetchImpl, options)),
  );
  return combineLiveSplitNotices(fetched, candidate.version);
}

export async function fetchLatestLiveNoticeUrlViaCrawl(
  fetchImpl: typeof fetch = fetch,
  proxyOptions?: CrawlProxyOptions,
): Promise<string> {
  const candidate = await inspectLatestLiveNoticeViaCrawl(
    fetchImpl,
    proxyOptions,
  );
  return candidate.notices[0].url;
}

export async function fetchLatestLiveNoticeViaCrawl(
  fetchImpl: typeof fetch = fetch,
  options?: FetchLatestLiveCrawlOptions,
): Promise<FetchedPatchNotice> {
  const candidate = await inspectLatestLiveNoticeViaCrawl(fetchImpl, options);
  return loadLiveCrawlNoticeDetails(candidate, fetchImpl, options);
}

/**
 * 1단계: 본섭 최신 업데이트 공지 목록 메타데이터만 조회합니다(상세 본문 미수집).
 * Nexon Open API 실패 시 HTML 목록 크롤링으로 폴백하며, 점검/Cloudflare 오류를 그대로 전파합니다.
 */
export async function inspectLatestLiveNoticeWithFallback(
  options: InspectLatestLiveNoticeOptions = {},
): Promise<LiveNoticeCandidate> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const proxyOptions: CrawlProxyOptions = {
    proxyUrl: options.proxyUrl,
    proxyFetchImpl: options.proxyFetchImpl,
  };

  let apiError: unknown = null;
  if (!options.preferCrawl) {
    try {
      return await inspectLatestLiveNoticeFromApi({
        apiKey: options.apiKey,
        fetchImpl,
      });
    } catch (err) {
      apiError = err;
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[fetcher] Nexon Open API 사용 불가 (${message}) — HTML 크롤링으로 폴백합니다.`,
      );
    }
  }

  try {
    return await inspectLatestLiveNoticeViaCrawl(fetchImpl, proxyOptions);
  } catch (crawlErr) {
    if (isNexonMaintenanceError(apiError)) {
      throw new GameMaintenanceError(apiError, crawlErr);
    }
    throw crawlErr;
  }
}

export interface FetchLiveNoticeDetailsOptions extends CrawlProxyOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  /** 기존 메타에 저장된 동일 버전 공지 목록을 불러와 1페이지에서 밀려난 분리 공지를 보존합니다. */
  loadPreservedNotices?: LoadPreservedNoticesFn;
}

/**
 * 2단계: 1단계에서 확보한 후보의 동일 버전 상세 공지 본문을 내려받아 파싱·병합합니다.
 * 목록 요청을 반복하지 않으며, API 상세 조회 실패 시 후보 URL의 HTML 크롤링으로 폴백합니다.
 */
export async function fetchLiveNoticeDetails(
  candidate: LiveNoticeCandidate,
  options?: FetchLiveNoticeDetailsOptions,
): Promise<FetchedPatchNotice> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const crawlOptions: FetchLatestLiveCrawlOptions = {
    proxyUrl: options?.proxyUrl,
    proxyFetchImpl: options?.proxyFetchImpl,
    loadPreservedNotices: options?.loadPreservedNotices,
  };

  if (candidate.source === "html-crawl") {
    return loadLiveCrawlNoticeDetails(candidate, fetchImpl, crawlOptions);
  }

  try {
    return await loadLiveApiNoticeDetails(candidate, {
      apiKey: options?.apiKey,
      fetchImpl,
      loadPreservedNotices: options?.loadPreservedNotices,
    });
  } catch (apiError) {
    const message = apiError instanceof Error ? apiError.message : String(apiError);
    console.warn(
      `[fetcher] Nexon Open API 사용 불가 (${message}) — HTML 크롤링으로 폴백합니다.`,
    );
    const crawlCandidate: LiveNoticeCrawlCandidate = {
      source: "html-crawl",
      version: candidate.version,
      primaryTitle: candidate.primaryTitle,
      publishedAt: candidate.publishedAt,
      notices: candidate.notices.map((item) => ({
        noticeId: item.notice_id,
        url: item.url || `https://maplestory.nexon.com/news/update/${item.notice_id}`,
        title: item.title,
      })),
    };
    try {
      return await loadLiveCrawlNoticeDetails(
        crawlCandidate,
        fetchImpl,
        crawlOptions,
      );
    } catch (crawlErr) {
      if (isNexonMaintenanceError(apiError)) {
        throw new GameMaintenanceError(apiError, crawlErr);
      }
      throw crawlErr;
    }
  }
}

export interface TestworldNoticeLink {
  url: string;
  title: string;
  version: string;
}

const TESTWORLD_NON_PATCH_RE =
  /감사|테스터\s*보상|보상\s*지급|당첨|선정|설문|점검\s*안내|오픈\s*안내|종료\s*안내/;
const TESTWORLD_PATCH_KEYWORD_RE = /릴리즈|업데이트|패치|마이너/;
const TESTWORLD_VERSION_RE = /\d+\.\d+\.\d+(?:\(\d+\))?/;
const TESTWORLD_PERIOD_TITLE_RE = /운영\s*기간/;
const TESTWORLD_PERIOD_RANGE_RE =
  /(20\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})(?:\([^)]*\))?\s*[~–-]\s*(?:(20\d{2})[.\-/])?(\d{1,2})[.\-/](\d{1,2})/;

/**
 * `[오픈] 테스트월드 운영기간 안내(2026.12.12~2026.12.17)` 형식의 제목에서
 * 공식 테스트월드 시작일/종료일(YYYY-MM-DD)을 추출합니다.
 */
export function extractTestworldOperationPeriod(
  title: string,
): { startDate: string; endDate: string } | null {
  const trimmed = title.trim();
  if (!trimmed || !TESTWORLD_PERIOD_TITLE_RE.test(trimmed)) return null;
  const match = trimmed.match(TESTWORLD_PERIOD_RANGE_RE);
  if (!match) return null;

  const startYear = Number(match[1]);
  const startMonth = Number(match[2]);
  const startDay = Number(match[3]);
  const endMonth = Number(match[5]);
  const endDay = Number(match[6]);
  let endYear = match[4] ? Number(match[4]) : startYear;
  if (!match[4] && endMonth < startMonth) {
    endYear = startYear + 1;
  }

  const startDate = `${startYear}-${String(startMonth).padStart(2, "0")}-${String(startDay).padStart(2, "0")}`;
  const endDate = `${endYear}-${String(endMonth).padStart(2, "0")}-${String(endDay).padStart(2, "0")}`;
  return { startDate, endDate };
}

/**
 * 테스트월드 게시판 공지 중 실제 패치/릴리즈/마이너 공지만 선별합니다.
 * 감사 인사, 테스터 보상 지급, 당첨자 발표, 단순 점검 안내 등 잡공지는 제외합니다.
 */
export function isTestworldPatchNoticeTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return false;
  if (!TESTWORLD_VERSION_RE.test(trimmed)) return false;
  if (TESTWORLD_NON_PATCH_RE.test(trimmed)) return false;
  return TESTWORLD_PATCH_KEYWORD_RE.test(trimmed);
}

function parseTestworldMainHtml(
  html: string,
  listUrl: string,
): {
  notices: TestworldNoticeLink[];
  operationPeriod: { startDate: string; endDate: string } | null;
} {
  const $ = cheerio.load(html);
  const notices: TestworldNoticeLink[] = [];
  let operationPeriod: { startDate: string; endDate: string } | null = null;

  $(".test_world_list01 a[href]").each((_, el) => {
    const href = $(el).attr("href");
    const title = $(el).text().replace(/\s+/g, " ").trim();
    if (!href || !title) return;
    const url = resolveUrl(href, listUrl);
    if (!/^https:\/\/maplestory\.nexon\.com\/testworld\/news\/all\/\d+\/?$/i.test(url)) {
      return;
    }
    if (!operationPeriod) {
      const parsedPeriod = extractTestworldOperationPeriod(title);
      if (parsedPeriod) {
        operationPeriod = parsedPeriod;
      }
    }
    if (!isTestworldPatchNoticeTitle(title)) return;
    const version = title.match(TESTWORLD_VERSION_RE)?.[0];
    if (version) notices.push({ url, title, version });
  });

  const latest = notices[0];
  if (!latest) {
    throw new Error("테스트월드 메인에서 버전이 포함된 공지를 찾지 못했습니다.");
  }
  return {
    notices: notices.filter((notice) => notice.version === latest.version),
    operationPeriod,
  };
}

/** 테스트월드 메인에 나열된 같은 클라이언트 버전의 공지 링크를 찾습니다. */
export async function listLatestTestworldNotices(
  fetchImpl: typeof fetch = fetch,
  proxyOptions?: CrawlProxyOptions,
): Promise<TestworldNoticeLink[]> {
  const listUrl = "https://maplestory.nexon.com/testworld/main";
  const res = await crawlFetchWithProxyFallback({
    url: listUrl,
    label: "테스트월드 목록 페이지 요청 실패",
    fetchImpl,
    proxyOptions,
  });
  return parseTestworldMainHtml(await res.text(), listUrl).notices;
}

export interface FetchLatestTestworldOptions extends CrawlProxyOptions {
  /** 기존 메타에 저장된 동일 버전 공지 목록을 불러와 메인 위젯에서 밀려난 공지를 보존합니다. */
  loadPreservedNotices?: LoadPreservedNoticesFn;
}

/** 최신 테스트월드 클라이언트 버전의 분리 공지(이벤트/컨텐츠/직업 등)를 합쳐 가져옵니다. */
export async function fetchLatestTestworldNotice(
  fetchImpl: typeof fetch = fetch,
  options: FetchLatestTestworldOptions = {},
): Promise<FetchedPatchNotice> {
  const listUrl = "https://maplestory.nexon.com/testworld/main";
  const listRes = await crawlFetchWithProxyFallback({
    url: listUrl,
    label: "테스트월드 목록 페이지 요청 실패",
    fetchImpl,
    proxyOptions: options,
  });
  const { notices, operationPeriod } = parseTestworldMainHtml(
    await listRes.text(),
    listUrl,
  );
  const latestVersion = notices[0].version;
  const seenUrls = new Set(notices.map((n) => n.url.replace(/\/+$/, "")));

  if (options.loadPreservedNotices) {
    const preserved = await options.loadPreservedNotices(latestVersion);
    for (const prev of preserved) {
      const normalizedUrl = prev.url.replace(/\/+$/, "");
      if (seenUrls.has(normalizedUrl)) continue;
      if (!isTestworldPatchNoticeTitle(prev.title)) continue;
      const prevVersion = prev.title.match(TESTWORLD_VERSION_RE)?.[0];
      if (prevVersion && prevVersion !== latestVersion) continue;
      seenUrls.add(normalizedUrl);
      notices.push({
        url: prev.url,
        title: prev.title,
        version: latestVersion,
      });
    }
  }
  const fetched = await Promise.all(
    notices.map(async ({ url, title }) => {
      const res = await crawlFetchWithProxyFallback({
        url,
        label: "테스트월드 공지 요청 실패",
        fetchImpl,
        proxyOptions: options,
      });
      return parsePatchHtml(await res.text(), url, {
        titleOverride: title,
        source: "html-crawl",
      });
    }),
  );
  const primary = fetched[0];
  const bodyText = fetched
    .map((notice) => `## ${notice.title}\n\n${notice.bodyText}`)
    .join("\n\n");
  const imageUrls = [...new Set(fetched.flatMap((notice) => notice.imageUrls))];
  const revisionNotes = [...new Set(fetched.flatMap((notice) => notice.revisionNotes))];
  const publishedDates = fetched
    .map((notice) => notice.publishedAt)
    .filter((date): date is string => Boolean(date))
    .sort();
  const earliestPublishedAt = publishedDates[0] ?? operationPeriod?.startDate;
  const periodMatchesRelease =
    operationPeriod !== null &&
    (!earliestPublishedAt ||
      Math.abs(
        Date.parse(operationPeriod.startDate) - Date.parse(earliestPublishedAt),
      ) <=
        14 * 86_400_000);
  const latestRevisionDate = [
    ...fetched.map((notice) => notice.latestRevisionDate),
    ...publishedDates,
  ]
    .filter((date): date is string => Boolean(date))
    .sort()
    .at(-1);

  return {
    ...primary,
    title: `클라이언트 ${notices[0].version} 테스트월드 릴리즈`,
    bodyText,
    imageUrls,
    revisionNotes,
    sha256: computeSha256(bodyText),
    sourceNotices: fetched.map(({ title, sourceUrl }) => ({
      title,
      url: sourceUrl,
    })),
    ...(earliestPublishedAt ? { publishedAt: earliestPublishedAt } : {}),
    ...(periodMatchesRelease
      ? {
          periodStart: operationPeriod.startDate,
          periodEnd: operationPeriod.endDate,
        }
      : {}),
    ...(latestRevisionDate ? { latestRevisionDate } : {}),
  };
}

export interface FetchLiveNoticeOptions extends CrawlProxyOptions {
  url?: string;
  noticeId?: number;
  latest?: boolean;
  preferCrawl?: boolean;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  /** 기존 메타에 저장된 동일 버전 공지 목록을 불러와 1페이지에서 밀려난 분리 공지를 보존합니다. */
  loadPreservedNotices?: LoadPreservedNoticesFn;
}

export async function fetchLivePatchNoticeWithFallback(
  options: FetchLiveNoticeOptions,
): Promise<FetchedPatchNotice> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const proxyOptions: CrawlProxyOptions = {
    proxyUrl: options.proxyUrl,
    proxyFetchImpl: options.proxyFetchImpl,
  };
  const resolvedNoticeId =
    options.noticeId ??
    (options.url ? (extractNoticeIdFromUrl(options.url) ?? undefined) : undefined);

  if (options.latest && !options.url && resolvedNoticeId === undefined) {
    const candidate = await inspectLatestLiveNoticeWithFallback({
      preferCrawl: options.preferCrawl,
      apiKey: options.apiKey,
      fetchImpl,
      proxyUrl: options.proxyUrl,
      proxyFetchImpl: options.proxyFetchImpl,
    });
    return fetchLiveNoticeDetails(candidate, {
      apiKey: options.apiKey,
      fetchImpl,
      proxyUrl: options.proxyUrl,
      proxyFetchImpl: options.proxyFetchImpl,
      loadPreservedNotices: options.loadPreservedNotices,
    });
  }

  let apiError: unknown = null;
  if (!options.preferCrawl && resolvedNoticeId !== undefined) {
    try {
      return await fetchPatchNoticeFromApi({
        noticeId: resolvedNoticeId,
        apiKey: options.apiKey,
        fetchImpl,
      });
    } catch (err) {
      apiError = err;
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[fetcher] Nexon Open API 사용 불가 (${message}) — HTML 크롤링으로 폴백합니다.`,
      );
    }
  }

  const targetUrl =
    options.url ??
    (resolvedNoticeId !== undefined
      ? `https://maplestory.nexon.com/news/update/${resolvedNoticeId}`
      : undefined);

  try {
    if (!targetUrl) {
      throw new Error("수집할 공지 URL 또는 notice_id를 확인할 수 없습니다.");
    }

    return await fetchPatchNotice(targetUrl, fetchImpl, proxyOptions);
  } catch (crawlErr) {
    if (isNexonMaintenanceError(apiError)) {
      throw new GameMaintenanceError(apiError, crawlErr);
    }
    throw crawlErr;
  }
}

export async function loadRawNotice(
  filePath: string,
  sourceUrl = "local://patch-notice",
): Promise<FetchedPatchNotice> {
  const content = await readFile(filePath, "utf-8");
  if (filePath.endsWith(".html") || content.trimStart().startsWith("<")) {
    return parsePatchHtml(content, sourceUrl, { source: "local-file" });
  }
  const normalized = content.replace(/\r\n/g, "\n").trim();
  const lines = normalized.split("\n");
  const title = lines[0]?.trim() || "메이플스토리 업데이트 공지";
  const revisionNotes = extractRevisionNotes(normalized);
  const latestRevisionDate = extractLatestRevisionDate(revisionNotes);

  return {
    sourceUrl,
    title,
    bodyText: normalized,
    revisionNotes,
    imageUrls: [],
    sha256: computeSha256(normalized),
    fetchedAt: new Date().toISOString(),
    ...(latestRevisionDate ? { latestRevisionDate } : {}),
    source: "local-file",
  };
}
