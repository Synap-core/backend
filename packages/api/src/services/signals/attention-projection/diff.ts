/**
 * What a recompute changes in `needs_you_items`. Pure.
 *
 * `open` = the subject's rows not yet settled; `computed` = what the reads say
 * now. A computed row with no open row is an INSERT (the writer reopens a
 * settled one of the same key); an open row the reads no longer return is
 * SETTLED; a row that says the same is UNTOUCHED.
 */
import type { needsYouItems } from "@synap/database";
import { stableStringify } from "../../../utils/stable-stringify.js";

/** A row as the projector computes it: every column it owns. */
export type ComputedAttentionRow = Required<
  Omit<
    typeof needsYouItems.$inferInsert,
    "openedFactId" | "settledAt" | "settledFactId" | "projectedAt"
  >
>;

export interface AttentionRowsDiff {
  insert: ComputedAttentionRow[];
  update: ComputedAttentionRow[];
  /** Attention keys of open rows that disappeared. */
  settle: string[];
  untouched: string[];
}

const COMPARED = [
  "userId",
  "kind",
  "groupKey",
  "causeKey",
  "sessionId",
  "workspaceId",
  "projectId",
  "trackId",
  "subjectType",
  "subjectId",
  "title",
  "why",
  "action",
  "signal",
  "needsYouClass",
  "priority",
  "occurredAt",
] as const satisfies ReadonlyArray<keyof ComputedAttentionRow>;

// jsonb does not keep key order, so JSON columns compare by sorted keys.
const fingerprint = (
  row: Pick<ComputedAttentionRow, (typeof COMPARED)[number]>
) => stableStringify(COMPARED.map((key) => row[key] ?? null));

export function diffAttentionRows(
  open: ReadonlyArray<ComputedAttentionRow>,
  computed: ReadonlyArray<ComputedAttentionRow>
): AttentionRowsDiff {
  const held = new Map(open.map((r) => [r.attentionKey, r]));
  const diff: AttentionRowsDiff = {
    insert: [],
    update: [],
    settle: [],
    untouched: [],
  };
  const seen = new Set<string>();
  for (const row of computed) {
    // One row per key: a repeated label on one session is one item.
    if (seen.has(row.attentionKey)) continue;
    seen.add(row.attentionKey);
    const before = held.get(row.attentionKey);
    if (!before) diff.insert.push(row);
    else if (fingerprint(before) !== fingerprint(row)) diff.update.push(row);
    else diff.untouched.push(row.attentionKey);
  }
  diff.settle = [...held.keys()].filter((key) => !seen.has(key));
  return diff;
}
