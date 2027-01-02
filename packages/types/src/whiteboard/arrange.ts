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

import { planBoardApply } from "./apply.js";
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
  growHolders,
  heldShapeIds,
  isBoardSection,
  pageBox,
  placedShapeId,
  shapeDepth,
  shapeRemovalIds,
  type BoardPlacementContext,
} from "./records.js";
import type {
  BoardArrange,
  BoardResourceRef,
  BoardShapeChange,
  BoardShapeUpdate,
} from "./resources.js";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export interface BoardArrangePlan {
  /** The call's `update` and the arranging, one change per shape. */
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
 *
 * `update` and `remove` are the call's own, made in the same write: pieces are
 * measured as they leave them, and each shape has ONE change, the call's
 * `update` included (where it lies is then the layout's word).
 */
export function planBoardArrange(input: {
  records: Record<string, unknown>;
  arrange: readonly BoardArrange[];
  /** The call's own resources: its sections and its arrows. */
  resources: readonly BoardResourceRef[];
  placementKey: string;
  update?: readonly BoardShapeUpdate[];
  remove?: readonly string[];
}): BoardArrangePlan {
  const { arrange, resources, update = [], remove = [] } = input;
  const before = planBoardApply(input.records, { patch: update, remove });
  const records: Record<string, unknown> = { ...input.records };
  for (const id of before.delete) delete records[id];
  for (const record of before.put) records[record.id] = record;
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
  /** What holds a shape once all is arranged. */
  const holderOf = (id: string): string | undefined =>
    goingTo.get(id) ?? ctx.parentOf[id];
  for (const { at, id } of sections) {
    let up = holderOf(id);
    for (let depth = 0; up !== undefined && depth < 64; depth++) {
      if (up === id)
        throw refuse(at, `${id} holds the section it would go in.`);
      up = holderOf(up);
    }
  }

  // ── Lay each section out, the innermost first: its size is then known ──
  const links = linksOf(records, resources);
  const changes = new Map<string, BoardShapeChange>(
    update.map((u) => [u.shapeId, u])
  );
  const change = (next: BoardShapeChange) =>
    changes.set(next.shapeId, { ...changes.get(next.shapeId), ...next });
  const covered: string[] = [];
  /** A moved piece's box, from its section's corner. */
  const placed = new Map<string, PlacementBox>();
  const resized = new Map<string, { w: number; h: number }>();
  const boxNow = (id: string): PlacementBox => ({
    ...pageBox(ctx, id),
    ...resized.get(id),
  });
  const laidOut = new Set(sections.map((s) => s.id));
  /** What stays next to a shape; nothing when that is laid out again too. */
  const beside = (id: string) => {
    const holder = holderOf(id);
    if (holder === undefined || laidOut.has(holder)) return [];
    return heldShapeIds(ctx, holder).filter((other) => {
      const { w, h } = pageBox(ctx, other);
      return other !== id && !goingTo.has(other) && w > 0 && h > 0;
    });
  };
  const innermostFirst = [...sections].sort(
    (a, b) => shapeDepth(b.id, holderOf) - shapeDepth(a.id, holderOf)
  );
  for (const { at, id, isNew, pieces, columns } of innermostFirst) {
    const staying = isNew
      ? []
      : inReadingOrder(
          heldShapeIds(ctx, id).filter((held) => !goingTo.has(held)),
          (held) => pageBox(ctx, held)
        );
    const ids = [...staying, ...pieces];
    if (ids.length === 0) throw refuse(at, `${id} would hold nothing.`);
    const unsized = ids.find((piece) => {
      const { w, h } = boxNow(piece);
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
      sizes: ids.map(boxNow),
      gap: linkGap(own.map((l) => l.label)),
      links: own.map((l) => l.pair),
      columns,
    };
    const next = isNew ? [] : beside(id);
    const filled = fillSection({
      section: boxNow(id),
      holds: null,
      refit: true,
      pieces: toLayOut,
      neighbours: next.map(boxNow),
    });
    covered.push(...filled.covers.map((n) => next[n]));
    if (!isNew) {
      resized.set(id, filled.size);
      covered.push(
        ...growHolders({
          ctx,
          sectionId: id,
          sizes: resized,
          // One that is laid out again takes its size from that.
          holderOf: (inner) => {
            const holder = holderOf(inner);
            return holder !== undefined && laidOut.has(holder)
              ? undefined
              : holder;
          },
          beside,
        })
      );
    }
    const corner = ctx.pagePosition[id] ?? { x: 0, y: 0 };
    ids.forEach((piece, n) => {
      const to = filled.at[n];
      const { x, y, w, h } = boxNow(piece);
      placed.set(piece, { ...to, w, h });
      if (
        ctx.parentOf[piece] === id &&
        x - corner.x === to.x &&
        y - corner.y === to.y
      )
        return;
      change({ shapeId: piece, parentId: id, ...to });
    });
  }

  // An arranged section is named even when its size stays: what it holds is
  // being arranged.
  for (const [shapeId, size] of resized) change({ shapeId, ...size });

  // An arrow lies in the section both its ends share, else on the page: left
  // in a section its pieces went out of, it would be cut at that edge.
  for (const { arrowId, from, to } of links) {
    if (!arrowId || (!goingTo.has(from) && !goingTo.has(to))) continue;
    const holder = holderOf(from);
    const shared =
      holder !== undefined && holder === holderOf(to) ? holder : ctx.pageId;
    if (shared === ctx.parentOf[arrowId]) continue;
    // Bound at both ends, it is drawn from them: its own corner only has to be
    // a point near by.
    const start = placed.get(from);
    const point: PlacementPoint =
      start && shared !== ctx.pageId
        ? { x: start.x + start.w / 2, y: start.y + start.h / 2 }
        : ctx.pagePosition[arrowId];
    change({ shapeId: arrowId, parentId: shared, ...point });
  }
  return {
    // What holds a shape goes in its place before the shape does, so no piece
    // is ever put in a section it still holds.
    changes: [...changes.values()].sort(
      (a, b) =>
        shapeDepth(a.shapeId, holderOf) - shapeDepth(b.shapeId, holderOf)
    ),
    newSections: sections.filter((s) => s.isNew).map((s) => s.id),
    covered: [...new Set(covered)],
  };
}

/**
 * The board once `changes` are made and `removed` are gone, as the builder
 * reads it. A piece that goes into a section the same call makes counts from
 * that section's corner.
 */
export function boardAfterArranging(
  records: Record<string, unknown>,
  changes: readonly BoardShapeChange[],
  removed: readonly string[] = []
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
  for (const id of shapeRemovalIds(after, removed).ids) delete after[id];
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
