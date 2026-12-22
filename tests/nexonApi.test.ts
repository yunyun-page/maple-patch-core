import { describe, expect, it, vi } from "vitest";
import {
  NexonApiError,
  extractNoticeIdFromUrl,
  extractVersionFromTitle,
  fetchNoticeDetailByCategory,
  fetchUpdateNoticeDetail,
  isNexonMaintenanceError,
  listCashshopNotices,
  listEventNotices,
  listNotices,
  listUpdateNotices,
} from "@/pipeline/nexonApi";

describe("extractNoticeIdFromUrl", () => {
  it("extracts notice_id from live MapleStory update URLs", () => {
    expect(
      extractNoticeIdFromUrl("https://maplestory.nexon.com/news/update/816"),
    ).toBe(816);
    expect(
      extractNoticeIdFromUrl("https://maplestory.nexon.com/News/Update/815/?page=1"),
    ).toBe(815);
  });

  it("returns null for testworld, non-update, or invalid URLs", () => {
    expect(
      extractNoticeIdFromUrl("https://maplestory.nexon.com/Testworld/Update/123"),
    ).toBeNull();
    expect(
      extractNoticeIdFromUrl("https://maplestory.nexon.com/News/Notice/999"),
    ).toBeNull();
    expect(extractNoticeIdFromUrl("not-a-url")).toBeNull();
  });
});

describe("extractVersionFromTitle", () => {
  it("extracts canonical 3-segment base version numbers and ignores parenthesized suffixes", () => {
    expect(extractVersionFromTitle("클라이언트 1.2.421 업데이트 안내")).toBe(
      "1.2.421",
    );
    expect(extractVersionFromTitle("클라이언트 1.2.419(5) 업데이트 안내")).toBe(
      "1.2.419",
    );
    expect(extractVersionFromTitle("클라이언트 1.2.422(2) 업데이트 안내")).toBe(
      "1.2.422",
    );
    expect(
      extractVersionFromTitle("[패치완료] 12/15(화) ver1.2.209(2) 패치"),
    ).toBe("1.2.209");
    expect(
      extractVersionFromTitle("[패치완료] 12/15(화) ver1.2.209 마이너(2) 패치"),
    ).toBe("1.2.209");
    expect(extractVersionFromTitle("메이플스토리 이벤트 안내")).toBeNull();
  });
});

describe("Nexon Open API client", () => {
  it("sends x-nxopen-api-key header and parses update list & detail", async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/notice-update")) {
        return new Response(
          JSON.stringify({
            update_notice: [
              {
                title: "클라이언트 1.2.421 업데이트 안내",
                url: "https://maplestory.nexon.com/news/update/816",
                notice_id: 816,
                date: "2026-11-19T10:00+09:00",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          title: "클라이언트 1.2.421 업데이트 안내",
          url: "https://maplestory.nexon.com/news/update/816",
          contents: '<div class="se-contents"><p>테스트 본문</p></div>',
          date: "2026-11-19T10:00+09:00",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const list = await listUpdateNotices("test_key", mockFetch);
    expect(list).toHaveLength(1);
    expect(list[0].notice_id).toBe(816);

    const detail = await fetchUpdateNoticeDetail(816, "test_key", mockFetch);
    expect(detail.title).toContain("1.2.421");
    expect(detail.contents).toContain("테스트 본문");

    const firstCallHeaders = mockFetch.mock.calls[0][1]?.headers as Record<
      string,
      string
    >;
    expect(firstCallHeaders["x-nxopen-api-key"]).toBe("test_key");
  });

  it("throws when API key is missing or HTTP error is returned", async () => {
    const prevKey = process.env.NEXON_OPEN_API_KEY;
    delete process.env.NEXON_OPEN_API_KEY;
    try {
      await expect(listUpdateNotices(undefined)).rejects.toThrow(
        "NEXON_OPEN_API_KEY",
      );
    } finally {
      if (prevKey !== undefined) process.env.NEXON_OPEN_API_KEY = prevKey;
    }

    const errorFetch = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          error: { name: "OPENAPI00005", message: "Please input valid api key" },
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    });

    await expect(listUpdateNotices("bad_key", errorFetch)).rejects.toThrow(
      "OPENAPI00005",
    );

    const maintenanceFetch = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          error: {
            name: "OPENAPI00010",
            message: "Please wait until the game maintenance is finished",
          },
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      await listUpdateNotices("valid_key", maintenanceFetch);
      expect.unreachable("should throw NexonApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(NexonApiError);
      const apiErr = err as NexonApiError;
      expect(apiErr.status).toBe(400);
      expect(apiErr.errorCode).toBe("OPENAPI00010");
      expect(apiErr.errorMessage).toContain("maintenance");
      expect(apiErr.endpoint).toContain("/notice-update");
      expect(isNexonMaintenanceError(apiErr)).toBe(true);
    }

    expect(
      isNexonMaintenanceError(
        new NexonApiError({
          status: 403,
          endpoint: "https://open.api.nexon.com/maplestory/v1/notice-update",
          errorCode: "OPENAPI00005",
        }),
      ),
    ).toBe(false);
  });

  it("supports notice, notice-event, and notice-cashshop endpoints", async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/notice")) {
        return new Response(
          JSON.stringify({
            notice: [
              { title: "점검 안내", url: "https://maplestory.nexon.com/news/notice/1", notice_id: 1, date: "2026-12-01T00:00+09:00" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/notice-event")) {
        return new Response(
          JSON.stringify({
            event_notice: [
              {
                title: "윈터 이벤트",
                url: "https://maplestory.nexon.com/news/event/2",
                notice_id: 2,
                date: "2026-12-01T00:00+09:00",
                date_event_start: "2026-12-01T10:00+09:00",
                date_event_end: "2026-12-31T23:59+09:00",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/notice-cashshop")) {
        return new Response(
          JSON.stringify({
            cashshop_notice: [
              {
                title: "로얄 스타일",
                url: "https://maplestory.nexon.com/news/cashshop/3",
                notice_id: 3,
                date: "2026-12-01T00:00+09:00",
                ongoing_flag: "true",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          title: "로얄 스타일",
          url: "https://maplestory.nexon.com/news/cashshop/3",
          contents: "<p>캐시샵 상세</p>",
          date: "2026-12-01T00:00+09:00",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const notices = await listNotices("k", mockFetch);
    const events = await listEventNotices("k", mockFetch);
    const cashshop = await listCashshopNotices("k", mockFetch);
    const detail = await fetchNoticeDetailByCategory("notice-cashshop", 3, "k", mockFetch);

    expect(notices[0].notice_id).toBe(1);
    expect(events[0].date_event_start).toBe("2026-12-01T10:00+09:00");
    expect(cashshop[0].ongoing_flag).toBe("true");
    expect(detail.contents).toContain("캐시샵 상세");
  });
});
