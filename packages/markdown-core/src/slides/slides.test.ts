/**
 * A deck: read strictly, changed one step at a time, printed, and built from a
 * page `renderPage` made. The move, turn and reorder cases come with the ops
 * from Content Studio's composition tests.
 */
import { describe, expect, it } from "vitest";
import { GROWTH_TEST_MS, readsOnce } from "../__fixtures__/growth.js";
import {
  PAGE_TEMPLATES,
  defaultRecipe,
  renderPage,
  type PageRecipe,
} from "../made-page/index.js";
import {
  addObject,
  addSlide,
  deckFromMade,
  duplicateSlide,
  moveObjects,
  moveSlide,
  pasteObjects,
  plainRuns,
  readDeck,
  removeObjects,
  removeSlide,
  renderDeck,
  resizedBox,
  restack,
  rotateObject,
  sameDeck,
  setLines,
  slideName,
  turned,
  type Box,
  type Deck,
  type ShapeObject,
  type SlideObject,
  type TextObject,
} from "./index.js";

const at = { x: 100, y: 100, w: 200, h: 100, rot: 0, opacity: 100 };
const text = (
  id: string,
  words: string,
  more: Partial<TextObject> = {}
): TextObject => ({
  ...at,
  id,
  kind: "text",
  style: "text",
  size: 20,
  color: "text",
  align: "left",
  lines: [{ kind: "p", runs: [{ text: words }] }],
  ...more,
});
const shape = (id: string): ShapeObject => ({
  ...at,
  id,
  kind: "shape",
  shape: "box",
  color: "soft",
});
const deck = (...slides: SlideObject[][]): Deck => ({
  kind: "slides",
  version: 1,
  title: "Plan",
  lang: "en",
  size: "16:9",
  theme: "paper",
  showNotes: false,
  slides: slides.map((objects, i) => ({
    id: `s${i + 1}`,
    objects,
    notes: "",
  })),
});
const ids = (d: Deck, slide = 0) => d.slides[slide]!.objects.map((o) => o.id);
const same = (d: Deck, next: Deck) => expect(next).toBe(d);

describe("readDeck", () => {
  it("gives back what it was given, through JSON", () => {
    const d = deck([text("a", "Hello"), shape("b")]);
    const read = readDeck(JSON.parse(JSON.stringify(d)));
    expect(read).toEqual({ ok: true, deck: d });
  });

  it("refuses what it does not know, never drops it", () => {
    const reads = (path: string, value: unknown) => {
      const d: unknown = structuredClone(deck([text("a", "Hello")]));
      const keys = path.split(".");
      const last = keys.pop()!;
      const target = keys.reduce(
        (o, k) => (o as Record<string, unknown>)[k],
        d
      ) as Record<string, unknown>;
      target[last] = value;
      return readDeck(d).ok;
    };
    expect(reads("title", "Another")).toBe(true);
    expect(reads("slides.0.objects.0.html", "<b>x</b>")).toBe(false);
    expect(reads("slides.0.objects.0.kind", "frame")).toBe(false);
    expect(reads("slides.0.objects.0.color", "red;x:y")).toBe(false);
    expect(reads("slides.0.objects.0.x", "0")).toBe(false);
    expect(reads("slides.0.objects.0.w", Infinity)).toBe(false);
    expect(reads("slides.0.id", '"><script>')).toBe(false);
    expect(reads("slides.1", { id: "s1", objects: [], notes: "" })).toBe(false);
    expect(reads("slides.1", { id: "s2", objects: [], notes: "" })).toBe(true);
    expect(reads("slides", [])).toBe(false);
    expect(reads("theme", "neon")).toBe(false);
  });

  it("keeps the words of a link whose address it refuses", () => {
    const run = (href: string) => {
      const read = readDeck(
        deck([
          text("a", "", {
            lines: [{ kind: "p", runs: [{ text: "go", href }] }],
          }),
        ])
      );
      return (
        read.ok &&
        (read.deck.slides[0]!.objects[0] as TextObject).lines[0]!.runs
      );
    };
    expect(run("https://example.com/a")).toEqual([
      { text: "go", href: "https://example.com/a" },
    ]);
    expect(run("java\nscript:alert(1)")).toEqual([{ text: "go" }]);
    expect(run("data:text/html,x")).toEqual([{ text: "go" }]);
  });
});

describe("sameDeck", () => {
  it("knows its own deck back from a column, and no other", () => {
    const d = deckFromMade(made())!;
    const turnedRound = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(turnedRound)
        : v && typeof v === "object"
          ? Object.fromEntries(
              Object.entries(v)
                .reverse()
                .map(([k, x]) => [k, turnedRound(x)])
            )
          : v;
    const back = turnedRound({ ...d, title: "Named again" });
    expect(JSON.stringify(back)).not.toBe(JSON.stringify(d));
    expect(sameDeck(d, back)).toBe(true);
    expect(sameDeck(d, moveSlide(d, 0, 1))).toBe(false);
    expect(sameDeck({ kind: "x" }, { kind: "x" })).toBe(false);
  });
});

describe("the steps", () => {
  const d = deck([text("a", "A"), shape("b"), shape("c")], [text("d", "D")]);

  it("changes nothing in the deck it was given, and returns the same one for no change", () => {
    const before = JSON.stringify(d);
    moveObjects(d, "s1", ["a"], 5, 5);
    restack(d, "s1", ["a"], "front");
    removeSlide(d, "s1");
    expect(JSON.stringify(d)).toBe(before);
    same(d, moveObjects(d, "s1", ["a"], 0, 0));
    same(d, moveObjects(d, "s1", ["nobody"], 5, 5));
    same(d, rotateObject(d, "s1", "a", 0));
    same(d, restack(d, "s1", ["c"], "front"));
    same(d, removeObjects(d, "s1", ["nobody"]));
    same(d, moveSlide(d, 0, 0));
    same(d, moveSlide(d, 0, 2));
    same(d, setLines(d, "s1", "a", [{ kind: "p", runs: [{ text: "A" }] }]));
  });

  it("moves several together", () => {
    const next = moveObjects(d, "s1", ["a", "b"], 10, -20);
    expect(next.slides[0]!.objects.map((o) => [o.x, o.y])).toEqual([
      [110, 80],
      [110, 80],
      [100, 100],
    ]);
  });

  it("turns within a half turn each way, by 15 degrees with Shift", () => {
    expect([turned(190), turned(-190), turned(180), turned(-180)]).toEqual([
      -170, 170, 180, 180,
    ]);
    expect([turned(22, true), turned(23, true)]).toEqual([15, 30]);
    expect(Object.is(turned(-0.2), 0)).toBe(true);
  });

  it("resizes from a handle and holds the side facing it, turned or not", () => {
    expect(resizedBox(at, "se", 50, 20)).toMatchObject({
      x: 100,
      y: 100,
      w: 250,
      h: 120,
    });
    expect(resizedBox(at, "nw", 50, 20)).toMatchObject({
      x: 150,
      y: 120,
      w: 150,
      h: 80,
    });
    expect(resizedBox(at, "e", 50, 999)).toMatchObject({ w: 250, h: 100 });
    // A quarter turn: its "right" side now looks down.
    const box = { ...at, rot: 90 };
    const next = resizedBox(box, "e", 0, 50);
    expect(next).toMatchObject({ w: 250, h: 100 });
    // Its far end stays: that end is straight above the centre by w / 2.
    const far = (b: Box) => [b.x + b.w / 2, b.y + b.h / 2 - b.w / 2];
    expect(far(next)).toEqual(far(box));
    // Never smaller than what a hand can grab again.
    expect(resizedBox(at, "se", -999, -999)).toMatchObject({ w: 8, h: 8 });
    expect(resizedBox(at, "se", 100, 0, true)).toMatchObject({
      w: 300,
      h: 150,
    });
  });

  it("restacks: the last is on top", () => {
    expect(ids(restack(d, "s1", ["a"], "front"))).toEqual(["b", "c", "a"]);
    expect(ids(restack(d, "s1", ["c"], "back"))).toEqual(["c", "a", "b"]);
    expect(ids(restack(d, "s1", ["a"], "up"))).toEqual(["b", "a", "c"]);
    expect(ids(restack(d, "s1", ["c"], "down"))).toEqual(["a", "c", "b"]);
    expect(ids(restack(d, "s1", ["a", "b"], "front"))).toEqual(["c", "a", "b"]);
  });

  it("adds on top with an id nothing has, and what it adds can be saved", () => {
    const one = addObject(d, "s1", { kind: "shape", shape: "star" })!;
    const two = addObject(one.deck, "s1", { kind: "shape", shape: "line" })!;
    const three = addObject(two.deck, "s1", { kind: "text", style: "big" })!;
    expect(new Set([one.id, two.id, three.id, ...ids(d)]).size).toBe(6);
    expect(ids(three.deck).at(-1)).toBe(three.id);
    expect(readDeck(three.deck).ok).toBe(true);
  });

  it("what is added never takes the id of what was removed", () => {
    const made = deck([text("text-1", "Theirs"), text("text-2", "Theirs too")]);
    const left = removeObjects(made, "s1", ["text-1"]);
    const added = addObject(left, "s1", { kind: "text", style: "text" })!;
    const pasted = pasteObjects(left, "s1", [made.slides[0]!.objects[0]!]);
    for (const id of [added.id, ...pasted.ids]) {
      expect(id).not.toBe("text-1");
      expect(id).not.toBe("text-2");
    }
    expect(readDeck(pasted.deck).ok).toBe(true);
    // Two drawn alike still have an id each.
    const same = () => 0.5;
    const one = addObject(left, "s1", { kind: "text", style: "text" }, same)!;
    const two = addObject(
      one.deck,
      "s1",
      { kind: "text", style: "text" },
      same
    )!;
    expect(two.id).not.toBe(one.id);
    expect(readDeck(two.deck).ok).toBe(true);
  });

  it("adds, copies, moves and removes slides; the last one stays", () => {
    const random = () => 0.123456789;
    const added = addSlide(d, "s1", random)!;
    expect(added.deck.slides.map((s) => s.id)).toEqual(["s1", added.id, "s2"]);
    const copied = duplicateSlide(d, "s2", random)!;
    expect(copied.deck.slides[2]!.objects).toEqual(d.slides[1]!.objects);
    expect(moveSlide(added.deck, 0, 2).slides.map((s) => s.id)).toEqual([
      added.id,
      "s2",
      "s1",
    ]);
    const one = removeSlide(d, "s1");
    expect(one.slides.map((s) => s.id)).toEqual(["s2"]);
    same(one, removeSlide(one, "s2"));
  });
});

describe("a text and its document", () => {
  const source = { section: "why-now", part: "body", index: 0 } as const;
  const d = deck([text("a", "Theirs", { source })]);
  const src = (x: Deck, i = 0) =>
    (x.slides[0]!.objects[i] as TextObject).source;

  it("moving, turning and reordering keep the link; typing ends it", () => {
    let next = moveObjects(d, "s1", ["a"], 40, 0);
    next = rotateObject(next, "s1", "a", 30);
    next = moveSlide(addSlide(next, "s1")!.deck, 0, 1);
    expect((next.slides[1]!.objects[0] as TextObject).source).toEqual(source);
    const mine = setLines(d, "s1", "a", [
      { kind: "p", runs: [{ text: "Mine" }] },
    ]);
    expect(src(mine)).toBeUndefined();
  });

  it("a copy is the person's own: two texts never follow one place", () => {
    const next = pasteObjects(d, "s1", d.slides[0]!.objects).deck;
    expect(src(next, 0)).toEqual(source);
    expect(src(next, 1)).toBeUndefined();
    const slide = duplicateSlide(d, "s1")!.deck;
    expect((slide.slides[1]!.objects[0] as TextObject).source).toBeUndefined();
  });
});

describe("renderDeck", () => {
  it("prints every slide with the marks the presenter reads", () => {
    const html = renderDeck(deck([text("a", "One")], [text("b", "Two")]));
    expect(html.match(/data-slide data-block-id="s\d"/g)).toHaveLength(2);
    expect(html).toContain(">One</div>");
  });

  it("writes words as words, and nothing to load or run", () => {
    const html = renderDeck({
      ...deck([text("a", `<script>alert("1")</script>`), shape("b")]),
      title: "</title><script>",
    });
    expect(html).not.toMatch(/<script|<img|@import|url\(|javascript:/i);
    expect(html).toContain("&lt;script&gt;");
  });

  it("keeps the notes out unless the deck shows them", () => {
    const d = deck([text("a", "One")]);
    d.slides[0]!.notes = "Mention the lease";
    expect(renderDeck(d)).not.toContain("Mention the lease");
    expect(renderDeck({ ...d, showNotes: true })).toContain(
      "Mention the lease"
    );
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
  "Notes: say it slowly",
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
  "Numbers",
  "Detail",
  "quoted",
  'const a = "<b>";\n  indented();',
  "<script>alert(1)</script>",
];

function made(change: Partial<PageRecipe> = {}, settings = {}) {
  const base = { ...defaultRecipe("slides"), ...change };
  const recipe = { ...base, settings: { ...base.settings, ...settings } };
  const html = renderPage({ title: "Launch plan", markdown: DOC, recipe });
  return { html, recipe, title: "Launch plan", lang: "en" as const };
}
const allWords = (d: Deck) =>
  d.slides
    .flatMap((s) => s.objects)
    .flatMap((o) =>
      o.kind === "text"
        ? [o.lines.map((l) => plainRuns(l.runs)).join("\n\n")]
        : o.kind === "table"
          ? o.rows.flat().map(plainRuns)
          : []
    );

describe("deckFromMade", () => {
  it.each([...PAGE_TEMPLATES.slides])(
    "%s: every slide and every word is kept, and the deck can be saved",
    (template) => {
      const input = made({ template });
      const d = deckFromMade(input)!;
      expect(d.slides).toHaveLength(
        input.html.match(/<section class="slide"/g)!.length
      );
      expect(d.slides.length).toBeGreaterThanOrEqual(4);
      for (const w of WORDS)
        expect(
          allWords(d).some((x) => x.includes(w)),
          w
        ).toBe(true);
      expect(readDeck(JSON.parse(JSON.stringify(d)))).toEqual({
        ok: true,
        deck: d,
      });
      const printed = renderDeck(d);
      expect(printed).toContain('href="https://example.com/a?b=1&amp;c=2"');
      expect(printed).not.toContain("<script");
      // Nothing starts outside the slide.
      for (const o of d.slides.flatMap((s) => s.objects)) {
        expect(o.x).toBeGreaterThanOrEqual(0);
        expect(o.x + o.w).toBeLessThanOrEqual(960);
        expect(o.y).toBeGreaterThanOrEqual(0);
      }
    }
  );

  it("names where each text came from by its section's words, never its place", () => {
    const d = deckFromMade(made({ template: "blank" }))!;
    const sections = d.slides.map((s) => {
      const o = s.objects.find((x) => "source" in x) as TextObject;
      return o.source!.section;
    });
    expect(sections).toEqual(["@title", "why-now", "numbers", "why-now-2"]);
  });

  it("carries the notes only when the page showed them", () => {
    expect(deckFromMade(made())!.slides[1]!.notes).toBe("");
    const shown = deckFromMade(made({}, { notes: true }))!;
    expect(shown.showNotes).toBe(true);
    expect(shown.slides[1]!.notes).toContain("say it slowly");
  });

  it("shows the notes a page holds even when its recipe says it does not: an earlier version restored", () => {
    // The notes are in the page, the recipe is that of a later make without.
    const held = { ...made({}, { notes: true }), recipe: made().recipe };
    expect(held.html).toContain('<aside class="notes"');
    const restored = deckFromMade(held)!;
    expect(restored.showNotes).toBe(true);
    expect(restored.slides[1]!.notes).toContain("say it slowly");
    // A page with no aside stays as it was.
    expect(deckFromMade(made())!.showNotes).toBe(false);
  });

  it("answers null for a page somebody changed into what no template draws", () => {
    const input = made();
    const changed = (from: string, to: string) => {
      const html = input.html.replace(from, to);
      expect(html).not.toBe(input.html);
      return deckFromMade({ ...input, html });
    };
    expect(deckFromMade(input)).not.toBeNull();
    expect(changed("<h2>", '<h2 style="color:red">')).toBeNull();
    expect(
      changed('<div class="stage">', '<div class="stage"><img src="x">')
    ).toBeNull();
    expect(changed("</section>", "")).toBeNull();
    // A tag named as something every object has is a tag nobody knows.
    expect(changed("<p>", "<p><constructor>x</constructor>")).toBeNull();
    expect(
      deckFromMade({ ...input, recipe: defaultRecipe("page") })
    ).toBeNull();
  });

  it("a break in the page's source is one space, a code block's is its own", () => {
    const input = made();
    const html = input.html.replace("Opening words", "a  \n\n \t\n b\nc \n");
    const words = allWords(deckFromMade({ ...input, html })!).join("|");
    expect(words).toContain("a b c ");
    expect(words).toContain('const a = "<b>";\n  indented();');
  });

  it("a slide's id is one a deck can hold, and nobody else's", () => {
    const input = made();
    const id = /data-block-id="([^"]+)"/.exec(input.html)?.[1];
    expect(id).toBeTruthy();
    const html = input.html
      .replaceAll(/data-block-id="[^"]*"/g, `data-block-id="${id}"`)
      .replace(`data-block-id="${id}"`, 'data-block-id="not an id"');
    const d = deckFromMade({ ...input, html })!;
    expect(readDeck(d).ok).toBe(true);
    expect(d.slides.some((s) => s.id === id)).toBe(true);
  });

  /** Near the 2 MB a page may be: read once, whatever is in it. */
  const BIG = 1_900_000;
  const slideWith = (inner: string) =>
    `<html><head></head><body><section class="slide" data-slide=""><div class="stage">${inner}</div></section></body></html>`;
  const many = (size: number, piece: string) =>
    piece.repeat(Math.floor(size / piece.length));
  it.each<[string, (size: number) => string]>([
    ["spaces", (n) => slideWith(`<p>a${many(n, " ")}b</p>`)],
    ["spaces, then a break", (n) => slideWith(`<p>${many(n, " ")}\n</p>`)],
    ["breaks", (n) => slideWith(`<p>${many(n, " \n")}</p>`)],
    ["bodies", (n) => `<html>${many(n, "<body>")}`],
    ["bodies in a page", (n) => slideWith(many(n, "<body>"))],
    ["ends", (n) => `<html><body>${many(n, "</body></html> ")}x`],
    ["tags one in another", (n) => slideWith(many(n, "<strong>"))],
    ["an address never closed", (n) => slideWith(`<a href="${many(n, "x ")}`)],
    ["attributes", (n) => slideWith(`<a${many(n, " href")}`)],
    ["signs", (n) => slideWith(`<p>${many(n, "&amp;")}</p>`)],
    ["paragraphs", (n) => slideWith(many(n, "<p>a</p>"))],
    [
      "cells",
      (n) =>
        slideWith(
          `<div class="table"><table><tr>${many(n, "<td>a</td>")}</tr></table></div>`
        ),
    ],
    [
      "slides",
      (n) =>
        `<html><body>${many(n, '<section class="slide" data-slide=""><div class="stage"></div></section>')}</body></html>`,
    ],
  ])(
    "a page of nothing but %s is read once",
    (_name, htmlOf) => {
      const input = made();
      const read = (html: string) => {
        const d = deckFromMade({ ...input, html });
        // What it can read, its reader still refuses when a deck cannot hold it.
        if (d) readDeck(d);
      };
      expect(readsOnce(htmlOf, read, BIG)).toBe(true);
    },
    GROWTH_TEST_MS
  );

  it("more than a deck can hold is refused by its reader, never cut", () => {
    const d = deckFromMade({
      ...made(),
      html: slideWith("<p>a</p>".repeat(501)),
    })!;
    expect(readDeck(d)).toMatchObject({ ok: false });
  });

  it("names a slide by its title", () => {
    expect(deckFromMade(made())!.slides.map(slideName)).toEqual([
      "Launch plan",
      "Why now",
      "Numbers",
      "Why now",
    ]);
  });
});
