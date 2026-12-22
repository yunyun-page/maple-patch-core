import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  CloudflareBlockError,
  GameMaintenanceError,
  combineLiveSplitNotices,
  createCrawlProxyFetch,
  extractRevisionNotes,
  extractTestworldOperationPeriod,
  fetchLatestLiveNoticeUrlViaCrawl,
  fetchLatestLiveNoticeViaCrawl,
  fetchLatestTestworldNotice,
  fetchLiveNoticeDetails,
  fetchLivePatchNoticeWithFallback,
  fetchPatchNotice,
  fetchPatchNoticeFromApi,
  inspectLatestLiveNoticeWithFallback,
  isAllowedCrawlProxyTarget,
  isCloudflareBlockError,
  isGameMaintenanceError,
  isLivePatchNoticeTitle,
  isTestworldPatchNoticeTitle,
  listLatestTestworldNotices,
  parsePatchHtml,
  redactProxySecrets,
  type FetchedPatchNotice,
} from "@/pipeline/fetcher";

const SAMPLE_HTML = `
<!doctype html>
<html>
  <head><title>클라이언트 1.2.421 업데이트 안내</title></head>
  <body>
    <div class="new_board_con">
      <h1>클라이언트 1.2.421 업데이트 안내</h1>
      <p>[수정] 11월 24일 코스모 확성기 발송 대상이 옥션 동일 그룹 월드로 변경되었습니다.</p>
      <table>
        <tr><th>스킬</th><th>변경 전</th><th>변경 후</th></tr>
        <tr><td>볼텍스 스피어</td><td>868% x 11회</td><td>1,194% x 8회</td></tr>
      </table>
      <p>특별 보급 패스 (메이플포인트 사용 불가, 명의당 1회)</p>
      <img src="/images/codi-kikyo.png" alt="키쿄" />
    </div>
  </body>
</html>
`;

describe("parsePatchHtml", () => {
  it("preserves markdown tables, parentheticals, revision notes, images, and deterministic sha256", () => {
    const res1 = parsePatchHtml(SAMPLE_HTML, "https://maplestory.nexon.com/news/update/816");
    const res2 = parsePatchHtml(SAMPLE_HTML, "https://maplestory.nexon.com/news/update/816");

    expect(res1.title).toContain("1.2.421");
    expect(res1.bodyText).toContain("| 볼텍스 스피어 | 868% x 11회 | 1,194% x 8회 |");
    expect(res1.bodyText).toContain("메이플포인트 사용 불가");
    expect(res1.revisionNotes.length).toBeGreaterThanOrEqual(1);
    expect(res1.imageUrls).toEqual(["https://maplestory.nexon.com/images/codi-kikyo.png"]);
    expect(res1.sha256).toBe(res2.sha256);
    expect(res1.sha256).toHaveLength(64);
  });

  it("ignores the board view-count header so hashes stay stable across syncs", () => {
    const htmlWithCount = (count: string) => `
      <div class="new_board_con">
        <h1>클라이언트 1.2.209 릴리즈(이벤트)</h1>
        <p>${count}</p>
        <p>2026.12.12</p>
        <p>본문 내용</p>
        <p>100</p>
      </div>`;

    const before = parsePatchHtml(htmlWithCount("50,481"), "https://maplestory.nexon.com/testworld/news/all/211");
    const after = parsePatchHtml(htmlWithCount("50,689"), "https://maplestory.nexon.com/testworld/news/all/211");

    expect(before.sha256).toBe(after.sha256);
    expect(before.bodyText).not.toContain("50,481");
    expect(before.bodyText).toContain("2026.12.12");
    // 날짜 뒤의 숫자만 줄은 조회수가 아니므로 보존합니다.
    expect(before.bodyText).toContain("100");
  });

  it("excludes the board header (.qs_info_wrap) from the body using real testworld DOM structure", () => {
    const fixture = readFileSync(
      path.join(process.cwd(), "tests/fixtures/testworld-notice.html"),
      "utf-8",
    );
    const url = "https://maplestory.nexon.com/testworld/news/all/211";
    const before = parsePatchHtml(fixture.replace("__VIEW_COUNT__", "50,481"), url);
    const after = parsePatchHtml(fixture.replace("__VIEW_COUNT__", "51,000"), url);

    // 본문 컨테이너(.new_board_con)만 추출하므로 조회수·헤더 날짜·바로가기가 본문에 섞이지 않습니다.
    expect(before.sha256).toBe(after.sha256);
    expect(before.bodyText).not.toContain("50,481");
    expect(before.bodyText).not.toContain("51,000");
    expect(before.bodyText).not.toContain("2026.12.12");
    expect(before.bodyText).not.toContain("link_copy_btn");
    expect(before.bodyText).toContain("1.챌린저스 월드");
    expect(before.bodyText).toContain("| 최고 레벨 | 300 | 350 |");
    expect(before.title).toContain("1.2.209");
    expect(before.publishedAt).toBe("2026-12-12");
    expect(before.latestRevisionDate).toBe("2026-12-13");
  });

  it("preserves titleOverride and publishedAt for Nexon API se-contents fragments", () => {
    const fragment = `
      <div class="se-contents">
        <p>[수정] 11월 24일 안내 문구가 변경되었습니다.</p>
        <table>
          <tr><th>항목</th><th>내용</th></tr>
          <tr><td>보상</td><td>1,000 메포</td></tr>
        </table>
      </div>
    `;
    const res = parsePatchHtml(
      fragment,
      "https://maplestory.nexon.com/news/update/816",
      {
        titleOverride: "클라이언트 1.2.421 업데이트 안내",
        publishedAt: "2026-11-19",
        noticeId: 816,
        source: "nexon-api",
      },
    );

    expect(res.title).toBe("클라이언트 1.2.421 업데이트 안내");
    expect(res.publishedAt).toBe("2026-11-19");
    expect(res.noticeId).toBe(816);
    expect(res.source).toBe("nexon-api");
    expect(res.bodyText).toContain("| 보상 | 1,000 메포 |");
    expect(res.revisionNotes.length).toBeGreaterThanOrEqual(1);
  });

  it("extracts multiple dated revision notes concatenated inside a markdown table cell", () => {
    const tableRevision =
      "| 12/3(목) 손자국메달 이벤트 내용이 추가되었습니다.(2026년 12월 3일(목) 오전 10시 수정)11/19(목) ver1.2.421 마이너버전(2) 패치를 통한 코스모 확성기 변경 사항입니다.(2026년 11월 24일(화) 오후 12시 45분 수정) |\n| --- |";
    const notes = extractRevisionNotes(tableRevision);

    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("손자국메달");
    expect(notes[0]).toContain("2026년 12월 3일");
    expect(notes[1]).toContain("코스모 확성기");
    expect(notes[1]).toContain("2026년 11월 24일");

    const parsed = parsePatchHtml(
      `<div class="se-contents"><table><tr><td>12/3(목) 손자국메달 이벤트 내용이 추가되었습니다.(2026년 12월 3일(목) 오전 10시 수정)</td></tr></table></div>`,
      "https://maplestory.nexon.com/news/update/816",
      { publishedAt: "2026-11-19", source: "nexon-api" },
    );
    expect(parsed.latestRevisionDate).toBe("2026-12-03");
  });

  it("matches baseline Cheerio DOM-mutation output byte-for-byte on tables, br tags, nested blocks, and large notices", async () => {
    const cheerio = await import("cheerio");

    // Reference implementation matching the original in-place Cheerio DOM mutation pipeline
    function baselineExtractBodyText(html: string): string {
      const $ = cheerio.load(html);
      $("script, style, noscript, iframe").remove();
      $(".qs_info_wrap").remove();

      const rootSelectors = [
        ".new_board_con",
        ".se-contents",
        ".board_view_con",
        ".contents_wrap",
        "article",
        "main",
      ];
      let root: ReturnType<typeof $> = $("body");
      for (const selector of rootSelectors) {
        const found = $(selector).first();
        if (found.length > 0) {
          root = found;
          break;
        }
      }

      root.find("table").each((_, table) => {
        const rows: string[][] = [];
        $(table)
          .find("tr")
          .each((__, tr) => {
            const cells: string[] = [];
            $(tr)
              .find("th, td")
              .each((___, cell) => {
                const text = $(cell).text().replace(/\s+/g, " ").trim();
                cells.push(text.replace(/\|/g, "\\|"));
              });
            if (cells.length > 0) rows.push(cells);
          });
        let md = "";
        if (rows.length > 0) {
          const colCount = Math.max(...rows.map((r) => r.length));
          const padded = rows.map((r) => [
            ...r,
            ...Array(Math.max(0, colCount - r.length)).fill(""),
          ]);
          const header = `| ${padded[0].join(" | ")} |`;
          const sep = `| ${Array(colCount).fill("---").join(" | ")} |`;
          const body = padded.slice(1).map((r) => `| ${r.join(" | ")} |`);
          md = ["", header, sep, ...body, ""].join("\n");
        }
        $(table).replaceWith(`\n${md}\n`);
      });

      root.find("br").replaceWith("\n");
      root.find("p, div, li, h1, h2, h3, h4, h5, h6").each((_, el) => {
        $(el).append("\n");
      });

      return root
        .text()
        .replace(/\r\n/g, "\n")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }

    const complexHtml = `
      <!doctype html>
      <html>
        <head><title>복합 구조 테스트</title><style>.hidden{display:none}</style></head>
        <body>
          <div class="contents_wrap">
            <div class="qs_info_wrap">
              <p>99,999</p>
              <p class="last">2026.12.17</p>
            </div>
            <div class="new_board_con">
              <script>window.__ignored = "should not appear";</script>
              <noscript>noscript ignored</noscript>
              <iframe>iframe ignored</iframe>
              <!-- HTML 주석 무시 -->
              <h1>대제목</h1>
              <div>
                <h2>중제목</h2>
                <p>첫 줄<br>둘째 줄<br/>셋째 줄   </p>
                <ul>
                  <li>항목 1<span>(인라인)</span></li>
                  <li><div>중첩 블록 항목 2</div></li>
                </ul>
              </div>
              <table>
                <thead><tr><th>구분</th><th>값 | 참고</th><th>비고</th></tr></thead>
                <tbody>
                  <tr><td>  다중   공백  </td><td>A | B</td></tr>
                  <tr><td><span>줄바꿈<br>셀</span></td><td>100%</td><td>완료</td></tr>
                </tbody>
              </table>
              <table><tr></tr></table>
              <div><p>중첩 테이블 앞</p><table><tr><td>외부</td><td><table><tr><td>내부</td></tr></table></td></tr></table></div>
              <h3>소제목 3</h3><h4>소제목 4</h4><h5>소제목 5</h5><h6>소제목 6</h6>
            </div>
          </div>
        </body>
      </html>
    `;

    const complexParsed = parsePatchHtml(
      complexHtml,
      "https://maplestory.nexon.com/news/update/999",
    );
    const complexExpected = baselineExtractBodyText(complexHtml);
    expect(complexParsed.bodyText).toBe(complexExpected);
    expect(complexParsed.bodyText).not.toContain("should not appear");
    expect(complexParsed.bodyText).not.toContain("noscript ignored");
    expect(complexParsed.bodyText).not.toContain("iframe ignored");
    expect(complexParsed.bodyText).not.toContain("HTML 주석");
    expect(complexParsed.bodyText).toContain("| 구분 | 값 \\| 참고 | 비고 |");
    expect(complexParsed.bodyText).toContain("| 다중 공백 | A \\| B |  |");

    // Large notice regression test built from data/raw/1.2.422-live.txt
    const rawLines = readFileSync(
      path.join(process.cwd(), "data/raw/1.2.422-live.txt"),
      "utf-8",
    ).split("\n");
    const htmlParts = [
      '<!doctype html><html><head><title>클라이언트 1.2.422 업데이트 안내</title></head><body><div class="new_board_con"><div class="se-contents">',
    ];
    for (let i = 0; i < rawLines.length; ) {
      const line = rawLines[i];
      if (
        line.startsWith("| ") &&
        i + 1 < rawLines.length &&
        rawLines[i + 1].startsWith("| ---")
      ) {
        htmlParts.push("<table>");
        const parseRow = (l: string) =>
          l
            .replace(/^\|\s*/, "")
            .replace(/\s*\|$/, "")
            .split(" | ")
            .map((c) => c.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
        htmlParts.push(
          `<tr>${parseRow(line).map((c) => `<th>${c}</th>`).join("")}</tr>`,
        );
        i += 2;
        while (i < rawLines.length && rawLines[i].startsWith("| ")) {
          htmlParts.push(
            `<tr>${parseRow(rawLines[i]).map((c) => `<td>${c}</td>`).join("")}</tr>`,
          );
          i++;
        }
        htmlParts.push("</table>");
      } else if (line.startsWith("## ")) {
        htmlParts.push(`<h2>${line.slice(3)}</h2>`);
        i++;
      } else if (line.trim() === "") {
        htmlParts.push("<br>");
        i++;
      } else {
        const escaped = line
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
        htmlParts.push(`<div><p>${escaped}</p></div>`);
        i++;
      }
    }
    htmlParts.push("</div></div></body></html>");
    const largeHtml = htmlParts.join("\n");

    const largeParsed = parsePatchHtml(
      largeHtml,
      "https://maplestory.nexon.com/news/update/819",
    );
    const largeExpected = baselineExtractBodyText(largeHtml);
    expect(largeParsed.bodyText).toBe(largeExpected);
    expect(largeParsed.sha256).toBe(
      parsePatchHtml(largeHtml, "https://maplestory.nexon.com/news/update/819")
        .sha256,
    );
  });
});

describe("fetchLivePatchNoticeWithFallback", () => {
  it("uses Nexon Open API when available", async () => {
    const mockFetch = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          title: "클라이언트 1.2.421 업데이트 안내",
          url: "https://maplestory.nexon.com/news/update/816",
          contents: '<div class="se-contents"><p>API 본문</p></div>',
          date: "2026-11-19T10:00+09:00",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await fetchLivePatchNoticeWithFallback({
      url: "https://maplestory.nexon.com/news/update/816",
      apiKey: "valid_key",
      fetchImpl: mockFetch,
    });

    expect(res.source).toBe("nexon-api");
    expect(res.noticeId).toBe(816);
    expect(res.bodyText).toContain("API 본문");
  });

  it("falls back to HTML crawling when Nexon Open API fails", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("open.api.nexon.com")) {
        return new Response("Too Many Requests", { status: 429 });
      }
      return new Response(SAMPLE_HTML, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    });

    try {
      const res = await fetchLivePatchNoticeWithFallback({
        url: "https://maplestory.nexon.com/news/update/816",
        apiKey: "rate_limited_key",
        fetchImpl: mockFetch,
      });

      expect(res.source).toBe("html-crawl");
      expect(res.title).toContain("1.2.421");
      expect(res.bodyText).toContain("볼텍스 스피어");
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("throws GameMaintenanceError with Cloudflare 403 diagnostic when API is in maintenance and HTML fallback is blocked", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("open.api.nexon.com")) {
        return new Response(
          JSON.stringify({
            error: {
              name: "OPENAPI00010",
              message: "Please wait until the game maintenance is finished",
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Forbidden", {
        status: 403,
        headers: { server: "cloudflare", "cf-ray": "abc123-IAD" },
      });
    });

    try {
      await fetchLivePatchNoticeWithFallback({
        latest: true,
        apiKey: "valid_key",
        fetchImpl: mockFetch,
      });
      expect.unreachable("should throw GameMaintenanceError");
    } catch (err) {
      expect(err).toBeInstanceOf(GameMaintenanceError);
      expect(isGameMaintenanceError(err)).toBe(true);
      expect((err as Error).message).toContain("OPENAPI00010");
      expect((err as Error).message).toContain("Cloudflare WAF/IP 차단");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("still succeeds via HTML fallback when API returns OPENAPI00010 and HTML crawl returns 200", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("open.api.nexon.com")) {
        return new Response(
          JSON.stringify({
            error: {
              name: "OPENAPI00010",
              message: "Please wait until the game maintenance is finished",
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(SAMPLE_HTML, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    });

    try {
      const res = await fetchLivePatchNoticeWithFallback({
        url: "https://maplestory.nexon.com/news/update/816",
        apiKey: "valid_key",
        fetchImpl: mockFetch,
      });
      expect(res.source).toBe("html-crawl");
      expect(res.title).toContain("1.2.421");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("merges split same-version live notices from Nexon Open API when latest is true", async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/notice-update")) {
        return new Response(
          JSON.stringify({
            update_notice: [
              {
                title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
                url: "https://maplestory.nexon.com/news/update/819",
                notice_id: 819,
                date: "2026-12-17T10:00+09:00",
              },
              {
                title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠, 개선사항 및 오류 수정)",
                url: "https://maplestory.nexon.com/news/update/818",
                notice_id: 818,
                date: "2026-12-17T09:50+09:00",
              },
              {
                title: "클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)",
                url: "https://maplestory.nexon.com/news/update/817",
                notice_id: 817,
                date: "2026-12-17T09:40+09:00",
              },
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
      const id = Number(new URL(url).searchParams.get("notice_id"));
      const titles: Record<number, string> = {
        819: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
        818: "클라이언트 1.2.422 업데이트 안내 (컨텐츠, 개선사항 및 오류 수정)",
        817: "클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)",
      };
      return new Response(
        JSON.stringify({
          title: titles[id],
          url: `https://maplestory.nexon.com/news/update/${id}`,
          contents: `<div class="se-contents"><p>본문 ${id}</p><img src="/img/${id}.png" /></div>`,
          date: "2026-12-17T10:00+09:00",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await fetchLivePatchNoticeWithFallback({
      latest: true,
      apiKey: "valid_key",
      fetchImpl: mockFetch,
    });

    expect(res.source).toBe("nexon-api");
    expect(res.title).toBe("클라이언트 1.2.422 업데이트 안내");
    expect(res.noticeId).toBe(819);
    expect(res.publishedAt).toBe("2026-12-17");
    expect(res.bodyText).toContain("본문 819");
    expect(res.bodyText).toContain("본문 818");
    expect(res.bodyText).toContain("본문 817");
    expect(res.bodyText).not.toContain("본문 816");
    expect(res.imageUrls).toEqual([
      "https://maplestory.nexon.com/img/819.png",
      "https://maplestory.nexon.com/img/818.png",
      "https://maplestory.nexon.com/img/817.png",
    ]);
    expect(res.sourceNotices).toEqual([
      {
        title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
        url: "https://maplestory.nexon.com/news/update/819",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠, 개선사항 및 오류 수정)",
        url: "https://maplestory.nexon.com/news/update/818",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)",
        url: "https://maplestory.nexon.com/news/update/817",
      },
    ]);
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });

  it("keeps single-notice format unchanged when only one live notice matches the latest version", async () => {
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
              {
                title: "클라이언트 1.2.420 업데이트 안내",
                url: "https://maplestory.nexon.com/news/update/815",
                notice_id: 815,
                date: "2026-10-15T10:00+09:00",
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
          contents: '<div class="se-contents"><p>단일 본문</p></div>',
          date: "2026-11-19T10:00+09:00",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await fetchLivePatchNoticeWithFallback({
      latest: true,
      apiKey: "valid_key",
      fetchImpl: mockFetch,
    });

    expect(res.sourceNotices).toBeUndefined();
    expect(res.bodyText).toBe("단일 본문");
    expect(res.noticeId).toBe(816);
  });

  it("merges split same-version live notices via HTML crawl and handles duplicate empty-text links", async () => {
    const listHtml = `
      <ul>
        <li>
          <a href="/news/update/819"><img src="/thumb.png" /></a>
          <a href="/news/update/819">클라이언트 1.2.422 업데이트 안내 (이벤트)</a>
        </li>
        <li><a href="/news/update/818">클라이언트 1.2.422 업데이트 안내 (컨텐츠)</a></li>
        <li><a href="/news/update/816">클라이언트 1.2.421 업데이트 안내</a></li>
      </ul>
    `;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/News/Update")) {
        return new Response(listHtml, { status: 200 });
      }
      const id = url.split("/").at(-1);
      return new Response(
        `<div class="contents_wrap"><h1 class="qs_title">클라이언트 1.2.422 업데이트 안내 (${id})</h1><div class="new_board_con"><p>크롤 본문 ${id}</p></div></div>`,
        { status: 200 },
      );
    });

    const res = await fetchLivePatchNoticeWithFallback({
      latest: true,
      preferCrawl: true,
      fetchImpl: mockFetch,
    });

    expect(res.source).toBe("html-crawl");
    expect(res.title).toBe("클라이언트 1.2.422 업데이트 안내");
    expect(res.bodyText).toContain("크롤 본문 819");
    expect(res.bodyText).toContain("크롤 본문 818");
    expect(res.bodyText).not.toContain("816");
    expect(res.sourceNotices).toHaveLength(2);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it("filters unversioned and non-patch live titles via isLivePatchNoticeTitle", () => {
    expect(isLivePatchNoticeTitle("클라이언트 1.2.422 업데이트 안내")).toBe(true);
    expect(
      isLivePatchNoticeTitle("클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)"),
    ).toBe(true);
    expect(
      isLivePatchNoticeTitle("[패치완료] 12/18(금) ver1.2.422 마이너(2) 패치"),
    ).toBe(true);

    expect(isLivePatchNoticeTitle("")).toBe(false);
    expect(isLivePatchNoticeTitle("[안내] 2026 겨울 쇼케이스 안내")).toBe(false);
    expect(isLivePatchNoticeTitle("메이플스토리 업데이트 미리보기")).toBe(false);
    expect(isLivePatchNoticeTitle("1.2.422 업데이트 점검 안내")).toBe(false);
    expect(isLivePatchNoticeTitle("1.2.422 업데이트 보상 지급 안내")).toBe(false);
    expect(isLivePatchNoticeTitle("1.2.422 업데이트 미리보기")).toBe(false);
    expect(isLivePatchNoticeTitle("클라이언트 1.2.422 사전 안내")).toBe(false);
    expect(isLivePatchNoticeTitle("클라이언트 1.2.422 감사 인사")).toBe(false);
  });

  it("skips pinned unversioned and non-patch notices at index 0 in Nexon Open API and throws when none qualify", async () => {
    const apiNotices = [
      {
        title: "[안내] 2026 겨울 업데이트 쇼케이스",
        url: "https://maplestory.nexon.com/news/update/900",
        notice_id: 900,
        date: "2026-12-20T10:00+09:00",
      },
      {
        title: "1.2.422 업데이트 점검 안내",
        url: "https://maplestory.nexon.com/news/update/899",
        notice_id: 899,
        date: "2026-12-19T10:00+09:00",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
        url: "https://maplestory.nexon.com/news/update/819",
        notice_id: 819,
        date: "2026-12-17T10:00+09:00",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠)",
        url: "https://maplestory.nexon.com/news/update/818",
        notice_id: 818,
        date: "2026-12-17T09:50+09:00",
      },
      {
        title: "클라이언트 1.2.421 업데이트 안내",
        url: "https://maplestory.nexon.com/news/update/816",
        notice_id: 816,
        date: "2026-11-19T10:00+09:00",
      },
    ];

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/notice-update")) {
        return new Response(JSON.stringify({ update_notice: apiNotices }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const id = Number(new URL(url).searchParams.get("notice_id"));
      const item = apiNotices.find((n) => n.notice_id === id)!;
      return new Response(
        JSON.stringify({
          title: item.title,
          url: item.url,
          contents: `<div class="se-contents"><p>본문 ${id}</p></div>`,
          date: item.date,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await fetchPatchNoticeFromApi({
      apiKey: "valid_key",
      fetchImpl: mockFetch,
    });
    expect(res.title).toBe("클라이언트 1.2.422 업데이트 안내");
    expect(res.noticeId).toBe(819);
    expect(res.bodyText).toContain("본문 819");
    expect(res.bodyText).toContain("본문 818");
    expect(res.bodyText).not.toContain("본문 900");
    expect(res.bodyText).not.toContain("본문 899");
    expect(res.sourceNotices?.map((n) => n.url)).toEqual([
      "https://maplestory.nexon.com/news/update/819",
      "https://maplestory.nexon.com/news/update/818",
    ]);

    const unversionedOnlyFetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          update_notice: [
            {
              title: "[안내] 2026 겨울 업데이트 쇼케이스",
              url: "https://maplestory.nexon.com/news/update/900",
              notice_id: 900,
              date: "2026-12-20T10:00+09:00",
            },
            {
              title: "1.2.422 업데이트 점검 안내",
              url: "https://maplestory.nexon.com/news/update/899",
              notice_id: 899,
              date: "2026-12-19T10:00+09:00",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      fetchPatchNoticeFromApi({
        apiKey: "valid_key",
        fetchImpl: unversionedOnlyFetch,
      }),
    ).rejects.toThrow(/버전이 포함된 패치 공지를 찾지 못했습니다/);
  });

  it("skips pinned unversioned and non-patch notices at index 0 in HTML crawl and throws when none qualify", async () => {
    const listHtml = `
      <ul>
        <li><a href="/news/update/900">[안내] 2026 겨울 업데이트 미리보기</a></li>
        <li><a href="/news/update/899">1.2.422 업데이트 점검 안내</a></li>
        <li><a href="/news/update/819">클라이언트 1.2.422 업데이트 안내 (이벤트)</a></li>
        <li><a href="/news/update/818">클라이언트 1.2.422 업데이트 안내 (컨텐츠)</a></li>
        <li><a href="/news/update/816">클라이언트 1.2.421 업데이트 안내</a></li>
      </ul>
    `;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/News/Update")) {
        return new Response(listHtml, { status: 200 });
      }
      const id = url.split("/").at(-1);
      return new Response(
        `<div class="contents_wrap"><h1 class="qs_title">클라이언트 1.2.422 업데이트 안내 (${id})</h1><div class="new_board_con"><p>크롤 본문 ${id}</p></div></div>`,
        { status: 200 },
      );
    });

    const latestUrl = await fetchLatestLiveNoticeUrlViaCrawl(mockFetch);
    expect(latestUrl).toBe("https://maplestory.nexon.com/news/update/819");

    const res = await fetchLatestLiveNoticeViaCrawl(mockFetch);
    expect(res.title).toBe("클라이언트 1.2.422 업데이트 안내");
    expect(res.bodyText).toContain("크롤 본문 819");
    expect(res.bodyText).toContain("크롤 본문 818");
    expect(res.bodyText).not.toContain("900");
    expect(res.sourceNotices?.map((n) => n.url)).toEqual([
      "https://maplestory.nexon.com/news/update/819",
      "https://maplestory.nexon.com/news/update/818",
    ]);

    const unversionedListFetch = vi.fn<typeof fetch>(async () =>
      new Response(
        `<ul><li><a href="/news/update/900">[안내] 2026 겨울 업데이트 미리보기</a></li></ul>`,
        { status: 200 },
      ),
    );
    await expect(
      fetchLatestLiveNoticeViaCrawl(unversionedListFetch),
    ).rejects.toThrow(/버전이 포함된 패치 공지를 찾지 못했습니다/);
    await expect(
      fetchLatestLiveNoticeUrlViaCrawl(unversionedListFetch),
    ).rejects.toThrow(/버전이 포함된 패치 공지를 찾지 못했습니다/);
  });

  it("preserves scrolled-off same-version live split notices in both Nexon API and HTML crawl paths", async () => {
    const preserved = [
      {
        title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
        url: "https://maplestory.nexon.com/News/Update/819/",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠, 개선사항 및 오류 수정)",
        url: "https://maplestory.nexon.com/news/update/818",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)",
        url: "https://maplestory.nexon.com/news/update/817",
      },
      {
        title: "클라이언트 1.2.421 업데이트 안내",
        url: "https://maplestory.nexon.com/news/update/816",
      },
      {
        title: "1.2.422 업데이트 점검 안내",
        url: "https://maplestory.nexon.com/news/update/899",
      },
    ];

    const titlesById: Record<number, string> = {
      819: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
      818: "클라이언트 1.2.422 업데이트 안내 (컨텐츠, 개선사항 및 오류 수정)",
      817: "클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)",
    };

    // 1) Nexon API path: only 819 remains on page 1; 818 and 817 are restored via loadPreservedNotices
    const apiFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/notice-update")) {
        return new Response(
          JSON.stringify({
            update_notice: [
              {
                title: titlesById[819],
                url: "https://maplestory.nexon.com/news/update/819",
                notice_id: 819,
                date: "2026-12-17T10:00+09:00",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const id = Number(new URL(url).searchParams.get("notice_id"));
      return new Response(
        JSON.stringify({
          title: titlesById[id],
          url: `https://maplestory.nexon.com/news/update/${id}`,
          contents: `<div class="se-contents"><p>공통 본문 ${id}</p></div>`,
          date: "2026-12-17T10:00+09:00",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const apiRes = await fetchLivePatchNoticeWithFallback({
      latest: true,
      apiKey: "valid_key",
      fetchImpl: apiFetch,
      loadPreservedNotices: async (version) => {
        expect(version).toBe("1.2.422");
        return preserved;
      },
    });

    expect(apiRes.source).toBe("nexon-api");
    expect(apiRes.sourceNotices?.map((n) => n.url)).toEqual([
      "https://maplestory.nexon.com/news/update/819",
      "https://maplestory.nexon.com/news/update/818",
      "https://maplestory.nexon.com/news/update/817",
    ]);
    expect(apiRes.bodyText).toContain("공통 본문 819");
    expect(apiRes.bodyText).toContain("공통 본문 818");
    expect(apiRes.bodyText).toContain("공통 본문 817");
    expect(apiRes.bodyText).not.toContain("816");
    expect(apiRes.bodyText).not.toContain("899");
    expect(apiFetch).toHaveBeenCalledTimes(4);

    // 2) HTML crawl path: only 819 remains on page 1; 818 and 817 are restored via loadPreservedNotices
    const crawlFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/News/Update")) {
        return new Response(
          `<ul><li><a href="/news/update/819">${titlesById[819]}</a></li></ul>`,
          { status: 200 },
        );
      }
      const id = Number(url.split("/").at(-1));
      return new Response(
        `<div class="contents_wrap"><h1 class="qs_title">${titlesById[id]}</h1><div class="new_board_con"><p>공통 본문 ${id}</p></div></div>`,
        { status: 200 },
      );
    });

    const crawlRes = await fetchLivePatchNoticeWithFallback({
      latest: true,
      preferCrawl: true,
      fetchImpl: crawlFetch,
      loadPreservedNotices: async (version) => {
        expect(version).toBe("1.2.422");
        return preserved;
      },
    });

    expect(crawlRes.source).toBe("html-crawl");
    expect(crawlRes.sourceNotices?.map((n) => n.url)).toEqual([
      "https://maplestory.nexon.com/news/update/819",
      "https://maplestory.nexon.com/news/update/818",
      "https://maplestory.nexon.com/news/update/817",
    ]);
    expect(crawlRes.sha256).toBe(apiRes.sha256);
    expect(crawlRes.bodyText).toBe(apiRes.bodyText);
    expect(crawlFetch).toHaveBeenCalledTimes(4);
  });

  it("sorts split live notices canonically in descending noticeId order so reversed inputs and API vs crawl produce identical sha256", async () => {
    const makeFetched = (
      id: number,
      withNoticeId: boolean,
    ): FetchedPatchNotice => ({
      sourceUrl: `https://maplestory.nexon.com/news/update/${id}`,
      title: `클라이언트 1.2.422 업데이트 안내 (${id})`,
      bodyText: `본문 내용 ${id}`,
      revisionNotes: [`[수정] ${id} 수정 내역`],
      imageUrls: [`https://maplestory.nexon.com/img/${id}.png`],
      sha256: "unused",
      fetchedAt: "2026-12-17T00:00:00.000Z",
      publishedAt: "2026-12-17",
      ...(withNoticeId ? { noticeId: id, source: "nexon-api" } : { source: "html-crawl" }),
    });

    const ascendingApi = combineLiveSplitNotices(
      [makeFetched(817, true), makeFetched(818, true), makeFetched(819, true)],
      "1.2.422",
    );
    const descendingApi = combineLiveSplitNotices(
      [makeFetched(819, true), makeFetched(818, true), makeFetched(817, true)],
      "1.2.422",
    );
    const ascendingCrawl = combineLiveSplitNotices(
      [makeFetched(817, false), makeFetched(818, false), makeFetched(819, false)],
      "1.2.422",
    );

    expect(ascendingApi.noticeId).toBe(819);
    expect(ascendingApi.bodyText).toBe(descendingApi.bodyText);
    expect(ascendingApi.sourceNotices).toEqual(descendingApi.sourceNotices);
    expect(ascendingApi.imageUrls).toEqual(descendingApi.imageUrls);
    expect(ascendingApi.revisionNotes).toEqual(descendingApi.revisionNotes);
    expect(ascendingApi.sha256).toBe(descendingApi.sha256);

    // Crawl path (without noticeId) falls back to extractNoticeIdFromUrl(sourceUrl) and matches API hash
    expect(ascendingCrawl.bodyText).toBe(descendingApi.bodyText);
    expect(ascendingCrawl.sourceNotices).toEqual(descendingApi.sourceNotices);
    expect(ascendingCrawl.imageUrls).toEqual(descendingApi.imageUrls);
    expect(ascendingCrawl.revisionNotes).toEqual(descendingApi.revisionNotes);
    expect(ascendingCrawl.sha256).toBe(descendingApi.sha256);
    expect(ascendingCrawl.sourceNotices?.map((n) => n.url)).toEqual([
      "https://maplestory.nexon.com/news/update/819",
      "https://maplestory.nexon.com/news/update/818",
      "https://maplestory.nexon.com/news/update/817",
    ]);

    // End-to-end API (ascending order) vs HTML crawl (descending order) produce identical sha256
    const reversedApiFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/notice-update")) {
        return new Response(
          JSON.stringify({
            update_notice: [
              {
                title: "클라이언트 1.2.422 업데이트 안내 (817)",
                url: "https://maplestory.nexon.com/news/update/817",
                notice_id: 817,
                date: "2026-12-17T09:40+09:00",
              },
              {
                title: "클라이언트 1.2.422 업데이트 안내 (818)",
                url: "https://maplestory.nexon.com/news/update/818",
                notice_id: 818,
                date: "2026-12-17T09:50+09:00",
              },
              {
                title: "클라이언트 1.2.422 업데이트 안내 (819)",
                url: "https://maplestory.nexon.com/news/update/819",
                notice_id: 819,
                date: "2026-12-17T10:00+09:00",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const id = Number(new URL(url).searchParams.get("notice_id"));
      return new Response(
        JSON.stringify({
          title: `클라이언트 1.2.422 업데이트 안내 (${id})`,
          url: `https://maplestory.nexon.com/news/update/${id}`,
          contents: `<div class="se-contents"><p>동일 본문 ${id}</p></div>`,
          date: "2026-12-17T10:00+09:00",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const descendingCrawlFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/News/Update")) {
        return new Response(
          `<ul>
            <li><a href="/news/update/819">클라이언트 1.2.422 업데이트 안내 (819)</a></li>
            <li><a href="/news/update/818">클라이언트 1.2.422 업데이트 안내 (818)</a></li>
            <li><a href="/news/update/817">클라이언트 1.2.422 업데이트 안내 (817)</a></li>
          </ul>`,
          { status: 200 },
        );
      }
      const id = Number(url.split("/").at(-1));
      return new Response(
        `<div class="contents_wrap"><h1 class="qs_title">클라이언트 1.2.422 업데이트 안내 (${id})</h1><div class="new_board_con"><p>동일 본문 ${id}</p></div></div>`,
        { status: 200 },
      );
    });

    const apiCombined = await fetchLivePatchNoticeWithFallback({
      latest: true,
      apiKey: "valid_key",
      fetchImpl: reversedApiFetch,
    });
    const crawlCombined = await fetchLivePatchNoticeWithFallback({
      latest: true,
      preferCrawl: true,
      fetchImpl: descendingCrawlFetch,
    });

    expect(apiCombined.sha256).toBe(crawlCombined.sha256);
    expect(apiCombined.bodyText).toBe(crawlCombined.bodyText);
    expect(apiCombined.sourceNotices).toEqual(crawlCombined.sourceNotices);
  });
});

describe("two-stage live fetcher (inspectLatestLiveNoticeWithFallback + fetchLiveNoticeDetails)", () => {
  const splitApiNotices = [
    {
      title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
      url: "https://maplestory.nexon.com/news/update/819",
      notice_id: 819,
      date: "2026-12-17T10:00+09:00",
    },
    {
      title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠, 개선사항 및 오류 수정)",
      url: "https://maplestory.nexon.com/news/update/818",
      notice_id: 818,
      date: "2026-12-17T09:50+09:00",
    },
    {
      title: "클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)",
      url: "https://maplestory.nexon.com/news/update/817",
      notice_id: 817,
      date: "2026-12-17T09:40+09:00",
    },
    {
      title: "클라이언트 1.2.421 업데이트 안내",
      url: "https://maplestory.nexon.com/news/update/816",
      notice_id: 816,
      date: "2026-11-19T10:00+09:00",
    },
  ];

  function createSplitApiFetch() {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/notice-update")) {
        return new Response(JSON.stringify({ update_notice: splitApiNotices }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const id = Number(new URL(url).searchParams.get("notice_id"));
      const item = splitApiNotices.find((n) => n.notice_id === id);
      return new Response(
        JSON.stringify({
          title: item?.title ?? `공지 ${id}`,
          url: item?.url ?? `https://maplestory.nexon.com/news/update/${id}`,
          contents: `<div class="se-contents"><p>본문 ${id}</p><img src="/img/${id}.png" /></div>`,
          date: item?.date ?? "2026-12-17T10:00+09:00",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    return { mockFetch, requestedUrls };
  }

  it("inspects list metadata with 1 request and 0 detail requests, then loads details without repeating list fetch", async () => {
    const { mockFetch, requestedUrls } = createSplitApiFetch();

    const candidate = await inspectLatestLiveNoticeWithFallback({
      apiKey: "valid_key",
      fetchImpl: mockFetch,
    });

    expect(candidate.source).toBe("nexon-api");
    expect(candidate.version).toBe("1.2.422");
    expect(candidate.primaryTitle).toBe("클라이언트 1.2.422 업데이트 안내 (이벤트)");
    expect(candidate.publishedAt).toBe("2026-12-17");
    expect(candidate.notices).toHaveLength(3);
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toMatch(/\/notice-update$/);

    const twoStageResult = await fetchLiveNoticeDetails(candidate, {
      apiKey: "valid_key",
      fetchImpl: mockFetch,
    });

    // Total requests across both stages: 1 list + 3 details (never re-lists)
    expect(requestedUrls.filter((u) => u.endsWith("/notice-update"))).toHaveLength(1);
    expect(requestedUrls.filter((u) => u.includes("/notice-update/detail"))).toHaveLength(3);

    // Output matches fetchLivePatchNoticeWithFallback identically (ignoring fetchedAt timestamp)
    const { mockFetch: wrapperFetch } = createSplitApiFetch();
    const wrapperResult = await fetchLivePatchNoticeWithFallback({
      latest: true,
      apiKey: "valid_key",
      fetchImpl: wrapperFetch,
    });

    expect({ ...twoStageResult, fetchedAt: "" }).toEqual({
      ...wrapperResult,
      fetchedAt: "",
    });
  });

  it("falls back to HTML crawl list in stage 1 without fetching detail pages and propagates maintenance/Cloudflare errors", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const listHtml = `
      <ul>
        <li><a href="/news/update/819">클라이언트 1.2.422 업데이트 안내 (이벤트)</a></li>
        <li><a href="/news/update/818">클라이언트 1.2.422 업데이트 안내 (컨텐츠)</a></li>
        <li><a href="/news/update/817">클라이언트 1.2.422 업데이트 안내 (메카닉 리마스터)</a></li>
        <li><a href="/news/update/816">클라이언트 1.2.421 업데이트 안내</a></li>
      </ul>
    `;
    const requestedUrls: string[] = [];
    const fallbackFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("open.api.nexon.com")) {
        return new Response("Rate Limited", { status: 429 });
      }
      if (url.endsWith("/News/Update")) {
        return new Response(listHtml, { status: 200 });
      }
      throw new Error(`Unexpected detail fetch during stage 1: ${url}`);
    });

    try {
      const candidate = await inspectLatestLiveNoticeWithFallback({
        apiKey: "rate_limited_key",
        fetchImpl: fallbackFetch,
      });

      expect(candidate.source).toBe("html-crawl");
      expect(candidate.version).toBe("1.2.422");
      expect(candidate.publishedAt).toBeUndefined();
      expect(candidate.notices).toHaveLength(3);
      expect(requestedUrls.filter((u) => u.endsWith("/News/Update"))).toHaveLength(1);
      expect(requestedUrls.filter((u) => /\/news\/update\/\d+$/i.test(u))).toHaveLength(0);

      // Cloudflare 403 propagation in stage 1
      const cfFetch = vi.fn<typeof fetch>(async () =>
        new Response("Forbidden", {
          status: 403,
          headers: { server: "cloudflare", "cf-ray": "stage1-ray" },
        }),
      );
      await expect(
        inspectLatestLiveNoticeWithFallback({
          preferCrawl: true,
          fetchImpl: cfFetch,
        }),
      ).rejects.toBeInstanceOf(CloudflareBlockError);

      // GameMaintenanceError propagation when API returns OPENAPI00010 and crawl fails
      const maintFetch = vi.fn<typeof fetch>(async (input) => {
        if (String(input).includes("open.api.nexon.com")) {
          return new Response(
            JSON.stringify({
              error: { name: "OPENAPI00010", message: "Maintenance" },
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Forbidden", {
          status: 403,
          headers: { server: "cloudflare", "cf-ray": "maint-ray" },
        });
      });
      await expect(
        inspectLatestLiveNoticeWithFallback({
          apiKey: "valid_key",
          fetchImpl: maintFetch,
        }),
      ).rejects.toBeInstanceOf(GameMaintenanceError);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe("testworld automatic discovery", () => {
  const listHtml = `
    <table class="test_world_list01">
      <tr><td><a href="/testworld/news/all/211">수정 클라이언트 1.2.209 릴리즈(이벤트)</a></td></tr>
      <tr><td><a href="/testworld/news/all/210">클라이언트 1.2.209 릴리즈(컨텐츠, 개선사항)</a></td></tr>
      <tr><td><a href="/testworld/news/all/209">클라이언트 1.2.209 릴리즈(메카닉 리마스터)</a></td></tr>
      <tr><td><a href="/testworld/news/all/208">클라이언트 1.2.208 릴리즈</a></td></tr>
    </table>`;

  it("finds every latest-version notice, excluding older release notices", async () => {
    const mockFetch = vi.fn<typeof fetch>(async () =>
      new Response(listHtml, { status: 200 }),
    );
    const notices = await listLatestTestworldNotices(mockFetch);

    expect(notices.map(({ url }) => url)).toEqual([
      "https://maplestory.nexon.com/testworld/news/all/211",
      "https://maplestory.nexon.com/testworld/news/all/210",
      "https://maplestory.nexon.com/testworld/news/all/209",
    ]);
    expect(notices.every(({ version }) => version === "1.2.209")).toBe(true);
  });

  it("fetches and combines split notices for one test client release", async () => {
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/testworld/main")) {
        return new Response(listHtml, { status: 200 });
      }
      const id = url.split("/").at(-1);
      return new Response(
        `<div class="new_board_con"><h1>클라이언트 1.2.209 릴리즈</h1><p>본문 ${id}</p></div>`,
        { status: 200 },
      );
    });
    const notice = await fetchLatestTestworldNotice(mockFetch);

    expect(notice.title).toContain("1.2.209");
    expect(notice.bodyText).toContain("본문 211");
    expect(notice.bodyText).toContain("본문 210");
    expect(notice.bodyText).toContain("본문 209");
    expect(notice.bodyText).not.toContain("본문 208");
    expect(notice.sourceNotices).toEqual([
      {
        title: "수정 클라이언트 1.2.209 릴리즈(이벤트)",
        url: "https://maplestory.nexon.com/testworld/news/all/211",
      },
      {
        title: "클라이언트 1.2.209 릴리즈(컨텐츠, 개선사항)",
        url: "https://maplestory.nexon.com/testworld/news/all/210",
      },
      {
        title: "클라이언트 1.2.209 릴리즈(메카닉 리마스터)",
        url: "https://maplestory.nexon.com/testworld/news/all/209",
      },
    ]);
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });

  it("preserves earlier same-version notices that scrolled off /testworld/main", async () => {
    const minorListHtml = `
      <div class="test_world_list01">
        <ul>
          <li><a href="/testworld/news/all/213">[패치완료] 12/15(화) ver1.2.209 마이너(2) 패치</a></li>
          <li><a href="/testworld/news/all/211">수정 클라이언트 1.2.209 릴리즈(이벤트)</a></li>
        </ul>
      </div>
    `;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/testworld/main")) {
        return new Response(minorListHtml, { status: 200 });
      }
      const id = url.split("/").at(-1);
      const dateStr = id === "213" ? "2026.12.15" : "2026.12.12";
      return new Response(
        `<div class="contents_wrap"><div class="qs_info_wrap"><p class="last">${dateStr}</p></div><div class="new_board_con"><h1>클라이언트 1.2.209</h1><p>본문 ${id}</p></div></div>`,
        { status: 200 },
      );
    });

    const notice = await fetchLatestTestworldNotice(mockFetch, {
      loadPreservedNotices: async () => [
        {
          title: "수정 클라이언트 1.2.209 릴리즈(이벤트)",
          url: "https://maplestory.nexon.com/testworld/news/all/211",
        },
        {
          title: "클라이언트 1.2.209 릴리즈(컨텐츠, 개선사항)",
          url: "https://maplestory.nexon.com/testworld/news/all/210",
        },
        {
          title: "클라이언트 1.2.209 릴리즈(메카닉 리마스터)",
          url: "https://maplestory.nexon.com/testworld/news/all/209",
        },
        {
          title: "클라이언트 1.2.208 릴리즈",
          url: "https://maplestory.nexon.com/testworld/news/all/208",
        },
      ],
    });

    expect(notice.sourceNotices?.map((n) => n.url)).toEqual([
      "https://maplestory.nexon.com/testworld/news/all/213",
      "https://maplestory.nexon.com/testworld/news/all/211",
      "https://maplestory.nexon.com/testworld/news/all/210",
      "https://maplestory.nexon.com/testworld/news/all/209",
    ]);
    expect(notice.bodyText).toContain("본문 213");
    expect(notice.bodyText).toContain("본문 210");
    expect(notice.bodyText).toContain("본문 209");
    expect(notice.bodyText).not.toContain("본문 208");
    expect(notice.publishedAt).toBe("2026-12-12");
    expect(notice.latestRevisionDate).toBe("2026-12-15");
  });

  it("filters out non-patch testworld notices (thank-you, tester rewards, maintenance)", async () => {
    expect(
      isTestworldPatchNoticeTitle("클라이언트 1.2.209 릴리즈(메카닉 리마스터)"),
    ).toBe(true);
    expect(
      isTestworldPatchNoticeTitle(
        "[패치완료] 12/15(화) ver1.2.209 마이너(2) 패치 (15:40 적용)",
      ),
    ).toBe(true);
    expect(
      isTestworldPatchNoticeTitle("클라이언트 1.2.209 테스트월드 감사 인사"),
    ).toBe(false);
    expect(
      isTestworldPatchNoticeTitle("1.2.209 테스터 보상 지급 안내"),
    ).toBe(false);
    expect(
      isTestworldPatchNoticeTitle("ver1.2.209 테스트월드 점검 안내"),
    ).toBe(false);

    const mixedHtml = `
      <div class="test_world_list01">
        <ul>
          <li><a href="/testworld/news/all/215">1.2.209 테스터 보상 지급 안내</a></li>
          <li><a href="/testworld/news/all/214">클라이언트 1.2.209 테스트월드 감사 안내</a></li>
          <li><a href="/testworld/news/all/213">[패치완료] 12/15(화) ver1.2.209 마이너(2) 패치</a></li>
          <li><a href="/testworld/news/all/211">수정 클라이언트 1.2.209 릴리즈(이벤트)</a></li>
        </ul>
      </div>
    `;
    const mockFetch = vi.fn<typeof fetch>(
      async () => new Response(mixedHtml, { status: 200 }),
    );
    const notices = await listLatestTestworldNotices(mockFetch);
    expect(notices.map((n) => n.url)).toEqual([
      "https://maplestory.nexon.com/testworld/news/all/213",
      "https://maplestory.nexon.com/testworld/news/all/211",
    ]);
  });

  it("extracts official testworld operation period from '[오픈] 테스트월드 운영기간 안내' notice without fetching it as patch body", async () => {
    expect(
      extractTestworldOperationPeriod(
        "[오픈] 테스트월드 운영기간 안내(2026.12.12~2026.12.17)",
      ),
    ).toEqual({ startDate: "2026-12-12", endDate: "2026-12-17" });
    expect(
      extractTestworldOperationPeriod(
        "[오픈] 테스트월드 운영기간 안내(2026.12.29(화) ~ 01.04(월))",
      ),
    ).toEqual({ startDate: "2026-12-29", endDate: "2027-01-04" });
    expect(
      extractTestworldOperationPeriod("1.2.209 테스터 보상 지급 안내"),
    ).toBeNull();

    const listWithPeriod = `
      <div class="test_world_list01">
        <ul>
          <li><a href="/testworld/news/all/216">[오픈] 테스트월드 운영기간 안내(2026.12.12~2026.12.17)</a></li>
          <li><a href="/testworld/news/all/211">수정 클라이언트 1.2.209 릴리즈(이벤트)</a></li>
        </ul>
      </div>
    `;
    const fetchedUrls: string[] = [];
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith("/testworld/main")) {
        return new Response(listWithPeriod, { status: 200 });
      }
      return new Response(
        `<div class="contents_wrap"><div class="qs_info_wrap"><p class="last">2026.12.12</p></div><div class="new_board_con"><h1>클라이언트 1.2.209 릴리즈</h1><p>본문</p></div></div>`,
        { status: 200 },
      );
    });

    const notice = await fetchLatestTestworldNotice(mockFetch);
    expect(notice.periodStart).toBe("2026-12-12");
    expect(notice.periodEnd).toBe("2026-12-17");
    expect(notice.publishedAt).toBe("2026-12-12");
    expect(fetchedUrls).not.toContain(
      "https://maplestory.nexon.com/testworld/news/all/216",
    );
  });

  it("throws CloudflareBlockError when testworld list returns 403 from Cloudflare, and plain Error for non-Cloudflare 403", async () => {
    const cfFetch = vi.fn<typeof fetch>(async () => {
      return new Response("Forbidden", {
        status: 403,
        headers: { server: "cloudflare", "cf-ray": "xyz-ORD" },
      });
    });

    try {
      await listLatestTestworldNotices(cfFetch);
      expect.unreachable("should throw CloudflareBlockError");
    } catch (err) {
      expect(err).toBeInstanceOf(CloudflareBlockError);
      expect(isCloudflareBlockError(err)).toBe(true);
      expect((err as CloudflareBlockError).cfRay).toBe("xyz-ORD");
      expect((err as Error).message).toMatch(/Cloudflare WAF\/IP 차단/);
    }

    const plainFetch = vi.fn<typeof fetch>(async () => {
      return new Response("Forbidden", {
        status: 403,
        headers: { server: "nginx" },
      });
    });

    try {
      await listLatestTestworldNotices(plainFetch);
      expect.unreachable("should throw Error");
    } catch (err) {
      expect(isCloudflareBlockError(err)).toBe(false);
      expect((err as Error).message).toContain("접근 차단 응답 (403)");
    }
  });
});

describe("egress proxy fallback for HTML crawls", () => {
  const cf403Response = () =>
    new Response("Forbidden", {
      status: 403,
      headers: { server: "cloudflare", "cf-ray": "cf-edge-ORD" },
    });

  it("retries once via proxy on direct Cloudflare 403 and returns parsed notice on HTTP 200 across all HTML crawl entry points", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const noticeUrl = "https://maplestory.nexon.com/news/update/816";
    const listHtml = `
      <table class="test_world_list01">
        <tr><td><a href="/testworld/news/all/211">클라이언트 1.2.209 릴리즈(이벤트)</a></td></tr>
      </table>`;
    const liveListHtml = `
      <ul>
        <li><a href="/news/update/816">클라이언트 1.2.421 업데이트 안내</a></li>
      </ul>`;

    try {
      // 1) fetchPatchNotice
      const direct1 = vi.fn<typeof fetch>(async () => cf403Response());
      const proxy1 = vi.fn<typeof fetch>(async () => new Response(SAMPLE_HTML, { status: 200 }));
      const notice = await fetchPatchNotice(noticeUrl, direct1, { proxyFetchImpl: proxy1 });
      expect(direct1).toHaveBeenCalledTimes(1);
      expect(proxy1).toHaveBeenCalledTimes(1);
      expect(notice.title).toContain("1.2.421");
      expect(notice.source).toBe("html-crawl");

      // 2) listLatestTestworldNotices
      const direct2 = vi.fn<typeof fetch>(async () => cf403Response());
      const proxy2 = vi.fn<typeof fetch>(async () => new Response(listHtml, { status: 200 }));
      const twLinks = await listLatestTestworldNotices(direct2, { proxyFetchImpl: proxy2 });
      expect(direct2).toHaveBeenCalledTimes(1);
      expect(proxy2).toHaveBeenCalledTimes(1);
      expect(twLinks).toHaveLength(1);
      expect(twLinks[0].version).toBe("1.2.209");

      // 3) fetchLatestTestworldNotice (both list and detail blocked directly)
      const direct3 = vi.fn<typeof fetch>(async () => cf403Response());
      const proxy3 = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith("/testworld/main")) {
          return new Response(listHtml, { status: 200 });
        }
        return new Response(
          `<div class="new_board_con"><h1>클라이언트 1.2.209 릴리즈</h1><p>프록시 테섭 본문</p></div>`,
          { status: 200 },
        );
      });
      const twNotice = await fetchLatestTestworldNotice(direct3, { proxyFetchImpl: proxy3 });
      expect(direct3).toHaveBeenCalledTimes(2);
      expect(proxy3).toHaveBeenCalledTimes(2);
      expect(twNotice.bodyText).toContain("프록시 테섭 본문");

      // 4) fetchLatestLiveNoticeViaCrawl
      const direct4 = vi.fn<typeof fetch>(async () => cf403Response());
      const proxy4 = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.endsWith("/News/Update")) {
          return new Response(liveListHtml, { status: 200 });
        }
        return new Response(SAMPLE_HTML, { status: 200 });
      });
      const liveNotice = await fetchLatestLiveNoticeViaCrawl(direct4, {
        proxyFetchImpl: proxy4,
      });
      expect(direct4).toHaveBeenCalledTimes(2);
      expect(proxy4).toHaveBeenCalledTimes(2);
      expect(liveNotice.bodyText).toContain("볼텍스 스피어");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("does not invoke proxy when direct fetch succeeds, returns non-403 errors, or returns non-Cloudflare 403", async () => {
    const proxyFetch = vi.fn<typeof fetch>(async () => new Response(SAMPLE_HTML, { status: 200 }));
    const url = "https://maplestory.nexon.com/news/update/816";

    // Direct 200 -> proxy never called
    const okFetch = vi.fn<typeof fetch>(async () => new Response(SAMPLE_HTML, { status: 200 }));
    await fetchPatchNotice(url, okFetch, { proxyFetchImpl: proxyFetch });
    expect(proxyFetch).not.toHaveBeenCalled();

    // Direct 500 -> proxy never called
    const err500Fetch = vi.fn<typeof fetch>(async () => new Response("Server Error", { status: 500 }));
    await expect(
      fetchPatchNotice(url, err500Fetch, { proxyFetchImpl: proxyFetch }),
    ).rejects.toThrow(/500/);
    expect(proxyFetch).not.toHaveBeenCalled();

    // Direct non-Cloudflare 403 -> proxy never called
    const plain403Fetch = vi.fn<typeof fetch>(
      async () => new Response("Forbidden", { status: 403, headers: { server: "nginx" } }),
    );
    await expect(
      fetchPatchNotice(url, plain403Fetch, { proxyFetchImpl: proxyFetch }),
    ).rejects.toThrow(/접근 차단 응답/);
    expect(proxyFetch).not.toHaveBeenCalled();
  });

  it("never routes Nexon Open API requests through the crawl proxy and only uses proxy for HTML fallback", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const proxyUrls: string[] = [];
    const proxyFetch = vi.fn<typeof fetch>(async (input) => {
      proxyUrls.push(String(input));
      return new Response(SAMPLE_HTML, { status: 200 });
    });

    const directFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("open.api.nexon.com")) {
        return new Response(
          JSON.stringify({
            error: { name: "OPENAPI00010", message: "Maintenance" },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return cf403Response();
    });

    try {
      const res = await fetchLivePatchNoticeWithFallback({
        url: "https://maplestory.nexon.com/news/update/816",
        apiKey: "valid_key",
        fetchImpl: directFetch,
        proxyFetchImpl: proxyFetch,
      });
      expect(res.source).toBe("html-crawl");
      expect(proxyUrls).toEqual(["https://maplestory.nexon.com/news/update/816"]);
      expect(proxyUrls.some((u) => u.includes("open.api.nexon.com"))).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("restricts crawl proxy targets to maplestory.nexon.com HTTPS only and redacts proxy credentials from errors", async () => {
    expect(isAllowedCrawlProxyTarget("https://maplestory.nexon.com/testworld/main")).toBe(true);
    expect(isAllowedCrawlProxyTarget("https://open.api.nexon.com/maplestory/v1/notice-update")).toBe(false);
    expect(isAllowedCrawlProxyTarget("https://generativelanguage.googleapis.com/v1/models")).toBe(false);
    expect(isAllowedCrawlProxyTarget("http://maplestory.nexon.com/news/update/816")).toBe(false);

    const secretProxyUrl = "http://kr_user:s3cr3tPass!@proxy.internal.example:8080";
    const proxyTransport = createCrawlProxyFetch(secretProxyUrl);
    await expect(
      proxyTransport("https://open.api.nexon.com/maplestory/v1/notice-update"),
    ).rejects.toThrow(/maplestory\.nexon\.com/);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const direct403 = vi.fn<typeof fetch>(async () => cf403Response());
    const failingProxy = vi.fn<typeof fetch>(async () => {
      throw new Error(
        `connect ECONNREFUSED ${secretProxyUrl} (auth kr_user:s3cr3tPass!)`,
      );
    });

    try {
      await fetchPatchNotice(
        "https://maplestory.nexon.com/news/update/816",
        direct403,
        { proxyUrl: secretProxyUrl, proxyFetchImpl: failingProxy },
      );
      expect.unreachable("should throw sanitized proxy error");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain("[redacted-proxy]");
      expect(message).not.toContain("kr_user");
      expect(message).not.toContain("s3cr3tPass!");
      expect(message).not.toContain("proxy.internal.example");
      for (const call of warnSpy.mock.calls) {
        expect(call.join(" ")).not.toContain("s3cr3tPass!");
        expect(call.join(" ")).not.toContain("proxy.internal.example");
      }
    } finally {
      warnSpy.mockRestore();
    }

    expect(
      redactProxySecrets(
        "failed via http://alice:topsecret@10.0.0.5:3128/path",
      ),
    ).toBe("failed via [redacted-proxy]/path");
  });
});


describe("canonical base version grouping", () => {
  it("groups a 1.2.422(2) minor hotfix notice with sibling 1.2.422 notices on both live API and HTML crawl", async () => {
    const apiNotices = [
      {
        title: "클라이언트 1.2.422(2) 업데이트 안내",
        url: "https://maplestory.nexon.com/news/update/820",
        notice_id: 820,
        date: "2026-12-20T15:00+09:00",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
        url: "https://maplestory.nexon.com/news/update/819",
        notice_id: 819,
        date: "2026-12-17T10:00+09:00",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠)",
        url: "https://maplestory.nexon.com/news/update/818",
        notice_id: 818,
        date: "2026-12-17T09:50+09:00",
      },
      {
        title: "클라이언트 1.2.421 업데이트 안내",
        url: "https://maplestory.nexon.com/news/update/816",
        notice_id: 816,
        date: "2026-11-19T10:00+09:00",
      },
    ];

    const apiFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/notice-update")) {
        return new Response(JSON.stringify({ update_notice: apiNotices }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const id = Number(new URL(url).searchParams.get("notice_id"));
      const item = apiNotices.find((n) => n.notice_id === id)!;
      return new Response(
        JSON.stringify({
          title: item.title,
          url: item.url,
          contents: `<div class="se-contents"><p>본문 ${id}</p></div>`,
          date: item.date,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const apiRes = await fetchPatchNoticeFromApi({
      apiKey: "valid_key",
      fetchImpl: apiFetch,
    });

    expect(apiRes.title).toBe("클라이언트 1.2.422 업데이트 안내");
    expect(apiRes.publishedAt).toBe("2026-12-17");
    expect(apiRes.latestRevisionDate).toBe("2026-12-20");
    expect(apiRes.bodyText).toContain("## 클라이언트 1.2.422(2) 업데이트 안내");
    expect(apiRes.bodyText).toContain("본문 820");
    expect(apiRes.bodyText).toContain("본문 819");
    expect(apiRes.bodyText).toContain("본문 818");
    expect(apiRes.bodyText).not.toContain("본문 816");
    expect(apiRes.sourceNotices).toEqual([
      {
        title: "클라이언트 1.2.422(2) 업데이트 안내",
        url: "https://maplestory.nexon.com/news/update/820",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
        url: "https://maplestory.nexon.com/news/update/819",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠)",
        url: "https://maplestory.nexon.com/news/update/818",
      },
    ]);

    const crawlListHtml = `
      <ul>
        <li><a href="/news/update/820">클라이언트 1.2.422(2) 업데이트 안내</a></li>
        <li><a href="/news/update/819">클라이언트 1.2.422 업데이트 안내 (이벤트)</a></li>
        <li><a href="/news/update/818">클라이언트 1.2.422 업데이트 안내 (컨텐츠)</a></li>
        <li><a href="/news/update/816">클라이언트 1.2.421 업데이트 안내</a></li>
      </ul>
    `;
    const crawlTitles: Record<string, { title: string; date: string }> = {
      "820": { title: "클라이언트 1.2.422(2) 업데이트 안내", date: "2026.12.20" },
      "819": { title: "클라이언트 1.2.422 업데이트 안내 (이벤트)", date: "2026.12.17" },
      "818": { title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠)", date: "2026.12.17" },
    };
    const crawlFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/News/Update")) {
        return new Response(crawlListHtml, { status: 200 });
      }
      const id = url.split("/").at(-1)!;
      const meta = crawlTitles[id];
      return new Response(
        `<div class="contents_wrap"><div class="qs_info_wrap"><p>${meta.date}</p></div><h1 class="qs_title">${meta.title}</h1><div class="new_board_con"><p>크롤 본문 ${id}</p></div></div>`,
        { status: 200 },
      );
    });

    const crawlRes = await fetchLatestLiveNoticeViaCrawl(crawlFetch);

    expect(crawlRes.title).toBe("클라이언트 1.2.422 업데이트 안내");
    expect(crawlRes.publishedAt).toBe("2026-12-17");
    expect(crawlRes.latestRevisionDate).toBe("2026-12-20");
    expect(crawlRes.bodyText).toContain("## 클라이언트 1.2.422(2) 업데이트 안내");
    expect(crawlRes.bodyText).toContain("크롤 본문 820");
    expect(crawlRes.bodyText).toContain("크롤 본문 819");
    expect(crawlRes.bodyText).toContain("크롤 본문 818");
    expect(crawlRes.bodyText).not.toContain("816");
    expect(crawlRes.sourceNotices).toEqual([
      {
        title: "클라이언트 1.2.422(2) 업데이트 안내",
        url: "https://maplestory.nexon.com/news/update/820",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (이벤트)",
        url: "https://maplestory.nexon.com/news/update/819",
      },
      {
        title: "클라이언트 1.2.422 업데이트 안내 (컨텐츠)",
        url: "https://maplestory.nexon.com/news/update/818",
      },
    ]);
  });

  it("groups parenthesized 1.2.209(2) minor notices with sibling 1.2.209 notices and loads preserved notices by base version", async () => {
    const minorHotfixListHtml = `
      <div class="test_world_list01">
        <ul>
          <li><a href="/testworld/news/all/214">[패치완료] 12/15(화) ver1.2.209(2) 패치</a></li>
          <li><a href="/testworld/news/all/211">수정 클라이언트 1.2.209 릴리즈(이벤트)</a></li>
          <li><a href="/testworld/news/all/208">클라이언트 1.2.208 릴리즈</a></li>
        </ul>
      </div>
    `;
    const listMockFetch = vi.fn<typeof fetch>(
      async () => new Response(minorHotfixListHtml, { status: 200 }),
    );
    const listed = await listLatestTestworldNotices(listMockFetch);
    expect(listed.map((n) => n.url)).toEqual([
      "https://maplestory.nexon.com/testworld/news/all/214",
      "https://maplestory.nexon.com/testworld/news/all/211",
    ]);
    expect(listed.every((n) => n.version === "1.2.209")).toBe(true);

    const loadPreservedNotices = vi.fn(async (_version: string) => [
      {
        title: "수정 클라이언트 1.2.209 릴리즈(이벤트)",
        url: "https://maplestory.nexon.com/testworld/news/all/211",
      },
      {
        title: "클라이언트 1.2.209 릴리즈(컨텐츠, 개선사항)",
        url: "https://maplestory.nexon.com/testworld/news/all/210",
      },
      {
        title: "클라이언트 1.2.209 릴리즈(메카닉 리마스터)",
        url: "https://maplestory.nexon.com/testworld/news/all/209",
      },
      {
        title: "클라이언트 1.2.208 릴리즈",
        url: "https://maplestory.nexon.com/testworld/news/all/208",
      },
    ]);

    const detailMockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/testworld/main")) {
        return new Response(minorHotfixListHtml, { status: 200 });
      }
      const id = url.split("/").at(-1);
      const dateStr = id === "214" ? "2026.12.15" : "2026.12.12";
      return new Response(
        `<div class="contents_wrap"><div class="qs_info_wrap"><p class="last">${dateStr}</p></div><div class="new_board_con"><h1>클라이언트 1.2.209</h1><p>본문 ${id}</p></div></div>`,
        { status: 200 },
      );
    });

    const notice = await fetchLatestTestworldNotice(detailMockFetch, {
      loadPreservedNotices,
    });

    expect(loadPreservedNotices).toHaveBeenCalledWith("1.2.209");
    expect(notice.title).toBe("클라이언트 1.2.209 테스트월드 릴리즈");
    expect(notice.bodyText).toContain("## [패치완료] 12/15(화) ver1.2.209(2) 패치");
    expect(notice.bodyText).toContain("본문 214");
    expect(notice.bodyText).toContain("본문 211");
    expect(notice.bodyText).toContain("본문 210");
    expect(notice.bodyText).toContain("본문 209");
    expect(notice.bodyText).not.toContain("본문 208");
    expect(notice.sourceNotices).toEqual([
      {
        title: "[패치완료] 12/15(화) ver1.2.209(2) 패치",
        url: "https://maplestory.nexon.com/testworld/news/all/214",
      },
      {
        title: "수정 클라이언트 1.2.209 릴리즈(이벤트)",
        url: "https://maplestory.nexon.com/testworld/news/all/211",
      },
      {
        title: "클라이언트 1.2.209 릴리즈(컨텐츠, 개선사항)",
        url: "https://maplestory.nexon.com/testworld/news/all/210",
      },
      {
        title: "클라이언트 1.2.209 릴리즈(메카닉 리마스터)",
        url: "https://maplestory.nexon.com/testworld/news/all/209",
      },
    ]);
    expect(notice.publishedAt).toBe("2026-12-12");
    expect(notice.latestRevisionDate).toBe("2026-12-15");
  });

  it("accepts parenthesized minor testworld patch titles and rejects non-patch variants", () => {
    expect(
      isTestworldPatchNoticeTitle("[패치완료] 12/15(화) ver1.2.209(2) 패치"),
    ).toBe(true);
    expect(
      isTestworldPatchNoticeTitle("클라이언트 1.2.209(2) 테스트월드 감사 인사"),
    ).toBe(false);
  });
});
