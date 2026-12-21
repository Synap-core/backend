/**
 * A board change's shapes as rows the reader can leave out (plan b24e4f1a,
 * Track 1 slice 2). Pure. The shapes are the change's own fields
 * (`boardChangeOf`, one per shape, its path the shape id and the ref the
 * per-item doors take); whether one is left out is the pod's
 * (`isItemRejected` on `data.dispositions`). Only the reader's own request:
 * another request waiting on the board is decided on its own.
 *
 * The host does not know which shape the reader selected in the board's
 * frame (the frame posts no selection), so the shapes are listed: each named
 * by its text when the change sets one, else by its place in the change,
 * with what the change does to it in words (never a colour alone).
 */

import type { CellFrameProposedField } from "@synap-core/types/cell-bridge";
import { isItemRejected } from "@synap-core/types/proposals/item-pack";

export type BoardShapeVerb = "moved" | "resized" | "restyled" | "removed";

export interface BoardShapeRow {
  /** The shape id: the per-item doors' ref. */
  ref: string;
  /** Its place in the change, from 1. */
  n: number;
  /** The text the change gives it, when it sets one. */
  text: string | null;
  verbs: BoardShapeVerb[];
  leftOut: boolean;
}

/** A shape row needs a choice only when the change has more than one shape. */
export const BOARD_SHAPES_MIN = 2;

function verbsOf(field: CellFrameProposedField): BoardShapeVerb[] {
  if (field.op === "remove") return ["removed"];
  const after = (field.after ?? {}) as Record<string, unknown>;
  const verbs: BoardShapeVerb[] = [];
  if ("x" in after || "y" in after) verbs.push("moved");
  if ("w" in after || "h" in after) verbs.push("resized");
  if ("props" in after) verbs.push("restyled");
  return verbs;
}

function textOf(field: CellFrameProposedField): string | null {
  const props = (field.after as { props?: unknown } | undefined)?.props;
  const text =
    props && typeof props === "object"
      ? (props as { text?: unknown }).text
      : undefined;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

/** The rows of one request's shapes, in the change's order. */
export function boardShapeRows(
  fields: readonly CellFrameProposedField[],
  data: unknown
): BoardShapeRow[] {
  return fields.map((field, i) => ({
    ref: field.path,
    n: i + 1,
    text: textOf(field),
    verbs: verbsOf(field),
    leftOut: isItemRejected(data, field.path),
  }));
}
