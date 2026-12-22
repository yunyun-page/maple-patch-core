export const NEXON_OPEN_API_BASE = "https://open.api.nexon.com/maplestory/v1";
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

export type NexonNoticeCategory =
  | "notice"
  | "notice-update"
  | "notice-event"
  | "notice-cashshop";

export interface NexonNoticeItem {
  title: string;
  url: string;
  notice_id: number;
  date: string;
}

export type NexonUpdateNoticeItem = NexonNoticeItem;

export interface NexonEventNoticeItem extends NexonNoticeItem {
  thumbnail_url?: string;
  date_event_start?: string | null;
  date_event_end?: string | null;
}

export interface NexonCashshopNoticeItem extends NexonNoticeItem {
  thumbnail_url?: string;
  date_sale_start?: string | null;
  date_sale_end?: string | null;
  ongoing_flag?: string | boolean;
}

export interface NexonNoticeDetail {
  title: string;
  url: string;
  contents: string;
  date: string;
  date_event_start?: string | null;
  date_event_end?: string | null;
  date_sale_start?: string | null;
  date_sale_end?: string | null;
  ongoing_flag?: string | boolean;
}

export type NexonUpdateNoticeDetail = NexonNoticeDetail;

interface NexonCategoryItemMap {
  notice: NexonNoticeItem;
  "notice-update": NexonUpdateNoticeItem;
  "notice-event": NexonEventNoticeItem;
  "notice-cashshop": NexonCashshopNoticeItem;
}

const CATEGORY_LIST_KEY: Record<NexonNoticeCategory, string> = {
  notice: "notice",
  "notice-update": "update_notice",
  "notice-event": "event_notice",
  "notice-cashshop": "cashshop_notice",
};

export const NEXON_MAINTENANCE_ERROR_CODE = "OPENAPI00010";

interface NexonErrorBody {
  error?: {
    name?: string;
    message?: string;
  };
}

export class NexonApiError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;

  constructor(params: {
    status: number;
    endpoint: string;
    errorCode?: string;
    errorMessage?: string;
  }) {
    const detail =
      params.errorCode || params.errorMessage
        ? ` - ${[params.errorCode, params.errorMessage].filter(Boolean).join(": ")}`
        : "";
    super(
      `Nexon Open API 요청 실패 (${params.status}${detail}): ${params.endpoint}`,
    );
    this.name = "NexonApiError";
    this.status = params.status;
    this.endpoint = params.endpoint;
    this.errorCode = params.errorCode;
    this.errorMessage = params.errorMessage;
  }
}

export function isNexonMaintenanceError(err: unknown): boolean {
  if (err instanceof NexonApiError) {
    return err.errorCode === NEXON_MAINTENANCE_ERROR_CODE;
  }
  return (
    err instanceof Error && err.message.includes(NEXON_MAINTENANCE_ERROR_CODE)
  );
}

function resolveApiKey(apiKey?: string): string {
  const key = (apiKey ?? process.env.NEXON_OPEN_API_KEY ?? "").trim();
  if (!key) {
    throw new Error("NEXON_OPEN_API_KEY 환경변수가 설정되지 않았습니다.");
  }
  return key;
}

async function formatNexonError(
  res: Response,
  endpoint: string,
): Promise<NexonApiError> {
  let errorCode: string | undefined;
  let errorMessage: string | undefined;
  try {
    const body = (await res.json()) as NexonErrorBody;
    if (body?.error?.name) errorCode = body.error.name;
    if (body?.error?.message) errorMessage = body.error.message;
  } catch {
    // ignore non-JSON error body
  }
  return new NexonApiError({
    status: res.status,
    endpoint,
    errorCode,
    errorMessage,
  });
}

export function extractNoticeIdFromUrl(url: string): number | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== "maplestory.nexon.com") {
      return null;
    }
    const match = parsed.pathname.match(/^\/news\/update\/(\d+)\/?$/i);
    if (!match) return null;
    const id = Number(match[1]);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

export function extractVersionFromTitle(title: string): string | null {
  const match = title.match(/(\d+\.\d+\.\d+)/);
  return match ? match[1] : null;
}

export async function listNoticesByCategory<K extends NexonNoticeCategory>(
  category: K,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonCategoryItemMap[K][]> {
  const key = resolveApiKey(apiKey);
  const endpoint = `${NEXON_OPEN_API_BASE}/${category}`;
  const res = await fetchImpl(endpoint, {
    headers: {
      "x-nxopen-api-key": key,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw await formatNexonError(res, endpoint);
  }

  const data = (await res.json()) as Record<string, unknown>;
  const listKey = CATEGORY_LIST_KEY[category];
  const items = data[listKey];
  return Array.isArray(items) ? (items as NexonCategoryItemMap[K][]) : [];
}

export async function fetchNoticeDetailByCategory(
  category: NexonNoticeCategory,
  noticeId: number,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonNoticeDetail> {
  const key = resolveApiKey(apiKey);
  const endpoint = `${NEXON_OPEN_API_BASE}/${category}/detail?notice_id=${encodeURIComponent(String(noticeId))}`;
  const res = await fetchImpl(endpoint, {
    headers: {
      "x-nxopen-api-key": key,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw await formatNexonError(res, endpoint);
  }

  const data = (await res.json()) as Partial<NexonNoticeDetail>;
  if (typeof data.contents !== "string") {
    throw new Error(
      `Nexon Open API 상세 응답에 contents가 없습니다 (${category}, notice_id=${noticeId}).`,
    );
  }

  return {
    ...data,
    title: data.title ?? "메이플스토리 공지",
    url: data.url ?? `https://maplestory.nexon.com/news/update/${noticeId}`,
    contents: data.contents,
    date: data.date ?? "",
  };
}

export function listNotices(
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonNoticeItem[]> {
  return listNoticesByCategory("notice", apiKey, fetchImpl);
}

export function fetchNoticeDetail(
  noticeId: number,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonNoticeDetail> {
  return fetchNoticeDetailByCategory("notice", noticeId, apiKey, fetchImpl);
}

export function listUpdateNotices(
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonUpdateNoticeItem[]> {
  return listNoticesByCategory("notice-update", apiKey, fetchImpl);
}

export function fetchUpdateNoticeDetail(
  noticeId: number,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonUpdateNoticeDetail> {
  return fetchNoticeDetailByCategory("notice-update", noticeId, apiKey, fetchImpl);
}

export function listEventNotices(
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonEventNoticeItem[]> {
  return listNoticesByCategory("notice-event", apiKey, fetchImpl);
}

export function fetchEventNoticeDetail(
  noticeId: number,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonNoticeDetail> {
  return fetchNoticeDetailByCategory("notice-event", noticeId, apiKey, fetchImpl);
}

export function listCashshopNotices(
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonCashshopNoticeItem[]> {
  return listNoticesByCategory("notice-cashshop", apiKey, fetchImpl);
}

export function fetchCashshopNoticeDetail(
  noticeId: number,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<NexonNoticeDetail> {
  return fetchNoticeDetailByCategory("notice-cashshop", noticeId, apiKey, fetchImpl);
}
