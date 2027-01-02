/**
 * WHERE things go on a board: the ONE layout code. The place door computes an
 * agent's board with it, the app's "Tidy up" and its placers call the same
 * functions. Pure: plain boxes in, plain boxes out, no editor and no records.
 *
 * Order is the caller's: nothing here sorts what it is given, but
 * `inReadingOrder`, which reads an order off a board that has none.
 */

import { BOARD_SPACING } from "./spacing.js";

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
