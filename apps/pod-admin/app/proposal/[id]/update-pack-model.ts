/**
 * An UPDATE PACK (`entity/update_pack`: the items of ONE batch update that
 * needed review) as its owner reviews it on pod admin, item by item. PURE:
 * (the stored proposal) → the SAME review a cleanup pack draws
 * (`CleanupPackReview`), so one component and one per-item mechanic serve
 * every item pack (finding 01d02cdc: a pack's target is its batch id, no
 * entity, so the page drew "This entity couldn't be found").
 *
 * Read from its one door, never re-derived here:
 *   - the items: `readUpdatePackItems` (`@synap-core/types/proposals/item-pack`);
 *   - the reviewer's per-item decisions (`data.dispositions`) and what
 *     applying each did (`data.outcomes`): the item-pack readers;
 *   - what each one changes, in words: the shared field reading
 *     (`fieldsView`, `groupLines`);
 *   - where an item opens: `objectPage`, the one door of `/open`.
 *
 * An update pack offers Apply or Leave out per item: "keep as it is" is a
 * cleanup's (never proposed again), not a change's. Approving applies each
 * kept item on its own; an item edited since it was filed is refused, not
 * overwritten (the executor). Unreadable is not empty: a pack with no item
 * that reads is a FAILED read.
 */

import {
  readItemDispositions,
  readItemOutcomes,
  readUpdatePackItems,
} from "@synap-core/types/proposals/item-pack";
import { fieldsView, groupLines } from "@synap-core/types/proposals/readings";
import { resolveRecordKindPlural } from "@synap-core/types/vocabulary";
import { objectPage } from "../../_lib/object/content/markdown-model";
import type {
  CleanupPackReview,
  CleanupPackRow,
  PackItemDecision,
} from "./cleanup-pack-model";

const APPLIED_STATUSES: ReadonlySet<string> = new Set([
  "approved",
  "auto_approved",
]);

/** An update pack's items take or leave a change; nothing is "kept". */
export const UPDATE_PACK_DECISIONS: readonly PackItemDecision[] = [
  "apply",
  "leave_out",
];

/** PURE: a stored update pack → its item-by-item review. Never throws. */
export function deriveUpdatePackReview(proposal: {
  status: string;
  data: unknown;
}): CleanupPackReview {
  const { data, status } = proposal;
  const read = readUpdatePackItems(data);
  const dispositions = readItemDispositions(data);
  const outcomes = readItemOutcomes(data);
  // What each item changes, before and after: the request's one reading.
  const lines = new Map(
    fieldsView({ proposalType: "update_pack", data }, data)?.records.map(
      (r) => [r.ref, groupLines(r).join(" · ")] as const
    )
  );
  const applied = APPLIED_STATUSES.has(status);

  const rows: CleanupPackRow[] = read.items.map((it) => {
    const d = dispositions[it.ref];
    const decision: PackItemDecision =
      d?.status === "reject" ? "leave_out" : "apply";
    const kind = it.subject.kind ?? "entity";
    return {
      ref: it.ref,
      action: "update_entities",
      subject: { kind, id: it.id, name: it.subject.name ?? "" },
      href: objectPage("entity", it.id),
      reasonLine: lines.get(it.ref) ?? "",
      origin: null,
      facts: [],
      humanOnly: false,
      legacy: false,
      decision,
      outcome: outcomes[it.ref] ?? null,
      // No per-item undo for a field change (`revertItem` is a cleanup's).
      canUndo: false,
      // A field change is not a link.
      link: null,
    };
  });

  // One group: the records' kind when they share one ("Findings").
  const kinds = new Set(rows.map((r) => r.subject.kind));
  const groupKind = kinds.size === 1 ? [...kinds][0]! : "entity";
  const leftOut = rows.filter((r) => r.decision === "leave_out").length;
  return {
    decidable: status === "pending",
    decisions: UPDATE_PACK_DECISIONS,
    applied,
    groups:
      rows.length > 0
        ? [
            {
              action: "update_entities",
              heading: resolveRecordKindPlural(groupKind),
              rows,
            },
          ]
        : [],
    rows,
    total: rows.length,
    leftOut,
    kept: 0,
    willApply: rows.length - leftOut,
    unreadable: read.unreadable,
    readFailed: rows.length === 0,
  };
}
