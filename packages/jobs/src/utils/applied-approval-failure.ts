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
  /** Absent: read from what was thrown. */
  errorClass?: FailureErrorClass;
}

/**
 * An approved request whose worker wrote NOTHING, and a retry would not change
 * that. Thrown where the worker skips a write, so a skip is never announced as
 * done: the request reads failed, with `sentence` for the person. "It is there
 * already" is no skip: that returns.
 */
export class NothingWrittenError extends Error {
  constructor(
    /** For the log and the agent. */
    message: string,
    readonly sentence: string,
    readonly errorClass: FailureErrorClass
  ) {
    super(message);
    this.name = "NothingWrittenError";
  }
}

/** The person's sentence for a write that failed on every try. */
export const APPROVED_WRITE_FAILED_SENTENCE =
  "This was approved, but the change could not be made after several tries. Approve it again to try once more, or reject it.";

/** The person's sentence for a request that does not hold what it needs. */
export const APPROVED_REQUEST_INCOMPLETE_SENTENCE =
  "This was approved, but nothing was changed: the request does not hold everything it needs. Ask whoever sent it to send it again.";

/** The person's sentence for a change approved while the pod was updated. */
export const APPROVED_BEFORE_UPDATE_SENTENCE =
  "This was approved while the pod was being updated, and nothing was changed. Approve it again.";

/** The person's sentence for a request this worker has no way to apply. */
export const APPROVED_REQUEST_UNKNOWN_SENTENCE =
  "This was approved, but nothing was changed: this pod does not know how to make this change.";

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
