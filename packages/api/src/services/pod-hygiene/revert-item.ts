/**
 * Undo ONE applied item of an approved cleanup pack (cleanup pack v3): the
 * item's handler `revert`s it from what its apply recorded
 * (`data.materialized.byItem[ref]`). The pack stays approved; the item's
 * outcome becomes `reverted`, and the don't-nag rule keeps it for its kind's
 * KEEP_DAYS.
 *
 * The authority half (a human reviewer of the pack, never an agent) is the
 * door's: tRPC `proposals.revertItem` and Hub `POST
 * /proposals/:id/items/:ref/revert`. This is the act.
 *
 * Race-safe: the item is CLAIMED first (its outcome moves `applied →
 * reverted` in one conditional write), so two undos never both run the
 * handler; a handler that refuses puts the claim back.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  drizzleSql,
  proposals,
  ProposalStatus,
} from "@synap/database";
import {
  readPackItems,
  type CleanupPackAction,
  type CleanupPackItemOf,
} from "@synap-core/types/pod-hygiene";
import {
  readItemMaterialized,
  readItemOutcomes,
  type StoredItemOutcome,
} from "@synap-core/types/proposals/item-pack";
import { getCleanupAction } from "./actions/index.js";

export interface RevertPackItemInput {
  proposal: {
    id: string;
    status: string;
    targetType: string;
    proposalType: string;
    subjectUserId: string | null;
    data: unknown;
  };
  ref: string;
  /** The person undoing it. */
  userId: string;
}

export interface RevertPackItemResult {
  proposalId: string;
  ref: string;
  outcome: "reverted";
  revertedAt: string;
}

const bad = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });

/** Write one item's outcome, only while it still reads `expect`. */
async function swapOutcome(
  packId: string,
  ref: string,
  expect: StoredItemOutcome["outcome"],
  next: StoredItemOutcome
): Promise<boolean> {
  const rows = await db
    .update(proposals)
    .set({
      data: drizzleSql`jsonb_set(${proposals.data}, ARRAY['outcomes', ${ref}::text], ${JSON.stringify(next)}::jsonb, false)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(proposals.id, packId),
        drizzleSql`${proposals.data} -> 'outcomes' -> ${ref}::text ->> 'outcome' = ${expect}`
      )
    )
    .returning({ id: proposals.id });
  return rows.length > 0;
}

export async function revertCleanupPackItem(
  input: RevertPackItemInput
): Promise<RevertPackItemResult> {
  const { proposal, ref, userId } = input;
  if (
    proposal.targetType !== "pod_hygiene" ||
    proposal.proposalType !== "cleanup_pack"
  ) {
    throw bad("Only an item of a cleanup pack can be undone on its own.");
  }
  if (
    proposal.status !== ProposalStatus.APPROVED &&
    proposal.status !== ProposalStatus.AUTO_APPROVED
  ) {
    throw bad(`This pack was not applied (status: ${proposal.status}).`);
  }
  const item = readPackItems(proposal.data).items.find((i) => i.ref === ref);
  if (!item) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This pack has no such item.",
    });
  }
  const prior = readItemOutcomes(proposal.data)[ref];
  if (prior?.outcome === "reverted") {
    throw new TRPCError({
      code: "CONFLICT",
      message: "This item was already undone.",
    });
  }
  if (prior?.outcome !== "applied") {
    throw bad("This item was not applied, so there is nothing to undo.");
  }
  const handler = getCleanupAction(item.action);
  if (!handler?.revert || !item.item) {
    throw bad("This item cannot be undone.");
  }
  const owner =
    proposal.subjectUserId ??
    ((proposal.data as { sourceId?: unknown } | null)?.sourceId as
      string | undefined);
  if (!owner) throw bad("This pack has no owner.");

  const revertedAt = new Date().toISOString();
  const claimed = await swapOutcome(proposal.id, ref, "applied", {
    outcome: "reverted",
    at: revertedAt,
    revertedBy: userId,
    appliedAt: prior.at,
  });
  if (!claimed) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "This item is being undone, or was already.",
    });
  }
  try {
    await handler.revert(
      item.item as unknown as CleanupPackItemOf<CleanupPackAction>,
      readItemMaterialized(proposal.data, ref),
      { approverUserId: userId, ownerUserId: owner, packId: proposal.id }
    );
  } catch (err) {
    // The undo did not happen: the item reads applied again.
    await swapOutcome(proposal.id, ref, "reverted", prior);
    throw bad(
      `Not undone: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  return { proposalId: proposal.id, ref, outcome: "reverted", revertedAt };
}
