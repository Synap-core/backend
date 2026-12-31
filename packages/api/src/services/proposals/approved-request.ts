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
