import { describe, expect, it } from "vitest";
import {
  PAGE_TYPES,
  defaultRecipe,
  parseRecipe,
  recipeOfLook,
  settingsOf,
  templatesOf,
  type PageRecipe,
  type PageType,
} from "./recipe.js";
import { esc, pageDate, renderPage, safeHref } from "./render.js";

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

/** Every template of every type, as `[name, recipe]`. */
const RECIPES = PAGE_TYPES.flatMap((type) =>
  templatesOf(type).map(
    (template) =>
      [
        `${type}/${template}`,
        { ...defaultRecipe(type), template } as PageRecipe,
      ] as const
  )
);
const VARIABLES = { owner: "Camille Roy", date: "2026-12-26T23:30:00.000Z" };

const render = (recipe: PageRecipe, markdown = DOC, title = "Launch plan") =>
  renderPage({ title, markdown, recipe, variables: VARIABLES });

/** A recipe through its one parser, so a test cannot draw an invalid one. */
const recipe = (
  type: PageType,
  template: string,
  settings: Record<string, string | boolean> = {}
): PageRecipe => {
  const parsed = parseRecipe({ type, template, settings });
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.recipe;
};

const styleOf = (html: string) =>
  /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? "";

describe("renderPage", () => {
  it.each(RECIPES)("%s: same input, same bytes", (_, r) => {
    expect(render(r)).toBe(render(r));
  });

  it.each(RECIPES)(
    "%s: no script, no network, no hard-coded colour",
    (_, r) => {
      const html = render(r);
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
    const html = render(recipeOfLook("page")!);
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
    const html = render(recipeOfLook("slides")!);
    expect(html.match(/data-slide/g)).toHaveLength(3);
    expect(html).toContain(
      'data-block-id="slide-1"><div class="stage"><h1>Launch plan</h1>'
    );
    expect(html).toContain(
      'data-block-id="slide-2"><div class="stage"><h2>Goals</h2>'
    );
    expect(html).toContain(
      'data-block-id="slide-3"><div class="stage"><h2>Numbers</h2>'
    );
  });

  it("report: a cover and contents with in-page links when there are 2+ parts", () => {
    const html = render(recipeOfLook("report")!);
    expect(html).toContain('class="cover"');
    expect(html).toContain('<a href="#section-2">Goals</a>');
    expect(html).toContain('<a href="#section-3">Numbers</a>');
    const single = render(recipeOfLook("report")!, "## Only\n\ntext");
    expect(single).not.toContain('class="contents"');
  });

  it("falls back to the document title when the body has no h1", () => {
    const html = render(recipeOfLook("page")!, "Just text.", "My <title>");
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
    for (const [, r] of RECIPES) {
      const html = render(r, hostile, '"><script>alert(2)</script>');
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
    const html = render(recipeOfLook("page")!, ":::columns\n\ninside\n\n:::\n");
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

/** The page with one setting moved off its default. */
const moved = (type: PageType, key: string, value: string | boolean) =>
  render(recipe(type, defaultRecipe(type).template, { [key]: value }), NOTED);
const NOTED = `${DOC}\n\nNotes: open with the chart.\n`;

describe("the settings", () => {
  const CASES = PAGE_TYPES.flatMap((type) =>
    settingsOf(type).flatMap((f) =>
      (f.type === "boolean"
        ? [!f.default]
        : f.options.filter((o) => o !== f.default)
      ).map((value) => [type, f.key, value] as const)
    )
  );

  it.each(CASES)("%s · %s = %s changes the page", (type, key, value) => {
    expect(moved(type, key, value)).not.toBe(
      render(defaultRecipe(type), NOTED)
    );
  });

  it("each template of a type draws its own page", () => {
    for (const type of PAGE_TYPES) {
      const drawn = RECIPES.filter(([, r]) => r.type === type).map(([, r]) =>
        render(r)
      );
      expect(new Set(drawn).size).toBe(drawn.length);
    }
  });

  it.each(RECIPES)("%s: names nobody until asked to", (_, r) => {
    const html = render(r);
    expect(html).not.toContain("Camille Roy");
    expect(html).not.toContain("26 Dec 2026");
    const asked = render({
      ...r,
      settings: {
        ...r.settings,
        ...(r.type === "page" ? { cover: "byline" } : { byline: true }),
      },
    });
    expect(asked).toContain("Camille Roy");
    expect(asked).toContain("26 Dec 2026");
  });

  it("no cover: the title alone, once", () => {
    const html = render(recipe("page", "report", { cover: "none" }));
    expect(html).not.toContain('class="cover"');
    expect(html.match(/<h1>/g)).toHaveLength(1);
  });

  it("speaker notes leave the slide, and show under it only when on", () => {
    const off = moved("slides", "theme", "paper");
    expect(off).not.toContain("open with the chart");
    const on = moved("slides", "notes", true);
    expect(on).toMatch(
      /<\/div><aside class="notes"[^>]*><p>Notes: open with the chart\.<\/p>/
    );
  });

  it("the PDF's page rule holds its paper, margin, header and numbers", () => {
    const html = render(
      recipe("pdf", "memo", { paper: "letter-landscape", margins: "wide" })
    );
    expect(styleOf(html)).toContain(
      '@page{size:letter landscape;margin:32mm;@top-left{content:"Launch plan"}@top-right{content:counter(page)}}'
    );
    const bare = render(recipe("pdf", "memo", { header: "none" }));
    expect(bare).not.toContain("@top-");
    expect(bare).not.toContain('class="running"');
  });

  it("a title cannot leave the style sheet it is printed from", () => {
    const html = render(
      recipe("pdf", "blank"),
      "text",
      '"}</style><script>alert(1)</script>\\'
    );
    expect(html).not.toMatch(/<script/i);
    expect(html.match(/<\/style>/g)).toHaveLength(1);
    expect(styleOf(html)).toContain('content:"\\22 \\7d \\3c ');
  });
});

describe("the variables", () => {
  it("fills title, owner and date in the text, escaped", () => {
    const html = renderPage({
      title: "Plan",
      markdown: "{{title}} by {{owner}}, {{ date }}. {{other}}",
      recipe: recipeOfLook("page")!,
      variables: { owner: "<b>Al</b>", date: "2026-01-02T00:00:00Z" },
    });
    expect(html).toContain(
      "Plan by &lt;b&gt;Al&lt;/b&gt;, 2 Jan 2026. {{other}}"
    );
  });

  it("one with no value stays as written", () => {
    const html = renderPage({
      title: "Plan",
      markdown: "By {{owner}}",
      recipe: recipe("page", "report", { cover: "byline" }),
      variables: { owner: null, date: null },
    });
    expect(html).toContain("By {{owner}}");
    expect(html).not.toContain('class="byline"');
    expect(pageDate("not a date")).toBeNull();
  });
});
