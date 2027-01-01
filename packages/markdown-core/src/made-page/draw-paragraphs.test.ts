/**
 * One paragraph drawn alone (`drawParagraph`) and the texts of a made page tied
 * to the paragraphs they show (`tieParagraphs`).
 *
 * Pinned: for EVERY template of both types, the paragraphs drawn one by one
 * give the page's own lines, so each text of the page is tied to the
 * paragraphs it shows, in order, with the right number of lines; a loose
 * ordered list that only reads right together is tied as one group; a text
 * typed over is not tied, and nothing after it in its section is guessed.
 */
import { describe, expect, it } from "vitest";
import { splitMarkdownBlocks } from "../diff.js";
import { blocksOf, pageFromMade } from "../page-layout/index.js";
import { deckFromMade } from "../slides/index.js";
import {
  drawParagraph,
  linesKey,
  tieParagraphs,
  type PageText,
} from "./draw-paragraphs.js";
import {
  PAGE_TEMPLATES,
  defaultRecipe,
  type PageRecipe,
  type PageTemplate,
  type PageType,
} from "./recipe.js";
import { renderPage } from "./render.js";

const DOC = `# Plan

Opening words with **bold** and a [link](https://example.com).

## Why now

The terrace is ready.

- one
- two

1. first
2. second

> a quote

| a | b |
|---|---|
| 1 | 2 |

### Detail

Last words.

## Next

Hire two.
`;

const blocksOfDoc = (markdown: string) => splitMarkdownBlocks(markdown);
const recipeOf = (type: PageType, template: PageTemplate): PageRecipe => ({
  ...defaultRecipe(type),
  template,
});

function textsOf(type: PageType, html: string, recipe: PageRecipe): PageText[] {
  const made = { html, title: "Plan", recipe, lang: "en" as const };
  if (type === "slides") {
    const deck = deckFromMade(made)!;
    return deck.slides.flatMap((s) =>
      s.objects.flatMap((o): PageText[] =>
        o.kind === "text"
          ? [{ at: `${s.id}/${o.id}`, source: o.source, lines: o.lines }]
          : o.kind === "table"
            ? [{ at: `${s.id}/${o.id}`, source: o.source, table: o }]
            : []
      )
    );
  }
  return blocksOf(pageFromMade(made)!).flatMap((b): PageText[] =>
    b.kind === "text" || b.kind === "quote"
      ? [{ at: b.id, source: b.source, lines: b.lines }]
      : b.kind === "table"
        ? [{ at: b.id, source: b.source, table: b }]
        : []
  );
}

describe("paragraphs drawn one by one give the page's own lines", () => {
  for (const type of ["page", "slides"] as const)
    for (const template of PAGE_TEMPLATES[type]) {
      it(`${type} / ${template}`, () => {
        const recipe = recipeOf(type, template);
        const html = renderPage({ title: "Plan", markdown: DOC, recipe });
        const texts = textsOf(type, html, recipe);
        const blocks = blocksOfDoc(DOC);
        const tied = tieParagraphs({
          blocks,
          draw: { title: "Plan", recipe },
          texts,
        });
        const tiedAt = new Set(tied.map((t) => t.at));
        // Every text the document gave the page is tied; what the template
        // adds over it (its recap slide) shows no paragraph.
        const sourced = texts.filter((t) => t.source);
        expect(sourced.length).toBeGreaterThan(6);
        for (const text of sourced)
          expect(
            tiedAt.has(text.at) || text.source!.section === "recap",
            `${text.at} (${text.source!.section}) is tied`
          ).toBe(true);
        const used = new Set<number>();
        for (const { at, units } of tied) {
          const text = texts.find((t) => t.at === at)!;
          const lines = units.reduce((n, u) => n + u.lines, 0);
          expect(lines).toBe(text.lines ? text.lines.length : 1);
          for (const u of units) {
            expect(used.has(u.block)).toBe(false);
            used.add(u.block);
          }
        }
        // Every paragraph of the document is shown by exactly one text.
        expect([...used].sort((a, b) => a - b)).toEqual(
          blocks.map((_, i) => i)
        );
      });
    }
});

describe("one paragraph alone", () => {
  const draw = { title: "Plan", recipe: recipeOf("page", "blank") };

  it("draws words, a heading, a table, and nothing for a reference", () => {
    expect(drawParagraph("Some **bold** words", draw)).toEqual({
      atoms: [
        {
          line: {
            kind: "p",
            runs: [
              { text: "Some " },
              { text: "bold", bold: true },
              { text: " words" },
            ],
          },
        },
      ],
    });
    expect(drawParagraph("## Next", draw)).toMatchObject({
      heading: { depth: 2, line: { runs: [{ text: "Next" }] } },
    });
    expect(drawParagraph("| a |\n|---|\n| 1 |", draw)).toMatchObject({
      atoms: [{ table: { rows: [[[{ text: "a" }]], [[{ text: "1" }]]] } }],
    });
    expect(drawParagraph("[ref]: https://example.com", draw)).toEqual({
      atoms: [],
    });
  });

  it("fills {{title}} as the page does", () => {
    const drawn = drawParagraph("About {{title}}", {
      ...draw,
      title: "The plan",
    });
    expect(drawn).toMatchObject({
      atoms: [{ line: { runs: [{ text: "About The plan" }] } }],
    });
  });

  it("a quote and a paragraph of the same words are one key", () => {
    const quote = drawParagraph("> same", draw) as {
      atoms: Array<{ line: Parameters<typeof linesKey>[0][number] }>;
    };
    const plain = drawParagraph("same", draw) as typeof quote;
    expect(linesKey([quote.atoms[0]!.line])).toBe(
      linesKey([plain.atoms[0]!.line])
    );
  });
});

describe("tying", () => {
  const recipe = recipeOf("slides", "blank");
  const textsFor = (markdown: string) =>
    textsOf("slides", renderPage({ title: "Plan", markdown, recipe }), recipe);

  it("ties a list that only reads right together as one group", () => {
    const markdown = "## A\n\n1. a\n\n1. b\n";
    const texts = textsFor(markdown);
    const tied = tieParagraphs({
      blocks: blocksOfDoc(markdown),
      draw: { title: "Plan", recipe },
      texts,
    });
    const list = tied.find((t) => t.units.length === 2)!;
    expect(list.units).toMatchObject([
      { block: 1, lines: 2, joined: false },
      { block: 2, lines: 0, joined: true },
    ]);
  });

  it("does not tie a text typed over, nor guess what follows it", () => {
    const markdown = "## A\n\nFirst.\n\nSecond.\n\n## B\n\nThird.\n";
    const texts = textsFor(markdown);
    const typed = texts.find(
      (t) => t.source?.section === "a" && t.source.part === "body"
    )!;
    typed.lines = [{ kind: "p", runs: [{ text: "Typed instead." }] }];
    const tied = tieParagraphs({
      blocks: blocksOfDoc(markdown),
      draw: { title: "Plan", recipe },
      texts,
    });
    const sections = tied.map(
      (t) => texts.find((x) => x.at === t.at)!.source!.section
    );
    // The title of A and all of B stand; the typed text does not.
    expect(tied.some((t) => t.at === typed.at)).toBe(false);
    expect(sections).toContain("b");
    expect(sections.filter((s) => s === "a")).toHaveLength(1);
  });
});
