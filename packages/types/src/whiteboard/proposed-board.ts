/**
 * A pending CHANGE of a whiteboard, as its board draws it (plan b24e4f1a,
 * Track 1 slice 1): the shapes a request would change or remove, in the one
 * change-set shape every object's renderer reads (`CellFrameProposedField`,
 * frame contract v9), so a board needs no second model. Pure.
 *
 *   which    `whiteboard/update_shapes` (a patch per shape) and
 *            `whiteboard/delete_shapes` (shape ids). A placement
 *            (`whiteboard/place`) is not one: it has no preview yet, its
 *            shapes appear on the board marked pending (slice 5).
 *   where    the request targets the board's DOCUMENT (`targetId`, read
 *            first by `resolveProposalTargetId`); its payload names the
 *            board's view (`viewId`), the page the board is drawn on.
 *   fields   one per shape, `path` = the shape id (`shape:<id>`): a patch is
 *            `change` with the patch as `after` (`x`, `y`, `w`, `h`,
 *            `props`; `parentId` when it goes into another section, `x` and
 *            `y` then count from there), a removal is `remove`. No `before`: the shape as it is
 *            now is the board's own live record, read by the cell that draws
 *            it (`planBoardApply` against that record), never a copy taken
 *            when the request was filed. Drift is therefore `unknown` here.
 *   several  a board shows ALL the requests waiting on it at once (founder,
 *            15 Dec 2026): every field names its request (`requestId`), and
 *            the state names the one the host's bar decides.
 *   left out each shape is an ITEM the reviewer may leave out (slice 2): its
 *            ref is its path (`proposalItemRefs`), written by the item-pack
 *            doors (`proposals.rejectItem` / `restoreItem`,
 *            `data.dispositions[ref]`). A left-out shape is not drawn
 *            (`proposedBoardState`), and approval applies the others in the
 *            one write (the `whiteboard/*` executors).
 */

import type {
  CellFrameProposed,
  CellFrameProposedField,
} from "../cell-bridge/proposed-input.js";
import { resolveProposalAction } from "../proposals/action.js";
import {
  isItemRejected,
  readItemOutcomes,
  readItemPackRefs,
} from "../proposals/item-pack.js";
import { BoardShapeChangeSchema, type BoardShapeChange } from "./resources.js";

/** The board changes a board draws on itself. */
export const BOARD_CHANGE_ACTIONS = ["update_shapes", "delete_shapes"] as const;
export type BoardChangeAction = (typeof BOARD_CHANGE_ACTIONS)[number];

/** The request fields the reading takes: a stored row or a list row both fit. */
export interface BoardRequestFacts {
  id: string;
  proposalType?: string | null;
  targetType?: string | null;
  /** The stored envelope (`proposals.data`: `{ data, changeType, ... }`). */
  data?: unknown;
  /** The request's own payload, when the reader projected it. */
  request?: { data?: unknown } | null;
}

/** One board change, read from its request. */
export interface BoardChange {
  action: BoardChangeAction;
  /** The board's view: the page it is drawn on. */
  viewId: string;
  /** The board's document: the request's target. */
  documentId: string | null;
  fields: CellFrameProposedField[];
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isBoardKind = (targetType: string | null | undefined): boolean => {
  const t = (targetType ?? "").trim().toLowerCase();
  return t === "whiteboard" || t === "whiteboards";
};

/**
 * The payload that names the board: the projected request, else the stored
 * envelope's inner `data`, else the row's data itself (a flat receipt).
 */
function boardPayloadOf(p: BoardRequestFacts): Rec | null {
  for (const candidate of [
    p.request?.data,
    isRec(p.data) ? p.data.data : undefined,
    p.data,
  ]) {
    if (isRec(candidate) && typeof candidate.viewId === "string")
      return candidate;
  }
  return null;
}

const SHAPE_ID = /^shape:.+/;

/** The patch a shape change carries, as its field's `after`. */
function patchOf(u: BoardShapeChange): Rec | null {
  const after: Rec = {};
  for (const key of ["parentId", "x", "y", "w", "h"] as const) {
    if (u[key] !== undefined) after[key] = u[key];
  }
  if (u.props !== undefined) after.props = u.props;
  return Object.keys(after).length > 0 ? after : null;
}

/**
 * The shape ids a change set names MORE THAN ONCE (each listed once, in order
 * of first repeat). A board change's items are keyed by shape id: two entries
 * for one shape make "leave this one out" ambiguous (which entry?), and
 * `boardChangeItemsOf` keeps only the first, so the second would be silently
 * dropped. The filing door refuses such a change set with these ids.
 */
export function duplicateShapeIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) dup.add(id);
    else seen.add(id);
  }
  return [...dup];
}

/**
 * A board change's shapes, read ONE way for every reader: the approval that
 * applies them (the `whiteboard/*` executors), the per-item doors that check
 * a ref (`proposalItemRefs`), the board that draws them (`boardChangeOf`) and
 * "kept N of M" (`keptOfItems`). So a shape the reviewer can leave out is
 * exactly a shape approval writes, and the reverse.
 *
 *  - a shape is named by its id (`shape:<id>`), and once: a second entry for
 *    the same shape is dropped (the first is the one the board draws, so the
 *    one approval applies);
 *  - a patch that changes nothing (no `x`, `y`, `w`, `h` or `props`) is not
 *    an item: there is nothing to apply or to leave out;
 *  - an entry it cannot read (not a shape id, a patch the door's own schema
 *    refuses, `BoardShapeChangeSchema`) is counted in `unreadable`, never
 *    guessed: approval refuses such a payload rather than apply part of it.
 */
export type BoardChangeItems =
  | { action: "update_shapes"; update: BoardShapeChange[]; unreadable: number }
  | { action: "delete_shapes"; remove: string[]; unreadable: number };

export function boardChangeItemsOf(
  action: "update_shapes",
  payload: unknown
): Extract<BoardChangeItems, { action: "update_shapes" }>;
export function boardChangeItemsOf(
  action: "delete_shapes",
  payload: unknown
): Extract<BoardChangeItems, { action: "delete_shapes" }>;
export function boardChangeItemsOf(
  action: BoardChangeAction,
  payload: unknown
): BoardChangeItems;
export function boardChangeItemsOf(
  action: BoardChangeAction,
  payload: unknown
): BoardChangeItems {
  const p: Rec = isRec(payload) ? payload : {};
  const seen = new Set<string>();
  let unreadable = 0;
  if (action === "update_shapes") {
    const update: BoardShapeChange[] = [];
    for (const raw of Array.isArray(p.update) ? p.update : []) {
      const parsed = BoardShapeChangeSchema.safeParse(raw);
      if (!parsed.success || !SHAPE_ID.test(parsed.data.shapeId)) {
        unreadable++;
        continue;
      }
      const u = parsed.data;
      if (seen.has(u.shapeId) || !patchOf(u)) continue;
      seen.add(u.shapeId);
      update.push(u);
    }
    return { action, update, unreadable };
  }
  const remove: string[] = [];
  for (const id of Array.isArray(p.shapeIds) ? p.shapeIds : []) {
    if (typeof id !== "string" || !SHAPE_ID.test(id) || id.length > 200) {
      unreadable++;
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    remove.push(id);
  }
  return { action, remove, unreadable };
}

/**
 * The board a request changes, or null: the board's view and the action,
 * nothing of the shapes. WHERE a change opens needs no more than this, so a
 * read that carries only these keys of `data` (the review set) still opens it.
 */
export function boardViewIdOf(
  p: BoardRequestFacts
): { viewId: string; action: BoardChangeAction } | null {
  if (!isBoardKind(p.targetType)) return null;
  const action = resolveProposalAction({
    proposalType: p.proposalType ?? "",
    data: p.data,
  });
  if (!(BOARD_CHANGE_ACTIONS as readonly string[]).includes(action))
    return null;
  const payload = boardPayloadOf(p);
  if (!payload) return null;
  const viewId = String(payload.viewId).trim();
  return viewId ? { viewId, action: action as BoardChangeAction } : null;
}

/**
 * The board change a request asks for, or null: not a whiteboard request,
 * not a change a board draws (a placement), or a payload it cannot read
 * (no board, no shape). Its shapes are `boardChangeItemsOf`'s, the reading
 * approval applies.
 */
export function boardChangeOf(p: BoardRequestFacts): BoardChange | null {
  const head = boardViewIdOf(p);
  if (!head) return null;
  const { viewId, action } = head;
  const payload = boardPayloadOf(p)!;
  const documentId =
    typeof payload.documentId === "string" && payload.documentId
      ? payload.documentId
      : null;
  const items = boardChangeItemsOf(action, payload);
  const fields: CellFrameProposedField[] =
    items.action === "update_shapes"
      ? items.update.map((u) => ({
          path: u.shapeId,
          op: "change" as const,
          after: patchOf(u)!,
          drift: "unknown" as const,
          requestId: p.id,
        }))
      : items.remove.map((id) => ({
          path: id,
          op: "remove" as const,
          drift: "unknown" as const,
          requestId: p.id,
        }));
  if (fields.length === 0) return null;
  return {
    action,
    viewId,
    documentId,
    fields,
  };
}

/**
 * The refs a per-item door (`proposals.rejectItem` / `restoreItem`) may write
 * a disposition for, on ANY proposal: a board change's shapes (`shape:<id>`,
 * the paths `boardChangeOf` reads), else an item pack's
 * (`readItemPackRefs`). Empty: the proposal has no item list, and the door
 * leaves the ref unchecked (a composite graph keys its own `$opN` refs).
 * It sits with the board reading because that reading depends on the item
 * pack's model, never the reverse.
 */
export function proposalItemRefs(
  p: Omit<BoardRequestFacts, "id"> & { id?: string }
): string[] {
  const board = boardChangeOf({ ...p, id: p.id ?? "" });
  return board ? board.fields.map((f) => f.path) : readItemPackRefs(p.data);
}

/**
 * "Kept N of M": how many of a decided request's items applied when the
 * reviewer left some out, read from what approval recorded
 * (`data.outcomes[ref]` = `skipped_by_reviewer`). Null when none was left
 * out, or the request has no items (`proposalItemRefs`).
 */
export function keptOfItems(
  p: Omit<BoardRequestFacts, "id"> & { id?: string }
): { kept: number; of: number } | null {
  const refs = proposalItemRefs(p);
  if (refs.length === 0) return null;
  const outcomes = readItemOutcomes(p.data);
  const skipped = refs.filter(
    (ref) => outcomes[ref]?.outcome === "skipped_by_reviewer"
  ).length;
  return skipped > 0 ? { kept: refs.length - skipped, of: refs.length } : null;
}

/** The fields of a request the reviewer has not left out. */
function keptFields(
  p: BoardRequestFacts,
  change: BoardChange
): CellFrameProposedField[] {
  return change.fields.filter((f) => !isItemRejected(p.data, f.path));
}

/**
 * The board as the requests waiting on it would leave it, for the board's
 * cell (`synap:init` `proposed`): the request the host's bar decides
 * (`shown`) first, then every other request waiting on the same board, each
 * field named by its request. A shape a request's reviewer left out is not
 * drawn for that request (it will not change); another request on the same
 * shape still is. Null when the shown request is not a board change: the
 * host keeps its own drawing.
 */
export function proposedBoardState(
  shown: BoardRequestFacts,
  waiting: readonly BoardRequestFacts[] = []
): CellFrameProposed | null {
  const own = boardChangeOf(shown);
  if (!own) return null;
  const fields = keptFields(shown, own);
  for (const other of waiting) {
    if (other.id === shown.id) continue;
    const change = boardChangeOf(other);
    if (change && change.viewId === own.viewId)
      fields.push(...keptFields(other, change));
  }
  return { op: "update", fields, requestId: shown.id };
}
