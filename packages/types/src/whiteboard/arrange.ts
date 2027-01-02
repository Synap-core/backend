/**
 * Arranging what a board already holds: which pieces go in which section, in
 * what order. ONE pure plan, turned into plain changes to shapes
 * (`BoardShapeChange`): the place door governs them as any other change, so
 * only an agent's own pending pieces move at once.
 *
 * A section the board holds is laid out again WHOLE and takes the size its
 * pieces need; nothing outside it moves. A section the same call makes
 * (`ref:<key>`) gets its size from the builder (`buildPlacementRecords`), on
 * the board as the plan leaves it (`boardAfterArranging`).
 */

import {
  fillSection,
  inReadingOrder,
  linkGap,
  type PiecesToLayOut,
  type PlacementBox,
  type PlacementPoint,
} from "./layout.js";
import {
  BoardBuildError,
  boardPlacementContext,
  heldShapeIds,
  isBoardSection,
  pageBox,
  placedShapeId,
  type BoardPlacementContext,
} from "./records.js";
import type {
  BoardArrange,
  BoardResourceRef,
  BoardShapeChange,
} from "./resources.js";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export interface BoardArrangePlan {
  /** The changes, a piece's new parent and place among them. */
  changes: BoardShapeChange[];
  /** The sections of this call that receive pieces. */
  newSections: string[];
  /** Shapes a section grew over, because no way in cleared them. */
  covered: string[];
}

interface Link {
  /** The arrow on the board; absent for one this call makes. */
  arrowId?: string;
  from: string;
  to: string;
  label?: string;
}

/** The arrows with both ends on shapes: the board's, and the call's. */
function linksOf(
  records: Record<string, unknown>,
  resources: readonly BoardResourceRef[]
): Link[] {
  const ends = new Map<string, { start?: string; end?: string }>();
  for (const r of Object.values(records)) {
    if (!isRec(r) || r.typeName !== "binding" || !isRec(r.props)) continue;
    const { terminal } = r.props;
    if (terminal !== "start" && terminal !== "end") continue;
    const arrowId = String(r.fromId);
    ends.set(arrowId, { ...ends.get(arrowId), [terminal]: String(r.toId) });
  }
  const links = [...ends].flatMap(([arrowId, { start, end }]): Link[] => {
    const arrow = records[arrowId];
    if (!start || !end || !isRec(arrow)) return [];
    const text = isRec(arrow.props) ? arrow.props.text : undefined;
    return [
      {
        arrowId,
        from: start,
        to: end,
        ...(typeof text === "string" && text ? { label: text } : {}),
      },
    ];
  });
  for (const r of resources)
    if (r.kind === "arrow")
      links.push({ from: r.from, to: r.to, label: r.label });
  return links;
}

/**
 * What arranging does to `records`. Refused whole (`BoardBuildError`) when it
 * names a shape the board does not hold, a piece twice, no section, or a piece
 * with no stored size (a drawing): it cannot be laid out.
 */
export function planBoardArrange(input: {
  records: Record<string, unknown>;
  arrange: readonly BoardArrange[];
  /** The call's own resources: its sections and its arrows. */
  resources: readonly BoardResourceRef[];
  placementKey: string;
}): BoardArrangePlan {
  const { records, arrange, resources } = input;
  const ctx = boardPlacementContext(records);
  const refuse = (at: string, message: string) =>
    new BoardBuildError(
      "bad_request",
      `${at}: ${message} Nothing was changed.`
    );

  // ── Where each named piece goes ──
  const goingTo = new Map<string, string>();
  const sections = arrange.map(({ section, pieces = [] }, i) => {
    const at = `arrange[${i}]`;
    const made = section.startsWith("ref:")
      ? resources.findIndex(
          (r) => r.kind === "section" && r.ref === section.slice("ref:".length)
        )
      : -1;
    if (
      section.startsWith("ref:")
        ? made < 0
        : !isBoardSection(ctx.shapeType[section])
    )
      throw refuse(at, `${section} names no section.`);
    const id = made < 0 ? section : placedShapeId(input.placementKey, made);
    for (const piece of pieces) {
      if (ctx.shapeType[piece] === undefined)
        throw new BoardBuildError(
          "shape_not_found",
          `The board holds no shape ${piece} (read the board for its shape ids). Nothing was changed.`
        );
      if (ctx.shapeType[piece] === "arrow")
        throw refuse(at, `${piece} is an arrow, which follows its two ends.`);
      if (goingTo.has(piece)) throw refuse(at, `${piece} is listed twice.`);
      for (let up: string | undefined = id; up; up = ctx.parentOf[up])
        if (up === piece) throw refuse(at, `${piece} holds ${id}.`);
      goingTo.set(piece, id);
    }
    const resource = made < 0 ? undefined : resources[made];
    return {
      at,
      id,
      isNew: made >= 0,
      pieces,
      columns:
        arrange[i].columns ??
        (resource?.kind === "section" ? resource.columns : undefined),
    };
  });
  const twice = sections.find(
    (s, i) => sections.findIndex((other) => other.id === s.id) < i
  );
  if (twice) throw refuse(twice.at, `${twice.id} is arranged twice.`);

  // ── Lay each section out ──
  const links = linksOf(records, resources);
  const changes: BoardShapeChange[] = [];
  const covered: string[] = [];
  /** A moved piece's box, from its section's corner. */
  const placed = new Map<string, PlacementBox>();
  const resized = new Map<string, { w: number; h: number }>();
  const boxNow = (id: string): PlacementBox => ({
    ...pageBox(ctx, id),
    ...resized.get(id),
  });
  for (const { at, id, isNew, pieces, columns } of sections) {
    const staying = isNew
      ? []
      : inReadingOrder(
          heldShapeIds(ctx, id).filter((held) => !goingTo.has(held)),
          (held) => pageBox(ctx, held)
        );
    const ids = [...staying, ...pieces];
    if (ids.length === 0) throw refuse(at, `${id} would hold nothing.`);
    const unsized = ids.find((piece) => {
      const { w, h } = pageBox(ctx, piece);
      return w <= 0 || h <= 0;
    });
    if (unsized)
      throw refuse(at, `${unsized} has no stored size, so it has no place.`);
    const own = links.flatMap((l) => {
      const pair = [ids.indexOf(l.from), ids.indexOf(l.to)] as const;
      return pair[0] >= 0 && pair[1] >= 0 && pair[0] !== pair[1]
        ? [{ pair, label: l.label }]
        : [];
    });
    const toLayOut: PiecesToLayOut = {
      sizes: ids.map((piece) => pageBox(ctx, piece)),
      gap: linkGap(own.map((l) => l.label)),
      links: own.map((l) => l.pair),
      columns,
    };
    const beside = isNew
      ? []
      : heldShapeIds(ctx, ctx.parentOf[id]).filter((other) => {
          const { w, h } = pageBox(ctx, other);
          return other !== id && !goingTo.has(other) && w > 0 && h > 0;
        });
    const filled = fillSection({
      section: boxNow(id),
      holds: null,
      refit: true,
      pieces: toLayOut,
      neighbours: beside.map(boxNow),
    });
    covered.push(...filled.covers.map((n) => beside[n]));
    if (!isNew) {
      resized.set(id, filled.size);
      // Named even when its size stays: what it holds is being arranged.
      changes.push({ shapeId: id, ...filled.size });
    }
    const corner = ctx.pagePosition[id] ?? { x: 0, y: 0 };
    ids.forEach((piece, n) => {
      const to = filled.at[n];
      const { x, y, w, h } = pageBox(ctx, piece);
      placed.set(piece, { ...to, w, h });
      if (
        ctx.parentOf[piece] === id &&
        x - corner.x === to.x &&
        y - corner.y === to.y
      )
        return;
      changes.push({ shapeId: piece, parentId: id, ...to });
    });
  }

  // An arrow lies in the section both its ends share, else on the page: left
  // in a section its pieces went out of, it would be cut at that edge.
  const holderOf = (id: string) => goingTo.get(id) ?? ctx.parentOf[id];
  for (const { arrowId, from, to } of links) {
    if (!arrowId || (!goingTo.has(from) && !goingTo.has(to))) continue;
    const shared =
      holderOf(from) === holderOf(to) ? holderOf(from) : ctx.pageId;
    if (shared === ctx.parentOf[arrowId]) continue;
    // Bound at both ends, it is drawn from them: its own corner only has to be
    // a point near by.
    const start = placed.get(from);
    const point: PlacementPoint =
      start && shared !== ctx.pageId
        ? { x: start.x + start.w / 2, y: start.y + start.h / 2 }
        : ctx.pagePosition[arrowId];
    changes.push({ shapeId: arrowId, parentId: shared, ...point });
  }
  return {
    changes,
    newSections: sections.filter((s) => s.isNew).map((s) => s.id),
    covered,
  };
}

/**
 * The board once `changes` are made, as the builder reads it. A piece that
 * goes into a section the same call makes counts from that section's corner.
 */
export function boardAfterArranging(
  records: Record<string, unknown>,
  changes: readonly BoardShapeChange[]
): BoardPlacementContext {
  const after = { ...records };
  for (const { shapeId, parentId, x, y, w, h } of changes) {
    const shape = after[shapeId];
    if (!isRec(shape)) continue;
    after[shapeId] = {
      ...shape,
      ...(parentId !== undefined ? { parentId } : {}),
      ...(x !== undefined ? { x } : {}),
      ...(y !== undefined ? { y } : {}),
      props: {
        ...(isRec(shape.props) ? shape.props : {}),
        ...(w !== undefined ? { w } : {}),
        ...(h !== undefined ? { h } : {}),
      },
    };
  }
  return boardPlacementContext(after);
}

/** The boxes of the pieces `changes` move, where they are now. */
export function boxesBeforeArranging(
  records: Record<string, unknown>,
  changes: readonly BoardShapeChange[]
): PlacementBox[] {
  const ctx = boardPlacementContext(records);
  return changes
    .filter((c) => c.parentId !== undefined)
    .map((c) => pageBox(ctx, c.shapeId));
}
