/**
 * What a person does to a deck, one step at a time. Each op returns a new
 * deck and never changes the one it was given; an op that changes nothing
 * returns the SAME deck, so Undo holds no empty step.
 *
 * The move, size, turn and reorder rules come from Content Studio's layer
 * editor (`lib/content/composition.ts`), copied, not imported.
 */

import {
  MIN_SIDE,
  SLIDE_HEIGHTS,
  SLIDE_WIDTH,
  TEXT_STYLES,
  MAX_OBJECTS,
  MAX_SLIDES,
  type Deck,
  type Shape,
  type Slide,
  type SlideObject,
  type TextObject,
  type TextStyle,
} from "./model.js";
import type { TextLine } from "../structure/text.js";

export const slideHeight = (deck: Pick<Deck, "size">): number =>
  SLIDE_HEIGHTS[deck.size];

function onSlide(
  deck: Deck,
  slideId: string,
  f: (objects: SlideObject[]) => SlideObject[]
): Deck {
  let changed = false;
  const slides = deck.slides.map((s) => {
    if (s.id !== slideId) return s;
    const objects = f(s.objects);
    if (objects === s.objects) return s;
    changed = true;
    return { ...s, objects };
  });
  return changed ? { ...deck, slides } : deck;
}

/** Change these objects; `f` returning its input changes nothing. */
export function updateObjects(
  deck: Deck,
  slideId: string,
  ids: readonly string[],
  f: (o: SlideObject) => SlideObject
): Deck {
  return onSlide(deck, slideId, (objects) => {
    let changed = false;
    const next = objects.map((o) => {
      if (!ids.includes(o.id)) return o;
      const n = f(o);
      if (n !== o) changed = true;
      return n;
    });
    return changed ? next : objects;
  });
}

export const moveObjects = (
  deck: Deck,
  slideId: string,
  ids: readonly string[],
  dx: number,
  dy: number
): Deck =>
  updateObjects(deck, slideId, ids, (o) => {
    const x = Math.round(o.x + dx);
    const y = Math.round(o.y + dy);
    return x === o.x && y === o.y ? o : { ...o, x, y };
  });

export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

/**
 * The box after dragging one handle by (dx, dy) on the slide: the side facing
 * the handle stays where it is, whatever the angle. `keep` holds the
 * proportions from a corner.
 */
export function resizedBox(
  box: Box,
  handle: Handle,
  dx: number,
  dy: number,
  keep = false
): Box {
  const r = (box.rot * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  // The drag, as the turned object sees it.
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  const sx = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
  const sy = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
  let w = Math.max(MIN_SIDE, box.w + lx * sx);
  let h = Math.max(MIN_SIDE, box.h + ly * sy);
  if (keep && sx !== 0 && sy !== 0) {
    const scale = Math.max(w / box.w, h / box.h);
    w = box.w * scale;
    h = box.h * scale;
  }
  w = Math.round(w);
  h = Math.round(h);
  const ox = ((w - box.w) / 2) * sx;
  const oy = ((h - box.h) / 2) * sy;
  const cx = box.x + box.w / 2 + ox * cos - oy * sin;
  const cy = box.y + box.h / 2 + ox * sin + oy * cos;
  return {
    x: Math.round((cx - w / 2) * 10) / 10,
    y: Math.round((cy - h / 2) * 10) / 10,
    w,
    h,
    rot: box.rot,
  };
}

export const placeObject = (
  deck: Deck,
  slideId: string,
  id: string,
  box: Box
): Deck =>
  updateObjects(deck, slideId, [id], (o) =>
    o.x === box.x &&
    o.y === box.y &&
    o.w === box.w &&
    o.h === box.h &&
    o.rot === box.rot
      ? o
      : { ...o, ...box }
  );

/** An angle in -180 < a <= 180, whole; `snap` (Shift) holds it to 15 degrees. */
export function turned(degrees: number, snap = false): number {
  const step = snap ? 15 : 1;
  const whole = Math.round(degrees / step) * step;
  const wrapped = ((((whole + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped === 0 ? 0 : wrapped;
}

export const rotateObject = (
  deck: Deck,
  slideId: string,
  id: string,
  degrees: number,
  snap = false
): Deck =>
  updateObjects(deck, slideId, [id], (o) => {
    const rot = turned(degrees, snap);
    return rot === o.rot ? o : { ...o, rot };
  });

export const removeObjects = (
  deck: Deck,
  slideId: string,
  ids: readonly string[]
): Deck =>
  onSlide(deck, slideId, (objects) => {
    const left = objects.filter((o) => !ids.includes(o.id));
    return left.length === objects.length ? objects : left;
  });

/** To the top or the bottom of the stack, or one step; they keep their order. */
export function restack(
  deck: Deck,
  slideId: string,
  ids: readonly string[],
  to: "front" | "back" | "up" | "down"
): Deck {
  return onSlide(deck, slideId, (objects) => {
    const mine = objects.filter((o) => ids.includes(o.id));
    const rest = objects.filter((o) => !ids.includes(o.id));
    if (mine.length === 0 || rest.length === 0) return objects;
    // How many of the others end up under them.
    const top = objects.lastIndexOf(mine[mine.length - 1]!);
    const under = objects.slice(0, top).filter((o) => !ids.includes(o.id));
    const at =
      to === "front"
        ? rest.length
        : to === "back"
          ? 0
          : Math.min(
              rest.length,
              Math.max(0, under.length + (to === "up" ? 1 : -1))
            );
    const next = [...rest.slice(0, at), ...mine, ...rest.slice(at)];
    return next.every((o, i) => o === objects[i]) ? objects : next;
  });
}

/** The smallest `<prefix>-<n>` nothing here has: the same page read twice names its slides alike. */
export function freshId(prefix: string, taken: Iterable<string>): string {
  const held = new Set(taken);
  let n = 1;
  while (held.has(`${prefix}-${n}`)) n += 1;
  return `${prefix}-${n}`;
}

/**
 * A new thing's id is never one a removed thing had: a comment or a link that
 * names a slide must not land on another, and a text's id is what says which
 * words of the document it came from. `random` is handed in by a test.
 */
function drawnId(
  prefix: string,
  taken: Iterable<string>,
  random: () => number
): string {
  const held = new Set(taken);
  const drawn = `${prefix}-x${random().toString(36).slice(2, 9).padEnd(7, "0")}`;
  // Taken: a number after it, so a poor `random` never keeps it looking.
  let id = drawn;
  for (let n = 2; held.has(id); n += 1) id = `${drawn}-${n}`;
  return id;
}

export const freshSlideId = (deck: Deck, random = Math.random): string =>
  drawnId(
    "slide",
    deck.slides.map((s) => s.id),
    random
  );

const slideOf = (deck: Deck, slideId: string): Slide | undefined =>
  deck.slides.find((s) => s.id === slideId);

export type NewObject =
  | { kind: "text"; style: TextStyle }
  | { kind: "shape"; shape: Shape }
  | { kind: "view"; viewId: string; name: string }
  | { kind: "item"; entityId: string; name: string };

/** How large a new thing starts. */
function startSize(what: NewObject): readonly [w: number, h: number] {
  switch (what.kind) {
    case "text": {
      const { size, leading } = TEXT_STYLES[what.style];
      const wide = {
        title: 720,
        heading: 560,
        text: 440,
        small: 320,
        big: 420,
      };
      return [wide[what.style], Math.round(size * leading)];
    }
    case "shape":
      return what.shape === "line"
        ? [300, 20]
        : what.shape === "arrow"
          ? [220, 90]
          : [170, 170];
    case "view":
      return [640, 340];
    case "item":
      return [360, 110];
  }
}

function newObject(
  what: NewObject,
  placed: Box & { id: string; opacity: number }
): SlideObject {
  switch (what.kind) {
    case "text":
      return {
        ...placed,
        kind: "text",
        style: what.style,
        size: TEXT_STYLES[what.style].size,
        color: what.style === "big" ? "primary" : "text",
        align: "left",
        lines: [{ kind: "p", runs: [] }],
      };
    case "shape":
      return {
        ...placed,
        kind: "shape",
        shape: what.shape,
        color:
          what.shape === "line" || what.shape === "arrow" ? "primary" : "soft",
      };
    case "view":
      return {
        ...placed,
        kind: "view",
        viewId: what.viewId,
        name: what.name,
        caption: "",
      };
    case "item":
      return {
        ...placed,
        kind: "item",
        entityId: what.entityId,
        name: what.name,
        caption: "",
      };
  }
}

/** A new object in the middle of the slide, on top; null when it is full. */
export function addObject(
  deck: Deck,
  slideId: string,
  what: NewObject,
  random = Math.random
): { deck: Deck; id: string } | null {
  const slide = slideOf(deck, slideId);
  if (!slide || slide.objects.length >= MAX_OBJECTS) return null;
  const id = drawnId(
    what.kind,
    slide.objects.map((o) => o.id),
    random
  );
  const [w, h] = startSize(what);
  const placed = {
    id,
    x: Math.round((SLIDE_WIDTH - w) / 2) + 5,
    y: Math.round((slideHeight(deck) - h) / 2),
    w,
    h,
    rot: 0,
    opacity: 100,
  };
  const object = newObject(what, placed);
  return { deck: onSlide(deck, slideId, (o) => [...o, object]), id };
}

/** Copies are the person's own: they follow no text of the document. */
function copyOf(o: SlideObject, id: string, by: number): SlideObject {
  const { source: _source, ...rest } = o as TextObject;
  return { ...rest, id, x: o.x + by, y: o.y + by } as SlideObject;
}

/** Put copies of `objects` on a slide, on top, a little lower. */
export function pasteObjects(
  deck: Deck,
  slideId: string,
  objects: readonly SlideObject[],
  random = Math.random
): { deck: Deck; ids: string[] } {
  const slide = slideOf(deck, slideId);
  if (!slide || slide.objects.length + objects.length > MAX_OBJECTS)
    return { deck, ids: [] };
  const taken = slide.objects.map((o) => o.id);
  const copies = objects.map((o) => {
    const id = drawnId(o.kind, taken, random);
    taken.push(id);
    return copyOf(o, id, 20);
  });
  if (copies.length === 0) return { deck, ids: [] };
  return {
    deck: onSlide(deck, slideId, (o) => [...o, ...copies]),
    ids: copies.map((o) => o.id),
  };
}

const sameLines = (a: readonly TextLine[], b: readonly TextLine[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** New words. Typed by a person, they stop following the document. */
export const setLines = (
  deck: Deck,
  slideId: string,
  id: string,
  lines: TextLine[]
): Deck =>
  updateObjects(deck, slideId, [id], (o) => {
    if (o.kind !== "text" || sameLines(o.lines, lines)) return o;
    const { source: _source, ...own } = o;
    return { ...own, lines };
  });

export function setTextStyle(
  deck: Deck,
  slideId: string,
  ids: readonly string[],
  style: TextStyle
): Deck {
  return updateObjects(deck, slideId, ids, (o) =>
    o.kind !== "text" || o.style === style
      ? o
      : { ...o, style, size: TEXT_STYLES[style].size }
  );
}

/** A blank slide after `afterId`, with a heading to write; its id. */
export function addSlide(
  deck: Deck,
  afterId: string | null,
  random = Math.random
): { deck: Deck; id: string } | null {
  if (deck.slides.length >= MAX_SLIDES) return null;
  const id = freshSlideId(deck, random);
  const at = deck.slides.findIndex((s) => s.id === afterId) + 1;
  const heading: TextObject = {
    id: "text-1",
    kind: "text",
    style: "heading",
    size: TEXT_STYLES.heading.size,
    color: "text",
    align: "left",
    x: 70,
    y: 60,
    w: 820,
    h: 40,
    rot: 0,
    opacity: 100,
    lines: [{ kind: "p", runs: [] }],
  };
  const slides = [...deck.slides];
  slides.splice(at === 0 ? slides.length : at, 0, {
    id,
    objects: [heading],
    notes: "",
  });
  return { deck: { ...deck, slides }, id };
}

export function duplicateSlide(
  deck: Deck,
  slideId: string,
  random = Math.random
): { deck: Deck; id: string } | null {
  const at = deck.slides.findIndex((s) => s.id === slideId);
  if (at < 0 || deck.slides.length >= MAX_SLIDES) return null;
  const id = freshSlideId(deck, random);
  const slide = deck.slides[at]!;
  const slides = [...deck.slides];
  slides.splice(at + 1, 0, {
    ...slide,
    id,
    objects: slide.objects.map((o) => copyOf(o, o.id, 0)),
  });
  return { deck: { ...deck, slides }, id };
}

/** Never the last one: a deck has at least one slide. */
export function removeSlide(deck: Deck, slideId: string): Deck {
  if (deck.slides.length < 2 || !slideOf(deck, slideId)) return deck;
  return { ...deck, slides: deck.slides.filter((s) => s.id !== slideId) };
}

/** The slide at `from`, moved to stand at `to` once it is out of the list. */
export function moveSlide(deck: Deck, from: number, to: number): Deck {
  if (
    from === to ||
    !deck.slides[from] ||
    !Number.isInteger(to) ||
    to < 0 ||
    to >= deck.slides.length
  )
    return deck;
  const slides = [...deck.slides];
  const [moved] = slides.splice(from, 1);
  slides.splice(to, 0, moved!);
  return { ...deck, slides };
}
