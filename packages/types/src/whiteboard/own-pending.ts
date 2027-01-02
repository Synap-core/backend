/**
 * An agent's OWN PENDING pieces (founder, 28 Dec 2026): the pieces an agent
 * placed for a person that the person has not kept yet. That agent may move,
 * resize, edit or remove them without a proposal each time; anything else on
 * a board stays a proposal.
 *
 * ONE pure rule, `ownPendingBlockers`, read twice from the board itself:
 *  - by the place door (`placeOnBoard`), to choose between acting at once and
 *    review;
 *  - by `planBoardApply` under the room's lock, on the very records the write
 *    changes. A piece the person kept in between refuses the whole write.
 *
 * What a change TOUCHES is more than what it names: a section carries what it
 * holds, and an arrow follows the piece it is bound to. All of it must be the
 * agent's own and pending, else the call is not covered.
 */

import type { BoardShapeChange } from "./resources.js";
import {
  BOARD_SHAPE_TYPES,
  isPendingPlacement,
  readPlacedBy,
  shapeDescendantIds,
  type BoardPlacedBy,
  type BoardRecord,
} from "./records.js";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Changes to pieces `by` placed and nobody has kept yet. */
export interface OwnPendingChange {
  by: BoardPlacedBy;
  patch?: readonly BoardShapeChange[];
  remove?: readonly string[];
}

/** Why a piece takes a change out of the "own pending" rule. */
export const OWN_PENDING_BLOCK_REASONS = {
  kept: "the person kept it, or it was never pending",
  not_yours: "somebody else placed it",
  repoints: "the change alters what a card or a link shows",
} as const;
export type OwnPendingBlockReason = keyof typeof OWN_PENDING_BLOCK_REASONS;

export interface OwnPendingBlocker {
  shapeId: string;
  reason: OwnPendingBlockReason;
}

/** The same person and the same agent (the proposal it came through aside). */
export function samePlacer(
  a: BoardPlacedBy | null,
  b: BoardPlacedBy | null
): boolean {
  return (
    a !== null &&
    b !== null &&
    a.userId === b.userId &&
    (a.agentUserId ?? null) === (b.agentUserId ?? null)
  );
}

/**
 * Cards whose words come from the record they show: a new title or status on
 * one would make it read as another record, so only their box may change.
 */
const CARD_TYPES: ReadonlySet<unknown> = new Set([
  BOARD_SHAPE_TYPES.entityCard,
  BOARD_SHAPE_TYPES.view,
  BOARD_SHAPE_TYPES.cell,
  BOARD_SHAPE_TYPES.boardCard,
]);
const BOX_PROPS: ReadonlySet<string> = new Set(["w", "h"]);
/** Props of any other shape that point at something (tldraw's own). */
const LINK_PROPS: ReadonlySet<string> = new Set(["url", "assetId"]);

function repoints(shape: Rec, patch: BoardShapeChange): boolean {
  // Marks live in `meta`: the agent-facing patch has none, and one that
  // carries some is never an own-pending change.
  if ("meta" in patch) return true;
  return Object.keys(patch.props ?? {}).some((key) =>
    CARD_TYPES.has(shape.type) ? !BOX_PROPS.has(key) : LINK_PROPS.has(key)
  );
}

/**
 * The pieces that stop `change` from being "my own pending pieces only",
 * judged on `current` (the board's records). Empty = covered. A shape the
 * board does not hold is `planBoardApply`'s refusal, not reported here.
 */
export function ownPendingBlockers(
  current: Record<string, unknown>,
  change: OwnPendingChange
): OwnPendingBlocker[] {
  const blockers = new Map<string, OwnPendingBlockReason>();
  const judge = (id: string) => {
    const shape = current[id];
    if (!isRec(shape) || blockers.has(id)) return;
    if (!isPendingPlacement(shape)) blockers.set(id, "kept");
    // Only an AGENT has pieces of its own waiting to be kept.
    else if (
      !change.by.agentUserId ||
      !samePlacer(readPlacedBy(shape), change.by)
    )
      blockers.set(id, "not_yours");
  };

  const named = [
    ...(change.patch ?? []).map((u) => u.shapeId),
    ...(change.remove ?? []),
  ];
  // What a section holds moves, and goes, with it.
  const touched = new Set(shapeDescendantIds(current, named));
  for (const id of touched) judge(id);
  // An arrow bound to a touched piece is redrawn with it, or loses its end.
  for (const record of Object.values(current)) {
    if (!isRec(record) || record.typeName !== "binding") continue;
    if (typeof record.fromId !== "string") continue;
    if (
      touched.has(record.fromId) ||
      (typeof record.toId === "string" && touched.has(record.toId))
    )
      judge(record.fromId);
  }
  for (const u of change.patch ?? []) {
    const shape = current[u.shapeId];
    if (isRec(shape) && !blockers.has(u.shapeId) && repoints(shape, u))
      blockers.set(u.shapeId, "repoints");
  }
  return [...blockers].map(([shapeId, reason]) => ({ shapeId, reason }));
}

/** The blockers as words: `shape:a (the person kept it, …)`. */
export function describeOwnPendingBlockers(
  blockers: readonly OwnPendingBlocker[]
): string {
  const shown = blockers
    .slice(0, 10)
    .map((b) => `${b.shapeId} (${OWN_PENDING_BLOCK_REASONS[b.reason]})`);
  const more = blockers.length - shown.length;
  return shown.join(", ") + (more > 0 ? `, and ${more} more` : "");
}

// ── Undo ─────────────────────────────────────────────────────────────────────

/** One record an own-pending change wrote: what it was, what it left. */
export interface BoardUndoEntry {
  id: string;
  before: BoardRecord;
  /** null: the change removed the record. */
  after: BoardRecord | null;
}

/** Equal as JSON, whatever the key order (a stored copy reorders its keys). */
export function sameBoardJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameBoardJson(v, b[i]))
    );
  }
  if (!isRec(a) || !isRec(b)) return false;
  const keys = (r: Rec) => Object.keys(r).filter((k) => r[k] !== undefined);
  const ka = keys(a);
  return (
    ka.length === keys(b).length && ka.every((k) => sameBoardJson(a[k], b[k]))
  );
}

/**
 * Which entries can be put back on `current`: a changed record only while it
 * still is what the change left (a piece kept or edited since stays as it
 * is), a removed one only while its id is free and what it hangs on is there.
 * Only a pending shape, or an arrow's end, is ever put back.
 */
export function planBoardRestore(
  current: Record<string, unknown>,
  entries: readonly BoardUndoEntry[]
): { put: BoardRecord[]; left: string[] } {
  const back = new Map<string, BoardRecord>();
  for (const { id, before, after } of entries) {
    const restorable =
      before.id === id &&
      (before.typeName === "binding" ||
        (before.typeName === "shape" &&
          isPendingPlacement(before as { meta?: unknown })));
    const untouched =
      after === null
        ? current[id] === undefined
        : sameBoardJson(current[id], after);
    if (restorable && untouched) back.set(id, before);
  }
  // Drop what would point at nothing, until nothing does.
  for (let changed = true; changed;) {
    changed = false;
    for (const [id, r] of back) {
      const now = current[id];
      // Changed where it is: neither removed nor put in another section.
      if (isRec(now) && now.parentId === r.parentId) continue;
      const refs = r.typeName === "binding" ? [r.fromId, r.toId] : [r.parentId];
      const there = refs.every(
        (ref) =>
          typeof ref === "string" &&
          (current[ref] !== undefined || back.has(ref))
      );
      if (!there) {
        back.delete(id);
        changed = true;
      }
    }
  }
  return {
    put: [...back.values()],
    left: entries.map((e) => e.id).filter((id) => !back.has(id)),
  };
}
