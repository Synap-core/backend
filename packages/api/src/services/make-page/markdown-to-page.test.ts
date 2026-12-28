import { describe, expect, it } from "vitest";
import { diagnoseHtmlPage } from "../document-patch/document-diagnostics.js";
import { readHtmlPage } from "../document-patch/html-page-check.js";
import { isSourceChanged, readMadeFrom } from "./make-page.js";
import { PAGE_LOOKS, type PageLook } from "@synap-core/types/documents";
import { esc, renderPage, safeHref } from "./markdown-to-page.js";

const DOC = [
  "# Launch plan",
  "",
  "Opening words with **bold**, *italic*, `code` and a [site](https://example.com/a?b=1&c=2).",
  "",
  "## Goals",
  "",
  "- first",
  "- second",
  "",
  "## Numbers",
  "",
  "| a | b |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  "### Detail",
  "",
  "> quoted",
  "",
  "```ts",
  "const x = 1 < 2;",
  "```",
].join("\n");

const render = (look: PageLook, markdown = DOC, title = "Launch plan") =>
  renderPage({ title, markdown, look });

const styleOf = (html: string) =>
  /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";

describe("renderPage", () => {
  it.each(PAGE_LOOKS)("%s: same input, same bytes", (look) => {
    expect(render(look)).toBe(render(look));
  });

  it.each(PAGE_LOOKS)(
    "%s: a page the html door accepts, with no warnings",
    (look) => {
      const html = render(look);
      const verdict = readHtmlPage({ content: html });
      expect(verdict.ok).toBe(true);
      // No unknown --synap-* token, no network load, no navigation.
      expect(diagnoseHtmlPage(html)).toEqual([]);
    }
  );

  it.each(PAGE_LOOKS)(
    "%s: no script, no network, no hard-coded colour",
    (look) => {
      const html = render(look);
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/https?:\/\/(?!example\.com)/);
      expect(html).not.toMatch(/@import|url\(/i);
      const css = styleOf(html);
      expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(css).not.toMatch(/\b(rgb|rgba|hsl|hsla|oklch)\(/i);
      expect(css).toContain("var(--synap-");
      // The host owns the frame's surface and text colour.
      expect(css).not.toMatch(
        /(^|[}\s,])(html|body)\s*\{[^}]*(background|color)\s*:/
      );
    }
  );

  it("page: the document's h1 is the title once; h2 are addressable sections", () => {
    const html = render("page");
    expect(html.match(/<h1>/g)).toHaveLength(1);
    expect(html).toContain("<title>Launch plan</title>");
    // The opening words (before the first h2) are section-1, with no heading.
    expect(html).toContain(
      '<section data-block-id="section-1">' + "<p>Opening words"
    );
    expect(html).toContain(
      '<section data-block-id="section-2"><h2 id="section-2">Goals</h2>'
    );
    expect(html).toContain("<li>first</li>");
    expect(html).toContain("<table>");
    expect(html).toContain("<blockquote><p>quoted</p></blockquote>");
    expect(html).toContain("<code>const x = 1 &lt; 2;</code>");
  });

  it("slides: a title slide then one slide per h2, each a block", () => {
    const html = render("slides");
    expect(html.match(/data-slide/g)).toHaveLength(3);
    expect(html).toContain('data-block-id="slide-1"><h1>Launch plan</h1>');
    expect(html).toContain('data-block-id="slide-2"><h2>Goals</h2>');
    expect(html).toContain('data-block-id="slide-3"><h2>Numbers</h2>');
  });

  it("report: a cover and contents with in-page links when there are 2+ parts", () => {
    const html = render("report");
    expect(html).toContain('class="cover"');
    expect(html).toContain('<a href="#section-2">Goals</a>');
    expect(html).toContain('<a href="#section-3">Numbers</a>');
    const single = render("report", "## Only\n\ntext");
    expect(single).not.toContain('class="contents"');
  });

  it("falls back to the document title when the body has no h1", () => {
    const html = render("page", "Just text.", "My <title>");
    expect(html).toContain("<h1>My &lt;title&gt;</h1>");
    expect(html).toContain("<title>My &lt;title&gt;</title>");
  });

  it("escapes everything: raw html, scripts, attributes, titles", () => {
    const hostile = [
      "# <img src=x onerror=alert(1)>",
      "",
      '<script>alert("x")</script>',
      "",
      'Text with <b onclick="x">tags</b> & "quotes".',
      "",
      '[bad](javascript:alert(1)) [bad2](java\nscript:alert(1)) [good](/open/abc) [q](https://e.com/?a="><script>)',
      "",
      "![alt <i>text</i>](https://tracker.example/p.png)",
      "",
      "```\n</pre><script>alert(1)</script>\n```",
    ].join("\n");
    for (const look of PAGE_LOOKS) {
      const html = render(look, hostile, '"><script>alert(2)</script>');
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/<img/i);
      expect(html).not.toMatch(/<b /i);
      expect(html).not.toMatch(/<[a-z][^>]*\son(error|click)=/i);
      expect(html).not.toContain("javascript:");
      expect(html).not.toContain("tracker.example");
      expect(html).toContain('href="/open/abc"');
      expect(html).toContain("&lt;script&gt;");
    }
  });

  it("an embed's fallback is plain text here: a directive container shows its content only", () => {
    const html = render("page", ":::columns\n\ninside\n\n:::\n");
    expect(html).toContain("inside");
    expect(html).not.toContain(":::");
  });
});

describe("safeHref / esc", () => {
  it("keeps only http(s), mailto, pod paths and anchors", () => {
    expect(safeHref("https://a.b/c")).toBe("https://a.b/c");
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(safeHref("/open/x")).toBe("/open/x");
    expect(safeHref("#s")).toBe("#s");
    expect(safeHref("//evil.com")).toBeNull();
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,x")).toBeNull();
    expect(safeHref("java\tscript:alert(1)")).toBeNull();
    expect(safeHref("")).toBeNull();
  });
  it("escapes the five characters", () => {
    expect(esc(`<a href="x">&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;"
    );
  });
});

describe("the stored link", () => {
  it("reads madeFrom, and only a complete one", () => {
    expect(
      readMadeFrom({
        madeFrom: { documentId: "d", revision: 3, look: "slides" },
      })
    ).toEqual({ documentId: "d", revision: 3, look: "slides" });
    expect(
      readMadeFrom({
        madeFrom: { documentId: "d", revision: "3", look: "page" },
      })
    ).toBeNull();
    expect(
      readMadeFrom({
        madeFrom: { documentId: "d", revision: 3, look: "poster" },
      })
    ).toBeNull();
    expect(readMadeFrom({ reads: [] })).toBeNull();
    expect(readMadeFrom(null)).toBeNull();
  });
  it("source changed = the source revision moved past the stamp", () => {
    expect(isSourceChanged(3, 3)).toBe(false);
    expect(isSourceChanged(3, 4)).toBe(true);
    expect(isSourceChanged(3, 2)).toBe(false);
  });
});
