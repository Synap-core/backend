/**
 * What a write to a board does to the records it holds NOW: pure, so the
 * realtime server runs it on the live map (under the room's lock) and a test
 * runs it on a plain object.
 *
 * WHY HERE AND NOT IN THE API. The API reads a board, merges, and writes whole
 * records back; a person's move or text edit made in between is lost, and a
 * child or arrow added in between is left pointing at nothing. The API now
 * sends INTENT (create these, patch these, remove these) and the realtime
 * server decides against the board as it is at the moment of the write.
 *
 *  - create: a record whose id the board already holds is written only when
 *    it is still pending, the same actor placed it and nobody changed it since
 *    (a retry replaces); a shape the person kept, moved, resized or edited is
 *    never reset, it is reported skipped. A binding follows its arrow
 *    (`fromId`): replaced with it, skipped when the arrow is (kept, edited, or
 *    an end re-aimed). A binding to a shape that is neither on the board nor
 *    written with it is skipped.
 *  - patch: merged into the live record. Only props the shape already has,
 *    of the type they have; w/h only where the shape has them; reference
 *    props are never patched; the merged record stays small. With a new
 *    `parentId` the shape goes on top of what that section (or page) holds.
 *  - remove: the shapes, what they hold and the bindings that point at them,
 *    all from the live map.
 *  - own: changes the place door let through because they touch only the
 *    agent's own pending pieces (`own-pending.ts`). Judged AGAIN here, so a
 *    piece the person kept or changed since the door read the board refuses
 *    them all.
 *  - restore: the undo of an `own` change.
 *
 * Every pending piece an agent's write creates or changes is recorded as it is
 * left (`asWritten`); one the person had changed keeps its older record, so it
 * stays protected.
 */

import {
  BOARD_REFERENCE_PROP_KEYS,
  type BoardShapeChange,
} from "./resources.js";
import { indexAbove, isValidIndexKey } from "./fractional-index.js";
import {
  arrowEndsOf,
  asWritten,
  changedByHand,
  describeOwnPendingBlockers,
  isAsWritten,
  ownPendingBlockers,
  planBoardRestore,
  samePlacer,
  type ArrowEnds,
  type BoardUndoEntry,
  type OwnPendingChange,
} from "./own-pending.js";
import {
  BOARD_PLACEMENT_META_KEYS,
  BOARD_SHAPE_TYPES,
  isBoardSection,
  isPendingPlacement,
  readPlacedBy,
  shapeRemovalIds,
  type BoardRecord,
} from "./records.js";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The most a single record may serialize to once patched (chars). */
export const BOARD_RECORD_MAX_CHARS = 100_000;

/**
 * A patch as the realtime server applies it: a `BoardShapeChange` plus `meta`,
 * merged key by key into the shape's meta. Only the place door's own writes
 * carry `meta` (touching a conversation frame's `lastActiveAt`); the
 * agent-facing `BoardShapeUpdateSchema` has no such field.
 */
export type BoardShapePatch = BoardShapeChange & {
  meta?: Record<string, unknown>;
};

export interface BoardApplyOps {
  create?: readonly BoardRecord[];
  patch?: readonly BoardShapePatch[];
  /**
   * Changes that put shapes in another section, before `patch`. Apart on the
   * wire, so a realtime server that does not know them leaves them out.
   */
  move?: readonly BoardShapeChange[];
  /** The patches are an agent's: what it leaves pending is recorded again. */
  byAgent?: boolean;
  /** Shape ids; their children and bindings go with them. */
  remove?: readonly string[];
  /** Patches and removals of `own.by`'s own pending pieces, and nothing else. */
  own?: OwnPendingChange & { move?: readonly BoardShapeChange[] };
  /** Records an `own` change wrote, to put back (undo). */
  restore?: readonly BoardUndoEntry[];
}

export interface BoardApplyPlan {
  /** Records to put whole. */
  put: BoardRecord[];
  /** Record ids to delete (the removal closure). */
  delete: string[];
  /** Created record ids actually written. */
  created: string[];
  /** Created record ids left alone (the board holds them, kept or changed). */
  skipped: string[];
  /** What `own` changed, before and after (present only with `own`). */
  undo?: BoardUndoEntry[];
  /** Record ids `restore` put back, and those it left (only with `restore`). */
  restored?: string[];
  left?: string[];
}

export type BoardApplyFailure =
  "shape_not_found" | "bad_request" | "not_own_pending";

export class BoardApplyError extends Error {
  constructor(
    readonly reason: BoardApplyFailure,
    message: string
  ) {
    super(message);
    this.name = "BoardApplyError";
  }
}

const isPending = (shape: Rec): boolean => isPendingPlacement(shape);

const kindOf = (v: unknown): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v;

/** May a created record replace what the board holds under its id? */
function replaceable(
  current: Record<string, unknown>,
  created: BoardRecord,
  creates: readonly BoardRecord[],
  ends: ArrowEnds
): boolean {
  const existing = current[created.id];
  if (!isRec(existing)) return true;
  const untouched = (shape: Rec, next: Rec) =>
    isPending(shape) &&
    samePlacer(readPlacedBy(shape), readPlacedBy(next)) &&
    !changedByHand(shape, current, ends);
  if (created.typeName === "binding") {
    // A binding carries no marks of its own: its arrow's decide.
    const arrow = current[String(existing.fromId)];
    const next = creates.find((r) => r.id === created.fromId);
    return isRec(arrow) && next !== undefined && untouched(arrow, next);
  }
  if (created.typeName !== "shape") return false; // a page that exists stays
  return existing.typeName === "shape" && untouched(existing, created);
}

function patchRecord(current: Rec, u: BoardShapePatch): BoardRecord {
  const props = isRec(current.props) ? current.props : {};
  const nextProps: Rec = { ...props };
  const set = (key: string, value: unknown) => {
    if (!(key in props)) {
      throw new BoardApplyError(
        "bad_request",
        `Shape ${u.shapeId} has no prop "${key}" to change (change only what the shape already has; read the board for its props).`
      );
    }
    if (
      props[key] !== null &&
      props[key] !== undefined &&
      kindOf(props[key]) !== kindOf(value)
    ) {
      throw new BoardApplyError(
        "bad_request",
        `Shape ${u.shapeId} prop "${key}" is a ${kindOf(props[key])}; got a ${kindOf(value)}.`
      );
    }
    nextProps[key] = value;
  };
  for (const [key, value] of Object.entries(u.props ?? {})) {
    if ((BOARD_REFERENCE_PROP_KEYS as readonly string[]).includes(key)) {
      throw new BoardApplyError(
        "bad_request",
        `Prop "${key}" points at something and cannot be changed: place a new shape instead.`
      );
    }
    if (value === undefined) continue;
    set(key, value);
  }
  if (u.w !== undefined) set("w", u.w);
  if (u.h !== undefined) set("h", u.h);
  const next = {
    ...current,
    ...(u.x !== undefined ? { x: u.x } : {}),
    ...(u.y !== undefined ? { y: u.y } : {}),
    props: nextProps,
    ...(u.meta
      ? { meta: { ...(isRec(current.meta) ? current.meta : {}), ...u.meta } }
      : {}),
  } as unknown as BoardRecord;
  if (JSON.stringify(next).length > BOARD_RECORD_MAX_CHARS) {
    throw new BoardApplyError(
      "bad_request",
      `Shape ${u.shapeId} would grow past ${BOARD_RECORD_MAX_CHARS} characters.`
    );
  }
  return next;
}

/** What may hold a piece, besides the page. */
const isHolder = (type: unknown) =>
  isBoardSection(type) || type === BOARD_SHAPE_TYPES.artboard;

/**
 * Put a shape in the section (or on the page) its patch names, above what is
 * there. Read from the board as it is now, with what this write has already
 * moved and creates: the section may be made by the same call.
 */
function reparenter(
  current: Record<string, unknown>,
  patchedById: ReadonlyMap<string, BoardRecord>,
  creates: readonly BoardRecord[]
): (rec: Rec, u: BoardShapePatch) => Rec {
  const recordOf = (id: string): Rec | undefined => {
    const r =
      patchedById.get(id) ??
      current[id] ??
      creates.find((created) => created.id === id);
    return isRec(r) ? r : undefined;
  };
  const tops = new Map<string, string | undefined>();
  const nextIndexIn = (parentId: string): string => {
    if (!tops.has(parentId)) {
      let top: string | undefined;
      for (const r of [...Object.values(current), ...creates])
        if (
          isRec(r) &&
          r.typeName === "shape" &&
          r.parentId === parentId &&
          isValidIndexKey(r.index) &&
          (top === undefined || r.index > top)
        )
          top = r.index;
      tops.set(parentId, top);
    }
    const index = indexAbove(tops.get(parentId));
    tops.set(parentId, index);
    return index;
  };
  return (rec, u) => {
    const { shapeId, parentId } = u;
    if (parentId === undefined || parentId === rec.parentId) return rec;
    const refuse = (why: string) =>
      new BoardApplyError(
        "bad_request",
        `Shape ${shapeId} cannot go into ${parentId}: ${why}. Nothing was changed.`
      );
    if (u.x === undefined || u.y === undefined)
      throw refuse("its place there (x and y) is missing");
    const holder = recordOf(parentId);
    if (!holder)
      throw new BoardApplyError(
        "shape_not_found",
        `The board holds no section ${parentId} (read the board for its shape ids). Nothing was changed.`
      );
    if (holder.typeName !== "page" && !isHolder(holder.type))
      throw refuse("it is no section");
    let up: Rec | undefined = holder;
    for (let depth = 0; up && depth < 64; depth++) {
      if (up.id === shapeId) throw refuse("it is inside that shape");
      up = typeof up.parentId === "string" ? recordOf(up.parentId) : undefined;
    }
    return { ...rec, parentId, index: nextIndexIn(parentId) };
  };
}

/**
 * Decide what the write does to `current` (the board's records, id → record).
 * Throws `BoardApplyError` (nothing is written) when a patch or removal names
 * a shape the board does not hold, or a patch the shape cannot take.
 */
export function planBoardApply(
  current: Record<string, unknown>,
  ops: BoardApplyOps
): BoardApplyPlan {
  const own = ops.own && {
    ...ops.own,
    patch: [...(ops.own.patch ?? []), ...(ops.own.move ?? [])],
  };
  if (own) {
    const blockers = ownPendingBlockers(current, own);
    if (blockers.length > 0) {
      throw new BoardApplyError(
        "not_own_pending",
        `Not only your own pending pieces any more: ${describeOwnPendingBlockers(blockers)}. Nothing was changed.`
      );
    }
  }
  const patches = [
    ...(own?.patch ?? []),
    ...(ops.move ?? []),
    ...(ops.patch ?? []),
  ];
  const removals = [...(own?.remove ?? []), ...(ops.remove ?? [])];
  const patchedById = new Map<string, BoardRecord>();
  const reparent = reparenter(current, patchedById, ops.create ?? []);
  const created: string[] = [];
  const skipped: string[] = [];

  const missing: string[] = [];
  for (const u of patches) {
    // Two patches of one shape (a change, and its section's growth) add up.
    const rec = patchedById.get(u.shapeId) ?? current[u.shapeId];
    if (!isRec(rec) || rec.typeName !== "shape") {
      missing.push(u.shapeId);
      continue;
    }
    patchedById.set(u.shapeId, patchRecord(reparent(rec, u), u));
  }
  // A piece that leaves a section in this write is not removed with it.
  const afterPatches = { ...current, ...Object.fromEntries(patchedById) };
  const removal = removals.length
    ? shapeRemovalIds(afterPatches, removals)
    : { ids: [], missing: [] as string[] };
  missing.push(...removal.missing);
  if (missing.length > 0) {
    throw new BoardApplyError(
      "shape_not_found",
      `The board holds no shape ${[...new Set(missing)].join(", ")} (read the board for its shape ids). Nothing was changed.`
    );
  }

  const ends = arrowEndsOf(Object.values(current));
  const ownIds = new Set(own?.patch.map((u) => u.shapeId));
  for (const [id, next] of patchedById) {
    const agentLeftIt =
      ownIds.has(id) ||
      (ops.byAgent === true && isAsWritten(current[id], current, ends));
    if (agentLeftIt && isPending(next))
      patchedById.set(id, asWritten(next, ends));
  }

  // A shape that is removed is not also patched.
  const removed = new Set(removal.ids);
  const patched = [...patchedById.values()].filter((r) => !removed.has(r.id));
  const into = patches.find((u) => u.parentId && removed.has(u.parentId));
  if (into) {
    throw new BoardApplyError(
      "bad_request",
      `Shape ${into.shapeId} cannot go into ${into.parentId}, which this call removes. Nothing was changed.`
    );
  }

  const createdRecords: BoardRecord[] = [];
  for (const record of ops.create ?? []) {
    if (replaceable(current, record, ops.create ?? [], ends)) {
      createdRecords.push(record);
      created.push(record.id);
    } else {
      skipped.push(record.id);
    }
  }
  // A skipped shape's children are skipped with it (they share its fate), as
  // are a skipped arrow's bindings (the builder lists a parent and an arrow
  // before what follows them). Nor is a binding written to a shape that will
  // not be there.
  const skippedSet = new Set(skipped);
  const createdIds = new Set(createdRecords.map((r) => r.id));
  const writtenCreates: BoardRecord[] = [];
  for (const r of createdRecords) {
    const follows =
      [r.parentId, r.fromId].some(
        (id) => typeof id === "string" && skippedSet.has(id)
      ) ||
      (typeof r.toId === "string" &&
        (removed.has(r.toId) ||
          (current[r.toId] === undefined &&
            (skippedSet.has(r.toId) || !createdIds.has(r.toId)))));
    if (!follows) {
      writtenCreates.push(r);
      continue;
    }
    skippedSet.add(r.id);
    created.splice(created.indexOf(r.id), 1);
    skipped.push(r.id);
  }

  const createdEnds = arrowEndsOf(writtenCreates);

  // A rewritten arrow keeps only the bindings written with it.
  const written = new Set(writtenCreates.map((r) => r.id));
  const stale = Object.entries(current)
    .filter(
      ([id, r]) =>
        isRec(r) &&
        r.typeName === "binding" &&
        typeof r.fromId === "string" &&
        written.has(r.fromId) &&
        !written.has(id) &&
        !removed.has(id)
    )
    .map(([id]) => id);

  const undo: BoardUndoEntry[] = [];
  if (own) {
    const entry = (id: string, after: BoardRecord | null) =>
      undo.push({ id, before: current[id] as BoardRecord, after });
    for (const id of ownIds)
      if (!removed.has(id)) entry(id, patchedById.get(id) ?? null);
    if (own.remove?.length)
      for (const id of shapeRemovalIds(afterPatches, own.remove).ids)
        entry(id, null);
  }
  const restore = ops.restore
    ? planBoardRestore(current, ops.restore)
    : undefined;

  return {
    put: [
      ...patched,
      ...writtenCreates.map((r) =>
        isPending(r) ? asWritten(r, createdEnds) : r
      ),
      ...(restore?.put ?? []),
    ],
    delete: [...removal.ids, ...stale],
    created,
    skipped,
    ...(own ? { undo } : {}),
    ...(restore
      ? { restored: restore.put.map((r) => r.id), left: restore.left }
      : {}),
  };
}

/** The meta key a created shape's pending mark lives under (re-exported for tests). */
export const PENDING_META_KEY = BOARD_PLACEMENT_META_KEYS.pending;
