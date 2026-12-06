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
 * Race-safe: the item is CLAIMED first — its outcome moves `applied →
 * reverting` (stamped with the claim's instant) in one conditional write — so
 * two undos never both run the handler. Only a handler that SUCCEEDED turns
 * the claim into `reverted`; one that refuses puts `applied` back. A claim
 * whose process died is taken again after REVERT_CLAIM_TTL_MS. Both finishing
 * writes match the claim's own instant, so a stale finisher never overwrites
 * a newer claim. */

import { TRPCError } from "@trpc/server";
import type { SQL } from "drizzle-orm";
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

/** A `reverting` claim older than this is taken again (its process died). */
export const REVERT_CLAIM_TTL_MS = 10 * 60 * 1000;

const outcomeAt = (ref: string) =>
  drizzleSql`${proposals.data} -> 'outcomes' -> ${ref}::text`;

/** Write one item's outcome where `when` (SQL over that outcome) holds. */
async function writeOutcome(
  packId: string,
  ref: string,
  when: SQL,
  next: StoredItemOutcome
): Promise<boolean> {
  const rows = await db
    .update(proposals)
    .set({
      data: drizzleSql`jsonb_set(${proposals.data}, ARRAY['outcomes', ${ref}::text], ${JSON.stringify(next)}::jsonb, false)`,
      updatedAt: new Date(),
    })
    .where(and(eq(proposals.id, packId), when))
    .returning({ id: proposals.id });
  return rows.length > 0;
}

/** SQL: the item is still held by THIS claim. */
const heldBy = (ref: string, claimAt: string) =>
  drizzleSql`${outcomeAt(ref)} ->> 'outcome' = 'reverting' AND ${outcomeAt(ref)} ->> 'at' = ${claimAt}`;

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
  const now = Date.now();
  const prior = readItemOutcomes(proposal.data)[ref];
  if (prior?.outcome === "reverted") {
    throw new TRPCError({
      code: "CONFLICT",
      message: "This item was already undone.",
    });
  }
  const staleClaim =
    prior?.outcome === "reverting" &&
    Date.parse(prior.at) < now - REVERT_CLAIM_TTL_MS;
  if (prior?.outcome === "reverting" && !staleClaim) {
    throw new TRPCError({
      code: "CONFLICT",
      message: "This item is being undone.",
    });
  }
  if (prior?.outcome !== "applied" && !staleClaim) {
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

  // What it reads again if the undo does not happen.
  const appliedAt = prior!.appliedAt ?? prior!.at;
  const applied: StoredItemOutcome = { outcome: "applied", at: appliedAt };
  const claimAt = new Date(now).toISOString();
  const staleBefore = new Date(now - REVERT_CLAIM_TTL_MS).toISOString();
  const claimed = await writeOutcome(
    proposal.id,
    ref,
    drizzleSql`(${outcomeAt(ref)} ->> 'outcome' = 'applied' OR (${outcomeAt(ref)} ->> 'outcome' = 'reverting' AND (${outcomeAt(ref)} ->> 'at')::timestamptz < ${staleBefore}::timestamptz))`,
    { outcome: "reverting", at: claimAt, revertedBy: userId, appliedAt }
  );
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
    await writeOutcome(proposal.id, ref, heldBy(ref, claimAt), applied);
    throw bad(
      `Not undone: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const revertedAt = new Date().toISOString();
  const done = await writeOutcome(proposal.id, ref, heldBy(ref, claimAt), {
    outcome: "reverted",
    at: revertedAt,
    revertedBy: userId,
    appliedAt,
  });
  if (!done) {
    // The undo ran, but this claim had lapsed and another took the item:
    // say so rather than report a record this call could not write.
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The item was undone, but its claim had lapsed: read the pack again.",
    });
  }
  return { proposalId: proposal.id, ref, outcome: "reverted", revertedAt };
}
