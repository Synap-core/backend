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
 */

import {
  readObjectLayer,
  type LayerRow as SharedLayerRow,
  type ObjectLayerInput as SharedObjectLayerInput,
  type ObjectLayerValues,
  type ObjectLayerView as SharedObjectLayerView,
} from "@synap-core/types/proposals/readings";
import type { TextChange } from "../../_lib/object/content/document-changes-model";
import { recordValue, type RecordValue } from "./proposal-record-model";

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
