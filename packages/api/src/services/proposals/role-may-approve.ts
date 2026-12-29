/**
 * What the viewer's TEAM ROLE answers for approving (`proposal.approve`), read
 * at the space: the one place the act is asked. The review ladder and the
 * structure guideline approvers pass it to `mayApprove` as `seat.roleApproves`.
 *
 * Undefined when they hold no seat there (the rule's other rungs decide
 * alone). A failed read throws; the caller refuses.
 */
import { db, roleAnswerOf } from "@synap/database";

export async function roleMayApprove(
  personId: string,
  workspaceId: string
): Promise<boolean | undefined> {
  const said = await roleAnswerOf(db, "proposal.approve", personId, {
    workspaceId,
  });
  return said ? said.answer === "goes_ahead" : undefined;
}
