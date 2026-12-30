/**
 * A page edited by hand: read strictly, changed one step at a time, printed,
 * and built from a page `renderPage` made.
 */
import { describe, expect, it } from "vitest";
import { GROWTH_TEST_MS, readsOnce } from "../__fixtures__/growth.js";
import {
  PAGE_TEMPLATES,
  defaultRecipe,
  renderPage,
  type PageRecipe,
  shownViews,
} from "../made-page/index.js";
import {
  MAX_BLOCKS,
  MAX_PICTURE_CHARS,
  addBlock,
  addSection,
  blocksOf,
  canDrop,
  cleanPicture,
  copyLook,
  duplicateBlock,
  duplicateRow,
  duplicateSection,
  evenColumns,
  isPicture,
  moveBlock,
  moveSection,
  newBlock,
  pageFromMade,
  placeOf,
  plainRuns,
  readPage,
  removeBlocks,
  removeSection,
  renderLayout,
  resizeColumns,
  samePage,
  sectionName,
  setColumns,
  setPageTextStyle,
  setPageWidth,
  setWidths,
  setWords,
  updateBlocks,
  updateRow,
  updateSection,
  type PageBlock,
  type PageLayout,
  type PageTarget,
  type TextBlock,
} from "./index.js";

const text = (id: string, more: Partial<TextBlock> = {}): PageBlock => ({
  ...(newBlock({ kind: "text", style: "text" }, id) as TextBlock),
  lines: [{ kind: "p", runs: [{ text: id }] }],
  ...more,
});
/** One section per entry; each entry its rows, each row its columns' blocks. */
const page = (...sections: PageBlock[][][][]): PageLayout => {
  let n = 0;
  return {
    kind: "page",
    version: 1,
    title: "Plan",
    lang: "en",
    theme: "paper",
    numbered: false,
    sections: sections.map((rows, i) => ({
      id: `s${i + 1}`,
      fill: "none",
      width: "narrow",
      top: 32,
      bottom: 32,
      line: false,
      rows: rows.map((columns) => ({
        id: `r${(n += 1)}`,
        gap: 32,
        align: "top",
        columns: columns.map((blocks) => ({
          id: `c${(n += 1)}`,
          width: 100 / columns.length,
          boxed: false,
          blocks,
        })),
      })),
    })),
  };
};
/** What stands where: sections of rows of columns of blocks. */
const map = (p: PageLayout) =>
  p.sections.map((s) =>
    s.rows
      .map((r) => r.columns.map((c) => c.blocks.map((b) => b.id).join(" ")))
      .map((columns) => columns.join(" | "))
  );
const widths = (p: PageLayout, section = 0, row = 0) =>
  p.sections[section]!.rows[row]!.columns.map((c) => c.width);
const beside = (id: string, side: "left" | "right" | "above" | "below") =>
  ({ at: "block", id, side }) satisfies PageTarget;
const saves = (p: PageLayout) => {
  const read = readPage(JSON.parse(JSON.stringify(p)));
  expect(read.ok ? read.page : read.problem).toEqual(p);
};

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("readPage", () => {
  const every = page([
    [
      [
        text("a", {
          source: { section: "why", part: "body", index: 0 },
        }),
        newBlock({ kind: "divider" }, "b"),
        newBlock({ kind: "quote" }, "c"),
        newBlock({ kind: "card" }, "d"),
        newBlock({ kind: "button" }, "e"),
        { ...newBlock({ kind: "picture" }, "f"), src: PNG } as PageBlock,
        newBlock(
          {
            kind: "view",
            viewId: "11111111-2222-4333-8444-555555555555",
            name: "Bookings",
          },
          "g"
        ),
      ],
    ],
  ]);
  const reads = (path: string, value: unknown) => {
    const p: unknown = structuredClone(every);
    const keys = path.split(".");
    const last = keys.pop()!;
    const target = keys.reduce(
      (o, k) => (o as Record<string, unknown>)[k],
      p
    ) as Record<string, unknown>;
    target[last] = value;
    return readPage(p).ok;
  };
  const at = "sections.0.rows.0.columns.0.blocks";

  it("gives back every kind of block it was given, through JSON", () => {
    saves(every);
  });

  it("refuses what it does not know, never drops it", () => {
    expect(reads("title", "Another")).toBe(true);
    expect(reads("html", "<b>x</b>")).toBe(false);
    expect(reads("sections", [])).toBe(false);
    expect(reads("sections.0.fill", "red;x:y")).toBe(false);
    expect(reads("sections.0.top", 201)).toBe(false);
    expect(reads("sections.0.id", '"><script>')).toBe(false);
    expect(reads("sections.0.rows.0.columns", [])).toBe(false);
    expect(reads("sections.0.rows.0.columns.0.width", 9)).toBe(false);
    expect(reads(`${at}.0.html`, "<b>x</b>")).toBe(false);
    expect(reads(`${at}.0.kind`, "html")).toBe(false);
    expect(reads(`${at}.0.width`, "100")).toBe(false);
    // One id, one thing, on the whole page.
    expect(reads(`${at}.0.id`, "s1")).toBe(false);
    expect(reads(`${at}.6.viewId`, "../admin")).toBe(false);
    expect(reads(`${at}.4.words`, "x".repeat(501))).toBe(false);
  });

  it("holds four columns and no fifth", () => {
    const row = (n: number) =>
      readPage(page([Array.from({ length: n }, (_, i) => [text(`t${i}`)])])).ok;
    expect([row(4), row(5)]).toEqual([true, false]);
  });

  it("takes a picture's own bytes and no address, no drawing that runs", () => {
    const src = (value: string) => reads(`${at}.5.src`, value);
    expect(src("")).toBe(true);
    expect(src(PNG)).toBe(true);
    expect(src("data:image/webp;base64,UklGRg==")).toBe(true);
    for (const bad of [
      "https://example.com/a.png",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:text/html;base64,PHN2Zz4=",
      `${PNG}" onerror="x`,
      "data:image/png;base64,",
      "javascript:alert(1)",
    ])
      expect(src(bad), bad).toBe(false);
    expect(isPicture(PNG + "A".repeat(MAX_PICTURE_CHARS))).toBe(false);
  });

  it("drops a refused address, never what it was on", () => {
    const p = structuredClone(every);
    const blocks = p.sections[0]!.rows[0]!.columns[0]!.blocks;
    Object.assign(blocks[4]!, { words: "Go", href: "java\nscript:alert(1)" });
    const read = readPage(p);
    expect(read.ok && blocksOf(read.page)[4]).toMatchObject({
      words: "Go",
      href: "",
    });
  });

  it("knows its own page back from a column, and no other", () => {
    const p = page([[[text("a")]]], [[[text("b")]]]);
    expect(samePage(p, { ...p, title: "Named again" })).toBe(true);
    expect(samePage(p, moveSection(p, 0, 1))).toBe(false);
    expect(samePage({ kind: "x" }, { kind: "x" })).toBe(false);
  });
});

describe("dropping a block", () => {
  const p = page([[[text("a"), text("b"), text("c")]]], [[[text("d")]]]);

  it("over and under another, in its section or the next", () => {
    expect(map(moveBlock(p, "c", beside("a", "above")))).toEqual([
      ["c a b"],
      ["d"],
    ]);
    expect(map(moveBlock(p, "a", beside("d", "below")))).toEqual([
      ["b c"],
      ["d a"],
    ]);
  });

  it("beside another makes two columns of that line alone", () => {
    const next = moveBlock(p, "d", beside("b", "right"));
    expect(map(next)).toEqual([["a", "b | d", "c"], []]);
    expect(widths(next, 0, 1)).toEqual([50, 50]);
    saves(next);
    expect(map(moveBlock(p, "c", beside("a", "left")))).toEqual([
      ["c | a", "b"],
      ["d"],
    ]);
  });

  it("up to four, and there is no fifth", () => {
    const four = page(
      [[[text("a")], [text("b")], [text("c")], [text("d")]]],
      [[[text("e")]]]
    );
    expect(moveBlock(four, "e", beside("b", "right"))).toBe(four);
    expect(canDrop(four, "e", beside("b", "right"))).toBe(false);
    expect(canDrop(four, null, beside("b", "left"))).toBe(false);
    expect(canDrop(four, "e", beside("b", "below"))).toBe(true);
    // One of the four only changes places.
    expect(canDrop(four, "a", beside("d", "right"))).toBe(true);
    expect(map(moveBlock(four, "a", beside("d", "right")))[0]).toEqual([
      "b | c | d | a",
    ]);
  });

  it("a column that changes places keeps its width", () => {
    const wide = resizeColumns(page([[[text("a")], [text("b")]]]), "r1", 0, 20);
    expect(widths(wide)).toEqual([70, 30]);
    const next = moveBlock(wide, "a", beside("b", "right"));
    expect(map(next)).toEqual([["b | a"]]);
    expect(widths(next)).toEqual([30, 70]);
  });

  it("the last block to leave a column closes it, and lines join again", () => {
    const next = moveBlock(p, "b", beside("a", "right"));
    expect(map(next)[0]).toEqual(["a | b", "c"]);
    const back = moveBlock(next, "b", beside("a", "below"));
    expect(map(back)[0]).toEqual(["a b c"]);
    expect(widths(back)).toEqual([100]);
  });

  it("names every new part apart, however poor the dice", () => {
    const next = moveBlock(p, "d", beside("b", "right"), () => 0.5);
    expect(map(next)[0]).toEqual(["a", "b | d", "c"]);
    saves(next);
  });

  it("in an empty section, and where it already is", () => {
    const added = addSection(p, "s1")!;
    const next = moveBlock(added.page, "a", {
      at: "section",
      id: added.id,
      end: "end",
    });
    expect(map(next)).toEqual([["b c"], ["a"], ["d"]]);
    for (const same of [
      beside("a", "above"),
      beside("a", "left"),
      beside("b", "above"),
      beside("nobody", "below"),
    ])
      expect(moveBlock(p, "a", same), JSON.stringify(same)).toBe(p);
  });

  it("changes nothing in the page it was given", () => {
    const before = JSON.stringify(p);
    moveBlock(p, "d", beside("b", "right"));
    removeBlocks(p, ["a", "b"]);
    duplicateSection(p, "s1");
    expect(JSON.stringify(p)).toBe(before);
  });
});

describe("the other steps", () => {
  const p = page([[[text("a")], [text("b")]]], [[[text("c")]]]);

  it("a divider between columns moves only its two neighbours", () => {
    const three = page([[[text("a")], [text("b")], [text("c")]]]);
    const even = evenColumns(three, "r1");
    const next = resizeColumns(even, "r1", 0, 10);
    expect(widths(next)[2]).toBe(widths(even)[2]);
    expect(widths(next).reduce((x, y) => x + y)).toBeCloseTo(100, 5);
    // Never so narrow it cannot be taken hold of again.
    expect(Math.min(...widths(resizeColumns(even, "r1", 0, -999)))).toBe(10);
    saves(resizeColumns(even, "r1", 0, 999));
    expect(resizeColumns(p, "r1", 1, 10)).toBe(p);
  });

  it("no change gives the same page back", () => {
    expect(updateSection(p, "s1", { fill: "none", top: 32 })).toBe(p);
    expect(updateRow(p, "r1", { gap: 32 })).toBe(p);
    expect(updateBlocks(p, ["a"], (b) => b)).toBe(p);
    expect(removeBlocks(p, ["nobody"])).toBe(p);
    expect(moveSection(p, 0, 2)).toBe(p);
    expect(setPageTextStyle(p, ["a"], "text")).toBe(p);
    expect(
      setWords(p, "a", {
        field: "lines",
        lines: [{ kind: "p", runs: [{ text: "a" }] }],
      })
    ).toBe(p);
  });

  it("adds, copies and removes, each with a name nothing has", () => {
    const one = addBlock(p, { kind: "card" }, beside("c", "left"))!;
    const two = duplicateBlock(one.page, one.id)!;
    const three = duplicateSection(two.page, "s2")!;
    expect(three.page.sections).toHaveLength(3);
    expect(blocksOf(three.page)).toHaveLength(8);
    saves(three.page);
    expect(map(removeBlocks(p, ["a"]))[0]).toEqual(["b"]);
    const last = removeSection(p, "s1");
    expect(removeSection(last, "s2")).toBe(last);
  });

  it("stops at what a page can hold", () => {
    const full = page([
      [Array.from({ length: MAX_BLOCKS }, (_, i) => text(`t${i}`))],
    ]);
    expect(readPage(full).ok).toBe(true);
    expect(
      addBlock(full, { kind: "divider" }, beside("t0", "below"))
    ).toBeNull();
    expect(duplicateBlock(full, "t0")).toBeNull();
    expect(duplicateSection(full, "s1")).toBeNull();
  });
});

describe("columns from the settings", () => {
  const p = page([[[text("a"), text("b"), text("c"), text("d")]]]);
  const row = (q: PageLayout) => q.sections[0]!.rows[0]!.id;

  it("one column is shared out in order, and comes back as it was", () => {
    const three = setColumns(p, "r1", 3);
    expect(map(three)).toEqual([["a b | c | d"]]);
    expect(map(setColumns(p, "r1", 4))).toEqual([["a | b | c | d"]]);
    saves(three);
    expect(map(setColumns(three, row(three), 1))).toEqual([["a b c d"]]);
    expect(setColumns(p, "r1", 1)).toBe(p);
    expect(setColumns(p, "r1", 5)).toBe(p);
  });

  it("a column with nothing to take opens on a text to write", () => {
    const two = page([[[text("a")], [text("b")]]]);
    const three = setColumns(two, "r1", 3);
    const [, , added] = three.sections[0]!.rows[0]!.columns;
    expect(added!.blocks).toMatchObject([
      { kind: "text", lines: [{ runs: [] }] },
    ]);
    saves(three);
    expect(map(setColumns(two, "r1", 1))).toEqual([["a b"]]);
  });

  it("takes the widths it is given, and copies the whole line", () => {
    const two = page([[[text("a")], [text("b")]]]);
    expect(widths(setWidths(two, "r1", [1, 2]))).toEqual([33.3, 66.7]);
    expect(setWidths(two, "r1", [1])).toBe(two);
    const { page: next, id } = duplicateRow(two, "r1")!;
    expect(next.sections[0]!.rows.map((r) => r.id)).toEqual(["r1", id]);
    expect(blocksOf(next)).toHaveLength(4);
    saves(next);
    expect(duplicateRow(two, "nobody")).toBeNull();
  });

  it("a look goes to a block of its kind, and takes no words along", () => {
    const from = text("a", { size: 30, color: "primary", width: 50 });
    const two = page([[[from, text("b"), newBlock({ kind: "divider" }, "c")]]]);
    const next = copyLook(two, from, "b");
    expect(blocksOf(next)[1]).toMatchObject({
      id: "b",
      size: 30,
      color: "primary",
      width: 50,
      lines: [{ runs: [{ text: "b" }] }],
    });
    expect(copyLook(two, from, "c")).toBe(two);
  });

  it("one width for the whole page", () => {
    const next = setPageWidth(page([[[text("a")]]], [[[text("b")]]]), "wide");
    expect(next.sections.map((s) => s.width)).toEqual(["wide", "wide"]);
    expect(setPageWidth(next, "wide")).toBe(next);
  });
});

describe("a text and its document", () => {
  const source = { section: "why-now", part: "body", index: 0 } as const;
  const p = page([[[text("a", { source }), text("b")]]]);
  const src = (q: PageLayout, id = "a") =>
    (placeOf(q, id)?.block as TextBlock | undefined)?.source;

  it("moving and sizing keep the link; typing marks it", () => {
    const moved = updateBlocks(
      moveBlock(p, "a", beside("b", "right")),
      ["a"],
      (b) => ({ ...b, width: 50 })
    );
    expect(map(moved)).toEqual([["b | a"]]);
    expect(src(moved)).toEqual(source);
    const mine = setWords(p, "a", {
      field: "lines",
      lines: [{ kind: "p", runs: [{ text: "Mine" }] }],
    });
    expect(src(mine)).toEqual({ ...source, edited: true });
    // As it is saved and read back.
    saves(mine);
    // Words that never came from the document have nothing to remember.
    const theirs = setWords(p, "b", {
      field: "lines",
      lines: [{ kind: "p", runs: [{ text: "Mine" }] }],
    });
    expect(src(theirs, "b")).toBeUndefined();
    const { page: twice, id } = duplicateBlock(mine, "a")!;
    expect(src(twice, id)).toBeUndefined();
  });

  it("a copy is the person's own: two texts never follow one place", () => {
    const { page: next, id } = duplicateBlock(p, "a")!;
    expect(src(next)).toEqual(source);
    expect(src(next, id)).toBeUndefined();
    const both = blocksOf(duplicateSection(p, "s1")!.page);
    expect(both.filter((b) => "source" in b)).toHaveLength(1);
  });
});

describe("renderLayout", () => {
  it("writes words as words, and nothing to load or run", () => {
    const evil = `"><script>alert("1")</script>`;
    const blocks = [
      text("a", { lines: [{ kind: "p", runs: [{ text: evil }] }] }),
      { ...newBlock({ kind: "card" }, "b"), title: evil },
      { ...newBlock({ kind: "button" }, "c"), words: evil, href: evil },
      { ...newBlock({ kind: "quote" }, "d"), by: evil },
      {
        ...newBlock({ kind: "picture" }, "e"),
        src: PNG,
        alt: evil,
        caption: evil,
      },
      {
        ...newBlock({ kind: "view", viewId: "x", name: evil }, "f"),
        viewId: "11111111-2222-4333-8444-555555555555",
      },
    ] as PageBlock[];
    const html = renderLayout({
      ...page([[blocks]]),
      title: `</title>${evil}`,
    });
    expect(html).not.toMatch(/<script|@import|url\(|javascript:|<iframe/i);
    expect(html.match(/&lt;script&gt;/g)!.length).toBeGreaterThanOrEqual(8);
    expect(html.match(/ src="[^"]*"/g)).toEqual([` src="${PNG}"`]);
  });

  it("prints a section's mark, and only names a page was made with", () => {
    const p = page([[[text("a")]]]);
    p.sections[0]!.id = "section-2";
    p.sections.push({ ...page([[[text("b")]]]).sections[0]!, id: "synap" });
    const html = renderLayout(p);
    expect(html).toContain('id="section-2" data-block-id="section-2"');
    expect(html).toContain('data-block-id="synap"');
    expect(html).not.toContain(' id="synap"');
  });

  it("a view shows its title and a place to fill, never its id nor a way in", () => {
    const view = newBlock(
      {
        kind: "view",
        viewId: "11111111-2222-4333-8444-555555555555",
        name: 'Salaries "2027" & <b>',
      },
      "v"
    );
    const said = (caption: string) =>
      renderLayout(page([[[{ ...view, caption } as PageBlock]]]));
    const html = said("");
    expect(shownViews(html)).toEqual(['Salaries "2027" & <b>']);
    expect(html).toContain('data-view-slot="v"');
    expect(html).not.toMatch(/11111111|\/open\//);
    // Its own title, when the person gave one, and its name nowhere.
    expect(shownViews(said("Opening hours"))).toEqual(["Opening hours"]);
    expect(said("Opening hours")).not.toContain("Salaries");
    expect(shownViews(renderLayout(page([[[text("a")]]])))).toEqual([]);
  });

  it("leaves out what was never filled in", () => {
    const html = renderLayout(
      page([
        [
          [
            newBlock({ kind: "picture" }, "a"),
            newBlock({ kind: "button" }, "b"),
          ],
        ],
      ])
    );
    expect(html).not.toMatch(/class="b b-/);
  });
});

const DOC = [
  "Opening words with **bold**, *italic*, `code` and a [site](https://example.com/a?b=1&c=2).",
  "",
  "## Why now",
  "",
  "- first",
  "- second",
  "  1. deeper",
  "",
  "  still second",
  "",
  "---",
  "",
  "After the line",
  "",
  "## Numbers",
  "",
  "| a | b |",
  "| - | -: |",
  "| 1 | **2** |",
  "",
  "### Detail",
  "",
  "> quoted",
  "",
  "```js",
  'const a = "<b>";',
  "  indented();",
  "```",
  "",
  "## Why now",
  "",
  "<script>alert(1)</script>",
].join("\n");
const WORDS = [
  "Launch plan",
  "Opening words",
  "bold",
  "first",
  "deeper",
  "still second",
  "After the line",
  "Numbers",
  "Detail",
  "quoted",
  'const a = "<b>";\n  indented();',
  "<script>alert(1)</script>",
];

function made(change: Partial<PageRecipe> = {}, settings = {}) {
  const base = { ...defaultRecipe("page"), ...change };
  const recipe = { ...base, settings: { ...base.settings, ...settings } };
  const html = renderPage({
    title: "Launch plan",
    markdown: DOC,
    recipe,
    variables: { owner: "Lena Fox", date: "2026-12-26T10:00:00Z" },
  });
  return { html, recipe, title: "Launch plan", lang: "en" as const };
}
const allWords = (p: PageLayout) =>
  blocksOf(p).flatMap((b) =>
    "lines" in b
      ? b.lines.map((l) => plainRuns(l.runs))
      : b.kind === "table"
        ? b.rows.flat().map(plainRuns)
        : []
  );

describe("pageFromMade", () => {
  const settings = [
    {},
    { theme: "ink", width: "wide", cover: "byline", contents: true },
    { cover: "none", contents: true },
  ];
  it.each(
    PAGE_TEMPLATES.page.flatMap((t) => settings.map((s) => [t, s] as const))
  )("%s %j: every word is kept, and the page can be saved", (template, set) => {
    const input = made({ template }, set);
    const p = pageFromMade(input)!;
    for (const w of WORDS)
      expect(
        allWords(p).some((x) => x.includes(w)),
        w
      ).toBe(true);
    expect(allWords(p).join("|").includes("Lena Fox")).toBe(
      input.html.includes("Lena Fox")
    );
    saves(p);
    const printed = renderLayout(p);
    expect(printed).toContain('href="https://example.com/a?b=1&amp;c=2"');
    expect(printed).not.toContain("<script");
    // The contents still lead somewhere.
    const to = [...printed.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    expect(to.length > 0).toBe(input.html.includes("<nav"));
    for (const id of to) expect(printed).toContain(` id="${id}"`);
  });

  it("keeps the shape of the template: boxes in a row, two columns", () => {
    const onepager = pageFromMade(made({ template: "onepager" }))!;
    const rows = onepager.sections[1]!.rows;
    expect(rows.map((r) => r.columns.length)).toEqual([1, 2, 1]);
    expect(rows[1]!.columns.every((c) => c.boxed)).toBe(true);
    const brief = pageFromMade(made({ template: "brief" }))!;
    expect(brief.sections[1]!.rows[0]!.columns).toHaveLength(2);
    expect(pageFromMade(made({ template: "report" }))!.numbered).toBe(true);
  });

  it("names where each text came from by its section's words, never its place", () => {
    const p = pageFromMade(made({ template: "blank" }))!;
    const titles = blocksOf(p).flatMap((b) =>
      "source" in b && b.source?.part === "title" ? [b.source.section] : []
    );
    expect(titles).toEqual(["@title", "why-now", "numbers", "why-now-2"]);
    const all = blocksOf(p).flatMap((b) =>
      "source" in b && b.source ? [JSON.stringify(b.source)] : []
    );
    expect(new Set(all).size).toBe(all.length);
    expect(p.sections.map(sectionName)).toEqual([
      "Launch plan",
      expect.stringContaining("Opening words"),
      "Why now",
      "Numbers",
      "Why now",
    ]);
  });

  it("answers null for a page somebody changed into what no template draws", () => {
    const input = made();
    const changed = (from: string, to: string) => {
      const html = input.html.replace(from, to);
      expect(html).not.toBe(input.html);
      return pageFromMade({ ...input, html });
    };
    expect(pageFromMade(input)).not.toBeNull();
    expect(changed("<h1>", '<h1 style="color:red">')).toBeNull();
    expect(changed("<main>", '<main><img src="x">')).toBeNull();
    expect(changed("</main>", "</main><p>after</p>")).toBeNull();
    expect(changed("</section>", "")).toBeNull();
    expect(changed('class="part"', 'class="mine"')).toBeNull();
    // A tag named as something every object has is a tag nobody knows.
    for (const tag of ["constructor", "toString"]) {
      const words = `<p>x<${tag.toLowerCase()} class="a">y</${tag.toLowerCase()}></p>`;
      expect(changed("</main>", `${words}</main>`)).toBeNull();
      expect(
        changed("<p>", `<p><${tag.toLowerCase()}>y</${tag.toLowerCase()}>`)
      ).toBeNull();
    }
    expect(
      pageFromMade({ ...input, recipe: defaultRecipe("slides") })
    ).toBeNull();
  });

  /** Near the 2 MB a page may be: read once, whatever is in it. */
  const BIG = 1_900_000;
  const many = (size: number, piece: string) =>
    piece.repeat(Math.floor(size / piece.length));
  const pageWith = (inner: string) =>
    `<html><head></head><body><main><h1>T</h1>${inner}</main></body></html>`;
  const inSection = (inner: string) =>
    pageWith(`<section data-block-id="section-1">${inner}</section>`);
  const NOTHING_BUT: [string, (size: number) => string][] = [
    ["spaces", (n) => inSection(`<p>a${many(n, " ")}b</p>`)],
    ["breaks", (n) => inSection(`<p>${many(n, " \n")}</p>`)],
    ["bodies", (n) => `<html>${many(n, "<body>")}`],
    ["ends", (n) => `<html><body>${many(n, "</body></html> ")}x`],
    ["tags one in another", (n) => inSection(many(n, "<strong>"))],
    ["an address never closed", (n) => inSection(`<a href="${many(n, "x ")}`)],
    ["quotes", (n) => inSection(many(n, "<blockquote><p>a</p></blockquote>"))],
    ["headings", (n) => inSection(many(n, "<h3>a</h3>"))],
    ["lines", (n) => inSection(many(n, "<hr>"))],
    ["paragraphs", (n) => inSection(many(n, "<p>a</p>"))],
    ["headers", (n) => pageWith(many(n, '<header class="cover"></header>'))],
    [
      "sections",
      (n) =>
        pageWith(
          Array.from(
            { length: Math.floor(n / 48) },
            (_, i) => `<section data-block-id="section-${i}"></section>`
          ).join("")
        ),
    ],
  ];
  describe.each(["blank", "onepager", "brief"] as const)("%s", (template) => {
    it.each(NOTHING_BUT)(
      "a page of nothing but %s is read once",
      (_name, htmlOf) => {
        const input = made({ template }, { cover: "none" });
        const read = (html: string) => {
          const p = pageFromMade({ ...input, html });
          // What it can read, its reader still refuses when a page cannot hold it.
          if (p) readPage(p);
        };
        expect(readsOnce(htmlOf, read, BIG)).toBe(true);
      },
      GROWTH_TEST_MS
    );
  });

  it(
    "a picture of nothing but almost-letters is read once, and refused",
    () => {
      const almost = (n: number) => `data:image/png;base64,${"A".repeat(n)}!`;
      expect(isPicture(almost(390_000))).toBe(false);
      expect(readsOnce(almost, isPicture, 390_000)).toBe(true);
    },
    GROWTH_TEST_MS
  );
});

describe("cleanPicture", () => {
  const bytes = (...parts: (string | number[])[]) =>
    parts.flatMap((p) =>
      typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p
    );
  const url = (type: string, b: number[]) =>
    `data:image/${type};base64,${btoa(String.fromCharCode(...b))}`;
  const u32 = (n: number) => [
    n >>> 24,
    (n >> 16) & 255,
    (n >> 8) & 255,
    n & 255,
  ];
  const le32 = (n: number) => u32(n).reverse();
  const WHERE = "GPS 48.8584 2.2945";

  const chunk = (name: string, body: string) =>
    bytes(u32(body.length), name, body, [0, 0, 0, 0]);
  const png = (...chunks: number[][]) =>
    bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ...chunks);
  const segment = (marker: number, body: string) =>
    bytes(
      [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255],
      body
    );
  const scan = [...segment(0xda, "scan"), 1, 2, 0xff, 0, 3, 0xff, 0xd0, 4];
  const jpeg = (...parts: number[][]) =>
    bytes([0xff, 0xd8], ...parts, [0xff, 0xd9]);
  const part = (name: string, body: string) =>
    bytes(name, le32(body.length), body, body.length % 2 ? [0] : []);
  const webp = (...parts: number[][]) => {
    const inside = bytes("WEBP", ...parts);
    return bytes("RIFF", le32(inside.length), inside);
  };
  const flags = (n: number) => String.fromCharCode(n) + "\0".repeat(9);

  const kept = [
    [
      "png",
      png(chunk("IHDR", "size"), chunk("IDAT", "drawn"), chunk("IEND", "")),
      png(
        chunk("IHDR", "size"),
        chunk("eXIf", WHERE),
        chunk("iTXt", WHERE),
        chunk("IDAT", "drawn"),
        chunk("IEND", "")
      ),
    ],
    [
      "jpeg",
      jpeg(segment(0xe0, "JFIF"), segment(0xdb, "table"), scan),
      jpeg(
        segment(0xe0, "JFIF"),
        segment(0xe1, `Exif ${WHERE}`),
        segment(0xdb, "table"),
        segment(0xfe, WHERE),
        scan,
        segment(0xed, WHERE)
      ),
    ],
    [
      "webp",
      webp(part("VP8X", flags(0x10)), part("VP8 ", "drawn")),
      webp(
        part("VP8X", flags(0x1c)),
        part("VP8 ", "drawn"),
        part("EXIF", WHERE),
        part("XMP ", WHERE)
      ),
    ],
  ] as const;

  it.each(kept)(
    "%s: keeps the picture, and not where it was taken",
    (type, clean, photo) => {
      expect(cleanPicture(url(type, photo))).toBe(url(type, clean));
      // What a script hides after the end of a picture is not part of it.
      expect(cleanPicture(url(type, [...clean, ...bytes("<script>")]))).toBe(
        url(type, clean)
      );
      // Cleaned once, it stays as it is: the pod and the editor hold one page.
      expect(cleanPicture(url(type, clean))).toBe(url(type, clean));
    }
  );

  it("is refused when it is not what it says it is", () => {
    const [[, aPng], [, aJpeg]] = kept;
    expect(cleanPicture(url("jpeg", [...aPng]))).toBeNull();
    expect(cleanPicture(url("png", [...aJpeg]))).toBeNull();
    expect(cleanPicture(url("webp", bytes("<html>")))).toBeNull();
    expect(cleanPicture(url("png", aPng.slice(0, 20)))).toBeNull();
    expect(cleanPicture(PNG)).toBeNull();
    expect(cleanPicture("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
  });

  it.each<[string, (size: number) => string]>([
    [
      "marks",
      (n) => `data:image/jpeg;base64,${btoa("\xff\xd8" + "\xff".repeat(n))}`,
    ],
    [
      "empty parts",
      (n) =>
        `data:image/png;base64,${btoa("\x89PNG\r\n\x1a\n" + "\0".repeat(n))}`,
    ],
  ])(
    "a picture of nothing but %s is read once",
    (_name, srcOf) => {
      expect(readsOnce(srcOf, cleanPicture, 280_000)).toBe(true);
    },
    GROWTH_TEST_MS
  );
});
