/**
 * `checkBoardLayout`: what is wrong with how a board is laid out, measured
 * from its scene (the one `synap_read_board` builds). Pure: no I/O.
 *
 *  - It judges only what an AGENT placed (`placedBy.agentUserId`) and what
 *    touches it. A person's own layout is never judged.
 *  - It measures boxes and arrows, never what the screen shows. A cut title is
 *    an estimate from font sizes, and says so.
 *  - Gaps are read with the column or row a piece stands in: a grid whose
 *    columns are as wide as their widest piece has even ones.
 *  - Its sentences carry numbers and fixed words only. Titles, texts and kind
 *    names on a board are other people's content and stay out; so does a
 *    shape id that is not a plain id.
 *  - It advises. "No fault" is said only of what was measured.
 */

import { fitZoom, isReadableWhole } from "./layout.js";
import {
  BOARD_CARD_PADDING,
  boardNoteHeight,
  boardTextHeight,
  DOCUMENT_CELL_KEY,
  HTML_CELL_KEY,
  lettersPerLine,
  URL_CELL_KEY,
} from "./records.js";
import {
  BOARD_PAGE_LABEL_MAX_HEIGHT,
  BOARD_PIECE_SIZES,
  BOARD_SEEN_IN,
  BOARD_TITLE_MIN_SIZE,
  BOARD_TITLE_SIZE,
  type BoardPieceKind,
} from "./spacing.js";

/** The part of a board scene the check reads (`BoardScene` satisfies it). */
export interface BoardLayoutScene {
  shapes: ReadonlyArray<{
    id: string;
    type: string;
    parentId: string | null;
    pageId: string | null;
    frameId: string | null;
    x: number;
    y: number;
    w: number | null;
    h: number | null;
    rotation: number;
    title?: string;
    text?: string;
    refs?: { entityType?: string; cellKey?: string };
    style?: { size?: string };
    placedBy?: { agentUserId?: string };
  }>;
  arrows: ReadonlyArray<{
    id: string;
    pageId: string | null;
    start: { shapeId: string | null; x: number | null; y: number | null };
    end: { shapeId: string | null; x: number | null; y: number | null };
    bend?: number;
    graphSourced?: true;
    placedBy?: { agentUserId?: string };
  }>;
}

/** The stable codes, worst first: the order faults are answered in. */
export const BOARD_LAYOUT_CODES = [
  "overlap",
  "cut_by_section",
  "bad_arrow",
  "unreadable",
  "no_sections",
  "fake_title",
  "too_small",
  "title_cut",
  "list_as_cards",
  "uneven_gaps",
  "almost_aligned",
] as const;
export type BoardLayoutCode = (typeof BOARD_LAYOUT_CODES)[number];

export interface BoardLayoutFault {
  code: BoardLayoutCode;
  /** The shapes concerned, the first {@link BOARD_LAYOUT_MAX_IDS}. */
  shapes: string[];
  /** How many shapes are concerned in all. */
  count: number;
  /** What is wrong, in one sentence. */
  wrong: string;
  /** How to fix it, in one sentence. */
  fix: string;
}

/** What the check looked at. */
export interface BoardLayoutCovers {
  /** The whole board, one section, or what was just written and its neighbours. */
  scope: "board" | "section" | "placed";
  /** Pieces and arrows in that scope. */
  pieces: number;
  /** Those an agent placed: the only ones judged. */
  judged: number;
  /** Judged ones that could not be measured (turned, or with no stored size). */
  notMeasured: number;
}

export type BoardLayoutReport =
  | {
      status: "ok" | "faults" | "nothing_to_check";
      covers: BoardLayoutCovers;
      /** The answer in words. */
      say: string;
      faults?: BoardLayoutFault[];
      /** Faults left out of `faults` by the cap. */
      more?: number;
      /** Faults of the board outside the scope. */
      elsewhere?: number;
    }
  /** The check did not run: never read it as "no fault". */
  | { status: "unavailable"; reason: string };

export interface BoardLayoutOptions {
  /**
   * Only the faults that touch these shapes (or what they hold), e.g. what
   * was just placed. Absent: the whole board.
   */
  about?: { scope: "section" | "placed"; shapeIds: readonly string[] };
}

export const BOARD_LAYOUT_MAX_FAULTS = 6;
export const BOARD_LAYOUT_MAX_IDS = 5;
/** The most `faults` may serialize to, so a big board cannot flood a reply. */
export const BOARD_LAYOUT_MAX_CHARS = 3_000;

/** A section's title: one line over its top edge (tldraw's frame heading). */
const SECTION_TITLE_SIZE = 12;
const SECTION_TITLE_PADDING = 8;
/** Lines a card's title may take; a low picture card has one. */
const CARD_TITLE_LINES = 3;
const ONE_LINE_FILE_UNDER = 200;
/** Gaps of one section further apart than this are clearly different. */
const GAP_TOLERANCE = 16;
const MAX_LOOSE = 12;
const LIST_FROM = 7;
const TITLE_REACH = 48;

type Shape = BoardLayoutScene["shapes"][number];
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Piece extends Box {
  shape: Shape;
  id: string;
  type: string;
  frameId: string | null;
  agent: boolean;
}
/** One finding: the shapes it names, and every shape that makes it relevant. */
interface Item {
  ids: string[];
  touch?: string[];
  n?: number;
}
interface Rule {
  code: BoardLayoutCode;
  items: Item[];
  say: (items: Item[], count: number) => { wrong: string; fix: string };
}

const SECTION_SHAPES: ReadonlySet<string> = new Set(["frame", "synap-frame"]);
const CONTAINERS: ReadonlySet<string> = new Set([
  ...SECTION_SHAPES,
  "artboard",
]);
/** Drawn marks (geo, draw, line...) may be a backdrop: they are no piece. */
const PIECES: ReadonlySet<string> = new Set([
  ...CONTAINERS,
  "entityCard",
  "view",
  "cell",
  "boardCard",
  "sticky",
  "note",
  "text",
  "image",
  "bookmark",
  "embed",
]);
/** What may lie on another piece on purpose, but not on one of its own kind: that hides its words. */
const LIES_ON: ReadonlySet<string> = new Set(["sticky", "note", "text"]);
/** Kind names that say nothing about the kind, or are not a list. */
const NOT_A_KIND: ReadonlySet<string> = new Set(["entity", "file"]);

const PLAIN_ID = /^[A-Za-z0-9:_.-]{1,120}$/;
const MOVE =
  "with `update` (inside a section, x and y count from the section's corner)";

const isAgents = (s: { placedBy?: { agentUserId?: string } }) =>
  s.placedBy?.agentUserId !== undefined;
const right = (b: Box) => b.x + b.w;
const bottom = (b: Box) => b.y + b.h;
const round = (n: number) => Math.round(n);
const size = (s: { w: number; h: number }) => `${s.w} x ${s.h}`;
const num = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

function pieceKind(s: Shape): BoardPieceKind | null {
  if (s.type === "entityCard")
    return s.refs?.entityType === "file" ? "file" : "record";
  if (s.type === "view") return "view";
  if (s.type === "sticky") return "note";
  if (s.type !== "cell") return null;
  const key = s.refs?.cellKey;
  if (key === HTML_CELL_KEY || key === URL_CELL_KEY) return "page";
  return key === DOCUMENT_CELL_KEY ? "document" : null;
}

/** A page low enough to draw as a label only. */
const isLabelPage = (p: Piece) =>
  p.type === "cell" &&
  p.shape.refs?.cellKey === HTML_CELL_KEY &&
  p.h <= BOARD_PAGE_LABEL_MAX_HEIGHT;

function unionOf(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map(right)) - x,
    h: Math.max(...boxes.map(bottom)) - y,
  };
}

const holds = (a: Box, b: Box) =>
  b.x >= a.x - 1 &&
  b.y >= a.y - 1 &&
  right(b) <= right(a) + 1 &&
  bottom(b) <= bottom(a) + 1;

/** The part (0 to 1, from and to) of a segment inside a box, or null. */
function insideOf(
  a: { x: number; y: number },
  b: { x: number; y: number },
  box: Box
): [number, number] | null {
  let from = 0;
  let to = 1;
  for (const [p, d, lo, hi] of [
    [a.x, b.x - a.x, box.x, right(box)],
    [a.y, b.y - a.y, box.y, bottom(box)],
  ] as const) {
    if (d === 0) {
      if (p <= lo || p >= hi) return null;
      continue;
    }
    const t1 = (lo - p) / d;
    const t2 = (hi - p) / d;
    from = Math.max(from, Math.min(t1, t2));
    to = Math.min(to, Math.max(t1, t2));
  }
  return from < to ? [from, to] : null;
}

// ── The rules ───────────────────────────────────────────────────────────────

function overlapItems(groups: readonly Piece[][]): Item[] {
  const out: Item[] = [];
  for (const group of groups) {
    const byX = [...group].sort((a, b) => a.x - b.x);
    byX.forEach((a, i) => {
      for (let j = i + 1; j < byX.length; j++) {
        const b = byX[j];
        if (b.x >= right(a)) break;
        if (!a.agent && !b.agent) continue;
        const w = Math.min(right(a), right(b)) - b.x;
        const h = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
        if (h <= 0) continue;
        const share = (w * h) / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
        if (share <= 0.04) continue;
        if (
          a.type !== b.type &&
          ((LIES_ON.has(a.type) && holds(b, a)) ||
            (LIES_ON.has(b.type) && holds(a, b)))
        )
          continue;
        out.push({ ids: [a.id, b.id], n: share });
      }
    });
  }
  return out.sort((a, b) => (b.n ?? 0) - (a.n ?? 0));
}

function cutItems(pieces: Piece[], byId: Map<string, Piece>): Item[] {
  const out: Item[] = [];
  for (const p of pieces) {
    const section = p.frameId ? byId.get(p.frameId) : undefined;
    if (!section || !SECTION_SHAPES.has(section.type)) continue;
    if (!p.agent && !section.agent) continue;
    const past = Math.max(
      section.x - p.x,
      section.y - p.y,
      right(p) - right(section),
      bottom(p) - bottom(section)
    );
    if (past > 1) out.push({ ids: [p.id], touch: [p.id, section.id] });
  }
  return out;
}

function arrowItems(
  scene: BoardLayoutScene,
  pieces: Piece[],
  byId: Map<string, Piece>,
  inside: (id: string, holder: string) => boolean
): { free: Item[]; crossing: Item[] } {
  const free: Item[] = [];
  const crossing: Item[] = [];
  const known = new Set(scene.shapes.map((s) => s.id));
  for (const a of scene.arrows) {
    // An arrow the board draws from a relation is nobody's layout.
    if (a.graphSourced) continue;
    const from = a.start.shapeId;
    const to = a.end.shapeId;
    if (!from || !to || !known.has(from) || !known.has(to)) {
      if (isAgents(a)) free.push({ ids: [a.id] });
      continue;
    }
    // A bent arrow's path is not its straight line.
    if (a.bend) continue;
    if (
      a.start.x === null ||
      a.start.y === null ||
      a.end.x === null ||
      a.end.y === null
    )
      continue;
    const p = { x: a.start.x, y: a.start.y };
    const q = { x: a.end.x, y: a.end.y };
    // The line is drawn between its two pieces, not over them.
    const start = byId.get(from);
    const end = byId.get(to);
    const leaves = (start && insideOf(p, q, start)?.[1]) ?? 0;
    const arrives = (end && insideOf(p, q, end)?.[0]) ?? 1;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    for (const c of pieces) {
      if (c.shape.pageId !== a.pageId || c.type === "text") continue;
      if (!isAgents(a) && !c.agent) continue;
      if ([from, to].some((e) => inside(e, c.id) || inside(c.id, e))) continue;
      const part = insideOf(p, q, c);
      if (!part) continue;
      const over =
        (Math.min(part[1], arrives) - Math.max(part[0], leaves)) * length;
      if (over > 8) crossing.push({ ids: [a.id, c.id] });
    }
  }
  return { free, crossing };
}

function unreadableItems(groups: readonly Piece[][]): Item[] {
  const out: Item[] = [];
  const add = (box: Box, ids: string[], touch: string[]) => {
    if (!isReadableWhole(box)) out.push({ ids, touch, n: fitZoom(box) });
  };
  const childrenOf = new Map(
    groups.filter((g) => g[0].frameId).map((g) => [g[0].frameId, g])
  );
  for (const group of groups) {
    const sections = group.filter((p) => SECTION_SHAPES.has(p.type));
    for (const s of sections) {
      const own = (childrenOf.get(s.id) ?? []).filter((p) => p.agent);
      if (own.length === 0) continue;
      // A section a person made is not judged for its own size.
      add(s.agent ? s : unionOf(own), [s.id], [s.id, ...own.map((p) => p.id)]);
    }
    if (group[0].frameId || sections.length > 0) continue;
    const loose = group.filter((p) => p.agent && !CONTAINERS.has(p.type));
    if (loose.length < 2) continue;
    const ids = loose.map((p) => p.id);
    add(unionOf(loose), ids, ids);
  }
  return out.sort((a, b) => (a.n ?? 1) - (b.n ?? 1));
}

function looseItems(groups: readonly Piece[][]): Item[] {
  return groups
    .filter((g) => !g[0].frameId)
    .map((g) => g.filter((p) => p.agent && !CONTAINERS.has(p.type)))
    .filter((loose) => loose.length > MAX_LOOSE)
    .map((loose) => ({ ids: loose.map((p) => p.id) }));
}

function fakeTitleItems(groups: readonly Piece[][]): Item[] {
  const out: Item[] = [];
  for (const group of groups) {
    if (group[0].frameId) continue;
    const all = unionOf(group);
    for (const p of group) {
      if (!p.agent || p.h > BOARD_PAGE_LABEL_MAX_HEIGHT) continue;
      if (p.type !== "text" && !isLabelPage(p)) continue;
      // One strip across the top is the board's own title.
      if (p.y <= all.y + 1 && p.w >= all.w * 0.8) continue;
      const under = group.filter((q) => {
        const gap = q.y - bottom(p);
        return (
          q !== p &&
          gap >= 0 &&
          gap <= TITLE_REACH &&
          q.x < right(p) &&
          right(q) > p.x
        );
      });
      if (under.length >= 2) out.push({ ids: [p.id] });
    }
  }
  return out;
}

function listItems(
  groups: readonly Piece[][],
  scene: BoardLayoutScene
): Item[] {
  const linked = new Set(
    scene.arrows.flatMap((a) => [a.start.shapeId, a.end.shapeId])
  );
  const out: Item[] = [];
  for (const group of groups) {
    const byKind = new Map<string, string[]>();
    for (const p of group) {
      const kind = p.shape.refs?.entityType;
      if (!p.agent || p.type !== "entityCard" || linked.has(p.id)) continue;
      if (!kind || NOT_A_KIND.has(kind)) continue;
      byKind.set(kind, [...(byKind.get(kind) ?? []), p.id]);
    }
    for (const ids of byKind.values())
      if (ids.length >= LIST_FROM) out.push({ ids });
  }
  return out;
}

/** Titles and notes with more words than their box has room for (estimated). */
function titleCutItems(pieces: readonly Piece[]): Item[] {
  const cut = (p: Piece): boolean => {
    const { title = "", text = "" } = p.shape;
    if (SECTION_SHAPES.has(p.type))
      return (
        title.length >
        lettersPerLine(p.w - SECTION_TITLE_PADDING * 2, SECTION_TITLE_SIZE)
      );
    // Half a unit of rounding is not a line.
    if (p.type === "sticky") return boardNoteHeight(text, p.w) > p.h + 0.5;
    if (p.type !== "entityCard") return false;
    const lines =
      p.shape.refs?.entityType === "file" && p.h < ONE_LINE_FILE_UNDER
        ? 1
        : CARD_TITLE_LINES;
    const perLine = lettersPerLine(
      p.w - BOARD_CARD_PADDING * 2,
      BOARD_TITLE_SIZE
    );
    return Math.ceil(title.length / perLine) > lines;
  };
  return pieces.filter((p) => p.agent && cut(p)).map((p) => ({ ids: [p.id] }));
}

/**
 * Sections whose pieces stand at clearly different gaps, across or down. A gap
 * is read twice: from the nearest piece in line, and from whatever in the
 * section ends last before it (a wider piece of the same column, a longer
 * row). Two gaps differ when no value between their readings fits both. An
 * arrow needs more room, so a gap beside a linked piece is not compared.
 */
function unevenItems(
  groups: readonly Piece[][],
  byId: ReadonlyMap<string, Piece>,
  scene: BoardLayoutScene
): Item[] {
  const linked = new Set(
    scene.arrows.flatMap((a) => [a.start.shapeId, a.end.shapeId])
  );
  const out: Item[] = [];
  for (const group of groups) {
    const section = group[0].frameId ? byId.get(group[0].frameId) : undefined;
    if (!section || !SECTION_SHAPES.has(section.type)) continue;
    for (const [x, w, y, h] of [
      ["x", "w", "y", "h"],
      ["y", "h", "x", "w"],
    ] as const) {
      const end = (p: Piece) => p[x] + p[w];
      const last = (ps: readonly Piece[]) =>
        ps.reduce((a, b) => (end(b) > end(a) ? b : a));
      let widest: { at: number; id: string } | undefined;
      let narrowest: { at: number; id: string } | undefined;
      for (const q of group) {
        const before = group.filter((p) => p !== q && end(p) <= q[x] + 1);
        const inLine = before.filter(
          (p) => p[y] < q[y] + q[h] && q[y] < p[y] + p[h]
        );
        if (inLine.length === 0) continue;
        const p = last(inLine);
        if (linked.has(p.id) || linked.has(q.id)) continue;
        if (!p.agent && !q.agent) continue;
        const most = q[x] - end(p);
        const least = q[x] - end(last(before));
        if (!widest || least > widest.at) widest = { at: least, id: q.id };
        if (!narrowest || most < narrowest.at)
          narrowest = { at: most, id: q.id };
      }
      if (!widest || !narrowest || widest.at - narrowest.at <= GAP_TOLERANCE)
        continue;
      out.push({
        ids: [narrowest.id, widest.id],
        touch: [section.id, ...group.map((p) => p.id)],
        n: widest.at - narrowest.at,
      });
    }
  }
  return out.sort((a, b) => (b.n ?? 0) - (a.n ?? 0));
}

function almostAlignedItems(groups: readonly Piece[][]): Item[] {
  const out = new Map<string, Item>();
  for (const group of groups) {
    // Letters start inside a text's box: its edge is not what is seen.
    const boxes = group.filter((p) => p.type !== "text");
    for (const [edge, length] of [
      ["x", "w"],
      ["y", "h"],
    ] as const) {
      const owners = new Map<number, Piece[]>();
      for (const p of boxes) {
        const at = round(p[edge]);
        owners.set(at, [...(owners.get(at) ?? []), p]);
      }
      const shared = [...owners].filter(([, own]) => own.length >= 2);
      for (const p of boxes) {
        if (!p.agent || (owners.get(round(p[edge]))?.length ?? 0) >= 2)
          continue;
        const near = shared.find(([at, own]) => {
          const off = Math.abs(p[edge] - at);
          if (off < 3 || off > 16) return false;
          // On the same middle or far edge, it is aligned another way.
          return !own.some(
            (q) =>
              Math.abs(q[edge] + q[length] - p[edge] - p[length]) <= 2 ||
              Math.abs(q[edge] + q[length] / 2 - p[edge] - p[length] / 2) <= 2
          );
        });
        if (near && !out.has(p.id))
          out.set(p.id, { ids: [p.id], n: Math.abs(p[edge] - near[0]) });
      }
    }
  }
  return [...out.values()];
}

const SMALL_WORDS: Record<
  BoardPieceKind,
  { one: string; many: string; lost: string }
> = {
  record: { one: "record card", many: "record cards", lost: "facts drop out" },
  file: {
    one: "picture or file card",
    many: "picture or file cards",
    lost: "the picture shrinks",
  },
  page: { one: "page", many: "pages", lost: "no preview is drawn" },
  view: { one: "view", many: "views", lost: "rows and columns are cut" },
  document: {
    one: "document card",
    many: "document cards",
    lost: "its lines are cut",
  },
  note: { one: "note", many: "notes", lost: "its text is cut" },
};

function tooSmallRules(pieces: Piece[]): Rule[] {
  const byKind = new Map<BoardPieceKind, Item[]>();
  for (const p of pieces) {
    const kind = p.agent ? pieceKind(p.shape) : null;
    if (!kind || isLabelPage(p)) continue;
    const { min } = BOARD_PIECE_SIZES[kind];
    // Half a unit of rounding is not a size.
    if (p.w >= min.w - 0.5 && p.h >= min.h - 0.5) continue;
    byKind.set(kind, [...(byKind.get(kind) ?? []), { ids: [p.id] }]);
  }
  return [...byKind].map(([kind, items]) => ({
    code: "too_small",
    items,
    say: (_, n) => {
      const { min, good } = BOARD_PIECE_SIZES[kind];
      const words = SMALL_WORDS[kind];
      return {
        wrong: `${num(n, `${words.one} is`, `${words.many} are`)} under ${size(min)}, where ${words.lost}.`,
        fix: `Set w and h to ${size(good)} (never under ${size(min)}) with \`update\`, and move what is next to it.`,
      };
    },
  }));
}

// ── The check ───────────────────────────────────────────────────────────────

/** See the file's head. Never throws on a well-formed scene. */
export function checkBoardLayout(
  scene: BoardLayoutScene,
  options: BoardLayoutOptions = {}
): BoardLayoutReport {
  const shapeById = new Map(scene.shapes.map((s) => [s.id, s]));
  /** Is `id` the holder, or anywhere inside it? */
  const inside = (id: string, holder: string): boolean => {
    let at: string | null | undefined = id;
    for (let depth = 0; at && depth < 64; depth++) {
      if (at === holder) return true;
      at = shapeById.get(at)?.parentId;
    }
    return false;
  };
  const turned = (s: Shape): boolean => {
    let at: Shape | undefined = s;
    for (let depth = 0; at && depth < 64; depth++) {
      if (at.rotation) return true;
      at = at.parentId ? shapeById.get(at.parentId) : undefined;
    }
    return false;
  };

  const all = scene.shapes.filter((s) => PIECES.has(s.type));
  const pieces: Piece[] = [];
  for (const s of all) {
    // A text stores no height: the one the place door laid it out with.
    const h =
      s.h ??
      (s.type === "text" && s.w && s.text
        ? boardTextHeight(s.text, s.w, s.style?.size)
        : null);
    if (s.w === null || h === null || s.pageId === null || turned(s)) continue;
    pieces.push({
      shape: s,
      id: s.id,
      type: s.type,
      frameId: s.frameId,
      agent: isAgents(s),
      x: s.x,
      y: s.y,
      w: s.w,
      h,
    });
  }
  const byId = new Map(pieces.map((p) => [p.id, p]));
  const byGroup = new Map<string, Piece[]>();
  for (const p of pieces) {
    const key = p.frameId ?? `page ${p.shape.pageId}`;
    const group = byGroup.get(key);
    if (group) group.push(p);
    else byGroup.set(key, [p]);
  }
  const groups = [...byGroup.values()];

  // ── What is in scope ──
  const { about } = options;
  const named = new Set(about?.shapeIds);
  const inScope = (id: string): boolean => {
    if (!about) return true;
    let at: string | null | undefined = id;
    for (let depth = 0; at && depth < 64; depth++) {
      if (named.has(at)) return true;
      at = shapeById.get(at)?.parentId;
    }
    return false;
  };
  const scoped = [...all, ...scene.arrows].filter((s) => inScope(s.id));
  const judged = scoped.filter(isAgents);
  const notMeasured = judged.filter(
    (s) => shapeById.has(s.id) && !byId.has(s.id)
  ).length;
  const covers: BoardLayoutCovers = {
    scope: about?.scope ?? "board",
    pieces: scoped.length,
    judged: judged.length,
    notMeasured,
  };
  if (judged.length === 0) {
    return {
      status: "nothing_to_check",
      covers,
      say: "No agent placed a piece here, so nothing was checked: this says nothing about the layout.",
    };
  }
  if (notMeasured === judged.length) {
    return {
      status: "unavailable",
      reason:
        "The pieces agents placed here are turned or have no stored size, so their layout could not be measured.",
    };
  }

  // ── Run every rule, worst first ──
  const { free, crossing } = arrowItems(scene, pieces, byId, inside);
  const rules: Rule[] = [
    {
      code: "overlap",
      items: overlapItems(groups),
      say: (items, n) => ({
        wrong: `${n} pieces cover each other, by up to ${round((items[0].n ?? 0) * 100)}% of the smaller one.`,
        fix: `Move them apart ${MOVE}.`,
      }),
    },
    {
      code: "cut_by_section",
      items: cutItems(pieces, byId),
      say: (_, n) => ({
        wrong: `${num(n, "piece passes", "pieces pass")} the edge of the section that holds them and ${n === 1 ? "is" : "are"} cut there.`,
        fix: `Make the section larger (w, h), or move the piece inside it, ${MOVE}.`,
      }),
    },
    {
      code: "bad_arrow",
      items: free,
      say: (_, n) => ({
        wrong: `${num(n, "arrow has", "arrows have")} an end tied to no piece.`,
        fix: "Remove it and place an `arrow` whose `from` and `to` both name a piece.",
      }),
    },
    {
      code: "bad_arrow",
      items: crossing,
      say: (items) => ({
        wrong: `${num(new Set(items.map((i) => i.ids[0])).size, "arrow passes", "arrows pass")} over a piece it does not link.`,
        fix: `Move the piece out of the line ${MOVE}, or put the linked pieces next to each other.`,
      }),
    },
    {
      code: "unreadable",
      items: unreadableItems(groups),
      say: (items) => ({
        wrong: `Seen whole in a ${size(BOARD_SEEN_IN)} window, a card's title is drawn ${(BOARD_TITLE_SIZE * (items[0].n ?? 1)).toFixed(1)} px high; it needs ${BOARD_TITLE_MIN_SIZE}.`,
        fix: "Use fewer pieces, split them into sections, or wrap a long row onto a second line.",
      }),
    },
    {
      code: "no_sections",
      items: looseItems(groups),
      say: (_, n) => ({
        wrong: `${n} pieces are in no section, so the board has no reading order.`,
        fix: "Place 2 to 6 `section`s and put the pieces in them with `arrange`.",
      }),
    },
    {
      code: "fake_title",
      items: fakeTitleItems(groups),
      say: (_, n) => ({
        wrong: `${num(n, "text or HTML strip stands", "text or HTML strips stand")} as a title over pieces that are not inside it.`,
        fix: "Place a `section` with that title, put the pieces in it with `arrange`, and `remove` the strip.",
      }),
    },
    ...tooSmallRules(pieces),
    {
      code: "title_cut",
      items: titleCutItems(pieces),
      say: (_, n) => ({
        wrong: `${num(n, "title or note is", "titles or notes are")} longer than ${n === 1 ? "its box has" : "their boxes have"} room for (an estimate from font sizes), so the end is cut.`,
        fix: "Shorten it, or make its box larger (w, h) with `update`.",
      }),
    },
    {
      code: "list_as_cards",
      items: listItems(groups, scene),
      say: (items) => ({
        wrong: `${Math.max(...items.map((i) => i.ids.length))} records of one kind stand side by side as cards: that is a list.`,
        fix: "Place one list `view` of them and `remove` the cards.",
      }),
    },
    {
      code: "uneven_gaps",
      items: unevenItems(groups, byId, scene),
      say: (items) => ({
        wrong: `The gaps between the pieces of a section differ by up to ${round(items[0].n ?? 0)}.`,
        fix: "Lay the section out again: `arrange` with its id and no `pieces`.",
      }),
    },
    {
      code: "almost_aligned",
      items: almostAlignedItems(groups),
      say: (items, n) => ({
        wrong: `${num(n, "piece is", "pieces are")} just off a line that others share (by ${round(items[0].n ?? 0)}).`,
        fix: `Put it on that line, or clearly away from it, ${MOVE}.`,
      }),
    },
  ];

  const faults: BoardLayoutFault[] = [];
  let elsewhere = 0;
  for (const rule of rules) {
    const here = rule.items.filter((i) => (i.touch ?? i.ids).some(inScope));
    if (here.length < rule.items.length) elsewhere++;
    if (here.length === 0) continue;
    const ids = [...new Set(here.flatMap((i) => i.ids))];
    const first = about
      ? [...ids.filter(inScope), ...ids.filter((id) => !inScope(id))]
      : ids;
    faults.push({
      code: rule.code,
      shapes: first
        .filter((id) => PLAIN_ID.test(id))
        .slice(0, BOARD_LAYOUT_MAX_IDS),
      count: ids.length,
      ...rule.say(here, ids.length),
    });
  }

  const shown = faults.slice(0, BOARD_LAYOUT_MAX_FAULTS);
  while (
    shown.length > 1 &&
    JSON.stringify(shown).length > BOARD_LAYOUT_MAX_CHARS
  )
    shown.pop();
  const more = faults.length - shown.length;

  const where = {
    board: "on the whole board",
    section: "in this section",
    placed: "in what was just placed or changed, and against its neighbours",
  }[covers.scope];
  const looked = `${num(covers.judged - notMeasured, "piece or arrow", "pieces and arrows")} placed by agents ${covers.judged - notMeasured === 1 ? "was" : "were"} checked${notMeasured > 0 ? `; ${notMeasured} could not be measured (turned, or no stored size)` : ""}.`;
  const rest =
    elsewhere > 0
      ? ` The rest of the board has ${num(elsewhere, "fault", "faults")}: synap_read_board names them.`
      : "";
  return {
    status: faults.length > 0 ? "faults" : "ok",
    covers,
    say:
      (faults.length > 0
        ? `${num(faults.length, "layout fault", "layout faults")} ${where}, worst first. `
        : `No layout fault found ${where}. `) +
      looked +
      rest,
    ...(shown.length > 0 ? { faults: shown } : {}),
    ...(more > 0 ? { more } : {}),
    ...(elsewhere > 0 ? { elsewhere } : {}),
  };
}
