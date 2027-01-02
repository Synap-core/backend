/**
 * What a person does to a video, one step each: every one takes the video and
 * gives another, so a step is undone by keeping the one before.
 *
 * A change to the pieces goes through `recut`, and only there: what is placed
 * over the video stays on the moment it was placed on, gets shorter when part
 * of its moment is cut, and goes when all of it is. `lostBetween` says what
 * went, for the person to be told.
 */
import {
  MIN_SECONDS,
  ms,
  type Chapter,
  type Framing,
  type Piece,
  type VideoEdit,
  type VideoPart,
} from "./model.js";
import { timelineOf } from "./timing.js";

/** An id this video does not use yet. */
export function freshId(video: VideoEdit, start: string): string {
  const used = new Set(
    [video.takes, video.pieces, video.parts, video.chapters].flatMap((l) =>
      l.map((x) => x.id)
    )
  );
  let n = used.size + 1;
  while (used.has(`${start}${n}`)) n++;
  return `${start}${n}`;
}

const EDGE = 0.05;

/** The same video with other pieces, and what was placed on it still in place. */
export function recut(video: VideoEdit, pieces: readonly Piece[]): VideoEdit {
  const kept = pieces.filter((p) => p.to - p.from >= MIN_SECONDS - 1e-6);
  // A video is never empty: the change that would empty it is not made.
  if (kept.length === 0) return video;
  const next: VideoEdit = { ...video, pieces: kept };
  const was = timelineOf(video);
  const now = timelineOf(next);
  const start = (at: number) => {
    const s = was.sourceAt(at);
    return now.landsAt(s.take, s.time, at);
  };
  // The end of a thing belongs to the moment before it, not to what follows.
  const end = (at: number) => {
    const s = was.sourceAt(Math.max(0, at - 0.002));
    const shown = now.shownAt(s.take, s.time);
    return shown === null
      ? now.landsAt(s.take, s.time, at)
      : Math.min(now.total, shown + 0.002);
  };
  const parts = video.parts.flatMap((p): VideoPart[] => {
    const until = p.at + p.duration;
    if (p.at <= EDGE && until >= was.total - EDGE)
      return [{ ...p, at: 0, duration: now.total }];
    const at = start(p.at);
    // A sound plays whole from its moment; a picture lasts what is left of it.
    const length =
      p.kind === "sound"
        ? Math.min(p.duration, now.total - at)
        : end(until) - at;
    const duration = Math.abs(length - p.duration) < 0.01 ? p.duration : length;
    const { take, time } = was.sourceAt(p.at);
    const held = p.kind !== "sound" || now.shownAt(take, time) !== null;
    return held && duration >= MIN_SECONDS
      ? [{ ...p, at: ms(at), duration: ms(Math.min(duration, now.total - at)) }]
      : [];
  });
  const moved = video.chapters.map((c) => ({ ...c, at: ms(start(c.at)) }));
  // A chapter with nothing left in it starts where the next one does.
  const chapters = moved
    .filter(
      (c, i) =>
        c.at < now.total - MIN_SECONDS &&
        !moved.some((d, j) => j > i && d.at - c.at < MIN_SECONDS)
    )
    .sort((a, b) => a.at - b.at);
  return { ...next, parts, chapters };
}

/** What was placed in `before` and is no longer in `after`. */
export function lostBetween(before: VideoEdit, after: VideoEdit): VideoPart[] {
  const left = new Set(after.parts.map((p) => p.id));
  return before.parts.filter((p) => !left.has(p.id));
}

/** Takes a stretch of a recording out, wherever it is kept. */
export function cutSource(
  video: VideoEdit,
  take: string,
  from: number,
  to: number
): VideoEdit {
  return cutSources(video, take, [{ from, to }]);
}

/** The same for several stretches, in one step. */
export function cutSources(
  video: VideoEdit,
  take: string,
  stretches: readonly { from: number; to: number }[]
): VideoEdit {
  const out = stretches
    .filter((s) => s.to > s.from)
    .map((s) => ({ from: ms(s.from), to: ms(s.to) }))
    .sort((a, b) => a.from - b.from);
  if (out.length === 0) return video;
  let n = 0;
  const first = freshId(video, "p");
  const pieces = video.pieces.flatMap((p): Piece[] => {
    if (p.take !== take) return [p];
    const left: Piece[] = [];
    let from = p.from;
    for (const s of out) {
      if (s.to <= from) continue;
      if (s.from >= p.to) break;
      if (s.from > from) left.push({ ...p, from, to: s.from });
      from = Math.max(from, s.to);
    }
    if (from < p.to) left.push({ ...p, from });
    return left.map((l, i) => (i === 0 ? l : { ...l, id: `${first}-${n++}` }));
  });
  return recut(video, pieces);
}

/** Puts a stretch of a recording back where it was cut from. */
export function restoreSource(
  video: VideoEdit,
  take: string,
  from: number,
  to: number
): VideoEdit {
  const length = video.takes.find((t) => t.id === take)?.duration ?? 0;
  let missing = [{ from: ms(Math.max(0, from)), to: ms(Math.min(length, to)) }];
  for (const p of video.pieces)
    if (p.take === take)
      missing = missing.flatMap((m) =>
        p.to <= m.from || p.from >= m.to
          ? [m]
          : [
              { from: m.from, to: p.from },
              { from: p.to, to: m.to },
            ].filter((x) => x.to > x.from)
      );
  if (!missing.some((m) => m.to > m.from)) return video;
  const pieces = [...video.pieces];
  let n = 0;
  const first = freshId(video, "p");
  const same = (a: number, b: number) => Math.abs(a - b) < 0.0015;
  for (const m of missing.sort((a, b) => a.from - b.from)) {
    const before = pieces.findIndex(
      (p) => p.take === take && same(p.to, m.from)
    );
    const after = pieces.findIndex(
      (p) => p.take === take && same(p.from, m.to)
    );
    if (before >= 0) {
      const b = pieces[before] as Piece;
      const a = pieces[after];
      // Both sides of the cut meet again: one piece, as before it.
      if (a && after === before + 1 && a.framing === b.framing)
        pieces.splice(before, 2, { ...b, to: a.to });
      else pieces[before] = { ...b, to: m.to };
    } else if (after >= 0)
      pieces[after] = { ...(pieces[after] as Piece), from: m.from };
    else {
      let at = -1;
      pieces.forEach((p, i) => {
        if (p.take === take && p.to <= m.from) at = i;
      });
      if (at < 0) {
        const next = pieces.findIndex((p) => p.take === take);
        const rank = video.takes.findIndex((t) => t.id === take);
        at =
          next >= 0
            ? next - 1
            : pieces.reduce(
                (last, p, i) =>
                  video.takes.findIndex((t) => t.id === p.take) < rank
                    ? i
                    : last,
                -1
              );
      }
      pieces.splice(at + 1, 0, { id: `${first}-${n++}`, take, ...m });
    }
  }
  return recut(video, pieces);
}

/** Cuts the piece shown at a moment in two. Nothing is taken out. */
export function splitAt(video: VideoEdit, at: number): VideoEdit {
  const s = timelineOf(video).sourceAt(at);
  if (s.time - s.piece.from < MIN_SECONDS || s.piece.to - s.time < MIN_SECONDS)
    return video;
  const pieces = [...video.pieces];
  pieces.splice(
    s.index,
    1,
    { ...s.piece, to: s.time },
    { ...s.piece, id: freshId(video, "p"), from: s.time }
  );
  return { ...video, pieces };
}

export function removePiece(video: VideoEdit, id: string): VideoEdit {
  return recut(
    video,
    video.pieces.filter((p) => p.id !== id)
  );
}

/** Puts a piece at another rank; what was placed on it goes with it. */
export function movePiece(video: VideoEdit, id: string, to: number): VideoEdit {
  const from = video.pieces.findIndex((p) => p.id === id);
  if (from < 0 || from === to) return video;
  const pieces = [...video.pieces];
  const [piece] = pieces.splice(from, 1);
  if (!piece) return video;
  pieces.splice(Math.max(0, Math.min(pieces.length, to)), 0, piece);
  return recut(video, pieces);
}

/** Moves one edge of a piece to another moment of its recording. */
export function trimPiece(
  video: VideoEdit,
  id: string,
  edge: "from" | "to",
  time: number
): VideoEdit {
  const length = (take: string) =>
    video.takes.find((t) => t.id === take)?.duration ?? 0;
  return recut(
    video,
    video.pieces.map((p) => {
      if (p.id !== id) return p;
      const t = ms(Math.max(0, Math.min(length(p.take), time)));
      return edge === "from"
        ? { ...p, from: Math.min(t, ms(p.to - MIN_SECONDS)) }
        : { ...p, to: Math.max(t, ms(p.from + MIN_SECONDS)) };
    })
  );
}

/** How close one piece is filmed; null = as the rest of the video. */
export function setFraming(
  video: VideoEdit,
  id: string,
  framing: Framing | null
): VideoEdit {
  return {
    ...video,
    pieces: video.pieces.map(({ framing: old, ...p }) =>
      p.id === id
        ? framing === null
          ? p
          : { ...p, framing }
        : old === undefined
          ? p
          : { ...p, framing: old }
    ),
  };
}

/** Kept inside the video, and never too short to be seen. */
export function within<T extends { at: number; duration: number }>(
  total: number,
  part: T
): T {
  const at = ms(Math.max(0, Math.min(part.at, total - MIN_SECONDS)));
  return {
    ...part,
    at,
    duration: ms(Math.max(MIN_SECONDS, Math.min(part.duration, total - at))),
  };
}

/** Adds a part. One music plays at a time where they would meet: the new one. */
export function addPart(video: VideoEdit, part: VideoPart): VideoEdit {
  const p = within(timelineOf(video).total, part);
  const meets = (q: VideoPart) =>
    q.at < p.at + p.duration - 1e-6 && p.at < q.at + q.duration - 1e-6;
  const others =
    p.kind === "music"
      ? video.parts.filter((q) => q.kind !== "music" || !meets(q))
      : video.parts;
  return { ...video, parts: [...others, p] };
}

export function updateParts(
  video: VideoEdit,
  ids: readonly string[],
  change: (part: VideoPart) => VideoPart
): VideoEdit {
  const { total } = timelineOf(video);
  return {
    ...video,
    parts: video.parts.map((p) =>
      ids.includes(p.id) ? within(total, { ...change(p), id: p.id }) : p
    ),
  };
}

export function removeParts(
  video: VideoEdit,
  ids: readonly string[]
): VideoEdit {
  return { ...video, parts: video.parts.filter((p) => !ids.includes(p.id)) };
}

/** Cuts a part in two at a moment; a clip goes on from where it was. */
export function splitPart(video: VideoEdit, id: string, at: number): VideoEdit {
  const p = video.parts.find((q) => q.id === id);
  const first = p ? ms(at - p.at) : 0;
  if (!p || first < MIN_SECONDS || p.duration - first < MIN_SECONDS)
    return video;
  const rest = {
    ...p,
    id: freshId(video, "x"),
    at: ms(at),
    duration: ms(p.duration - first),
    ...("from" in p
      ? { from: ms(p.from + first * ("speed" in p ? p.speed : 1)) }
      : {}),
  } as VideoPart;
  return {
    ...video,
    parts: video.parts.flatMap((q) =>
      q.id === id ? [{ ...q, duration: first }, rest] : [q]
    ),
  };
}

/** Parts that are shown at the same time, on rows that do not overlap. */
export function rowsOf(parts: readonly VideoPart[]): VideoPart[][] {
  const rows: VideoPart[][] = [];
  const ends: number[] = [];
  for (const p of [...parts].sort((a, b) => a.at - b.at)) {
    const free = ends.findIndex((e) => e <= p.at + 1e-6);
    const row = free < 0 ? rows.length : free;
    (rows[row] ??= []).push(p);
    ends[row] = p.at + p.duration;
  }
  return rows;
}

export function addChapter(
  video: VideoEdit,
  at: number,
  title: string
): VideoEdit {
  const { total } = timelineOf(video);
  const t = ms(Math.max(0, Math.min(at, total - MIN_SECONDS)));
  const chapter: Chapter = { id: freshId(video, "c"), at: t, title };
  const rest = video.chapters.filter((c) => Math.abs(c.at - t) >= MIN_SECONDS);
  return {
    ...video,
    chapters: [...rest, chapter].sort((a, b) => a.at - b.at),
  };
}

/** Each chapter with where it ends. What is before the first has no name. */
export function chaptersOf(video: VideoEdit): (Chapter & { end: number })[] {
  const { total } = timelineOf(video);
  return video.chapters.map((c, i) => ({
    ...c,
    end: video.chapters[i + 1]?.at ?? total,
  }));
}
