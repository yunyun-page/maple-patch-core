import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import * as cheerio from "cheerio";
import { describe, expect, it } from "vitest";

const PRETENDARD_ORIGIN = "https://cdn.jsdelivr.net/";
const PRETENDARD_STYLESHEET_HREF =
  "https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css";

function normalizeCorsMode(attrValue: string | undefined): "anonymous" | "use-credentials" | "none" {
  if (attrValue === undefined) return "none";
  if (attrValue === "use-credentials") return "use-credentials";
  return "anonymous";
}

describe("Pretendard font loading (layout source + theme-init)", () => {
  // 빌드 산출물을 만들지 않고 레이아웃 소스에서 head 마크업을 직접 검증합니다.
  // (beforeAll에서 astro build 서브프로세스를 실행하던 방식은 테스트 비용과 환경별 flaky를 유발했습니다.)
  it("loads Pretendard CSS asynchronously with aligned crossorigin and a noscript fallback", () => {
    const layoutPath = path.resolve(process.cwd(), "src/layouts/BaseLayout.astro");
    const layoutSource = readFileSync(layoutPath, "utf-8");
    const headMatch = layoutSource.match(/<head>([\s\S]*?)<\/head>/);
    expect(headMatch, "BaseLayout.astro must contain a <head> block").not.toBeNull();

    // Astro 템플릿의 자기완결형 <script ... /> 표현식은 parse5가 이후 마크업을
    // script 내용으로 삼키므로 제거한 뒤 파싱합니다.
    const headMarkup = headMatch![1].replace(/<script\b[^>]*\/>/g, "");
    const $ = cheerio.load(headMarkup);

    const preconnect = $(`link[rel="preconnect"][href="${PRETENDARD_ORIGIN}"]`);
    expect(preconnect.length, "missing cdn.jsdelivr.net preconnect").toBe(1);
    const preconnectCors = normalizeCorsMode(preconnect.attr("crossorigin"));
    expect(preconnectCors, "preconnect must use anonymous CORS").toBe("anonymous");

    const topLevelJsdelivrStylesheets = $('link[rel="stylesheet"][href*="cdn.jsdelivr.net"]').filter(
      (_i, el) => $(el).closest("noscript").length === 0,
    );
    expect(
      topLevelJsdelivrStylesheets.length,
      "expected exactly 1 top-level cdn.jsdelivr.net stylesheet",
    ).toBe(1);

    const $stylesheet = topLevelJsdelivrStylesheets.first();
    expect($stylesheet.attr("id"), "stylesheet must expose id for theme-init.js").toBe(
      "pretendard-stylesheet",
    );
    expect($stylesheet.attr("href"), "unexpected Pretendard href").toBe(
      PRETENDARD_STYLESHEET_HREF,
    );
    expect($stylesheet.attr("media"), 'stylesheet must be non-blocking media="print"').toBe(
      "print",
    );
    expect(
      $stylesheet.attr("onload"),
      "stylesheet must not use inline onload handler (blocked by strict CSP)",
    ).toBeUndefined();
    expect($stylesheet.attr("crossorigin"), 'stylesheet must set crossorigin="anonymous"').toBe(
      "anonymous",
    );
    expect(
      normalizeCorsMode($stylesheet.attr("crossorigin")),
      "stylesheet CORS mode must match preconnect",
    ).toBe(preconnectCors);

    const noscriptLinks = $("noscript")
      .toArray()
      .flatMap((el) => {
        const $noscript = cheerio.load($(el).text());
        return $noscript(`link[rel="stylesheet"][href="${PRETENDARD_STYLESHEET_HREF}"]`)
          .toArray()
          .map((linkEl) => $noscript(linkEl));
      });
    expect(noscriptLinks.length, "missing noscript Pretendard stylesheet fallback").toBe(1);
    const noscriptFallback = noscriptLinks[0]!;
    expect(
      noscriptFallback.attr("crossorigin"),
      'noscript fallback must set crossorigin="anonymous"',
    ).toBe("anonymous");
    expect(
      noscriptFallback.attr("media"),
      "noscript fallback should not restrict media to print",
    ).toBeUndefined();

    expect(
      $('script[src="/theme-init.js"]').length,
      "missing /theme-init.js script to promote Pretendard stylesheet",
    ).toBe(1);
  });

  it("promotes #pretendard-stylesheet to media='all' in public/theme-init.js without inline handlers", () => {
    const themeInitSource = readFileSync(
      path.resolve(process.cwd(), "public/theme-init.js"),
      "utf-8",
    );

    // Case 1: stylesheet still loading (sheet is null) -> switches to "all" on load event
    const listeners = new Map<string, () => void>();
    const pendingLink = {
      media: "print",
      sheet: null as object | null,
      addEventListener: (event: string, fn: () => void) => {
        listeners.set(event, fn);
      },
    };
    vm.runInNewContext(themeInitSource, {
      localStorage: { getItem: () => null },
      window: { matchMedia: () => ({ matches: true }) },
      document: {
        documentElement: { classList: { add: () => {}, remove: () => {} } },
        getElementById: (id: string) =>
          id === "pretendard-stylesheet" ? pendingLink : null,
      },
    });
    expect(pendingLink.media).toBe("print");
    expect(listeners.has("load")).toBe(true);
    listeners.get("load")?.();
    expect(pendingLink.media).toBe("all");

    // Case 2: stylesheet already loaded from cache (sheet is non-null) -> switches immediately
    const cachedLink = {
      media: "print",
      sheet: {},
      addEventListener: () => {
        throw new Error("should not register load listener when sheet is already available");
      },
    };
    vm.runInNewContext(themeInitSource, {
      localStorage: { getItem: () => null },
      window: { matchMedia: () => ({ matches: false }) },
      document: {
        documentElement: { classList: { add: () => {}, remove: () => {} } },
        getElementById: (id: string) =>
          id === "pretendard-stylesheet" ? cachedLink : null,
      },
    });
    expect(cachedLink.media).toBe("all");
  });
});
