/**
 * A pending request drawn ON the object it creates, changes, moves or removes
 * (wave 7 slice 2, design fe9803a4 §2.4). The rules (rows in the page's
 * order, marks per op, the fold, drift, the read floor, which capture items
 * may be left out) are the ONE model in `@synap-core/types/proposals/readings`
 * (`readObjectLayer`, moved there in slice 6a); `ProposedObject.tsx` only
 * draws them.
 *
 * What stays here is pod admin's own value reader (`recordValue`, which needs
 * its property definitions and formats): the binding below hands it to the
 * model, so every row reads its value the way pod admin's record card does.
 *
 * Also pod admin's own: the change handed to the entity's renderer cell
 * (`proposedFrameState`, frame contract v9): only the fields the request
 * sets, raw, with their befores; drawn by the cell only when it declared the
 * `proposed` input (`ProposedRendered`).
 */

import {
  readObjectLayer,
  type LayerOp,
  type StatusMoveView,
  type TargetRead,
  type LayerRow as SharedLayerRow,
  type ObjectLayerInput as SharedObjectLayerInput,
  type ObjectLayerValues,
  type ObjectLayerView as SharedObjectLayerView,
} from "@synap-core/types/proposals/readings";
import type { TextChange } from "../../_lib/object/content/document-changes-model";
import type {
  CellFrameProposed,
  CellFrameProposedField,
} from "@synap-core/types/cell-bridge";
import { recordValue, type RecordValue } from "./proposal-record-model";
import type { ProposalChangeInput } from "./proposal-review-model";

export {
  UNCHANGED_FIELDS_SHOWN,
  leaveOutRefs,
  leftOutRefs,
  targetReadOf,
  type LayerOp,
  type RowMark,
  type TargetRead,
} from "@synap-core/types/proposals/readings";

export type LayerRow = SharedLayerRow<RecordValue>;
export type ObjectLayerView = SharedObjectLayerView<RecordValue, TextChange>;
export type ObjectLayerInput = SharedObjectLayerInput<RecordValue, TextChange>;

/** Pod admin's reader of one value: the record card's own. */
const RECORD_VALUES: ObjectLayerValues<RecordValue> = {
  read: (renderKind, raw) => recordValue(renderKind, raw),
  wide: (value) =>
    (value?.kind === "text" && value.long) ||
    value?.kind === "code" ||
    value?.kind === "page" ||
    value?.kind === "changes",
};

/** The request's layer on its object, its values read as pod admin reads them. */
export function objectLayerOf(input: ObjectLayerInput): ObjectLayerView {
  return readObjectLayer(input, RECORD_VALUES);
}

/**
 * The pending change as the entity's renderer cell reads it (frame contract
 * v9, `CellFrameInitContext.proposed`): every field the request sets, in the
 * pod's order, raw (the cell reads them by its own property definitions),
 * each with its value now and its drift. `null` = the page keeps its own
 * field list:
 *   - the object is not read as it is now on the viewer's floor (a reader it
 *     refuses sees only what the request sets, design F7; a read in flight
 *     or failed; a decided request, which reads nothing);
 *   - a create (no object to draw yet: its renderer has no id to read).
 * A move carries its status keys (`move`), never its request's own keys.
 */
export function proposedFrameState(input: {
  /** The pod's diff (`review.changes`), raw. */
  changes: readonly ProposalChangeInput[] | null | undefined;
  op: LayerOp;
  move: StatusMoveView | null;
  target: TargetRead | null;
}): CellFrameProposed | null {
  if (input.target?.state !== "entity") return null;
  if (input.op === "create") return null;
  // Where a record is filed, or which document is its body, is not something
  // its own renderer draws: the field list says it.
  if (
    input.changes?.some(
      (c) => c.path === "homeWorkspaceId" || c.path === "documentId"
    )
  )
    return null;
  // A move's diff is its request's own keys (`to`): the move is the change.
  const changes = input.op === "move" ? [] : (input.changes ?? []);
  const fields: CellFrameProposedField[] = changes.map((change) => {
    const op: CellFrameProposedField["op"] =
      input.op === "delete" || change.operation === "delete"
        ? "remove"
        : change.operation === "create" || change.before === undefined
          ? "add"
          : "change";
    return {
      path: change.path,
      op,
      ...(op !== "add" && change.before !== undefined
        ? { before: change.before }
        : {}),
      ...(op !== "remove" && change.after !== undefined
        ? { after: change.after }
        : {}),
      drift: change.drift ?? "unknown",
    };
  });
  return {
    op: input.op,
    fields,
    ...(input.move
      ? {
          move: {
            from: input.move.from?.key ?? null,
            to: input.move.to.key,
            final: input.move.final,
          },
        }
      : {}),
  };
}
