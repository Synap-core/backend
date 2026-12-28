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
 *   - labels: `@synap-core/types/vocabulary`;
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
  type UpdatePackItem,
} from "@synap-core/types/proposals/item-pack";
import {
  humanizeToken,
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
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

/** A value as one short phrase: empty is a dash, long text is cut. */
function shown(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (key === "status" && typeof value === "string") {
    return resolveStatusLabel(value);
  }
  const s =
    typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : JSON.stringify(value);
  return s.length > 60 ? `${s.slice(0, 59)}…` : s;
}

/** "Status: Open → Superseded · Title: A → B": what applying it changes. */
export function updateItemChangeLine(item: UpdatePackItem): string {
  const parts: string[] = [];
  const { patch, before } = item;
  for (const field of ["title", "description"] as const) {
    if (patch[field] !== undefined) {
      parts.push(
        `${humanizeToken(field)}: ${shown(field, before[field])} → ${shown(field, patch[field])}`
      );
    }
  }
  for (const [key, value] of Object.entries(patch.properties ?? {})) {
    parts.push(
      `${humanizeToken(key)}: ${shown(key, before.properties?.[key])} → ${shown(key, value)}`
    );
  }
  for (const key of patch.deleteProperties ?? []) {
    parts.push(
      `${humanizeToken(key)}: ${shown(key, before.properties?.[key])} → —`
    );
  }
  return parts.join(" · ");
}

/** PURE: a stored update pack → its item-by-item review. Never throws. */
export function deriveUpdatePackReview(proposal: {
  status: string;
  data: unknown;
}): CleanupPackReview {
  const { data, status } = proposal;
  const read = readUpdatePackItems(data);
  const dispositions = readItemDispositions(data);
  const outcomes = readItemOutcomes(data);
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
      reasonLine: updateItemChangeLine(it),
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
              heading: resolveObjectNounPlural(groupKind),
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
