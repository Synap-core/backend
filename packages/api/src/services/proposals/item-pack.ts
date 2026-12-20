/**
 * The approval half of an ITEM PACK — one proposal, N independent items
 * (`pod_hygiene/cleanup_pack`, `entity/update_pack`). The model (refs,
 * dispositions, outcomes) is `@synap-core/types/proposals/item-pack`; this is
 * the one loop that applies it:
 *
 *   - an item the reviewer rejected (`data.dispositions[ref]`) is skipped;
 *   - an item a previous, interrupted approve already APPLIED is not run
 *     again (its door would now refuse and overwrite a true record);
 *   - every other item goes through the pack's own `apply` — a throw refuses
 *     THAT item only, never its siblings;
 *   - each outcome is written to `data.outcomes[ref]` as it happens, so a
 *     crash midway leaves a true partial record;
 *   - what an item's apply hands back as `materialized` is written with its
 *     outcome to `data.materialized.byItem[ref]`, so that item's own undo
 *     (`proposals.revertItem`) reads what was done, never a guess.
 */

import {
  db,
  eq,
  drizzleSql,
  proposals,
  ProposalStatus,
  transitionProposal,
} from "@synap/database";
import {
  isItemRejected,
  readItemOutcomes,
  type StoredItemOutcome,
} from "@synap-core/types/proposals/item-pack";

/**
 * Write ONE item's outcome into the pack row, and what its apply materialized
 * when it handed something back. A legacy v1 `outcomes` array is replaced by
 * the keyed object.
 */
async function recordItemOutcome(
  packId: string,
  ref: string,
  stored: StoredItemOutcome,
  materialized?: unknown
): Promise<void> {
  const withOutcome = drizzleSql`jsonb_set(
        COALESCE(${proposals.data}, '{}'::jsonb) || jsonb_build_object(
          'outcomes',
          CASE WHEN jsonb_typeof(${proposals.data}->'outcomes') = 'object'
            THEN ${proposals.data}->'outcomes' ELSE '{}'::jsonb END
        ),
        ARRAY['outcomes', ${ref}::text],
        ${JSON.stringify(stored)}::jsonb,
        true
      )`;
  await db
    .update(proposals)
    .set({
      data:
        materialized === undefined
          ? withOutcome
          : drizzleSql`${withOutcome} || jsonb_build_object(
          'materialized',
          CASE WHEN jsonb_typeof(${proposals.data}->'materialized') = 'object'
            THEN ${proposals.data}->'materialized' ELSE '{}'::jsonb END
          || jsonb_build_object(
            'byItem',
            CASE WHEN jsonb_typeof(${proposals.data}#>'{materialized,byItem}') = 'object'
              THEN ${proposals.data}#>'{materialized,byItem}' ELSE '{}'::jsonb END
            || jsonb_build_object(${ref}::text, ${JSON.stringify(materialized)}::jsonb)
          )
        )`,
    })
    .where(eq(proposals.id, packId));
}

/**
 * Write SEVERAL items' outcomes in ONE statement: a pack whose kept items
 * applied together, in one write (a board change), records them together.
 * Merged into the row's current `data.outcomes` (a legacy array is replaced).
 * `database`: the transaction that holds the row, when one does.
 */
export async function recordItemOutcomes(
  packId: string,
  outcomes: Readonly<Record<string, StoredItemOutcome>>,
  database: Pick<typeof db, "update"> = db
): Promise<void> {
  if (Object.keys(outcomes).length === 0) return;
  await database
    .update(proposals)
    .set({
      data: drizzleSql`COALESCE(${proposals.data}, '{}'::jsonb) || jsonb_build_object(
        'outcomes',
        CASE WHEN jsonb_typeof(${proposals.data}->'outcomes') = 'object'
          THEN ${proposals.data}->'outcomes' ELSE '{}'::jsonb END
        || ${JSON.stringify(outcomes)}::jsonb
      )`,
    })
    .where(eq(proposals.id, packId));
}

/**
 * HOLD a proposal's row (`SELECT ... FOR UPDATE`, in a transaction) for an
 * approval that applies its kept items in ONE write (a board change), from
 * the read of the reviewer's decisions to the flip. `fn` reads the row as it
 * is now (`null`: gone), never as the approval loaded it, and a per-item door
 * (`rejectItem` / `restoreItem`: one pending-only UPDATE) that comes
 * meanwhile waits, then finds the proposal decided. Every write of the row
 * inside `fn` goes through `tx`: another connection's write of it would wait
 * on this very hold. A throw rolls everything back.
 */
export async function withItemDecisionsHeld<R>(
  proposalId: string,
  fn: (
    row: { status: string; data: unknown } | null,
    tx: typeof db
  ) => Promise<R>
): Promise<R> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as typeof db;
    const [row] = await tx
      .select({ status: proposals.status, data: proposals.data })
      .from(proposals)
      .where(eq(proposals.id, proposalId))
      .for("update");
    return fn(row ?? null, tx);
  });
}

/** What one item's apply may hand back. */
export interface ItemApplyResult {
  /** JSON-safe state the item's undo reads back (`data.materialized.byItem[ref]`). */
  materialized?: unknown;
}

/** Apply a pack's items in order; returns each item with its outcome. */
export async function applyItemPack<T extends { ref: string }>(params: {
  packId: string;
  /** The stored `proposals.data` (dispositions and prior outcomes live here). */
  data: unknown;
  items: readonly T[];
  apply: (item: T) => Promise<ItemApplyResult | void>;
}): Promise<Array<{ item: T; outcome: StoredItemOutcome }>> {
  const prior = readItemOutcomes(params.data);
  const results: Array<{ item: T; outcome: StoredItemOutcome }> = [];
  for (const item of params.items) {
    const previous = prior[item.ref];
    if (previous?.outcome === "applied") {
      results.push({ item, outcome: previous });
      continue;
    }
    const at = new Date().toISOString();
    let outcome: StoredItemOutcome;
    let materialized: unknown;
    if (isItemRejected(params.data, item.ref)) {
      outcome = { outcome: "skipped_by_reviewer", at };
    } else {
      try {
        const result = await params.apply(item);
        materialized = result ? result.materialized : undefined;
        outcome = { outcome: "applied", at };
      } catch (err) {
        outcome = {
          outcome: "refused",
          reason: err instanceof Error ? err.message : String(err),
          at,
        };
      }
    }
    await recordItemOutcome(params.packId, item.ref, outcome, materialized);
    results.push({ item, outcome });
  }
  return results;
}

/** True when the pack was already approved (an approve retried): do nothing twice. */
export async function itemPackAlreadyApproved(
  packId: string
): Promise<boolean> {
  const [row] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, packId));
  return row?.status === ProposalStatus.APPROVED;
}

/** Flip the pack APPROVED once its items have run (their outcomes are on the row). */
export async function markItemPackApproved(
  packId: string,
  approverUserId: string
): Promise<void> {
  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: {
      reviewedBy: approverUserId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    },
    where: eq(proposals.id, packId),
  });
}
