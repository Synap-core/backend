/**
 * A DECK as a person edits it: slides, each holding objects with a place, a
 * size and an angle. Kept beside the page's HTML (`documents.structure`); the
 * HTML is its printed result (`./render.ts`), never the other way round.
 *
 * `readDeck` is the one way in. It is STRICT: what it does not know is a
 * problem, never dropped, and what it returns holds only the fields declared
 * here. An object of a kind it does not know is kept whole and not drawn
 * (`../structure/embed.ts`), so a deck a newer version edited still opens. Text is runs of plain words with marks: there is no field a tag could
 * travel in, and a link keeps its address only when `safeHref` allows it.
 *
 * An object's place in the list is its place in the stack: the last is on top.
 */

import type { PageLanguage } from "../made-page/render.js";
import {
  FAR,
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
  EMBED_FIELDS,
  kindOf,
  readItem,
  readView,
  type Kept,
  type PlacedItem,
  type PlacedView,
} from "../structure/embed.js";
import {
  TEXT_ALIGNS,
  plainRuns,
  type TableText,
  type TextAlign,
  type TextLine,
  type TextSource,
} from "../structure/text.js";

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

export const SHAPES = [
  "box",
  "round",
  "triangle",
  "line",
  "arrow",
  "star",
] as const;
export type Shape = (typeof SHAPES)[number];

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
export interface TableObject extends Placed, TableText {
  kind: "table";
  size: number;
  source?: TextSource;
}

/**
 * A view of the pod: live where it is edited, its title alone on the slide
 * (`../made-page/shown-views.ts`). An object's id is its slide's own: the two
 * together name its place.
 */
export interface ViewObject extends Placed, PlacedView {}
/** An item of the pod, as a view is. */
export interface ItemObject extends Placed, PlacedItem {}
/** What a newer version placed: kept whole, and not drawn. */
export interface UnknownObject extends Placed, Kept {}

export type SlideObject =
  | TextObject
  | ShapeObject
  | TableObject
  | ViewObject
  | ItemObject
  | UnknownObject;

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
export const MIN_SIDE = 8;

export type ReadDeck =
  { ok: true; deck: Deck } | { ok: false; problem: string };

const PLACED = ["id", "kind", "x", "y", "w", "h", "rot", "opacity"];

const FIELDS = {
  text: ["style", "size", "color", "align", "lines", "source"],
  shape: ["shape", "color"],
  table: ["size", "align", "rows", "source"],
  ...EMBED_FIELDS,
} as const;
type KnownKind = keyof typeof FIELDS;
const KINDS = Object.keys(FIELDS) as KnownKind[];

function readObject(raw: unknown, taken: Set<string>): SlideObject {
  const { kind, fields: o, kept } = kindOf(raw, "An object", PLACED, KINDS);
  const placed: Placed = {
    id: id(o.id, "An object", taken),
    x: number(o.x, "An object's place", -FAR, FAR),
    y: number(o.y, "An object's place", -FAR, FAR),
    w: number(o.w, "An object's width", MIN_SIDE, FAR),
    h: number(o.h, "An object's height", MIN_SIDE, FAR),
    rot: number(o.rot, "An object's angle", -180, 180),
    opacity: number(o.opacity, "An object's opacity", 10, 100),
  };
  if (kind === null) return { ...placed, ...kept! };
  try {
    return readKnown(kind, o, placed);
  } catch (error) {
    // What another version placed is never the reason a deck is refused.
    if (kept && error instanceof Problem) return { ...placed, ...kept };
    throw error;
  }
}

function readKnown(known: KnownKind, raw: Raw, placed: Placed): SlideObject {
  const o = record(raw, "An object", [...PLACED, ...FIELDS[known]]);
  if (known === "view") return { ...placed, ...readView(o) };
  if (known === "item") return { ...placed, ...readItem(o) };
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
      ...readTable(o),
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
