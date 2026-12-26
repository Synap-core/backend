/**
 * A request the person ALREADY approved failed while a worker applied it (the
 * materializer, after the approval returned: `@synap/jobs` reaches this
 * through the `registerAppliedApprovalFailureRecorder` slot, filled at boot).
 *
 * Recorded with the same shared pieces as every other failed apply (the
 * approve door's failure writer, `approval-runs.ts`, `stamp-materialized.ts`):
 *  1. the exact cause to the owner-only `server_faults` (`recordProposalFault`),
 *     the row keeping only its id;
 *  2. `approved` / `auto_approved` → `approval_failed` through the one status
 *     door (`transitionProposal`), the person's sentence as `rejectionReason`
 *     and `data.failure` (`failureRecord`: the class, the agent-only `detail`,
 *     the errorId) MERGED in SQL, so a concurrent write to `data` is kept;
 *  3. handed back to whoever fixes it (`handBackFailedApproval`: the AI that
 *     filed it, or the person);
 *  4. the owner told, since nobody saw it fail (`notifyUnseenApprovalFailure`,
 *     which stays quiet when the hand-back took it off the person).
 *
 * Not the approve door's own writer: that one runs with the approver present
 * (it rethrows to their toast, no notice), and guards against a concurrent
 * APPROVED winner; here the row IS approved, and nobody is watching.
 * Steps 3 and 4 run only when step 2 moved the row (a retry or a person got
 * there first: nothing to say).
 */
import {
  db,
  drizzleSql,
  eq,
  proposals,
  ProposalStatus,
  transitionProposal,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import type { FailureErrorClass } from "@synap-core/types/failures";
import {
  classifyThrownFailure,
  failureRecord,
} from "../../routers/proposals/failure-classification.js";
import { recordProposalFault } from "../server-faults/record.js";
import { handBackFailedApproval } from "./hand-back-failure.js";
import { notifyUnseenApprovalFailure } from "./unseen-approval-failure.js";

const logger = createLogger({ module: "record-applied-approval-failure" });

/** The statuses an applied request can fail from: it was approved. */
const APPLIED_FROM: readonly ProposalStatus[] = [
  ProposalStatus.APPROVED,
  ProposalStatus.AUTO_APPROVED,
];

export interface AppliedApprovalFailure {
  proposalId: string;
  /** What the worker caught: the fault, and the agent-only detail. */
  err: unknown;
  /** The person's sentence, stored as `rejectionReason`. */
  sentence: string;
  /** Absent: read from `err`. */
  errorClass?: FailureErrorClass;
}

/** True when the proposal was moved to `approval_failed`. */
export async function recordAppliedApprovalFailure(
  input: AppliedApprovalFailure
): Promise<boolean> {
  const { proposalId, err, sentence, errorClass } = input;
  const [row] = await db
    .select({
      status: proposals.status,
      agentUserId: proposals.agentUserId,
      reviewedBy: proposals.reviewedBy,
    })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  // No longer approved (a retry or a person got there first): no fault to
  // keep, nothing to say. The move below re-checks it, race-free.
  if (!row || !APPLIED_FROM.includes(row.status as ProposalStatus)) {
    return false;
  }

  const meta = {
    ...classifyThrownFailure(err),
    ...(errorClass ? { errorClass } : {}),
  };
  const errorId = await recordProposalFault({
    proposalId,
    err,
    meta,
    userId: row.reviewedBy,
    agentUserId: row.agentUserId,
  });
  const failure = JSON.stringify(failureRecord({ ...meta, errorId }));
  const move = transitionProposal(db, {
    to: ProposalStatus.APPROVAL_FAILED,
    from: APPLIED_FROM,
    set: {
      rejectionReason: sentence,
      data: drizzleSql`coalesce(${proposals.data}, '{}'::jsonb) || jsonb_build_object('failure', ${failure}::jsonb)`,
      updatedAt: new Date(),
    },
    where: eq(proposals.id, proposalId),
  });
  const moved = await move.returning({ id: proposals.id });
  if (moved.length === 0) {
    logger.warn(
      { proposalId },
      "applied-approval failure not recorded: the request is no longer approved"
    );
    return false;
  }
  await handBackFailedApproval(proposalId);
  await notifyUnseenApprovalFailure(proposalId, { sentence });
  return true;
}
