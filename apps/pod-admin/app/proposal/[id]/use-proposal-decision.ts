"use client";

/**
 * The review's ONE approve and reject path. Every verb on the review — the
 * plain Approve, a duplicate's "Keep both" / "Use existing" / …, a capture
 * graph's Approve with one choice per item — sends `proposals.approve`
 * through here, so the resolution a reviewer chose is exactly what reaches
 * the pod (`identityResolution` for a single create, `identityResolutionByRef`
 * keyed by the item's ref for a graph — `routers/proposals.ts` approve input).
 */

import type { DuplicateResolution } from "@synap-core/types/proposals";
import { trpc } from "../../../lib/trpc";
import { showApprovalProgressToast } from "../../_lib/approval-progress/approval-progress-toast";
import { useApproveProposal } from "../../_lib/presence/use-approve";
import {
  decisionFailure,
  decisionReceipt,
  readApproveAnswer,
  readRejectAnswer,
} from "../../_lib/receipt/decision-receipt";
import { showDecisionReceipt } from "../../_lib/receipt/decision-receipt-toast";

/** What one approve carries beyond the proposal: the reviewer's twin choice. */
export interface ApproveChoice {
  identityResolution?: DuplicateResolution;
  identityResolutionByRef?: Record<string, DuplicateResolution>;
  /** A graph's ONE answer for every twin not chosen one by one. */
  identityResolutionForTwins?: "keep_existing" | "separate";
  /**
   * The person's tick on an AI-made verb's own request: the verb then runs
   * without review (`proposals.approve` `allowWithoutReview`).
   */
  allowWithoutReview?: boolean;
  /**
   * A move of several steps: approve only up to this one ("Stop at Fixed",
   * `proposals.approve` `stopAt`). Absent: every step.
   */
  stopAt?: string;
}

/**
 * The revision this page rendered: the length of the proposal's revision
 * history as read. Sent with every approve so a revise that landed after the
 * page drew is refused (CONFLICT) instead of approved unseen; the pod refuses
 * an approve that turns something on without it.
 */
export function renderedRevision(proposal: {
  revisionHistory?: unknown;
}): number | undefined {
  return Array.isArray(proposal.revisionHistory)
    ? proposal.revisionHistory.length
    : undefined;
}

/** The `proposals.approve` input for a choice — only the keys it carries. */
export function approveInput(
  proposalId: string,
  choice: ApproveChoice = {},
  expectedRevision?: number
) {
  return {
    proposalId,
    ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    ...(choice.identityResolution
      ? { identityResolution: choice.identityResolution }
      : {}),
    ...(choice.identityResolutionByRef &&
    Object.keys(choice.identityResolutionByRef).length > 0
      ? { identityResolutionByRef: choice.identityResolutionByRef }
      : {}),
    ...(choice.identityResolutionForTwins
      ? { identityResolutionForTwins: choice.identityResolutionForTwins }
      : {}),
    ...(choice.allowWithoutReview ? { allowWithoutReview: true } : {}),
    ...(choice.stopAt ? { stopAt: choice.stopAt } : {}),
  };
}

export function useProposalDecision(
  proposalId: string,
  onDecided: () => void,
  {
    onRejected,
    expectedRevision,
    revertable,
    quietApplied = false,
  }: {
    onRejected?: () => void;
    /**
     * The host says the decision itself (an object's own page draws
     * "Approved by you · Undo" where the bar was): an answer that simply
     * applied gets no toast. Partial, background and failed answers keep
     * theirs: the host's line does not say them.
     */
    quietApplied?: boolean;
    /** `renderedRevision` of the proposal this page drew. */
    expectedRevision?: number;
    /** The request's own `revertable`: whether Undo can take an approve back. */
    revertable?: boolean | null;
  } = {}
) {
  const utils = trpc.useUtils();
  // The receipt says what the pod ANSWERED (`decision-receipt.ts`), with Undo
  // for `UNDO_WINDOW_MS` when the pod can take the decision back. An Undo refreshes the
  // proposal reads, so the page and the list draw the request pending again.
  // With the proof of presence when the pod asks for one (W3).
  const approveMutation = useApproveProposal({
    onSuccess: (result) => {
      void utils.proposals.approvalProgress.invalidate({ proposalId });
      // A LARGE graph is applied in the background: the request returned as
      // soon as the gates passed, so "approved" would be a lie. The live
      // toast carries the real count until it finishes or fails.
      if ((result as { queued?: boolean }).queued) {
        showApprovalProgressToast(proposalId);
      } else {
        const outcome = readApproveAnswer(result);
        if (!(quietApplied && outcome.state === "applied"))
          showDecisionReceipt(decisionReceipt(outcome, { revertable }), {
            proposalId,
            verb: "approve",
          });
      }
      onDecided();
    },
    onError: (e) =>
      showDecisionReceipt(decisionReceipt(decisionFailure("approve", e))),
  });

  const rejectMutation = trpc.proposals.reject.useMutation({
    onSuccess: (result) => {
      const outcome = readRejectAnswer(result);
      if (!(quietApplied && outcome.state === "applied"))
        showDecisionReceipt(decisionReceipt(outcome), {
          proposalId,
          verb: "reject",
        });
      onRejected?.();
      onDecided();
    },
    onError: (e) =>
      showDecisionReceipt(decisionReceipt(decisionFailure("reject", e))),
  });

  // "Approve with your changes": ONE press, two calls in order. The change
  // goes onto the revision chain (`proposals.revise`, against the revision
  // this page rendered, so an edit made on top of an unseen one is refused),
  // then the approve names the revision that edit made (+1): approve runs
  // exactly what the person saw. A refused change stops here: nothing is
  // approved, the error is said.
  const reviseMutation = trpc.proposals.revise.useMutation({
    onError: (e) =>
      showDecisionReceipt(decisionReceipt(decisionFailure("approve", e))),
  });
  // The same two calls carry any revision the page made: a tool run's
  // edited text (`parameterEdits`), or a document edit cut down to the
  // changes the reader accepted (`document-hunks-model.ts`). An approve that
  // fails after the revision landed reads the request again: the page then
  // draws the revision it now is, and its next press names that revision.
  const approveRevised = (
    data: Record<string, unknown>,
    choice: ApproveChoice = {}
  ) => {
    // Never a press that does nothing: without the revision this page drew,
    // the change cannot be bound to what was seen, so it is refused, said.
    if (expectedRevision === undefined) {
      showDecisionReceipt(
        decisionReceipt({ state: "failed", verb: "approve" })
      );
      return;
    }
    reviseMutation.mutate(
      { proposalId, data, expectedRevision },
      {
        onSuccess: () =>
          void approveMutation
            .mutateAsync(approveInput(proposalId, choice, expectedRevision + 1))
            // The receipt said the failure (the hook's `onError`).
            .catch(() => void utils.proposals.get.invalidate({ proposalId })),
      }
    );
  };
  const approveWithChanges = (
    parameterEdits: Record<string, string>,
    choice: ApproveChoice = {}
  ) => approveRevised({ parameterEdits }, choice);

  return {
    approveWithChanges,
    approveRevised,
    approve: (choice?: ApproveChoice) =>
      approveMutation.mutate(
        approveInput(proposalId, choice, expectedRevision)
      ),
    reject: (reason?: string) =>
      rejectMutation.mutate({
        proposalId,
        reason: reason?.trim() || undefined,
      }),
    approving: approveMutation.isPending || reviseMutation.isPending,
    sending: approveMutation.isSending,
    rejecting: rejectMutation.isPending,
    busy:
      approveMutation.isPending ||
      rejectMutation.isPending ||
      reviseMutation.isPending,
  };
}
