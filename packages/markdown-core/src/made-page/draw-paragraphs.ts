/**
 * ONE PARAGRAPH OF A DOCUMENT, drawn as a made page draws it: the lines (or
 * the table) it shows. A page made from a document is ONE pass over all of its
 * text (`renderPage`); this is the same drawing, a block at a time, so that a
 * text on a page can be tied to the paragraphs of the document it shows.
 *
 * It is made of the steps a page already goes through: the markdown block is
 * drawn to html by `render.ts` (`blocks`, `inline`, the same variables), and
 * that html is read back as words by `structure/made-markup.ts`, which is what
 * a deck (`slides/from-made.ts`) and a page (`page-layout/from-made.ts`) are
 * read with. Nothing here is a second drawing.
 *
 * PURE. What it cannot tell is left to the caller to check: a block that only
 * reads right with its neighbours (a list with blank lines between its items)
 * draws differently alone, and the caller joins blocks until the words equal
 * the page's own (`linesKey`).
 */

import { parseMarkdown } from "../processor.js";
import {
  NotOurs,
  oursInWords,
  pieces,
  runs,
  sourceKey,
  tree,
} from "../structure/made-markup.js";
import {
  TEXT_MARKS,
  plainRuns,
  type TableText,
  type TextLine,
  type TextSource,
} from "../structure/text.js";
import {
  blocks,
  fillNodes,
  inline,
  isNote,
  isTopHeading,
  kids,
  variableValues,
  type MdNode,
  type RenderPageInput,
} from "./render.js";

/** What a block puts on a page, in order. */
export type DrawnAtom =
  { line: TextLine } | { table: TableText } | { rule: true };

export type DrawnParagraph =
  /** A heading the page makes a section of (h1 or h2): its one line. */
  | { heading: { depth: number; line: TextLine } }
  /** A speaker note: a slide keeps it apart, so it is not on the slide. */
  | { note: true }
  /** Everything else; none at all for a block that shows nothing. */
  | { atoms: DrawnAtom[] };

export type DrawParagraphInput = Pick<
  RenderPageInput,
  "title" | "recipe" | "variables" | "lang"
>;

/**
 * The block as the page draws it, or null when what it draws is not something
 * the readers of a made page know (they would not read the page either).
 */
export function drawParagraph(
  markdown: string,
  input: DrawParagraphInput
): DrawnParagraph | null {
  const root = parseMarkdown(markdown) as unknown as MdNode;
  fillNodes(root, { ...variableValues(input) });
  const nodes = kids(root);
  try {
    const [only, ...more] = nodes;
    if (only && more.length === 0 && isTopHeading(only))
      return {
        heading: {
          depth: only.depth ?? 2,
          line: {
            kind: "p",
            runs: runs(tree(inline(kids(only)), oursInWords)),
          },
        },
      };
    const { type, settings } = input.recipe;
    if (
      type === "slides" &&
      settings.notes === true &&
      nodes.length > 0 &&
      nodes.every(isNote)
    )
      return { note: true };
    const atoms = pieces(tree(blocks(nodes), oursInWords), true).flatMap(
      (piece): DrawnAtom[] =>
        "lines" in piece
          ? piece.lines.map((line) => ({ line }))
          : "table" in piece
            ? [{ table: piece.table }]
            : [{ rule: true }]
    );
    return { atoms };
  } catch (error) {
    if (error instanceof NotOurs) return null;
    throw error;
  }
}

/**
 * What tells one run of lines from another: the words, their marks and links,
 * and how a list item stands. A quote counts as a paragraph: a page keeps its
 * quotes as a block of their own, whose lines are plain.
 */
export function linesKey(lines: readonly TextLine[]): string {
  return JSON.stringify(
    lines.map((l) => [
      l.kind === "quote" ? "p" : l.kind,
      l.level ?? 0,
      l.bare ? 1 : 0,
      l.number ?? 0,
      l.runs.map((r) => [
        r.text,
        r.href ?? null,
        ...TEXT_MARKS.map((m) => (r[m] ? 1 : 0)),
      ]),
    ])
  );
}

/** The same for a table. */
export function tableKey(table: Pick<TableText, "rows" | "align">): string {
  return JSON.stringify([
    table.align,
    table.rows.map((row) =>
      row.map((cell) =>
        cell.map((r) => [
          r.text,
          r.href ?? null,
          ...TEXT_MARKS.map((m) => (r[m] ? 1 : 0)),
        ])
      )
    ),
  ]);
}

// ---------------------------------------------------------------------------
// Tying the texts of a made page to the paragraphs they show
// ---------------------------------------------------------------------------

/** A text of the page (a deck's text, a page's block) as it stands. */
export interface PageText {
  /** Where it stands: the caller's own key, given back. */
  at: string;
  /** Left out: a text the page holds that is not the document's. */
  source?: TextSource;
  lines?: readonly TextLine[];
  table?: TableText;
}

/** What one paragraph gives to one text. */
export interface TiedUnit {
  /** The index of the block (paragraph) in the document. */
  block: number;
  /** How many lines of the text it draws; 0 for a later member of a group. */
  lines: number;
  /** What those lines say, as `linesKey` or `tableKey`; "" for a later member. */
  words: string;
  /** Read right only with the paragraph before it (a loose list): one group. */
  joined: boolean;
}

export interface TiedText {
  at: string;
  units: TiedUnit[];
}

/** Blocks a group may join: a list with blank lines between its items. */
const MAX_GROUP = 8;

interface Section {
  /** The block that is its heading, when it has one. */
  heading: number | null;
  body: number[];
}

/** What a block shows, without the lines across; null for a heading. */
const shown = (d: DrawnParagraph | null): DrawnAtom[] | null =>
  d === null || "heading" in d
    ? null
    : "note" in d
      ? []
      : d.atoms.filter((a) => !("rule" in a));

/** The key of each thing some atoms show: a line, or a table. */
const keysOf = (atoms: DrawnAtom[]): string[] =>
  atoms.flatMap((a) =>
    "line" in a ? [linesKey([a.line])] : "table" in a ? [tableKey(a.table)] : []
  );

/** Where the next text of a section starts: a block, and how much of it is taken. */
interface Cursor {
  at: number;
  off: number;
}

/**
 * Which paragraph each text of a made page shows. `blocks` is the document's
 * paragraphs in order, each as the page reads it (embeds already replaced),
 * and `texts` are the page's, as `deckFromMade` or `pageFromMade` gave them.
 *
 * Every paragraph is drawn alone (`drawParagraph`) and a text is tied only
 * when the paragraphs' lines are EXACTLY its own, in order. A paragraph may
 * show on two texts (a line of words, then the table right under it), and
 * paragraphs that read right only together (a list item and the paragraph
 * under it) are tied as one group. What does not match (a document cut in a
 * way this does not read, a page changed since) is left out: a text tied to
 * nothing is "only here", and nothing is guessed.
 */
export function tieParagraphs(input: {
  blocks: readonly string[];
  draw: DrawParagraphInput;
  texts: readonly PageText[];
}): TiedText[] {
  const { blocks: markdown, draw } = input;
  const single = markdown.map((b) => drawParagraph(b, draw));
  // A block that draws to nothing the readers know: nothing is tied.
  if (single.some((d) => d === null)) return [];
  const slides = draw.recipe.type === "slides";

  // The document as `renderPage` cuts it: a title, then a section at each heading.
  const taken = new Map<string, number>();
  const leadKey = slides ? "@title" : "@opening";
  const sections = new Map<string, Section>([
    [leadKey, { heading: null, body: [] }],
  ]);
  let title: number | null = null;
  let current = sections.get(leadKey)!;
  for (let i = 0; i < single.length; i += 1) {
    const d = single[i];
    if (d && "heading" in d) {
      if (i === 0 && d.heading.depth === 1) title = i;
      else {
        current = { heading: i, body: [] };
        sections.set(sourceKey(plainRuns(d.heading.line.runs), taken), current);
      }
    } else current.body.push(i);
  }

  const groups = new Map<string, string[] | null>();
  /** What a group of blocks shows together; null when it is not ours to read. */
  const groupKeys = (blocks: readonly number[]): string[] | null => {
    const id = blocks.join(",");
    if (!groups.has(id)) {
      const drawn = drawParagraph(
        blocks.map((b) => markdown[b]!).join("\n\n"),
        draw
      );
      const atoms = shown(drawn);
      groups.set(id, atoms && atoms.length > 0 ? keysOf(atoms) : null);
    }
    return groups.get(id)!;
  };

  /**
   * The units that show `want` from the cursor on, and where they end. A
   * block alone first; when what follows cannot be tied, the block with the
   * paragraphs after it.
   */
  const take = (
    body: readonly number[],
    from: Cursor,
    want: readonly string[]
  ): { units: TiedUnit[]; end: Cursor } | null => {
    const failed = new Set<string>();
    const solve = (
      at: number,
      off: number,
      have: number
    ): { units: TiedUnit[]; end: Cursor } | null => {
      if (have === want.length) return { units: [], end: { at, off } };
      const first = body[at];
      const id = `${at}:${off}:${have}`;
      if (first === undefined || failed.has(id)) return null;
      const atoms = shown(single[first]!);
      if (atoms !== null) {
        const keys = keysOf(atoms);
        // A paragraph that shows nothing (a note, a line across, a reference).
        if (keys.length === 0) return solve(at + 1, 0, have);
        // What is left of it, as much as the text wants.
        const rest = keys.slice(off);
        const n = Math.min(rest.length, want.length - have);
        if (n > 0 && rest.slice(0, n).every((k, i) => k === want[have + i])) {
          const unit = {
            block: first,
            lines: n,
            words: rest.slice(0, n).join(""),
            joined: false,
          };
          const more =
            off + n < keys.length
              ? { units: [], end: { at, off: off + n } }
              : solve(at + 1, 0, have + n);
          if (more) return { units: [unit, ...more.units], end: more.end };
        }
        // With the paragraphs after it, as one group.
        for (let size = 2; off === 0 && size <= MAX_GROUP; size += 1) {
          const group = body.slice(at, at + size);
          if (group.length < size || group.some((b, i) => b !== first + i))
            break;
          const all = groupKeys(group);
          if (
            !all ||
            have + all.length > want.length ||
            !all.every((k, i) => k === want[have + i])
          )
            continue;
          const more = solve(at + size, 0, have + all.length);
          if (more)
            return {
              units: [
                ...group.map((block, i) => ({
                  block,
                  lines: i === 0 ? all.length : 0,
                  words: i === 0 ? all.join("") : "",
                  joined: i > 0,
                })),
                ...more.units,
              ],
              end: more.end,
            };
        }
      }
      failed.add(id);
      return null;
    };
    return solve(from.at, from.off, 0);
  };

  const bySection = new Map<string, PageText[]>();
  for (const text of input.texts)
    if (text.source)
      bySection.set(text.source.section, [
        ...(bySection.get(text.source.section) ?? []),
        text,
      ]);
  const out: TiedText[] = [];
  for (const [key, texts] of bySection) {
    texts.sort(
      (a, b) =>
        Number(a.source!.part === "body") - Number(b.source!.part === "body") ||
        a.source!.index - b.source!.index
    );
    const section = sections.get(key);
    let cursor: Cursor = { at: 0, off: 0 };
    for (const text of texts) {
      const want = text.lines
        ? text.lines.map((l) => linesKey([l]))
        : text.table
          ? [tableKey(text.table)]
          : [];
      let tied: TiedUnit[] | null = null;
      if (text.source!.part === "title") {
        const block = key === "@title" ? title : (section?.heading ?? null);
        const d = block === null ? null : single[block];
        if (block !== null && d && "heading" in d && want.length === 1) {
          const words = linesKey([d.heading.line]);
          if (words === want[0])
            tied = [{ block, lines: 1, words, joined: false }];
        }
      } else if (section && want.length > 0) {
        const result = take(section.body, cursor, want);
        if (result) {
          tied = result.units;
          cursor = result.end;
        }
      }
      if (!tied) {
        // A title that is the document's name, not a paragraph, leaves the
        // body alone; a body that is not the page's words, nothing after it
        // in its section can be trusted to follow on.
        if (text.source!.part === "title") continue;
        break;
      }
      out.push({ at: text.at, units: tied });
    }
  }
  return out;
}
