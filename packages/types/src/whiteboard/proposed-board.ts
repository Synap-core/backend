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
 *            `props`), a removal is `remove`. No `before`: the shape as it is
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
function patchOf(u: Rec): Rec | null {
  const after: Rec = {};
  for (const key of ["x", "y", "w", "h"] as const) {
    if (typeof u[key] === "number" && Number.isFinite(u[key]))
      after[key] = u[key];
  }
  if (isRec(u.props)) after.props = u.props;
  return Object.keys(after).length > 0 ? after : null;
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
 * (no board, no shape). A shape id that is not one (`shape:<id>`) is left
 * out, as the executor leaves it out.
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
  const fields: CellFrameProposedField[] = [];
  const seen = new Set<string>();
  if (action === "update_shapes") {
    for (const u of Array.isArray(payload.update) ? payload.update : []) {
      if (!isRec(u) || typeof u.shapeId !== "string") continue;
      if (!SHAPE_ID.test(u.shapeId) || seen.has(u.shapeId)) continue;
      const after = patchOf(u);
      if (!after) continue;
      seen.add(u.shapeId);
      fields.push({
        path: u.shapeId,
        op: "change",
        after,
        drift: "unknown",
        requestId: p.id,
      });
    }
  } else {
    for (const id of Array.isArray(payload.shapeIds) ? payload.shapeIds : []) {
      if (typeof id !== "string" || !SHAPE_ID.test(id) || seen.has(id))
        continue;
      seen.add(id);
      fields.push({
        path: id,
        op: "remove",
        drift: "unknown",
        requestId: p.id,
      });
    }
  }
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
