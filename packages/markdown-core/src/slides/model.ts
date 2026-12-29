/**
 * A DECK as a person edits it: slides, each holding objects with a place, a
 * size and an angle. Kept beside the page's HTML (`documents.structure`); the
 * HTML is its printed result (`./render.ts`), never the other way round.
 *
 * `readDeck` is the one way in. It is STRICT: what it does not know is a
 * problem, never dropped, and what it returns holds only the fields declared
 * here. Text is runs of plain words with marks: there is no field a tag could
 * travel in, and a link keeps its address only when `safeHref` allows it.
 *
 * An object's place in the list is its place in the stack: the last is on top.
 */

import { safeHref } from "../made-page/escape.js";
import type { PageLanguage } from "../made-page/render.js";

/** The slide is this wide, whatever its shape; places and sizes are in it. */
export const SLIDE_WIDTH = 960;
export const SLIDE_HEIGHTS = { "16:9": 540, "4:3": 720 } as const;
export type DeckSize = keyof typeof SLIDE_HEIGHTS;

export const DECK_COLORS = ["text", "muted", "primary", "soft"] as const;
export type DeckColor = (typeof DECK_COLORS)[number];

export const TEXT_STYLES = {
  title: { size: 52, leading: 1.1 },
  heading: { size: 34, leading: 1.15 },
  text: { size: 20, leading: 1.4 },
  small: { size: 14, leading: 1.4 },
  big: { size: 140, leading: 1 },
} as const;
export type TextStyle = keyof typeof TEXT_STYLES;

export const TEXT_ALIGNS = ["left", "center", "right"] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];

export const SHAPES = [
  "box",
  "round",
  "triangle",
  "line",
  "arrow",
  "star",
] as const;
export type Shape = (typeof SHAPES)[number];

export const TEXT_MARKS = [
  "bold",
  "italic",
  "underline",
  "strike",
  "highlight",
  "code",
] as const;
export type TextMark = (typeof TEXT_MARKS)[number];

/** Words with the same marks. */
export type TextRun = { text: string; href?: string } & {
  [M in TextMark]?: true;
};

export const LINE_KINDS = ["p", "sub", "quote", "code", "ul", "ol"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

/** One line (a paragraph, a list item, …). A break inside it is "\n". */
export interface TextLine {
  kind: LineKind;
  runs: TextRun[];
  /** How deep a list item sits (0 to 3). */
  level?: number;
  /** An item continued on a second paragraph carries no mark of its own. */
  bare?: true;
  /** A numbered item's number. */
  number?: number;
}

/** Where a text comes from in the document, found by name, never by place. */
export interface TextSource {
  /** The section it came from (`sourceKey`). */
  section: string;
  part: "title" | "body";
  /** Which text of that part, when a table splits it. */
  index: number;
}

interface Placed {
  id: string;
  x: number;
  y: number;
  w: number;
  /** A text or a table grows past it when its words need the room. */
  h: number;
  /** Degrees, -180 < rot <= 180, about its centre. */
  rot: number;
  /** 10 to 100. */
  opacity: number;
}

export interface TextObject extends Placed {
  kind: "text";
  style: TextStyle;
  size: number;
  color: DeckColor;
  align: TextAlign;
  lines: TextLine[];
  /** Still the document's words; gone once a person types in it. */
  source?: TextSource;
}

export interface ShapeObject extends Placed {
  kind: "shape";
  shape: Shape;
  color: DeckColor;
}

/** A table of the document: it moves, sizes and turns; its cells are read. */
export interface TableObject extends Placed {
  kind: "table";
  size: number;
  align: (TextAlign | null)[];
  /** The first row is its head. */
  rows: TextRun[][][];
  source?: TextSource;
}

export type SlideObject = TextObject | ShapeObject | TableObject;

export interface Slide {
  id: string;
  objects: SlideObject[];
  /** For the speaker. Printed only when the deck says so (`showNotes`). */
  notes: string;
}

export interface Deck {
  kind: "slides";
  version: 1;
  title: string;
  lang: PageLanguage;
  size: DeckSize;
  theme: "paper" | "ink";
  showNotes: boolean;
  slides: Slide[];
}

export const MAX_SLIDES = 200;
export const MAX_OBJECTS = 200;
/** What a deck may weigh as JSON: a body, never a picture store. */
export const MAX_DECK_CHARS = 1_000_000;
const MAX_LINES = 500;
const MAX_RUNS = 500;
const MAX_CELLS = 40;
const FAR = 10_000;
export const MIN_SIDE = 8;

export type ReadDeck =
  { ok: true; deck: Deck } | { ok: false; problem: string };

class Problem extends Error {}
const fail = (problem: string): never => {
  throw new Problem(problem);
};

type Raw = Record<string, unknown>;

function record(value: unknown, what: string, fields: readonly string[]): Raw {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return fail(`${what} is not an object.`);
  const unknown = Object.keys(value).find((k) => !fields.includes(k));
  if (unknown !== undefined) return fail(`${what} has no field "${unknown}".`);
  return value as Raw;
}

function list(value: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(value)) return fail(`${what} is not a list.`);
  if (value.length > max) return fail(`${what} holds more than ${max}.`);
  return value;
}

function words(value: unknown, what: string, max: number): string {
  if (typeof value !== "string") return fail(`${what} is not text.`);
  if (value.length > max) return fail(`${what} is too long.`);
  // Controls have no place on a slide; a break and a tab do.
  return [...value]
    .filter((c) => c >= " " || c === "\n" || c === "\t")
    .join("");
}

function number(
  value: unknown,
  what: string,
  min: number,
  max: number
): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    return fail(`${what} is not a number.`);
  if (value < min || value > max)
    return fail(`${what} is not between ${min} and ${max}.`);
  return Math.round(value * 10) / 10;
}

function oneOf<T extends string>(
  value: unknown,
  what: string,
  options: readonly T[]
): T {
  return options.includes(value as T)
    ? (value as T)
    : fail(`${what} is none of ${options.join(", ")}.`);
}

/** What a slide or an object may be called. */
export const isId = (value: string): boolean =>
  /^[A-Za-z0-9_-]{1,64}$/.test(value);

function id(value: unknown, what: string, taken: Set<string>): string {
  if (typeof value !== "string" || !isId(value))
    return fail(`${what} has no usable id.`);
  if (taken.has(value)) return fail(`Two things have the id "${value}".`);
  taken.add(value);
  return value;
}

function readRuns(value: unknown, what: string): TextRun[] {
  return list(value, what, MAX_RUNS).map((raw) => {
    const r = record(raw, what, ["text", "href", ...TEXT_MARKS]);
    const run: TextRun = { text: words(r.text, what, 50_000) };
    for (const mark of TEXT_MARKS) if (r[mark] === true) run[mark] = true;
    if (r.href !== undefined) {
      // A refused address loses the link, never the words.
      const href = safeHref(words(r.href, what, 4_000));
      if (href !== null) run.href = href;
    }
    return run;
  });
}

function readLine(raw: unknown): TextLine {
  const l = record(raw, "A line", ["kind", "runs", "level", "bare", "number"]);
  const line: TextLine = {
    kind: oneOf(l.kind, "A line's kind", LINE_KINDS),
    runs: readRuns(l.runs, "A line"),
  };
  if (line.kind === "ul" || line.kind === "ol") {
    if (l.level !== undefined)
      line.level = Math.round(number(l.level, "A line's level", 0, 3));
    if (l.bare === true) line.bare = true;
    if (line.kind === "ol" && l.number !== undefined)
      line.number = Math.round(number(l.number, "A line's number", -FAR, 1e9));
  }
  return line;
}

function readSource(raw: unknown): TextSource {
  const s = record(raw, "A source", ["section", "part", "index"]);
  return {
    section: words(s.section, "A source", 300),
    part: oneOf(s.part, "A source's part", ["title", "body"] as const),
    index: Math.round(number(s.index, "A source's index", 0, 1_000)),
  };
}

const PLACED = ["id", "kind", "x", "y", "w", "h", "rot", "opacity"];

function readObject(raw: unknown, taken: Set<string>): SlideObject {
  const kind = (raw as Raw | null)?.kind;
  const fields = {
    text: ["style", "size", "color", "align", "lines", "source"],
    shape: ["shape", "color"],
    table: ["size", "align", "rows", "source"],
  };
  const known = oneOf(kind, "An object's kind", ["text", "shape", "table"]);
  const o = record(raw, "An object", [...PLACED, ...fields[known]]);
  const placed: Placed = {
    id: id(o.id, "An object", taken),
    x: number(o.x, "An object's place", -FAR, FAR),
    y: number(o.y, "An object's place", -FAR, FAR),
    w: number(o.w, "An object's width", MIN_SIDE, FAR),
    h: number(o.h, "An object's height", MIN_SIDE, FAR),
    rot: number(o.rot, "An object's angle", -180, 180),
    opacity: number(o.opacity, "An object's opacity", 10, 100),
  };
  if (known === "shape")
    return {
      ...placed,
      kind: "shape",
      shape: oneOf(o.shape, "A shape", SHAPES),
      color: oneOf(o.color, "A colour", DECK_COLORS),
    };
  const size = number(o.size, "A text's size", 6, 400);
  const source = o.source === undefined ? {} : { source: readSource(o.source) };
  if (known === "table")
    return {
      ...placed,
      kind: "table",
      size,
      align: list(o.align, "A table's columns", MAX_CELLS).map((a) =>
        a === null ? null : oneOf(a, "A column's side", TEXT_ALIGNS)
      ),
      rows: list(o.rows, "A table", MAX_LINES).map((row) =>
        list(row, "A row", MAX_CELLS).map((cell) => readRuns(cell, "A cell"))
      ),
      ...source,
    };
  return {
    ...placed,
    kind: "text",
    style: oneOf(
      o.style,
      "A text's style",
      Object.keys(TEXT_STYLES) as TextStyle[]
    ),
    size,
    color: oneOf(o.color, "A colour", DECK_COLORS),
    align: oneOf(o.align, "A text's side", TEXT_ALIGNS),
    lines: list(o.lines, "A text", MAX_LINES).map(readLine),
    ...source,
  };
}

/** A deck from a value that crossed a wire or a column, or what is wrong with it. */
export function readDeck(raw: unknown): ReadDeck {
  try {
    const d = record(raw, "A deck", [
      "kind",
      "version",
      "title",
      "lang",
      "size",
      "theme",
      "showNotes",
      "slides",
    ]);
    if (d.kind !== "slides" || d.version !== 1)
      return fail("Not a deck this pod knows.");
    if (JSON.stringify(raw).length > MAX_DECK_CHARS)
      return fail("This deck is too large to save.");
    const slideIds = new Set<string>();
    const slides = list(d.slides, "A deck", MAX_SLIDES).map((rawSlide) => {
      const s = record(rawSlide, "A slide", ["id", "objects", "notes"]);
      const taken = new Set<string>();
      return {
        id: id(s.id, "A slide", slideIds),
        objects: list(s.objects, "A slide", MAX_OBJECTS).map((o) =>
          readObject(o, taken)
        ),
        notes: words(s.notes, "Notes", 50_000),
      };
    });
    if (slides.length === 0) return fail("A deck has at least one slide.");
    if (typeof d.showNotes !== "boolean")
      return fail("A deck says whether its notes show.");
    return {
      ok: true,
      deck: {
        kind: "slides",
        version: 1,
        title: words(d.title, "A title", 2_000),
        lang: oneOf(d.lang, "A deck's language", ["en", "fr"] as const),
        size: oneOf(
          d.size,
          "A deck's size",
          Object.keys(SLIDE_HEIGHTS) as DeckSize[]
        ),
        theme: oneOf(d.theme, "A deck's theme", ["paper", "ink"] as const),
        showNotes: d.showNotes,
        slides,
      },
    };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.message };
    throw error;
  }
}

/**
 * Whether two decks are the same slides, however they travelled: a column
 * gives fields back in another order, and the page's name is the document's.
 */
export function sameDeck(a: unknown, b: unknown): boolean {
  const [x, y] = [readDeck(a), readDeck(b)];
  return (
    x.ok &&
    y.ok &&
    JSON.stringify({ ...x.deck, title: "" }) ===
      JSON.stringify({ ...y.deck, title: "" })
  );
}

/** The words of runs, with no marks. */
export const plainRuns = (runs: readonly TextRun[]): string =>
  runs.map((r) => r.text).join("");

/** What a slide is called in a list: its first title, else its first words. */
export function slideName(slide: Slide): string {
  const texts = slide.objects.filter((o) => o.kind === "text");
  const named =
    texts.find((o) => o.style === "title" || o.style === "heading") ?? texts[0];
  return (named?.lines.map((l) => plainRuns(l.runs)).join(" ") ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}
