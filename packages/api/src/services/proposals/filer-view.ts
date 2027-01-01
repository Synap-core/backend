/**
 * What the person an agent asked for may be told of a request that acts with
 * somebody else's account: that it exists, its id, and one word. Never its
 * title, reason, recipient, result, error or run output.
 */
import { eq, or, personalRequestVisibleWhere, type SQL } from "@synap/database";
import { ProposalStatus, proposals } from "@synap/database/schema";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";

export type FilerWord = "waiting" | "accepted" | "refused" | "ended";

export function filerWord(status: string): FilerWord {
  if (isProposalUndecided(status)) return "waiting";
  switch (status) {
    case ProposalStatus.APPROVED:
    case ProposalStatus.AUTO_APPROVED:
      return "accepted";
    case ProposalStatus.REJECTED:
      return "refused";
    default:
      return "ended";
  }
}

/**
 * The requests `userId` may read, and those their AI asked for them on
 * somebody else's account. A reader of the second kind is told no more than
 * the id and {@link filerWord}: select `readable` beside it and say so.
 */
export function readableOrFiledFor(userId: string): SQL {
  return or(
    personalRequestVisibleWhere(userId),
    eq(proposals.subjectUserId, userId)
  )!;
}
