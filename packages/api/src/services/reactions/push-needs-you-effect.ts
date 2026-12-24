/**
 * The `push_needs_you` effect (W1 S4): an agent's hand-over, owed as
 * `focus_session.needs_you_raised`, is pushed to the person it names. It
 * moves nothing: the push producer and THE notification door do the work
 * (`pushNeedsYouRaised`, which reads the slots as they stand now). A failed
 * write throws, so the reactions job is retried.
 *
 * ONCE PER FACT, read or not. The producer's group key only holds back a repeat
 * while the first card is unread, so the fact itself is claimed in the write
 * receipts (`write_receipts`, unique claim, THE store of a keyed write):
 * claimed before the push, completed after it (also when the window suppressed
 * it: the fact is spent), released when it fails. A new fact has its own key,
 * and the window applies to it as before. Residual: receipts are purged after
 * 24 h, and a death between the push and the completion is taken over after
 * the store's stale bound.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  pushNeedsYouRaised,
  type NeedsYouRaised,
} from "../focus-sessions/needs-you-raised.js";
import {
  claimWriteReceipt,
  completeWriteReceipt,
  releaseWriteReceipt,
  WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
} from "../write-receipts/write-receipts.js";
import { readEffectTarget } from "./effect-targets.js";

const RECEIPT_DOOR = "reaction:push_needs_you";

export const pushNeedsYouReactionEffect: ReactionEffect = {
  key: "push_needs_you",
  async plan() {
    return [];
  },
  async planFact(fact) {
    const raised = fact.data as unknown as NeedsYouRaised;
    const target = {
      subjectType: "focus_session" as const,
      subjectId: fact.subjectId,
    };
    const facts = await readEffectTarget(target);
    if (!facts) return [];
    const name = facts.name ?? "";
    return [
      {
        kind: "act",
        target,
        to: "push_needs_you",
        toCategory: "active",
        expectedFrom: null,
        // The person it was handed to: an agent-started run's session is the
        // agent's.
        ownerUserId: raised.recipientUserId,
        detail: { raised },
        say: { name, applied: `Told you what “${name}” needs.` },
      },
    ];
  },
  async apply(write, ctx) {
    // The fact's id (the events row's).
    const factId = ctx.transition.transitionId;
    const claim = await claimWriteReceipt(
      {
        principal: write.ownerUserId,
        door: RECEIPT_DOOR,
        key: `${factId}:${Math.random()}`,
        requestHash: factId,
        windowSeconds: WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
      },
      { inFlightWaitMs: 0 }
    );
    if (claim.kind === "replay") return { status: "unchanged" };
    // Another try holds it (or died holding it): come back later.
    if (claim.kind === "in_progress") {
      throw new Error(`The push of fact ${factId} is already being sent`);
    }
    const receiptId = claim.kind === "won" ? claim.id : null;
    let told: boolean;
    try {
      told = await pushNeedsYouRaised(write.detail.raised as NeedsYouRaised);
    } catch (err) {
      if (receiptId) await releaseWriteReceipt(receiptId);
      throw err;
    }
    if (receiptId) {
      await completeWriteReceipt(receiptId, {
        status: 200,
        body: "",
        contentType: null,
      });
    }
    return told
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
