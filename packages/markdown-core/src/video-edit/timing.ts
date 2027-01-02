/**
 * Where a moment of a recording is in the finished video, and back. Built once
 * for a set of pieces, then asked many times: a frame, a caption and a drag all
 * ask it, so each answer is a search by halves, whatever the video's length.
 */
import { ms, type Piece, type VideoEdit } from "./model.js";

export interface Source {
  piece: Piece;
  index: number;
  take: string;
  time: number;
}
export interface Timeline {
  total: number;
  /** When each piece starts in the video, in the order of the pieces. */
  starts: readonly number[];
  /** What is shown at a moment of the video. The end shows the last frame. */
  sourceAt: (at: number) => Source;
  /** When a moment of a recording is shown; null when it is cut. */
  shownAt: (take: string, time: number) => number | null;
  /** The same, or the cut it fell in: where the video goes on without it. */
  landsAt: (take: string, time: number, near?: number) => number;
}

/** The last index whose value is at most `x`; -1 when none is. */
export function lastAtMost(values: readonly number[], x: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((values[mid] as number) <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Two cuts closer than this are the same cut. */
const TOUCH = 0.0015;

export function timelineOf(video: Pick<VideoEdit, "pieces">): Timeline {
  const { pieces } = video;
  const starts: number[] = [];
  let total = 0;
  for (const p of pieces) {
    starts.push(ms(total));
    total += p.to - p.from;
  }
  total = ms(total);
  // The pieces of each recording by where they start in it. The same stretch
  // may be kept twice, so several can hold one moment.
  const byTake = new Map<string, { from: number[]; index: number[] }>();
  const order = pieces
    .map((p, index) => ({ p, index }))
    .sort((a, b) => a.p.from - b.p.from || a.index - b.index);
  for (const { p, index } of order) {
    const held = byTake.get(p.take) ?? { from: [], index: [] };
    held.from.push(p.from);
    held.index.push(index);
    byTake.set(p.take, held);
  }
  const start = (i: number) => starts[i] as number;
  const piece = (i: number) => pieces[i] as Piece;

  const sourceAt = (at: number): Source => {
    const t = Math.max(0, Math.min(at, total));
    const index = Math.max(0, lastAtMost(starts, t + 1e-9));
    const p = piece(index);
    return {
      piece: p,
      index,
      take: p.take,
      time: ms(Math.min(p.to, p.from + t - start(index))),
    };
  };
  const shownAt = (take: string, time: number): number | null => {
    const held = byTake.get(take);
    if (!held) return null;
    // Nearly always the first look: pieces of a recording rarely overlap.
    for (let k = lastAtMost(held.from, time + TOUCH); k >= 0; k--) {
      const i = held.index[k] as number;
      const p = piece(i);
      if (time < p.to - 1e-9) return ms(start(i) + Math.max(0, time - p.from));
      if (k > 0 && piece(held.index[k - 1] as number).to <= p.to) break;
    }
    return null;
  };
  const landsAt = (take: string, time: number, near = 0): number => {
    const shown = shownAt(take, time);
    if (shown !== null) return shown;
    const held = byTake.get(take);
    if (!held) return Math.min(near, total);
    const k = lastAtMost(held.from, time + TOUCH);
    if (k < 0) return start(held.index[0] as number);
    const i = held.index[k] as number;
    return ms(start(i) + piece(i).to - piece(i).from);
  };
  return { total, starts, sourceAt, shownAt, landsAt };
}
