import { TRPCError } from "@trpc/server";
import { db, eq, proposals, transitionProposal } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import {
  acceptableFactOf,
  ACCEPT_FACT_KEY,
} from "../../../services/observations/accept-unverified-fact.js";
import { observationFactKey } from "../../../services/observations/fact-key.js";
import { recordObservation } from "../../../services/observations/record-observation.js";
import {
  registerProposalExecutor,
  type ProposalExecutorArgs,
  type ProposalExecutorResult,
} from "../execution-registry.js";
import { reportApproved } from "./shared.js";

/**
 * Approve executor of `observation/observation.accept`: "an unverified source
 * says X: accept it?" (connected sources, wave 1 slice 2; decision bc17d17f).
 *
 * ── APPROVING RECORDS. IT RUNS NOTHING ELSE. ───────────────────────────────
 * The stored fact is recorded AGAIN through the one writer
 * (`recordObservation`), at trust `keyed`, for the person whose fact it is: the
 * person said yes, so the pod now holds a verified copy. On its fact key it
 * supersedes the asserted claim (slice 1), and the pod's own reactors then act
 * on the verified copy exactly as on any keyed fact: the sweep with its
 * criteria re-grade, the holds, the Waits, the blocker releases. Nothing is
 * completed, withdrawn or resumed here by hand, so the approval and the
 * Action's own copy can never disagree about what a fact does.
 *
 * The fact is recorded under the proposal's owner (the person the holds read
 * the facts of), and ONLY that person may approve: any other approver is
 * refused, before anything is recorded. The row carries an explicit null
 * grant, never the approver's request grant.
 *
 * ── THE RECEIPT ─────────────────────────────────────────────────────────────
 * The effect names the event the writer returned. A copy the pod already held
 * as verified (a keyed fact beat the approval) records nothing and says so.
 */

/** The key the proposal's fact key was derived from: the time the fact says, or none. */
function occurredAtForKey(
  fact: NonNullable<ReturnType<typeof acceptableFactOf>>,
  dedupeKey: string | null
): Date | undefined {
  const at = fact.occurredAt ? new Date(fact.occurredAt) : null;
  if (!at || Number.isNaN(at.getTime())) return undefined;
  // The producer may have posted no time (the row's time is then when the pod
  // heard of it): record WITHOUT one, so the copy lands on the key the claim
  // took. A fact with no key has nothing to land on: its row time stands.
  if (!dedupeKey || dedupeKey.startsWith("event:")) return at;
  return observationFactKey(fact.type, fact.data, at) === dedupeKey
    ? at
    : undefined;
}

async function applyAcceptFact(
  args: ProposalExecutorArgs
): Promise<ProposalExecutorResult> {
  const { proposal, userId, input, deps } = args;
  const stored = (proposal.data ?? {}) as Record<string, unknown>;
  const fact = acceptableFactOf(stored);
  if (!fact) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This request names no fact to accept.",
    });
  }
  const dedupeKey =
    typeof stored[ACCEPT_FACT_KEY] === "string"
      ? (stored[ACCEPT_FACT_KEY] as string)
      : null;
  // ONLY the person whose fact it is may vouch for it. A co-member who can
  // see the request (a shared workspace) must not turn a forged claim into a
  // verified one, nor re-enter the owner's identity with their own grant.
  const owner = proposal.subjectUserId ?? userId;
  if (userId !== owner) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only the person this fact is about can accept it as verified. Ask them to review it.",
    });
  }
  const occurredAt = occurredAtForKey(fact, dedupeKey);
  const recorded = await recordObservation({
    type: fact.type,
    subjectRef: fact.subjectRef,
    subjectType: fact.subjectType,
    data: fact.data,
    userId: owner,
    ...(fact.workspaceId ? { workspaceId: fact.workspaceId } : {}),
    ...(occurredAt ? { occurredAt } : {}),
    // The person said yes: a verified copy. A pod-internal declaration, never
    // a payload's (`RecordObservationInput.trust`).
    trust: "keyed",
    acceptedProposalId: input.proposalId,
    // Never the approver's request grant on the owner's row.
    grant: null,
  });

  // The compare-and-set IS the re-approve guard: only a pending request
  // moves. A second approval finds it moved and says so; the writer's own
  // copy check already made its record a no-op.
  const approvedAt = new Date();
  const moved = await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    from: [ProposalStatus.PENDING],
    set: { reviewedBy: userId, reviewedAt: approvedAt, updatedAt: approvedAt },
    where: eq(proposals.id, input.proposalId),
  }).returning({ id: proposals.id });
  if (moved.length === 0) {
    return {
      success: true,
      alreadyApproved: true,
      effect: {
        applied: "none",
        reason:
          "Already approved: the verified copy of this fact was recorded then.",
      },
    };
  }
  reportApproved(deps, proposal, input.proposalId);
  deps.emitProposalReviewed(
    input.proposalId,
    proposal.workspaceId,
    "approved",
    userId
  );
  return {
    success: true,
    primaryId: recorded.id,
    // The event the writer returned is no object a person opens.
    primaryKind: null,
    effect: recorded.duplicate
      ? {
          applied: "none",
          reason:
            "The pod already held this fact as verified: nothing more to record.",
        }
      : {
          applied: "verified",
          rows: 1,
          ids: [recorded.id],
          subject: "observation",
        },
  };
}

/** Register the executor of the accept-an-unverified-fact request. */
export function registerObservationAcceptExecutors(): void {
  registerProposalExecutor({
    key: "observation/observation.accept",
    execute: applyAcceptFact,
  });
}
