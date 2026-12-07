import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    // The frame's context (contract v3): none to wear here.
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
  },
}));

import { HtmlPagesPanel } from "./DocumentUpdateChanges";

const DOC = "66666666-6666-4666-8666-666666666666";
const HEAD = "<!doctype html><html><head><style>:root{--a:1}</style></head>";
const BEFORE = `${HEAD}<body><h1>OLD-HEADLINE</h1><p>shared</p></body></html>`;
const AFTER = `${HEAD}<body><h1>NEW-HEADLINE</h1><p>shared</p></body></html>`;

const draw = (
  pages: { before: string | null; after: string },
  over: {
    defaultReading?: "before" | "after" | "lines";
    beforeLive?: boolean;
    fill?: boolean;
  } = {}
) =>
  renderToStaticMarkup(
    <HtmlPagesPanel
      pages={pages}
      workspaceId={null}
      documentId={DOC}
      beforeLive={over.beforeLive ?? true}
      fill={over.fill ?? false}
      defaultReading={over.defaultReading}
    />
  );

/** The toggle on the frame, by its label. */
const TOGGLE = 'aria-label="Read this change as"';

const frames = (html: string) => html.match(/<iframe\b[^>]*>/g) ?? [];
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("HtmlPagesPanel — an HTML page's update in the page's one frame", () => {
  it("opens on After: the new page, in one script-only frame, reading nothing", () => {
    const html = draw({ before: BEFORE, after: AFTER });
    expect(frames(html)).toHaveLength(1);
    expect(frames(html)[0]).toContain('sandbox="allow-scripts"');
    expect(frames(html)[0]).toContain('data-frame-reads="none"');
    expect(html).toContain("NEW-HEADLINE");
    expect(html).not.toContain("OLD-HEADLINE");
    expect(text(html)).toContain(
      "Not approved yet: this page reads none of your data."
    );
  });

  it("Before | After is a toggle on that one frame, never two boxes", () => {
    const html = draw({ before: BEFORE, after: AFTER });
    expect(html).toContain(TOGGLE);
    const out = text(html);
    expect(out).toContain("Before");
    expect(out).toContain("After");
    expect(out).toContain("Lines");
    expect(out).not.toContain("Result");
    expect(out).not.toContain("Before | After");
    expect(html).not.toContain("data-html-preview");
  });

  it("Before is the live page: run as its own page runs it, through its door", () => {
    const html = draw(
      { before: BEFORE, after: AFTER },
      { defaultReading: "before", fill: true }
    );
    expect(html).toContain('data-html-side="before"');
    expect(frames(html)).toHaveLength(1);
    // The live page's door: its reads answered as the document, as on its page.
    expect(frames(html)[0]).toContain(`data-frame-reads="document:${DOC}"`);
    // And its size: the full-size box the live page fills.
    expect(html).toMatch(/data-frame-fill=""[^>]*>\s*<iframe\b/);
    expect(html).toContain("OLD-HEADLINE");
    expect(html).not.toContain("NEW-HEADLINE");
    expect(text(html)).toContain("The page as it is now.");
  });

  it("a Before kept at approval is a copy, not the live page: it reads nothing", () => {
    const html = draw(
      { before: BEFORE, after: AFTER },
      { defaultReading: "before", beforeLive: false }
    );
    expect(html).toContain('data-html-side="before"');
    expect(frames(html)[0]).toContain('data-frame-reads="none"');
    expect(html).toContain("OLD-HEADLINE");
  });

  it("Lines: the source of both whole pages, line by line, no frame", () => {
    const html = draw(
      { before: BEFORE, after: AFTER },
      { defaultReading: "lines" }
    );
    expect(frames(html)).toHaveLength(0);
    const out = text(html);
    expect(out).toContain("OLD-HEADLINE");
    expect(out).toContain("NEW-HEADLINE");
  });

  it("an unknown old page: After alone, no toggle, and the reason", () => {
    const html = draw(
      { before: null, after: AFTER },
      { defaultReading: "before" }
    );
    expect(frames(html)).toHaveLength(1);
    expect(frames(html)[0]).toContain('data-frame-reads="none"');
    expect(html).toContain("NEW-HEADLINE");
    expect(html).not.toContain(TOGGLE);
    expect(text(html)).toContain("only the new page is shown");
  });

  it("an unchanged page is said to be unchanged, drawn once", () => {
    const html = draw(
      { before: AFTER, after: AFTER },
      { defaultReading: "lines" }
    );
    expect(frames(html)).toHaveLength(1);
    expect(text(html)).toContain("The page is the same before and after.");
    expect(html).not.toContain(TOGGLE);
  });

  it("inline on the request page, full size on the page's own page", () => {
    expect(draw({ before: BEFORE, after: AFTER })).not.toContain(
      "data-frame-fill"
    );
    expect(draw({ before: BEFORE, after: AFTER }, { fill: true })).toMatch(
      /data-frame-fill=""[^>]*>\s*<iframe\b/
    );
  });
});
