/**
 * A page `renderPage` drew, read back as a page a person can edit.
 *
 * The page, not its document: the document may have moved on, and what a
 * person opens must be what they were looking at. As for a deck
 * (`../slides/from-made.ts`), markup it does not know means somebody changed
 * the page by hand, and the answer is null, never a page with a hole in it.
 *
 * Every text remembers the section it came from by that section's own words
 * (`sourceKey`), so it can still be found wherever it is moved.
 *
 * The template's look comes with it as settings a person can change: the
 * numbers and the lines of a report, the boxes of a one-pager, the two columns
 * of a brief.
 */

import {
  MAX_BLOCKS,
  MAX_SECTIONS,
  PAGE_TEXT_STYLES,
  type PageBlock,
  type PageColumn,
  type PageLayout,
  type PageRow,
  type PageSection,
  type PageTextStyle,
  type TextBlock,
} from "./model.js";
import { COLUMN_GAP } from "./ops.js";
import {
  NotOurs,
  isTag,
  madeBody,
  notOurs,
  oursInWords,
  pieces,
  runs,
  sourceKey,
  tree,
  type MadeInput,
  type Node,
  type Ours,
  type Piece,
  type Tag,
} from "../structure/made-markup.js";
import {
  plainRuns,
  type TextLine,
  type TextRun,
  type TextSource,
} from "../structure/text.js";

const CLASSES: Readonly<Record<string, readonly string[]>> = {
  header: ["cover", "memo"],
  p: ["eyebrow", "byline"],
  nav: ["contents"],
  section: ["part", "opening"],
  div: ["columns"],
};
const ours: Ours = (tag, name, value) => {
  switch (name) {
    case "class":
      return CLASSES[tag]?.includes(value) || oursInWords(tag, name, value);
    case "data-block-id":
      return tag === "section" && SECTION_ID.test(value);
    case "id":
      return tag === "h2" && SECTION_ID.test(value);
    case "aria-label":
      return tag === "nav";
    default:
      return oursInWords(tag, name, value);
  }
};
const SECTION_ID = /^section-\d{1,6}$/;

const isClass = (node: Node | undefined, tag: string, cls: string) =>
  isTag(node) && node.tag === tag && node.attrs.class === cls;

/** Text blocks between the headings of a body, quotes on their own: things to take and move. */
function split(body: Piece[]): Piece[] {
  return body.flatMap((piece): Piece[] => {
    if (!("lines" in piece)) return [piece];
    const out: { lines: TextLine[] }[] = [];
    let quoted = false;
    for (const line of piece.lines) {
      const quote = line.kind === "quote";
      if (out.length === 0 || line.kind === "sub" || quote !== quoted)
        out.push({ lines: [] });
      out[out.length - 1]!.lines.push(line);
      quoted = quote;
    }
    return out;
  });
}

/** The page of a made page, or null when it is not one `renderPage` drew. */
export function pageFromMade(input: MadeInput): PageLayout | null {
  const { template, settings } = input.recipe;
  const ink = settings.theme === "ink";
  const body = madeBody(input.html, ink ? '<body class="ink">' : "<body>");
  if (input.recipe.type !== "page" || body === null) return null;
  try {
    const [main, more] = tree(body, ours);
    if (!isTag(main) || main.tag !== "main" || more) return notOurs();
    return pageOf(main.children, input, { ink, template });
  } catch (error) {
    if (error instanceof NotOurs) return null;
    throw error;
  }
}

function pageOf(
  children: Node[],
  input: MadeInput,
  { ink, template }: { ink: boolean; template: string }
): PageLayout {
  const { settings } = input.recipe;
  const width = settings.width === "wide" ? "wide" : "narrow";
  let made = 0;
  const id = (prefix: string) => `${prefix}-${(made += 1)}`;
  const anchors = new Set<string>();
  let unnamed = 0;
  const taken = new Map<string, number>();

  const block = (below: number) => ({
    width: 100,
    place: "left" as const,
    above: 0,
    below,
  });
  const text = (
    style: PageTextStyle,
    lines: TextLine[],
    below: number,
    more: Partial<TextBlock> = {}
  ): TextBlock => ({
    id: id("text"),
    kind: "text",
    style,
    size: PAGE_TEXT_STYLES[style].size,
    color: "text",
    align: "left",
    lines,
    ...block(below),
    ...more,
  });
  const p = (r: TextRun[]): TextLine[] => [{ kind: "p", runs: r }];
  const muted = (tag: Tag, below: number) =>
    text("small", p(runs(tag.children)), below, { color: "muted" });
  const line = (above: number, below: number): PageBlock => ({
    ...block(below),
    id: id("divider"),
    kind: "divider",
    look: "solid",
    weight: 1,
    above,
  });
  const share = (of: number) => Math.round(1_000 / of) / 10;
  const column = (
    blocks: PageBlock[],
    width = 100,
    boxed = false
  ): PageColumn => ({ id: id("column"), width, boxed, blocks });
  const row = (columns: PageColumn[], gap = COLUMN_GAP): PageRow => ({
    id: id("row"),
    gap,
    align: "top",
    columns,
  });
  const section = (
    sectionId: string,
    rows: PageRow[],
    top: number,
    bottom: number,
    over = false
  ): PageSection => ({
    id: sectionId,
    fill: "none",
    width,
    top,
    bottom,
    line: over,
    rows,
  });

  /** The words of a body, block by block, each with where it came from. */
  const bodyOf = (nodes: Node[], key: string, lead: boolean): PageBlock[] =>
    split(pieces(nodes, true)).map((piece, index): PageBlock => {
      const source: TextSource = { section: key, part: "body", index };
      if ("rule" in piece) return line(8, 24);
      if ("table" in piece)
        return {
          ...block(16),
          id: id("table"),
          kind: "table",
          size: PAGE_TEXT_STYLES.text.size,
          ...piece.table,
          source,
        };
      if (piece.lines.every((l) => l.kind === "quote"))
        return {
          ...block(16),
          id: id("quote"),
          kind: "quote",
          lines: piece.lines.map((l) => ({ ...l, kind: "p" as const })),
          by: "",
          look: "line",
          align: "left",
          size: PAGE_TEXT_STYLES.text.size,
          source,
        };
      return text("text", piece.lines, 16, {
        source,
        ...(lead ? { size: 18 } : {}),
      });
    });

  const rest = [...children];
  const take = (test: (node: Node) => boolean): Tag | null =>
    rest[0] !== undefined && test(rest[0]) ? (rest.shift() as Tag) : null;

  // The top: a cover, a memo's facts, or the title alone; then the contents.
  const cover = take((n) => isClass(n, "header", "cover"));
  const memo = cover ? null : take((n) => isClass(n, "header", "memo"));
  const alone = cover || memo ? null : take((n) => isTag(n) && n.tag === "h1");
  const top: PageBlock[] = [];
  const title = (tag: Tag, below: number) =>
    top.push(
      text("title", p(runs(tag.children)), below, {
        ...(alone || memo ? { size: 34 } : {}),
        source: { section: "@title", part: "title", index: 0 },
      })
    );
  for (const node of (cover ?? memo)?.children ?? (alone ? [alone] : [])) {
    if (!isTag(node)) return notOurs();
    if (node.tag === "h1") title(node, alone ? 12 : 8);
    else if (node.tag === "p") top.push(muted(node, 8));
    else if (node.tag === "dl") {
      const facts: TextLine[] = [];
      for (let i = 0; i < node.children.length; i += 2) {
        const [term, said] = [node.children[i], node.children[i + 1]];
        if (!isTag(term) || term.tag !== "dt" || !isTag(said)) return notOurs();
        facts.push({
          kind: "p",
          runs: [
            ...runs(term.children, { bold: true }),
            { text: "  " },
            ...runs(said.children),
          ],
        });
      }
      top.push(text("text", facts, 8));
    } else return notOurs();
  }
  if (top.length === 0) return notOurs();
  if (!alone) top.push(line(16, 8));
  const contents = take((n) => isClass(n, "nav", "contents"));
  if (contents) {
    const [said, list, more] = contents.children;
    if (!isTag(said) || said.tag !== "p" || !isTag(list) || more)
      return notOurs();
    top.push(muted(said, 4));
    const [items, others] = pieces([list]);
    if (!items || !("lines" in items) || others) return notOurs();
    top.push(text("text", items.lines, 8));
  }

  // The sections themselves, wherever the template puts them.
  const columns = take((n) => isClass(n, "div", "columns"));
  if (columns && rest.length > 0) return notOurs();
  const parts = (columns?.children ?? rest).map((node) => {
    if (!isTag(node) || node.tag !== "section") return notOurs();
    const named = node.attrs["data-block-id"];
    if (named === undefined || anchors.has(named)) return notOurs();
    anchors.add(named);
    const [first, ...others] = node.children;
    const heading = isTag(first) && first.tag === "h2" ? first : null;
    const words = heading ? runs(heading.children) : [];
    return {
      id: named,
      opening: node.attrs.class === "opening",
      /** `own`: the page can be sent to the heading itself, not to a section. */
      blocks: (own: boolean): PageBlock[] => {
        const key = heading
          ? sourceKey(plainRuns(words), taken)
          : `@opening${(unnamed += 1) > 1 ? `-${unnamed}` : ""}`;
        const lead =
          node.attrs.class === "opening" &&
          (template === "update" || template === "onepager");
        const small =
          template === "report" || template === "blank" ? {} : { size: 20 };
        return [
          ...(heading
            ? [
                text("heading", p(words), 12, {
                  ...small,
                  ...(own ? { id: named } : {}),
                  source: { section: key, part: "title", index: 0 },
                }),
              ]
            : []),
          ...bodyOf(heading ? others : node.children, key, lead),
        ];
      },
    };
  });

  const sections = [section("top", [row([column(top)])], 48, 12)];
  // One past the most a page holds is enough for its reader to refuse it.
  const kept = parts.slice(0, MAX_BLOCKS + 1);
  if (columns) {
    // Read down, then across: the first half of the words on the left.
    const all = kept.map((part) => part.blocks(true));
    const weight = (blocks: PageBlock[]) => JSON.stringify(blocks).length;
    const total = all.reduce((sum, b) => sum + weight(b), 0);
    let sum = 0;
    const left: PageBlock[] = [];
    const right: PageBlock[] = [];
    for (const blocks of all) {
      // At least one part on the left, whatever it weighs.
      const onLeft = left.length === 0 || sum + weight(blocks) / 2 < total / 2;
      sum += weight(blocks);
      (onLeft && right.length === 0 ? left : right).push(...blocks);
    }
    const both = [left, right].filter((b) => b.length > 0);
    if (both.length > 0)
      sections.push(
        section(
          "parts",
          [row(both.map((b) => column(b, share(both.length))))],
          12,
          48
        )
      );
  } else if (template === "onepager") {
    const opening = kept.filter((part) => part.opening);
    const boxes = kept.filter((part) => !part.opening);
    const rows = opening.map((part) => row([column(part.blocks(true))]));
    const across = width === "wide" ? 3 : 2;
    for (let i = 0; i < boxes.length; i += across) {
      const line = boxes.slice(i, i + across);
      rows.push(
        row(
          line.map((part) =>
            column(part.blocks(true), share(line.length), true)
          ),
          16
        )
      );
    }
    if (rows.length > 0) sections.push(section("parts", rows, 12, 48));
  } else
    kept.slice(0, MAX_SECTIONS + 1).forEach((part, i) => {
      const last = i === kept.length - 1;
      sections.push(
        section(
          part.id,
          [row([column(part.blocks(false))])],
          template === "update" ? 16 : 12,
          last ? 48 : 12,
          template === "update" && !part.opening
        )
      );
    });
  return {
    kind: "page",
    version: 1,
    title: input.title,
    lang: input.lang,
    theme: ink ? "ink" : "paper",
    numbered: template === "report",
    sections: sections.map((s) => ({
      ...s,
      rows: s.rows.filter((r) => r.columns.some((c) => c.blocks.length > 0)),
    })),
  };
}
