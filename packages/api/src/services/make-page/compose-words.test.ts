/**
 * Putting the newest words of a document into the texts of an edited page
 * (`compose-words.ts`), pure: a page is drawn from a made-up document, tied to
 * its paragraphs, and the paragraphs then change.
 */
import { describe, expect, it } from "vitest";
import {
  defaultRecipe,
  linesKey,
  renderPage,
  tieParagraphs,
} from "@synap-core/markdown-core/made-page";
import { deckFromMade } from "@synap-core/markdown-core/slides";
import { bringWords, type CurrentParagraph } from "./compose-words.js";
import { hashWords, textsOfDeck, type PageFollows } from "./follows.js";

const recipe = defaultRecipe("slides");
const draw = {
  title: "Plan",
  recipe,
  variables: { owner: null, date: null },
  lang: "en" as const,
};

/** A page drawn from `blocks`, as a made page is, with its record's places. */
function world(blocks: string[]) {
  const html = renderPage({
    title: draw.title,
    markdown: blocks.join("\n\n") + "\n",
    recipe,
    variables: draw.variables,
    lang: draw.lang,
  });
  const deck = deckFromMade({
    html,
    title: draw.title,
    recipe,
    lang: draw.lang,
  })!;
  const texts = textsOfDeck(deck);
  const tied = tieParagraphs({ blocks, draw, texts });
  const places: PageFollows["places"] = {};
  for (const { at, units } of tied)
    places[at] = units.map((u) => ({
      n: `n${u.block}`,
      h: `h${u.block}`,
      d: u.joined ? "" : hashWords(u.words),
      l: u.lines,
      s: "f" as const,
      from: 0,
      ...(u.joined ? { g: true as const } : {}),
    }));
  return { texts, places };
}

/** The document now: each paragraph under its name, with `h` bumped when it changed. */
const now = (blocks: (string | null)[], changed: number[] = []) =>
  new Map<string, CurrentParagraph>(
    blocks.flatMap((markdown, i): [string, CurrentParagraph][] =>
      markdown === null
        ? []
        : [
            [
              `n${i}`,
              {
                n: `n${i}`,
                h: changed.includes(i) ? `new${i}` : `h${i}`,
                markdown,
              },
            ],
          ]
    )
  );

const said = (lines: readonly { runs: readonly { text: string }[] }[]) =>
  lines.map((l) => l.runs.map((r) => r.text).join(""));

const BLOCKS = [
  "# Plan",
  "## One",
  "First words.",
  "Second words.",
  "## Two",
  "Third words.",
];

describe("bringWords", () => {
  it("replaces the lines of a changed paragraph inside its text, and only there", () => {
    const { texts, places } = world(BLOCKS);
    const next = [...BLOCKS];
    next[2] = "First words, changed.";
    const brought = bringWords({
      places,
      texts,
      current: now(next, [2]),
      draw,
      fromIndex: 1,
    })!;
    expect(brought.texts.size).toBe(1);
    const [[at, words]] = [...brought.texts];
    const was = texts.find((t) => t.at === at)!;
    expect(said(words.lines!)).toEqual(
      said(was.lines!).map((l) => (l === "First words." ? next[2]! : l))
    );
    // The record now says which words they are, and where they come from.
    const para = brought.places[at]!.find((p) => p.n === "n2")!;
    expect(para).toMatchObject({ h: "new2", s: "f", from: 1 });
    expect(para.d).toBe(hashWords(linesKey([words.lines![0]!])));
    // The paragraphs beside it, and the other texts, are as they were.
    expect(brought.places[at]!.find((p) => p.n === "n3")).toEqual(
      places[at]!.find((p) => p.n === "n3")
    );
    for (const other of Object.keys(places).filter((k) => k !== at))
      expect(brought.places[other]).toEqual(places[other]);
  });

  it("brings nothing, and draws nothing, when nothing changed", () => {
    const { texts, places } = world(BLOCKS);
    const brought = bringWords({
      places,
      texts,
      current: now(BLOCKS),
      draw,
      fromIndex: 1,
    })!;
    expect(brought.texts.size).toBe(0);
    expect(brought.places).toEqual(places);
  });

  it("never replaces a text typed on the page, and does not count it", () => {
    const { texts, places } = world(BLOCKS);
    const typed = structuredClone(places);
    for (const paras of Object.values(typed))
      for (const p of paras) if (p.n === "n2") p.s = "o";
    const next = [...BLOCKS];
    next[2] = "First words, changed.";
    const brought = bringWords({
      places: typed,
      texts,
      current: now(next, [2]),
      draw,
      fromIndex: 1,
    })!;
    expect(brought.texts.size).toBe(0);
    expect(brought.places).toEqual(typed);
  });

  it("leaves a paragraph the document no longer has where it is", () => {
    const { texts, places } = world(BLOCKS);
    const next: (string | null)[] = [...BLOCKS];
    next[3] = null;
    next[2] = "First words, changed.";
    const brought = bringWords({
      places,
      texts,
      current: now(next, [2]),
      draw,
      fromIndex: 1,
    })!;
    const at = [...brought.texts.keys()][0]!;
    expect(said(brought.texts.get(at)!.lines!)).toContain("Second words.");
    expect(brought.places[at]!.find((p) => p.n === "n3")).toMatchObject({
      h: "h3",
      from: 0,
    });
  });

  it("a paragraph that cannot be put in stays whole and counted, and the others come in", () => {
    const { texts, places } = world(BLOCKS);
    const next = [...BLOCKS];
    next[2] = "| a | b |\n|---|---|\n| 1 | 2 |";
    next[5] = "Third words, changed.";
    const brought = bringWords({
      places,
      texts,
      current: now(next, [2, 5]),
      draw,
      fromIndex: 1,
    })!;
    expect(brought.left).toBe(1);
    expect(brought.texts.size).toBe(1);
    const all = Object.values(brought.places).flat();
    // The one that came in has its new fingerprint; the other keeps the old.
    expect(all.find((p) => p.n === "n5")).toMatchObject({ h: "new5", from: 1 });
    expect(all.find((p) => p.n === "n2")).toMatchObject({ h: "h2", from: 0 });
  });

  it("brings nothing (null) when something changed and none of it can come in", () => {
    const { texts, places } = world(BLOCKS);
    const next = [...BLOCKS];
    next[2] = "| a | b |\n|---|---|\n| 1 | 2 |";
    expect(
      bringWords({ places, texts, current: now(next, [2]), draw, fromIndex: 1 })
    ).toBeNull();
  });

  /** The same page with the text that shows `name` copied to another place, as a duplicated slide is. */
  const duplicated = (
    name: string,
    edit?: (p: PageFollows["places"][string]) => void
  ) => {
    const { texts, places } = world(BLOCKS);
    const at = Object.keys(places).find((k) =>
      places[k]!.some((p) => p.n === name)
    )!;
    const copy = structuredClone(places[at]!);
    edit?.(copy);
    return {
      texts: [...texts, { ...texts.find((t) => t.at === at)!, at: "copy/1" }],
      places: { ...places, "copy/1": copy },
      at,
    };
  };

  it("a paragraph on two texts, whole in each, comes in both", () => {
    const { texts, places, at } = duplicated("n2");
    const next = [...BLOCKS];
    next[2] = "First words, changed.";
    const brought = bringWords({
      places,
      texts,
      current: now(next, [2]),
      draw,
      fromIndex: 1,
    })!;
    expect([...brought.texts.keys()].sort()).toEqual([at, "copy/1"].sort());
    expect(brought.left).toBe(0);
    for (const k of [at, "copy/1"])
      expect(brought.places[k]!.find((p) => p.n === "n2")).toMatchObject({
        h: "new2",
        from: 1,
      });
  });

  it("a copy typed over never blocks the paragraph in the other text", () => {
    const { texts, places, at } = duplicated("n2", (copy) => {
      for (const p of copy) if (p.n === "n2") p.s = "o";
    });
    const next = [...BLOCKS];
    next[2] = "First words, changed.";
    const brought = bringWords({
      places,
      texts,
      current: now(next, [2]),
      draw,
      fromIndex: 1,
    })!;
    expect([...brought.texts.keys()]).toEqual([at]);
    // The typed one is not touched and not counted.
    expect(brought.places["copy/1"]).toEqual(places["copy/1"]);
    expect(brought.left).toBe(0);
  });

  it("a paragraph split across two texts stays out of both", () => {
    const { texts, places } = duplicated("n2", (copy) => {
      // The other text shows other words of it: it is a part, not a copy.
      for (const p of copy) if (p.n === "n2") p.d = "another part";
    });
    const next = [...BLOCKS];
    next[2] = "First words, changed.";
    next[5] = "Third words, changed.";
    const brought = bringWords({
      places,
      texts,
      current: now(next, [2, 5]),
      draw,
      fromIndex: 1,
    })!;
    expect(brought.left).toBe(2);
    const all = Object.values(brought.places).flat();
    expect(all.filter((p) => p.n === "n2").every((p) => p.h === "h2")).toBe(
      true
    );
    expect(all.find((p) => p.n === "n5")).toMatchObject({ h: "new5" });
  });

  it("a loose list is brought whole or by paragraph, never by halves", () => {
    const blocks = ["# Plan", "## One", "- one", "- two"];
    const { texts, places } = world(blocks);
    const next = [...blocks];
    next[3] = "- two, changed";
    const brought = bringWords({
      places,
      texts,
      current: now(next, [3]),
      draw,
      fromIndex: 1,
    });
    expect(brought).not.toBeNull();
    const words = [...brought!.texts.values()].flatMap((t) =>
      said(t.lines ?? [])
    );
    expect(words).toContain("two, changed");
    expect(words).not.toContain("two");
  });
});
