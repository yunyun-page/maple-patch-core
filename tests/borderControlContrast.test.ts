import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PatchOverviewCard } from "@/components/PatchOverviewCard";
import { PatchSearchInput } from "@/components/PatchSearchInput";
import type { PatchIndexEntry, PatchSummary } from "@/lib/schema";

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function parseHex(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, "");
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function parseColor(value: string, backdrop: Rgb): Rgb {
  const trimmed = value.trim();
  if (trimmed.startsWith("#")) {
    return parseHex(trimmed);
  }
  const rgbaMatch = trimmed.match(
    /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/i,
  );
  if (!rgbaMatch) {
    throw new Error(`Unsupported color format: ${value}`);
  }
  const r = Number(rgbaMatch[1]);
  const g = Number(rgbaMatch[2]);
  const b = Number(rgbaMatch[3]);
  const a = Number(rgbaMatch[4]);
  return {
    r: r * a + backdrop.r * (1 - a),
    g: g * a + backdrop.g * (1 - a),
    b: b * a + backdrop.b * (1 - a),
  };
}

function relativeLuminance({ r, g, b }: Rgb): number {
  const toLinear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractBlockTokens(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`, "m"));
  if (!match) {
    throw new Error(`Could not find CSS block for selector ${selector}`);
  }
  const tokens: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const tokenMatch = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (tokenMatch) {
      tokens[tokenMatch[1]] = tokenMatch[2].trim();
    }
  }
  return tokens;
}

const globalCss = readFileSync(
  resolve(process.cwd(), "src/styles/global.css"),
  "utf8",
);

describe("Semantic --border-control token and WCAG 2.2 SC 1.4.11 contrast", () => {
  it("defines opaque --border-control meeting >= 3:1 across all adjacent light-mode surfaces", () => {
    const light = extractBlockTokens(globalCss, ":root");
    expect(light["--border-control"]).toBe("#856A64");

    const border = parseHex(light["--border-control"]);
    const canvas = parseHex(light["--bg-canvas"]);
    const surface = parseHex(light["--bg-surface"]);
    const inset = parseHex(light["--bg-inset"]);
    const insetSoftOnCanvas = parseColor(light["--bg-inset-soft"], canvas);
    const accent = parseHex(light["--accent"]);

    expect(contrastRatio(border, surface)).toBeGreaterThanOrEqual(4.7);
    expect(contrastRatio(border, canvas)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(border, insetSoftOnCanvas)).toBeGreaterThanOrEqual(4.2);
    expect(contrastRatio(border, inset)).toBeGreaterThanOrEqual(4.1);
    expect(contrastRatio(accent, surface)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(accent, canvas)).toBeGreaterThanOrEqual(3.0);
  });

  it("defines opaque --border-control meeting >= 3:1 across all adjacent dark-mode surfaces", () => {
    const dark = extractBlockTokens(globalCss, ":root.dark");
    expect(dark["--border-control"]).toBe("#76726D");

    const border = parseHex(dark["--border-control"]);
    const canvas = parseHex(dark["--bg-canvas"]);
    const surface = parseHex(dark["--bg-surface"]);
    const inset = parseHex(dark["--bg-inset"]);
    const insetSoftOnCanvas = parseColor(dark["--bg-inset-soft"], canvas);
    const accent = parseHex(dark["--accent"]);

    expect(contrastRatio(border, surface)).toBeGreaterThanOrEqual(3.7);
    expect(contrastRatio(border, canvas)).toBeGreaterThanOrEqual(4.0);
    expect(contrastRatio(border, insetSoftOnCanvas)).toBeGreaterThanOrEqual(3.7);
    expect(contrastRatio(border, inset)).toBeGreaterThanOrEqual(3.4);
    expect(contrastRatio(accent, surface)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(accent, canvas)).toBeGreaterThanOrEqual(3.0);
  });

  it("preserves subtle decorative border tokens on cards, modals, and toasts", () => {
    expect(globalCss).toMatch(/\.axios-article\s*\{[\s\S]*?border:\s*1px solid var\(--line\);/);
    expect(globalCss).toMatch(/\.modal-shell\s*\{[\s\S]*?border:\s*1px solid var\(--line\);/);
    expect(globalCss).toMatch(/\.ui-toast-card\s*\{[\s\S]*?border:\s*1px solid var\(--border-strong\);/);
    expect(globalCss).toMatch(/\.ui-control-frame\s*\{[\s\S]*?border:\s*1px solid var\(--border-control\);/);
  });

  it("applies --border-control and focus:--accent on PatchSearchInput while keeping decorative kbd border on --line", () => {
    const html = renderToStaticMarkup(
      createElement(PatchSearchInput, {
        value: "",
        onChange: () => {},
      }),
    );

    expect(html).toContain("border-[var(--border-control)]");
    expect(html).toContain("focus:border-[var(--accent)]");
    expect(html).not.toContain("border-[var(--border-strong)]/70");
    expect(html).not.toContain("focus:border-[var(--accent-vivid)]");
    expect(html).toContain("<kbd");
    expect(html).toContain("border-[var(--line)]");
  });

  it("applies --border-control on PatchOverviewCard active test-server link chip", () => {
    const patch: PatchSummary = {
      id: "live-1.2.415",
      server: "live",
      version: "1.2.415",
      title: "테스트 패치",
      publishedAt: "2026-04-01",
      updatedAt: "2026-04-01",
      previousVersionId: null,
      sourceUrl: "https://maplestory.nexon.com/News/Update/1",
      tldr: ["요약 1", "요약 2", "요약 3"],
      items: [],
      diff_from_prev: [],
    };
    const activeTestPatch: PatchIndexEntry = {
      id: "test-1.2.199",
      server: "test",
      version: "1.2.199",
      title: "테스트 서버 패치",
      publishedAt: "2026-04-02",
      updatedAt: "2026-04-02",
      totalItems: 1,
    };

    const html = renderToStaticMarkup(
      createElement(PatchOverviewCard, {
        patch,
        fallbackYear: "2026",
        activeTestPatch,
        isFocused: false,
        onHoverChange: () => {},
        onOpen: () => {},
      }),
    );

    expect(html).toContain('href="/patches/test-1.2.199"');
    expect(html).toContain("border-[var(--border-control)]");
  });
});
