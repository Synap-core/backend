import { describe, expect, it, vi } from "vitest";
import {
  PAGE_TYPES,
  defaultRecipe,
  parsePaper,
  parseRecipe,
  recipeOfLook,
  settingsOf,
  templatesOf,
  type PageRecipe,
  type PageType,
} from "./recipe.js";
import {
  countSpeakerNotes,
  esc,
  forPaper,
  PAGE_TOP,
  pageDate,
  pageOutline,
  renderPage,
  safeHref,
} from "./render.js";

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
  it.each(RECIPES)("%s: same input, same bytes, whenever drawn", (_, r) => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random");
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      random.mockReturnValue(0.1);
      const before = render(r);
      vi.setSystemTime(new Date("2027-06-15T12:34:56Z"));
      random.mockReturnValue(0.9);
      expect(render(r)).toBe(before);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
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

  it("a memo opens with who and when, once asked; a brief flows in columns", () => {
    const memo = render(recipe("page", "memo", { cover: "byline" }));
    expect(memo).toContain("<dt>From</dt><dd>Camille Roy</dd>");
    expect(render(recipe("page", "memo"))).not.toContain("<dt>");
    expect(render(recipe("page", "memo", { cover: "none" }))).not.toContain(
      '<header class="memo">'
    );
    expect(render(recipe("page", "brief"))).toContain('<div class="columns">');
  });
});

describe("a page on paper", () => {
  const paper = (over: Record<string, string> = {}) => parsePaper(over)!;
  /** Only what `forPaper` adds: the last style sheet. */
  const added = (html: string) => html.split("<style>").at(-1)!;
  const page = render(recipe("page", "report", { contents: true }));

  it("holds its paper, margin, header and numbers, after the page's own style", () => {
    const html = forPaper(
      page,
      paper({ paper: "letter-landscape", margins: "wide" }),
      "Launch plan"
    );
    expect(added(html)).toContain(
      '@page{size:letter landscape;margin:32mm;@top-left{content:"Launch plan"}@top-right{content:counter(page)}}'
    );
    expect(html.match(/<style>/g)).toHaveLength(2);
    expect(html.indexOf("size:letter")).toBeLessThan(html.indexOf("</head>"));
    expect(html).toContain('<main><div class="running">');
  });

  it("keeps every word of the page as it is stored, changed by hand or not", () => {
    const edited = page.replace("Opening words", "My own words");
    const html = forPaper(edited, paper(), "Launch plan");
    expect(html).toContain("My own words");
    expect(
      html
        .replace(/<style>(?:(?!<style>)[\s\S])*?<\/style><\/head>/, "</head>")
        .replace(/<div class="running">.*?<\/div>/, "")
    ).toBe(edited);
  });

  it("one already on paper takes the new paper, and puts out the header it had", () => {
    const old = forPaper(page, paper(), "Old title");
    const html = forPaper(old, paper({ header: "none" }), "Launch plan");
    expect(html).not.toContain('class="running"');
    expect(added(html)).toContain(
      "@top-left{content:none}@top-right{content:none}"
    );
    expect(
      forPaper(old, paper(), "Launch plan").match(/class="running"/g)
    ).toHaveLength(1);
  });

  it("a line of the page's own that looks like the header stays", () => {
    const own = page.replace(
      "</main>",
      '<div class="running">My line</div></main>'
    );
    expect(forPaper(own, paper(), "T")).toContain("My line");
  });

  it.each([
    ["<main ", "a tag that never ends"],
    ['<main><div class="running">', "a header that never ends"],
    ["</head", "a head that never ends"],
    ["<main>", "many mains"],
  ])("2 MB of %j is laid out at once", (piece) => {
    const hostile = piece.repeat(Math.ceil(2_000_000 / piece.length));
    const start = performance.now();
    expect(forPaper(hostile, paper(), "T")).toContain("@page");
    // Read a few times over it takes milliseconds; tried again from every
    // piece, minutes.
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("a page with no head and no main still gets its paper", () => {
    expect(forPaper("<p>x</p>", paper(), "T")).toContain("<p>x</p><style>");
  });

  it("a title cannot leave the style sheet, or the page, it is printed from", () => {
    const html = forPaper(
      page,
      paper(),
      '"}</style><script>alert(1)</script>\\$&'
    );
    expect(html).not.toMatch(/<script/i);
    expect(html.match(/<\/style>/g)).toHaveLength(2);
    expect(added(html)).toContain('content:"\\22 \\7d \\3c ');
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

describe("a report built from section blocks", () => {
  const REPORT = `# Workspace report

Opening.

::::synap-section{agent="analyst" round="analyze"}
## Half the open tasks are blocked

Twelve open tasks.

## And why

Nobody owns them.
::::

Between the blocks.

::::synap-section{agent="analyst" round="relate"}
No heading here.
::::

## By hand

Written after.`;
  const headings = (html: string) =>
    [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((m) => m[1]);
  const WORDS = [
    "Opening.",
    "Twelve open tasks.",
    "Nobody owns them.",
    "Between the blocks.",
    "No heading here.",
    "Written after.",
  ];
  const NAMES = [
    "Half the open tasks are blocked",
    "And why",
    "Relate · analyst",
    "By hand",
  ];

  it("slides: one per section and per heading, and the text between them", () => {
    const html = render(recipeOfLook("slides")!, REPORT);
    expect(html.match(/data-slide\b/g)).toHaveLength(6);
    expect(headings(html)).toEqual(NAMES);
  });

  it("a report: each is a numbered part, named in the contents", () => {
    const html = render(recipeOfLook("report")!, REPORT);
    expect(headings(html)).toEqual(NAMES);
    expect(html.match(/class="part"/g)).toHaveLength(4);
    for (const name of NAMES) expect(html).toContain(`">${name}</a></li>`);
  });

  it.each(RECIPES)("%s: leaves no text out", (_, r) => {
    const html = render(r, REPORT);
    for (const words of WORDS) expect(html.split(words)).toHaveLength(2);
  });

  it("a deck with no heading and no section is cut at each break; a page keeps the rule", () => {
    const text = "One.\n\n---\n\nTwo.\n";
    const slides = render(recipeOfLook("slides")!, text);
    expect(slides.match(/data-slide\b/g)).toHaveLength(2);
    expect(render(recipeOfLook("page")!, text)).toContain("<p>One.</p><hr>");
  });
});

describe("speaker notes", () => {
  it('"Note:" is prose and stays on the slide; only "Notes:" leaves it, and is counted', () => {
    const text =
      "Notes: greet.\n\n## A\n\nNote: read this.\n\nNotes : slowly.\n\nNoteside: no.\n";
    const html = render(recipeOfLook("slides")!, text);
    expect(html).toContain("Note: read this.");
    expect(html).toContain("Noteside: no.");
    expect(html).not.toContain("greet");
    expect(html).not.toContain("slowly");
    expect(countSpeakerNotes(text)).toBe(2);
  });
});

describe("the language", () => {
  it("draws the template's own words and the date in it", () => {
    const html = renderPage({
      title: "Plan",
      markdown: "## Un\n\na\n\n## Deux\n\nb\n",
      recipe: recipe("page", "report", { cover: "byline", contents: true }),
      variables: VARIABLES,
      lang: "fr",
    });
    expect(html).toContain('<html lang="fr">');
    expect(html).toContain('<p class="eyebrow">Rapport</p>');
    expect(html).toContain("<p>Sommaire</p>");
    expect(html).toContain("26 déc. 2026");
    expect(html).not.toMatch(/Report|Contents/);
  });
});

describe("where a reader can go", () => {
  const input = (recipe: PageRecipe, markdown: string) => ({
    title: "Launch plan",
    markdown,
    recipe,
    variables: VARIABLES,
  });
  const BODY =
    'Lead.\n\n## The {{title}} **goals**\n\nShip.\n\n::::synap-section{id="s1"}\n## Risks\n\nFew.\n::::\n\nAfter it.\n\n## Next\n\nGo.\n';

  it.each(RECIPES)(
    "%s: every place is in the page, in its order",
    (_, recipe) => {
      const html = renderPage(input(recipe, BODY));
      const places = pageOutline(input(recipe, BODY));
      const drawn = [...html.matchAll(/data-block-id="([^"]+)"/g)].map(
        (m) => m[1]
      );
      const ids = places.map((p) => p.id).filter((id) => id !== PAGE_TOP);
      expect(ids.length).toBeGreaterThan(2);
      expect(drawn.filter((id) => ids.includes(id!))).toEqual(ids);
      expect(places[0]!.title).toBe("Launch plan");
      expect(places.map((p) => p.title)).toEqual(
        expect.arrayContaining(["The Launch plan goals", "Risks", "Next"])
      );
      // Every slide, a nameless one too; of a page, the named sections.
      if (recipe.type === "slides") expect(ids).toEqual(drawn);
      else expect(places.every((p) => p.title !== "")).toBe(true);
    }
  );
});
