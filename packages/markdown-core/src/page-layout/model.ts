/**
 * A PAGE as a person edits it: sections, each holding rows of one to four
 * columns, each holding blocks. Kept beside the page's HTML
 * (`documents.structure`); the HTML is its printed result (`./render.ts`),
 * never the other way round.
 *
 * `readPage` is the one way in. It is STRICT, as a deck's reader is: what it
 * does not know is a problem, never dropped. A block of a kind it does not
 * know is kept whole and not drawn (`../structure/embed.ts`), so a page a
 * newer version edited still opens and saves. Text is runs of plain words with
 * marks, a link keeps its address only when `safeHref` allows it, and a
 * picture is the picture itself: raster bytes, never an address to load.
 */

import { safeHref } from "../made-page/escape.js";
import type { PageLanguage } from "../made-page/render.js";
import {
  EMBED_FIELDS,
  embedTitle,
  kindOf,
  readItem,
  readUuid,
  readView,
  type Kept,
  type PlacedItem,
  type PlacedView,
} from "../structure/embed.js";
import {
  MAX_LINES,
  Problem,
  fail,
  id,
  list,
  number,
  oneOf,
  readLine,
  readSource,
  readTable,
  record,
  words,
  type Raw,
} from "../structure/read.js";
import {
  TEXT_ALIGNS,
  plainRuns,
  type TableText,
  type TextAlign,
  type TextLine,
  type TextSource,
} from "../structure/text.js";

export const PAGE_COLORS = ["text", "muted", "primary"] as const;
export type PageColor = (typeof PAGE_COLORS)[number];

/** Each kind of text and the size it starts at, in pixels. */
export const PAGE_TEXT_STYLES = {
  title: { size: 42, leading: 1.15 },
  heading: { size: 26, leading: 1.25 },
  sub: { size: 18, leading: 1.3 },
  text: { size: 16, leading: 1.6 },
  small: { size: 14, leading: 1.5 },
} as const;
export type PageTextStyle = keyof typeof PAGE_TEXT_STYLES;

/** What a section or a column stands on. */
export const FILLS = ["none", "soft", "tint", "ink"] as const;
export type Fill = (typeof FILLS)[number];

/** How wide a section's content may be, in rem; `full` = the whole page. */
export const SECTION_WIDTHS = {
  narrow: 46,
  normal: 60,
  wide: 72,
  full: null,
} as const;
export type SectionWidth = keyof typeof SECTION_WIDTHS;

export const ROW_ALIGNS = ["top", "center", "bottom"] as const;
export type RowAlign = (typeof ROW_ALIGNS)[number];

export const PICTURE_FITS = ["cover", "contain"] as const;
export const BUTTON_LOOKS = ["filled", "outline", "plain"] as const;
export const DIVIDER_LOOKS = ["solid", "dashed", "dotted"] as const;
export const QUOTE_LOOKS = ["line", "big"] as const;
export const CARD_LOOKS = ["box", "soft", "tint", "plain"] as const;

interface Block {
  id: string;
  /** Percent of its column. */
  width: number;
  /** Where it stands when it is narrower than its column. */
  place: TextAlign;
  /** Pixels of room over and under it. */
  above: number;
  below: number;
}

export interface TextBlock extends Block {
  kind: "text";
  style: PageTextStyle;
  size: number;
  color: PageColor;
  align: TextAlign;
  lines: TextLine[];
  /** Still the document's words; gone once a person types in it. */
  source?: TextSource;
}
/** A table of the document: it moves and sizes; its cells are read. */
export interface TableBlock extends Block, TableText {
  kind: "table";
  size: number;
  source?: TextSource;
}
export interface PictureBlock extends Block {
  kind: "picture";
  /** The picture itself, as a `data:` address; empty until one is chosen. */
  src: string;
  alt: string;
  caption: string;
  fit: (typeof PICTURE_FITS)[number];
  /** Pixels; null = as tall as the picture is at that width. */
  height: number | null;
  corner: number;
  href: string;
  /** The file of the pod it was taken from; none for one from a computer. */
  fileId?: string;
}
export interface ButtonBlock extends Block {
  kind: "button";
  words: string;
  href: string;
  look: (typeof BUTTON_LOOKS)[number];
  color: PageColor;
  align: TextAlign;
  size: number;
}
export interface DividerBlock extends Block {
  kind: "divider";
  look: (typeof DIVIDER_LOOKS)[number];
  weight: number;
}
export interface QuoteBlock extends Block {
  kind: "quote";
  lines: TextLine[];
  by: string;
  look: (typeof QUOTE_LOOKS)[number];
  align: TextAlign;
  size: number;
  source?: TextSource;
}
export interface CardBlock extends Block {
  kind: "card";
  title: string;
  lines: TextLine[];
  look: (typeof CARD_LOOKS)[number];
  align: TextAlign;
  href: string;
}
/**
 * A view of the pod: live where it is edited, its title alone on the page
 * (`../made-page/shown-views.ts`). A copy of its rows is not kept here: it
 * belongs to the share that sent it, and finds its place by the block's id.
 */
export interface ViewBlock extends Block, PlacedView {
  height: number;
}
/** An item of the pod, as a view is: live here, its title alone on the page. */
export interface ItemBlock extends Block, PlacedItem {}
/** A block a newer version placed: kept whole, and not drawn. */
export interface UnknownBlock extends Block, Kept {}

export type PageBlock =
  | TextBlock
  | TableBlock
  | PictureBlock
  | ButtonBlock
  | DividerBlock
  | QuoteBlock
  | CardBlock
  | ViewBlock
  | ItemBlock
  | UnknownBlock;
export type BlockKind = PageBlock["kind"];

export interface PageColumn {
  id: string;
  /** Its share of the row; the shares of a row make 100. */
  width: number;
  /** A box around everything in it. */
  boxed: boolean;
  blocks: PageBlock[];
}
export interface PageRow {
  id: string;
  /** Pixels between columns. */
  gap: number;
  align: RowAlign;
  columns: PageColumn[];
}
export interface PageSection {
  id: string;
  fill: Fill;
  width: SectionWidth;
  /** Pixels of room inside it, at the top and the bottom. */
  top: number;
  bottom: number;
  /** A line over it. */
  line: boolean;
  rows: PageRow[];
}
export interface PageLayout {
  kind: "page";
  version: 1;
  title: string;
  lang: PageLanguage;
  theme: "paper" | "ink";
  /** Its headings count themselves: 1, 2, 3. */
  numbered: boolean;
  sections: PageSection[];
}

export const MAX_SECTIONS = 200;
export const MAX_ROWS = 200;
export const MAX_COLUMNS = 4;
/** On the whole page. */
export const MAX_BLOCKS = 1_000;
/** A column is never narrower than this share of its row. */
export const MIN_COLUMN = 10;
export const MIN_BLOCK_WIDTH = 10;
/** The most room a person may put around things. */
export const MAX_SPACE = 200;
/** What a page may weigh as JSON, its pictures included. */
export const MAX_PAGE_CHARS = 1_000_000;
/** What one picture may weigh, as it is written in the page. */
export const MAX_PICTURE_CHARS = 400_000;

export type ReadPage =
  { ok: true; page: PageLayout } | { ok: false; problem: string };

const PICTURE = /^data:image\/(?:png|jpeg|webp);base64,/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** A picture a page can carry: the bytes of a PNG, a JPEG or a WebP, and nothing after them. */
export function isPicture(src: string): boolean {
  if (src.length > MAX_PICTURE_CHARS) return false;
  const start = PICTURE.exec(src.slice(0, 40))?.[0];
  return start !== undefined && BASE64.test(src.slice(start.length));
}

/** An address, or none: one that is refused loses the link, never its words. */
const address = (value: unknown): string =>
  safeHref(words(value, "An address", 4_000)) ?? "";
const flag = (value: unknown, what: string): boolean =>
  typeof value === "boolean" ? value : fail(`${what} is neither on nor off.`);
const space = (value: unknown, what: string) =>
  number(value, what, 0, MAX_SPACE);
const side = (value: unknown) => oneOf(value, "A side", TEXT_ALIGNS);
const lines = (value: unknown) =>
  list(value, "A text", MAX_LINES).map(readLine);
const size = (value: unknown) => number(value, "A text's size", 8, 200);

const BLOCK = ["id", "kind", "width", "place", "above", "below"];
type KnownKind = Exclude<BlockKind, "unknown">;
const FIELDS: Record<KnownKind, readonly string[]> = {
  text: ["style", "size", "color", "align", "lines", "source"],
  table: ["size", "align", "rows", "source"],
  picture: [
    "src",
    "alt",
    "caption",
    "fit",
    "height",
    "corner",
    "href",
    "fileId",
  ],
  button: ["words", "href", "look", "color", "align", "size"],
  divider: ["look", "weight"],
  quote: ["lines", "by", "look", "align", "size", "source"],
  card: ["title", "lines", "look", "align", "href"],
  view: [...EMBED_FIELDS.view, "height"],
  item: EMBED_FIELDS.item,
};
export const BLOCK_KINDS = Object.keys(FIELDS) as KnownKind[];

function readBlock(raw: unknown, taken: Set<string>): PageBlock {
  const { kind, fields: b, kept } = kindOf(raw, "A block", BLOCK, BLOCK_KINDS);
  const placed: Block = {
    id: id(b.id, "A block", taken),
    width: number(b.width, "A block's width", MIN_BLOCK_WIDTH, 100),
    place: side(b.place),
    above: space(b.above, "The room over a block"),
    below: space(b.below, "The room under a block"),
  };
  if (kind === null) return { ...placed, ...kept! };
  try {
    return readKnown(kind, b, placed);
  } catch (error) {
    // What another version placed is never the reason a page is refused.
    if (kept && error instanceof Problem) return { ...placed, ...kept };
    throw error;
  }
}

function readKnown(kind: KnownKind, raw: Raw, placed: Block): PageBlock {
  const b = record(raw, "A block", [...BLOCK, ...FIELDS[kind]]);
  const source = b.source === undefined ? {} : { source: readSource(b.source) };
  switch (kind) {
    case "text":
      return {
        ...placed,
        kind,
        style: oneOf(
          b.style,
          "A text's style",
          Object.keys(PAGE_TEXT_STYLES) as PageTextStyle[]
        ),
        size: size(b.size),
        color: oneOf(b.color, "A colour", PAGE_COLORS),
        align: side(b.align),
        lines: lines(b.lines),
        ...source,
      };
    case "table":
      return {
        ...placed,
        kind,
        size: size(b.size),
        ...readTable(b),
        ...source,
      };
    case "picture": {
      const src = typeof b.src === "string" ? b.src : fail("Not a picture.");
      if (src !== "" && !isPicture(src))
        return fail("A picture is not one this page can carry.");
      return {
        ...placed,
        kind,
        src,
        alt: words(b.alt, "A picture's description", 2_000),
        caption: words(b.caption, "A caption", 2_000),
        fit: oneOf(b.fit, "How a picture fits", PICTURE_FITS),
        height:
          b.height === null
            ? null
            : number(b.height, "A picture's height", 40, 2_000),
        corner: number(b.corner, "A picture's corners", 0, 200),
        href: address(b.href),
        ...(b.fileId === undefined
          ? { fileId: undefined }
          : { fileId: readUuid(b.fileId, "A picture's file") }),
      };
    }
    case "button":
      return {
        ...placed,
        kind,
        words: words(b.words, "A button's words", 500),
        href: address(b.href),
        look: oneOf(b.look, "A button's look", BUTTON_LOOKS),
        color: oneOf(b.color, "A colour", PAGE_COLORS),
        align: side(b.align),
        size: size(b.size),
      };
    case "divider":
      return {
        ...placed,
        kind,
        look: oneOf(b.look, "A line's look", DIVIDER_LOOKS),
        weight: number(b.weight, "A line's weight", 1, 20),
      };
    case "quote":
      return {
        ...placed,
        kind,
        lines: lines(b.lines),
        by: words(b.by, "Who said it", 500),
        look: oneOf(b.look, "A quote's look", QUOTE_LOOKS),
        align: side(b.align),
        size: size(b.size),
        ...source,
      };
    case "card":
      return {
        ...placed,
        kind,
        title: words(b.title, "A card's title", 1_000),
        lines: lines(b.lines),
        look: oneOf(b.look, "A card's look", CARD_LOOKS),
        align: side(b.align),
        href: address(b.href),
      };
    case "view":
      return {
        ...placed,
        ...readView(b),
        height: number(b.height, "A view's height", 120, 2_000),
      };
    case "item":
      return { ...placed, ...readItem(b) };
  }
}

function readRow(raw: unknown, taken: Set<string>): PageRow {
  const r = record(raw, "A row", ["id", "gap", "align", "columns"]);
  const columns = list(r.columns, "A row", MAX_COLUMNS).map((rawColumn) => {
    const c = record(rawColumn, "A column", ["id", "width", "boxed", "blocks"]);
    return {
      id: id(c.id, "A column", taken),
      width: number(c.width, "A column's width", MIN_COLUMN, 100),
      boxed: flag(c.boxed, "A column's box"),
      blocks: list(c.blocks, "A column", MAX_BLOCKS).map((b) =>
        readBlock(b, taken)
      ),
    };
  });
  if (columns.length === 0) return fail("A row has at least one column.");
  return {
    id: id(r.id, "A row", taken),
    gap: space(r.gap, "The room between columns"),
    align: oneOf(r.align, "Where columns stand", ROW_ALIGNS),
    columns,
  };
}

/** A page from a value that crossed a wire or a column, or what is wrong with it. */
export function readPage(raw: unknown): ReadPage {
  try {
    const p = record(raw, "A page", [
      "kind",
      "version",
      "title",
      "lang",
      "theme",
      "numbered",
      "sections",
    ]);
    if (p.kind !== "page" || p.version !== 1)
      return fail("Not a page this pod knows.");
    if (JSON.stringify(raw).length > MAX_PAGE_CHARS)
      return fail("This page is too large to save.");
    // One id, one thing, on the whole page: a block keeps its own wherever it goes.
    const taken = new Set<string>();
    const sections = list(p.sections, "A page", MAX_SECTIONS).map((rawS) => {
      const s = record(rawS, "A section", [
        "id",
        "fill",
        "width",
        "top",
        "bottom",
        "line",
        "rows",
      ]);
      return {
        id: id(s.id, "A section", taken),
        fill: oneOf(s.fill, "A section's background", FILLS),
        width: oneOf(
          s.width,
          "A section's width",
          Object.keys(SECTION_WIDTHS) as SectionWidth[]
        ),
        top: space(s.top, "The room at the top of a section"),
        bottom: space(s.bottom, "The room at the bottom of a section"),
        line: flag(s.line, "A section's line"),
        rows: list(s.rows, "A section", MAX_ROWS).map((r) => readRow(r, taken)),
      };
    });
    if (sections.length === 0) return fail("A page has at least one section.");
    const page: PageLayout = {
      kind: "page",
      version: 1,
      title: words(p.title, "A title", 2_000),
      lang: oneOf(p.lang, "A page's language", ["en", "fr"] as const),
      theme: oneOf(p.theme, "A page's theme", ["paper", "ink"] as const),
      numbered: flag(p.numbered, "Counting the headings"),
      sections,
    };
    if (blocksOf(page).length > MAX_BLOCKS)
      return fail(`A page holds at most ${MAX_BLOCKS} blocks.`);
    return { ok: true, page };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.message };
    throw error;
  }
}

/**
 * Whether two pages are the same, however they travelled: a column gives
 * fields back in another order, and the page's name is the document's.
 */
export function samePage(a: unknown, b: unknown): boolean {
  const [x, y] = [readPage(a), readPage(b)];
  return (
    x.ok &&
    y.ok &&
    JSON.stringify({ ...x.page, title: "" }) ===
      JSON.stringify({ ...y.page, title: "" })
  );
}

export const blocksIn = (section: PageSection): PageBlock[] =>
  section.rows.flatMap((r) => r.columns.flatMap((c) => c.blocks));
export const blocksOf = (page: Pick<PageLayout, "sections">): PageBlock[] =>
  page.sections.flatMap(blocksIn);

/** What readers see of a view or an item. */
export const viewTitle = embedTitle;

/** A block's own words, to call it by; empty when it has none. */
export function blockName(b: PageBlock): string {
  const said = (() => {
    switch (b.kind) {
      case "text":
      case "quote":
        return b.lines.map((l) => plainRuns(l.runs)).join(" ");
      case "table":
        return b.rows[0]?.map(plainRuns).join(" ") ?? "";
      case "picture":
        return b.alt || b.caption;
      case "button":
        return b.words;
      case "card":
        return b.title;
      case "view":
      case "item":
        return embedTitle(b);
      case "divider":
      case "unknown":
        return "";
    }
  })();
  return said.slice(0, 1_000).replace(/\s+/g, " ").trim().slice(0, 120);
}

/** What a section is called in a list: its first title, else its first words. */
export function sectionName(section: PageSection): string {
  const all = blocksIn(section);
  const titled = all.find(
    (b) => b.kind === "text" && (b.style === "title" || b.style === "heading")
  );
  for (const b of titled ? [titled, ...all] : all) {
    const name = blockName(b);
    if (name) return name;
  }
  return "";
}
