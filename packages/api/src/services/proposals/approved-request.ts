import { TRPCError } from "@trpc/server";
import { assertWorkspaceWrite } from "../../utils/workspace-write-access.js";
import {
  db,
  getWorkspaceMembership,
  ownsSpace,
  personOfOwner,
  type ApprovedRequest,
} from "@synap/database";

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

/** An approval that would start something for nobody: the approver is never the default. */
export function requestOfNobody(): TRPCError {
  return new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      "This request does not say whose it is, so nothing was started. Ask again.",
  });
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
  throw requestOfNobody();
}

/**
 * {@link personOfApprovedRequest}, who is still in the request's space. Whether
 * they could do it alone is not asked: a right they lack there is what the
 * approval gives.
 */
export async function personInRequestSpace(
  proposal: Parameters<typeof approvedRequestOf>[0],
  approvedBy: string
): Promise<string> {
  const personId = await personOfApprovedRequest(proposal, approvedBy);
  const { workspaceId } = proposal;
  if (personId === approvedBy || !workspaceId) return personId;
  if (
    (await getWorkspaceMembership(db, workspaceId, personId)) ||
    (await ownsSpace(db, workspaceId, personId))
  ) {
    return personId;
  }
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      "The person this request is for is not in this space, so nothing was started.",
  });
}

/**
 * {@link personOfApprovedRequest}, who may start a RUN in the request's space:
 * a run does what its person may do, so their own right is asked.
 */
export async function personStartingRequest(
  proposal: Parameters<typeof approvedRequestOf>[0],
  approvedBy: string
): Promise<string> {
  const personId = await personOfApprovedRequest(proposal, approvedBy);
  if (personId === approvedBy || !proposal.workspaceId) return personId;
  try {
    await assertWorkspaceWrite(db, personId, {
      workspaceId: proposal.workspaceId,
    });
  } catch (err) {
    if (!(err instanceof TRPCError) || err.code !== "FORBIDDEN") throw err;
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "The person this request is for may not start it in this space, so nothing was started.",
    });
  }
  return personId;
}
