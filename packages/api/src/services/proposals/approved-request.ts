import { TRPCError } from "@trpc/server";
import { db, personOfOwner, type ApprovedRequest } from "@synap/database";

/**
 * The approved request as its run carries it (`runAsApprovedRequest`): who
 * approved it, whose it is, the space it is in. Whose it is: the person
 * recorded for it when there is one, else the request's own person; an agent
 * stands for its person. A failed read throws.
 */
export async function approvedRequestOf(
  proposal: {
    subjectUserId?: string | null;
    agentUserId?: string | null;
    workspaceId?: string | null;
  },
  approvedBy: string,
  recordedPersonId?: string | null
): Promise<ApprovedRequest> {
  const owner = recordedPersonId ?? proposal.subjectUserId ?? null;
  return {
    approvedBy,
    // An approver is a person, never an agent (`refuseAgentProposalApprover`).
    personId:
      owner === null || owner === approvedBy
        ? owner
        : ((await personOfOwner(db, owner)) ?? null),
    agentUserId: proposal.agentUserId ?? null,
    workspaceId: proposal.workspaceId ?? null,
  };
}

/**
 * Whom an approval starts work as (a run, a session, a goal): the request's
 * own person. An approval lets it start; it never lends the approver.
 */
export async function personOfApprovedRequest(
  proposal: Parameters<typeof approvedRequestOf>[0],
  approvedBy: string
): Promise<string> {
  const { personId } = await approvedRequestOf(proposal, approvedBy);
  if (personId) return personId;
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      "This request does not say whose it is, so nothing was started. Ask again.",
  });
}
