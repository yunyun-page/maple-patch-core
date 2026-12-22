import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccessibleScrollPane } from "@/components/AccessibleScrollPane";

describe("AccessibleScrollPane", () => {
  it("renders focusable region semantics and accessible name when active", () => {
    const html = renderToStaticMarkup(
      createElement(
        AccessibleScrollPane,
        {
          id: "detail-body-scroll",
          labelledBy: "modal-patch-title-1",
          hasOverflow: true,
          className: "rail-scroll-mask",
        },
        createElement("p", null, "Patch details"),
      ),
    );

    expect(html).toContain('id="detail-body-scroll"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-labelledby="modal-patch-title-1"');
    expect(html).toContain('aria-roledescription="스크롤 가능한 영역"');
    expect(html).toContain('data-scroll-pane="true"');
    expect(html).toContain('data-overflow="true"');
    expect(html).toContain("accessible-scroll-pane rail-scroll-mask");
  });

  it("supports aria-label when labelledBy is not provided and omits roleDescription without overflow", () => {
    const html = renderToStaticMarkup(
      createElement(
        AccessibleScrollPane,
        {
          label: "패치 상세 본문",
          hasOverflow: false,
        },
        createElement("p", null, "Short content"),
      ),
    );

    expect(html).toContain('tabindex="0"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="패치 상세 본문"');
    expect(html).not.toContain("aria-labelledby=");
    expect(html).not.toContain("aria-roledescription=");
    expect(html).toContain('data-overflow="false"');
  });

  it("omits tabIndex, role, and accessible name when inactive (off-screen preview slides)", () => {
    const html = renderToStaticMarkup(
      createElement(
        AccessibleScrollPane,
        {
          active: false,
          labelledBy: "modal-patch-title-2",
          hasOverflow: true,
          className: "overflow-hidden",
        },
        createElement("p", null, "Preview slide"),
      ),
    );

    expect(html).not.toContain("tabindex=");
    expect(html).not.toContain("role=");
    expect(html).not.toContain("aria-labelledby=");
    expect(html).not.toContain("aria-label=");
    expect(html).not.toContain("aria-roledescription=");
    expect(html).not.toContain("data-scroll-pane=");
    expect(html).not.toContain("accessible-scroll-pane");
    expect(html).toContain('class="overflow-hidden"');
  });
});
