/**
 * A needs-you signal as its `needs_you_items` row, and the one write that
 * brings a set of open rows to what a recompute says.
 */
import { db, eq, inArray, needsYouItems } from "@synap/database";
import { NEEDS_YOU_PRIORITIES } from "@synap-core/types/needs-you";
import { isUuid } from "@synap-core/types/property-render";
import type { Signal } from "../needs-you-union.js";
import {
  diffAttentionRows,
  storedId,
  type ComputedAttentionRow,
} from "./diff.js";

/** The columns a signal does not carry itself. */
export interface RowPlacement {
  attentionKey: string;
  userId: string;
  sessionId: string | null;
  workspaceId: string | null;
  projectId: string | null;
  trackId: string | null;
  subjectType: string | null;
  subjectId: string | null;
}

export function toAttentionRow(
  signal: Signal,
  placement: RowPlacement
): ComputedAttentionRow {
  const groupKey = signal.groupKey && storedId(signal.groupKey);
  // Not unique in the table: two live asks of one cause are two rows, as the
  // union draws them, and `distinctKeyOf` counts them as one item.
  const causeKey = signal.causeKey ? storedId(signal.causeKey) : null;
  return {
    ...placement,
    attentionKey: storedId(placement.attentionKey),
    kind: signal.kind,
    groupKey,
    causeKey,
    title: signal.title,
    why: signal.why ?? null,
    action: null,
    // As jsonb gives it back: dates as strings, no undefined.
    // `id` and `groupKey` are in their stored form (`signalIdOfStored`).
    signal: JSON.parse(
      JSON.stringify({ ...signal, id: storedId(signal.id), groupKey })
    ) as Record<string, unknown>,
    needsYouClass:
      signal.needsYouClass ??
      (signal.reviewLater ? "review_later" : "needs_you"),
    priority: signal.priority
      ? NEEDS_YOU_PRIORITIES.indexOf(signal.priority)
      : null,
    occurredAt: signal.occurredAt,
  };
}

/** Insert, update and settle `open` to match `computed`. */
export async function writeAttentionRows(
  open: ReadonlyArray<ComputedAttentionRow>,
  computed: ReadonlyArray<ComputedAttentionRow>,
  factId: string | null
): Promise<void> {
  const diff = diffAttentionRows(open, computed);
  if (diff.insert.length + diff.update.length + diff.settle.length === 0)
    return;
  const now = new Date();
  const openedFactId = isUuid(factId) ? factId : null;
  await db.transaction(async (tx) => {
    for (const row of diff.insert) {
      // A key settled before and owed again reopens its row.
      const reopened = {
        ...row,
        openedFactId,
        settledAt: null,
        settledFactId: null,
        projectedAt: now,
      };
      await tx.insert(needsYouItems).values(reopened).onConflictDoUpdate({
        target: needsYouItems.attentionKey,
        set: reopened,
      });
    }
    for (const row of diff.update) {
      await tx
        .update(needsYouItems)
        .set({ ...row, projectedAt: now })
        .where(eq(needsYouItems.attentionKey, row.attentionKey));
    }
    if (diff.settle.length > 0) {
      await tx
        .update(needsYouItems)
        .set({
          settledAt: now,
          settledFactId: openedFactId,
          projectedAt: now,
        })
        .where(inArray(needsYouItems.attentionKey, diff.settle));
    }
  });
}
