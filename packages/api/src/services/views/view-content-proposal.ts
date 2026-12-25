/**
 * The row reads/writes the `view/update` and `view/updateContent` approve
 * executors (`routers/proposals/executors/view.ts`) need, kept OUT of `routers/**` (the
 * access-layer lint forbids raw scoped-table access there, and its allowlist
 * may only shrink). The executor stays the decision; these are its row
 * touches — the same split as `services/trusted-issuers/scope-request-proposal.ts`.
 */

import {
  db,
  eq,
  proposals,
  ProposalStatus,
  views,
  transitionProposal,
} from "@synap/database";

/** The view an approved content update targets — its workspace comes from HERE. */
export async function loadViewContentTarget(
  viewId: string
): Promise<{ id: string; workspaceId: string | null } | undefined> {
  return db.query.views.findFirst({
    where: eq(views.id, viewId),
    columns: { id: true, workspaceId: true },
  });
}

export async function isViewContentProposalApproved(
  proposalId: string
): Promise<boolean> {
  const [row] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  return row?.status === ProposalStatus.APPROVED;
}

/** Marks an undecided view proposal APPROVED by `userId`: a first yes, or one
 * given again after a failure. */
export async function markViewContentProposalApproved(
  proposalId: string,
  userId: string
): Promise<void> {
  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    from: [ProposalStatus.PENDING, ProposalStatus.APPROVAL_FAILED],
    set: {
      reviewedBy: userId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    },
    where: eq(proposals.id, proposalId),
  });
}
