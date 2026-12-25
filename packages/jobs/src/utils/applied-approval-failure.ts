/**
 * The IoC slot through which a worker records that a request the person
 * ALREADY approved failed while it was being applied (the materializer, after
 * the approval returned): api's `recordAppliedApprovalFailure`
 * (`services/proposals/record-applied-approval-failure.ts`) records the fault,
 * moves the proposal to `approval_failed` with the person's sentence, hands
 * it back to whoever fixes it and tells the owner, since nobody saw it fail.
 * A slot, not an import: api depends on jobs (see `session-close.ts`).
 * Unfilled, the failure is only logged, loudly.
 */
import { createLogger } from "@synap-core/core";
import type { FailureErrorClass } from "@synap-core/types/failures";

const logger = createLogger({ module: "applied-approval-failure" });

export interface AppliedApprovalFailureInput {
  proposalId: string;
  /** What was thrown: recorded as the fault and the agent-only detail. */
  err: unknown;
  /** The person's sentence (`rejectionReason`). */
  sentence: string;
  errorClass: FailureErrorClass;
}

type AppliedApprovalFailureRecorder = (
  input: AppliedApprovalFailureInput
) => Promise<unknown>;

let recorder: AppliedApprovalFailureRecorder | null = null;

export function registerAppliedApprovalFailureRecorder(
  fn: AppliedApprovalFailureRecorder
): void {
  recorder = fn;
}

/** Never throws: the worker has already refused the write. */
export async function recordAppliedApprovalFailure(
  input: AppliedApprovalFailureInput
): Promise<boolean> {
  if (!recorder) {
    logger.error(
      { proposalId: input.proposalId },
      "no applied-approval failure recorder registered: the failure stays in this log only"
    );
    return false;
  }
  try {
    await recorder(input);
    return true;
  } catch (err) {
    logger.error(
      { err, proposalId: input.proposalId },
      "the failed apply could not be recorded on its proposal"
    );
    return false;
  }
}
