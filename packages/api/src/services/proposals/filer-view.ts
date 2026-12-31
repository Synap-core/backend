/**
 * What the person an agent asked for may be told of a request that acts with
 * somebody else's account: that it exists, its id, and one word. Never its
 * title, reason, recipient, result, error or run output.
 */
import { ProposalStatus } from "@synap/database/schema";

export type FilerWord = "waiting" | "accepted" | "refused" | "ended";

export function filerWord(status: string): FilerWord {
  switch (status) {
    case ProposalStatus.PENDING:
    case ProposalStatus.APPROVAL_FAILED:
      return "waiting";
    case ProposalStatus.APPROVED:
    case ProposalStatus.AUTO_APPROVED:
      return "accepted";
    case ProposalStatus.REJECTED:
      return "refused";
    default:
      return "ended";
  }
}
