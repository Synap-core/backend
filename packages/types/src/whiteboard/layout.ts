/**
 * WHERE things go on a board: the ONE layout code. The place door computes an
 * agent's board with it, the app's "Tidy up" and its placers call the same
 * functions. Pure: plain boxes in, plain boxes out, no editor and no records.
 *
 * Order is the caller's: nothing here sorts what it is given, but
 * `inReadingOrder`, which reads an order off a board that has none.
 */

import {
  BOARD_MAX_COLUMNS,
  BOARD_SEEN_IN,
  BOARD_SPACING,
  BOARD_TITLE_MIN_SIZE,
  BOARD_TITLE_SIZE,
} from "./spacing.js";

export interface PlacementPoint {
  x: number;
  y: number;
}
interface Size {
  w: number;
  h: number;
}
export interface PlacementBox extends PlacementPoint, Size {}

/** Room between a section's edge and what is placed in it. */
export const FRAME_PADDING = 24;

/** Whether two boxes share any area (touching edges do not). */
export const overlaps = (a: PlacementBox, b: PlacementBox): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The box around `boxes`, or null when there are none. */
export function unionBox(boxes: readonly PlacementBox[]): PlacementBox | null {
  if (boxes.length === 0) return null;
  let [x, y, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    x = Math.min(x, b.x);
    y = Math.min(y, b.y);
    right = Math.max(right, b.x + b.w);
    bottom = Math.max(bottom, b.y + b.h);
  }
  return { x, y, w: right - x, h: bottom - y };
}

/**
 * Reading order: rows top to bottom, each left to right. A box whose top is
 * within half the height of its row's top-most box is in that row.
 */
export function inReadingOrder<T>(
  items: readonly T[],
  box: (item: T) => { x: number; y: number; h: number }
): T[] {
  const rows: T[][] = [];
  for (const item of [...items].sort((a, b) => box(a).y - box(b).y)) {
    const row = rows[rows.length - 1];
    const head = row && box(row[0]!);
    if (row && head && box(item).y - head.y < head.h / 2) row.push(item);
    else rows.push([item]);
  }
  return rows.flatMap((row) => row.sort((a, b) => box(a).x - box(b).x));
}

// ── Grids ───────────────────────────────────────────────────────────────────

/** Where each piece goes, in the order given, and the size they take. */
export interface PiecesLayout extends Size {
  at: PlacementPoint[];
}

/** A grid from (0, 0): a column as wide as its widest, a row as tall as its tallest. */
export function gridLayout(
  sizes: readonly Size[],
  columns: number,
  gap: number,
  rowGap: number = gap
): PiecesLayout {
  const widths: number[] = [];
  const heights: number[] = [];
  sizes.forEach((s, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    widths[col] = Math.max(widths[col] ?? 0, s.w);
    heights[row] = Math.max(heights[row] ?? 0, s.h);
  });
  const starts = (lengths: number[], between: number) => {
    let next = 0;
    const at = lengths.map((length) => {
      const start = next;
      next += length + between;
      return start;
    });
    return { at, span: Math.max(0, next - between) };
  };
  const x = starts(widths, gap);
  const y = starts(heights, rowGap);
  return {
    w: x.span,
    h: y.span,
    at: sizes.map((_, i) => ({
      x: x.at[i % columns]!,
      y: y.at[Math.floor(i / columns)]!,
    })),
  };
}

/**
 * "Tidy up": an even grid of `boxes` (in reading order) from their top-left
 * corner. Inside a section (`room`) it stays inside: fewer columns, shifted
 * back in; `room` in the answer is the least size that then holds the grid.
 */
export function tidyLayout(
  boxes: readonly PlacementBox[],
  room?: PlacementBox
): { at: PlacementPoint[]; room?: Size } {
  const gap = BOARD_SPACING.insideGroup;
  let columns = Math.ceil(Math.sqrt(boxes.length));
  if (room) {
    const widest = Math.max(...boxes.map((b) => b.w));
    columns = Math.max(
      1,
      Math.min(columns, Math.floor((room.w - gap) / (widest + gap)))
    );
  }
  const grid = gridLayout(boxes, columns, gap);
  let x = Math.min(...boxes.map((b) => b.x));
  let y = Math.min(...boxes.map((b) => b.y));
  if (room) {
    x = Math.max(room.x + gap, Math.min(x, room.x + room.w - gap - grid.w));
    y = Math.max(room.y + gap, Math.min(y, room.y + room.h - gap - grid.h));
  }
  return {
    at: grid.at.map((p) => ({ x: x + p.x, y: y + p.y })),
    ...(room
      ? {
          room: {
            w: x - room.x + grid.w + gap,
            h: y - room.y + grid.h + gap,
          },
        }
      : {}),
  };
}

// ── Where a placement lands ─────────────────────────────────────────────────

export interface PlacementAnchorInput {
  /** The box of what is placed, laid out around an anchor at (0,0). */
  group: PlacementBox;
  at?: PlacementPoint;
  preferred?: PlacementPoint;
  /** The frame placed into (page box). */
  frame?: PlacementBox;
  /** Page boxes already there: the frame's children, or the board's shapes. */
  occupied: readonly PlacementBox[];
}

export interface PlacementAnchor {
  anchor: PlacementPoint;
  /** The size the frame grows to; absent when it already holds the group. */
  frame?: { w: number; h: number };
}

/**
 * The anchor to lay a group out around.
 *
 *  1. The caller's own point (`at`) wins, whatever it overlaps: a person put it there.
 *  2. Into a frame: the next free spot, at the frame's left edge under what it
 *     already holds. The frame grows (never shrinks) to hold the group.
 *  3. On an empty board: the group is centred on (0,0).
 *  4. Otherwise the suggested point (`preferred`, the pointer), kept only if it
 *     overlaps nothing; else to the right of what the board holds.
 */
export function placementAnchor({
  group,
  at,
  preferred,
  frame,
  occupied,
}: PlacementAnchorInput): PlacementAnchor {
  /** The anchor that puts the group's top-left corner at (x, y). */
  const cornerAt = (x: number, y: number) => ({
    x: x - group.x,
    y: y - group.y,
  });
  const content = unionBox(occupied);

  let anchor: PlacementPoint;
  if (at) {
    anchor = at;
  } else if (frame) {
    anchor = cornerAt(
      frame.x + FRAME_PADDING,
      content
        ? content.y + content.h + BOARD_SPACING.insideGroup
        : frame.y + FRAME_PADDING
    );
  } else if (!content) {
    anchor = cornerAt(-group.w / 2, -group.h / 2);
  } else {
    const there = preferred && {
      x: preferred.x + group.x,
      y: preferred.y + group.y,
      w: group.w,
      h: group.h,
    };
    anchor =
      there && !occupied.some((box) => overlaps(there, box))
        ? preferred
        : cornerAt(
            content.x + content.w + BOARD_SPACING.betweenSections,
            content.y
          );
  }

  if (!frame) return { anchor };
  const w = Math.max(
    frame.w,
    anchor.x + group.x + group.w + FRAME_PADDING - frame.x
  );
  const h = Math.max(
    frame.h,
    anchor.y + group.y + group.h + FRAME_PADDING - frame.y
  );
  return w > frame.w || h > frame.h ? { anchor, frame: { w, h } } : { anchor };
}

// ── A free spot beside a piece ──────────────────────────────────────────────

export type BoardDirection = "left" | "right" | "up" | "down";

/** The unit step of a direction, on the page (y grows downward). */
export const DIRECTION_STEP: Record<BoardDirection, PlacementPoint> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
};

/** Room kept between a new piece and what is already there. */
export const PIECE_GAP = BOARD_SPACING.insideGroup;

/** Room before a column of linked pieces: an arrow and its label are read there. */
export const LINK_COLUMN_GAP = 200;

/** How far the search goes, in steps of the piece's own size, before it leaves the content. */
const MAX_STEPS = 8;

export interface FreeSpotInput {
  /** The box wanted. Kept as it is when nothing is in the way. */
  box: PlacementBox;
  /** Which way the piece grows: it slides across this first, then along it. */
  direction: BoardDirection;
  /** Boxes the piece may not cover. */
  occupied: readonly PlacementBox[];
  /** Frames the person is working in: the piece is wholly in one or wholly out, never cut by its edge. */
  containers?: readonly PlacementBox[];
}

const inside = (box: PlacementBox, outer: PlacementBox) =>
  box.x >= outer.x &&
  box.y >= outer.y &&
  box.x + box.w <= outer.x + outer.w &&
  box.y + box.h <= outer.y + outer.h;

/**
 * Where a piece made beside another lands: the nearest spot that covers
 * nothing. `placementAnchor` answers for a placement that has no neighbour:
 * there the fallback is beside the whole board, here it stays close to where
 * the person is working.
 */
export function freeSpot({
  box,
  direction,
  occupied,
  containers = [],
}: FreeSpotInput): PlacementPoint {
  const step = DIRECTION_STEP[direction];
  const dx = box.w + PIECE_GAP;
  const dy = box.h + PIECE_GAP;
  const free = (at: PlacementBox) =>
    !occupied.some((other) => overlaps(at, other)) &&
    containers.every((outer) => inside(at, outer) || !overlaps(at, outer));

  for (let ahead = 0; ahead <= MAX_STEPS; ahead += 1) {
    for (let turn = 0; turn <= MAX_STEPS * 2; turn += 1) {
      // 0, +1, -1, +2, -2 … across the direction.
      const across = turn % 2 === 0 ? -turn / 2 : (turn + 1) / 2;
      const at = {
        ...box,
        x: box.x + (step.x * ahead + Math.abs(step.y) * across) * dx,
        y: box.y + (step.y * ahead + Math.abs(step.x) * across) * dy,
      };
      if (free(at)) return { x: at.x, y: at.y };
    }
  }

  // Packed: just past everything, the way the piece was growing.
  const all = unionBox([...occupied, ...containers])!;
  return {
    x:
      step.x > 0
        ? all.x + all.w + PIECE_GAP
        : step.x < 0
          ? all.x - box.w - PIECE_GAP
          : box.x,
    y:
      step.y > 0
        ? all.y + all.h + PIECE_GAP
        : step.y < 0
          ? all.y - box.h - PIECE_GAP
          : box.y,
  };
}

// ── An agent's structure: pieces, their order, their links ──────────────────

/** The zoom at which a box is seen whole in the assumed window. */
export const fitZoom = (b: Size): number =>
  Math.min(
    1,
    BOARD_SEEN_IN.w / Math.max(1, b.w),
    BOARD_SEEN_IN.h / Math.max(1, b.h)
  );

/** Is a card's title still readable when `b` is seen whole? */
export const isReadableWhole = (b: Size): boolean =>
  BOARD_TITLE_SIZE * fitZoom(b) >= BOARD_TITLE_MIN_SIZE;

/**
 * The gap between the pieces of one group: wider when an arrow joins two of
 * them, wide enough for its label on one line. `labels`: one per such arrow.
 */
export function linkGap(labels: readonly (string | undefined)[]): number {
  return labels.reduce(
    (gap, label) =>
      Math.max(
        gap,
        // About 12 page units per letter of an `m` label, plus the visible line.
        label
          ? Math.min(
              400,
              Math.max(160, label.length * 12 + BOARD_SPACING.alongArrow)
            )
          : BOARD_SPACING.alongArrow
      ),
    BOARD_SPACING.insideGroup as number
  );
}

/** What is laid out together: the loose pieces of a page, or of one section. */
export interface PiecesToLayOut {
  /** In the agent's order, which is kept. */
  sizes: readonly Size[];
  gap: number;
  /** Pairs (from, to) of indexes in `sizes` an arrow joins. */
  links?: readonly (readonly [number, number])[];
  /** Asked for; else chosen. */
  columns?: number;
  /** The index of the main piece: first, the others beside it. */
  main?: number;
  /** Indexes that are sections: in rows of their own, further apart. */
  sections?: ReadonlySet<number>;
  /** Stay this narrow while the result is still wider than tall. */
  maxWidth?: number;
}

/**
 * The links less those that would close a loop, so every piece has a place
 * before what it points at.
 */
function forwardLinks(
  links: readonly (readonly [number, number])[]
): Map<number, number[]> {
  const next = new Map<number, number[]>();
  const reaches = (from: number, to: number): boolean => {
    const seen = new Set<number>();
    const open = [from];
    for (let at = open.pop(); at !== undefined; at = open.pop()) {
      if (at === to) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      open.push(...(next.get(at) ?? []));
    }
    return false;
  };
  for (const [from, to] of links) {
    if (reaches(to, from)) continue;
    next.set(from, [...(next.get(from) ?? []), to]);
  }
  return next;
}

/** `ids` in their order, but never a piece before one that points at it. */
function inLinkOrder(ids: readonly number[], next: Map<number, number[]>) {
  if (next.size === 0) return [...ids];
  const left = new Set(ids);
  const out: number[] = [];
  while (left.size > 0) {
    const pointedAt = new Set([...left].flatMap((id) => next.get(id) ?? []));
    const id = [...left].find((i) => !pointedAt.has(i)) as number;
    left.delete(id);
    out.push(id);
  }
  return out;
}

/** `ids` by how many arrows lead to them: what points, then what it points at. */
function layersOf(ids: readonly number[], next: Map<number, number[]>) {
  const depth = new Map(ids.map((id) => [id, 0]));
  for (const id of inLinkOrder(ids, next))
    for (const to of next.get(id) ?? [])
      depth.set(to, Math.max(depth.get(to) ?? 0, (depth.get(id) ?? 0) + 1));
  const layers: number[][] = [];
  for (const id of ids) (layers[depth.get(id) ?? 0] ??= []).push(id);
  return layers;
}

/** The pieces each linked piece is joined to, itself included, in `ids` order. */
function linkedGroups(ids: readonly number[], next: Map<number, number[]>) {
  const group = new Map<number, Set<number>>();
  for (const [from, tos] of next)
    for (const to of tos) {
      const joined = new Set([
        ...(group.get(from) ?? [from]),
        ...(group.get(to) ?? [to]),
      ]);
      for (const id of joined) group.set(id, joined);
    }
  return new Map(
    [...group].map(([id, members]) => [id, ids.filter((i) => members.has(i))])
  );
}

/**
 * The row gap at which an arrow from the end of one row to the start of the
 * next passes under the first row and over the second.
 */
function wrapGap(sizes: readonly Size[], columns: number, gap: number): number {
  const w = Math.max(...sizes.map((s) => s.w));
  const h = Math.max(...sizes.map((s) => s.h));
  const step = w + gap;
  return Math.max(
    gap,
    Math.ceil(((h / 2) * (columns - 1) * step) / (step - w / 2) - h)
  );
}

/**
 * The grid that reads best among 1 to `most` columns: wider than tall, then
 * within `maxWidth`, then the largest when seen whole, then the fewest columns.
 */
function bestGrid(
  sizes: readonly Size[],
  gap: number,
  maxWidth: number,
  grid = (columns: number) => gridLayout(sizes, columns, gap),
  most = sizes.length
): PiecesLayout {
  const score = (g: Size) => {
    const box = {
      w: g.w + FRAME_PADDING * 2,
      h: g.h + FRAME_PADDING * 2,
    };
    return [Number(box.w >= box.h), Number(g.w <= maxWidth), fitZoom(box)];
  };
  let best = grid(1);
  for (let columns = 2; columns <= most; columns++) {
    const next = grid(columns);
    const [a, b] = [score(next), score(best)];
    const first = a.findIndex((v, i) => v !== b[i]);
    if (first >= 0 && a[first]! > b[first]!) best = next;
  }
  return best;
}

/**
 * Linked pieces, left to right. A sequence is one row, wrapped when the row
 * is too wide to read whole; a piece that points at several has them in a
 * column to its right, centred on it.
 */
function linkedLayers(
  sizes: readonly Size[],
  layers: readonly number[][],
  gap: number,
  wrap: boolean
): { ids: number[]; lay: PiecesLayout } {
  const ids = layers.flat();
  const own = ids.map((id) => sizes[id]!);
  if (layers.length === ids.length) {
    const row = gridLayout(own, ids.length, gap);
    if (!wrap || isReadableWhole(row)) return { ids, lay: row };
    const wrapped = (columns: number) =>
      gridLayout(own, columns, gap, wrapGap(own, columns, gap));
    return { ids, lay: bestGrid(own, gap, Infinity, wrapped) };
  }
  const columns = layers.map((layer) =>
    gridLayout(
      layer.map((id) => sizes[id]!),
      1,
      gap
    )
  );
  const h = Math.max(...columns.map((c) => c.h));
  const at: PlacementPoint[] = [];
  let x = 0;
  for (const column of columns) {
    const y = (h - column.h) / 2;
    at.push(...column.at.map((p) => ({ x: x + p.x, y: y + p.y })));
    x += column.w + Math.max(gap, LINK_COLUMN_GAP);
  }
  return {
    ids,
    lay: { w: x - Math.max(gap, LINK_COLUMN_GAP), h, at },
  };
}

/**
 * Lay pieces out from their structure, from (0, 0). Nothing covers anything.
 * Linked pieces read left to right; the others fill grids, in order; what
 * follows goes below. With `columns`, one grid of that many holds them all.
 */
export function layoutPieces(pieces: PiecesToLayOut): PiecesLayout {
  const { sizes, gap, columns, main, maxWidth = Infinity } = pieces;
  const isSection = (id: number) => pieces.sections?.has(id) ?? false;
  const next = forwardLinks(pieces.links ?? []);
  const order = sizes.map((_, id) => id);
  if (main !== undefined) {
    order.splice(main, 1);
    const first = order.findIndex((id) => isSection(id) === isSection(main));
    order.splice(first < 0 ? main : Math.min(first, main), 0, main);
  }
  const linked = linkedGroups(order, next);

  /** One grid of unlinked pieces (or, with `columns`, of them all). */
  const run = (ids: readonly number[]): PiecesLayout => {
    const own = ids.map((id) => sizes[id]!);
    const between = ids.some(isSection)
      ? Math.max(gap, BOARD_SPACING.betweenSections)
      : gap;
    if (
      main === undefined ||
      ids[0] !== main ||
      ids.length === 1 ||
      linked.has(main)
    )
      return columns === undefined
        ? bestGrid(own, between, maxWidth)
        : gridLayout(
            own,
            columns,
            between,
            next.size > 0 ? wrapGap(own, columns, between) : between
          );
    const [lead, ...others] = own as [Size, ...Size[]];
    if (columns === 1) return gridLayout(own, 1, between);
    const rest =
      columns === undefined
        ? bestGrid(others, between, maxWidth - lead.w - between)
        : gridLayout(others, columns - 1, between);
    const x = lead.w + between;
    return {
      w: x + rest.w,
      h: Math.max(lead.h, rest.h),
      at: [{ x: 0, y: 0 }, ...rest.at.map((p) => ({ x: x + p.x, y: p.y }))],
    };
  };

  const blocks: Array<{ ids: number[]; lay: PiecesLayout }> = [];
  if (columns !== undefined) {
    const ids = inLinkOrder(order, next);
    blocks.push({ ids, lay: run(ids) });
  } else {
    let open: number[] = [];
    const close = () => {
      if (open.length > 0) blocks.push({ ids: open, lay: run(open) });
      open = [];
    };
    const done = new Set<number>();
    for (const id of order) {
      if (done.has(id)) continue;
      const group = linked.get(id);
      if (group) {
        close();
        for (const member of group) done.add(member);
        blocks.push(
          linkedLayers(
            sizes,
            layersOf(group, next),
            group.some(isSection)
              ? Math.max(gap, BOARD_SPACING.betweenSections)
              : gap,
            !group.some(isSection)
          )
        );
        continue;
      }
      if (open.length > 0 && isSection(open[0]!) !== isSection(id)) close();
      open.push(id);
    }
    close();
  }

  const at: PlacementPoint[] = [];
  let w = 0;
  let h = 0;
  blocks.forEach(({ ids, lay }, i) => {
    if (i > 0)
      h += [...blocks[i - 1]!.ids, ...ids].some(isSection)
        ? Math.max(gap, BOARD_SPACING.betweenSections)
        : gap;
    ids.forEach((id, n) => {
      at[id] = { x: lay.at[n]!.x, y: h + lay.at[n]!.y };
    });
    w = Math.max(w, lay.w);
    h += lay.h;
  });
  return { w, h, at };
}

export interface SectionToFill {
  /** The section on its page, as it is now. */
  section: PlacementBox;
  /**
   * The right and bottom edges of what it holds and keeps where it is, from
   * its corner; null when there is none.
   */
  holds: Size | null;
  /** Take exactly the size that holds the pieces (default: only ever grow). */
  refit?: boolean;
  pieces: Omit<PiecesToLayOut, "maxWidth">;
  /** Boxes beside the section, which it must not grow over. */
  neighbours: readonly PlacementBox[];
}

/**
 * Lay pieces out in a section the board holds: under what it holds, and the
 * section grows. Nobody else's piece moves: when growing would cover a
 * neighbour, they go beside what it holds, or in other columns. `covers`: the
 * neighbours (indexes) it covers all the same, when no way clears them.
 */
export function fillSection({
  section,
  holds,
  refit = false,
  pieces,
  neighbours,
}: SectionToFill): { at: PlacementPoint[]; size: Size; covers: number[] } {
  const gap = BOARD_SPACING.insideGroup;
  const attempt = (columns: number | undefined, beside: boolean) => {
    const lay = layoutPieces({
      ...pieces,
      columns: pieces.columns ?? columns,
      maxWidth: section.w - FRAME_PADDING * 2,
    });
    const from = {
      x: holds && beside ? holds.w + gap : FRAME_PADDING,
      y: holds && !beside ? holds.h + gap : FRAME_PADDING,
    };
    const need = {
      w: from.x + lay.w + FRAME_PADDING,
      h: from.y + lay.h + FRAME_PADDING,
    };
    const size = refit
      ? need
      : { w: Math.max(section.w, need.w), h: Math.max(section.h, need.h) };
    const grown = { ...section, ...size };
    return {
      at: lay.at.map((p) => ({ x: from.x + p.x, y: from.y + p.y })),
      size,
      covers: neighbours.flatMap((n, i) =>
        overlaps(grown, n) && !overlaps(section, n) ? [i] : []
      ),
    };
  };
  const first = attempt(undefined, false);
  if (first.covers.length === 0) return first;
  const ways = [
    undefined,
    ...(pieces.columns === undefined
      ? pieces.sizes.slice(0, BOARD_MAX_COLUMNS).map((_, i) => i + 1)
      : []),
  ];
  for (const columns of ways)
    for (const beside of holds ? [false, true] : [false]) {
      const way = attempt(columns, beside);
      if (way.covers.length === 0) return way;
    }
  return first;
}
