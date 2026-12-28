/**
 * ONCE PER RULE, FACT AND TARGET, for an effect whose door cannot tell a
 * second delivery from a new wish: a push, a run, a question, or a status a
 * person has since moved back.
 *
 * The act is claimed in the write receipts (`write_receipts`, unique claim,
 * THE store of a keyed write) before it runs and completed after it. An act
 * that throws or is refused releases its claim, so a retry tries again; any
 * other outcome (a person's move that won included) spends it for good. A new
 * fact has its own key. Receipts are purged after 24 h: past that, a job sent
 * again runs only what its log says is left (`reactionsLeftBy`, the worker).
 * Residual: a claim whose process died is taken over after the store's stale
 * bound.
 */
import type {
  ReactionEffectContext,
  ReactionEffectOutcome,
} from "@synap/jobs/utils/reaction-effects.js";
import type { PlannedWrite } from "@synap/jobs/utils/reactions.js";
import {
  claimWriteReceipt,
  completeWriteReceipt,
  releaseWriteReceipt,
  WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
} from "../write-receipts/write-receipts.js";

export async function oncePerFact(
  write: PlannedWrite,
  ctx: ReactionEffectContext,
  act: () => Promise<ReactionEffectOutcome>
): Promise<ReactionEffectOutcome> {
  const factId = ctx.transition.transitionId;
  const claim = await claimWriteReceipt(
    {
      principal: write.ownerUserId,
      door: `reaction:${ctx.reaction.do.effect}`,
      key: `${ctx.reaction.id}:${factId}`,
      requestHash: `${write.target.subjectType}:${write.target.subjectId}`,
      windowSeconds: WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
    },
    { inFlightWaitMs: 0 }
  );
  if (claim.kind === "replay") return { status: "unchanged" };
  // Another try holds it (or died holding it): come back later.
  if (claim.kind === "in_progress") {
    throw new Error(
      `Rule ${ctx.reaction.id} is already acting on fact ${factId}`
    );
  }
  const receiptId = claim.kind === "won" ? claim.id : null;
  let outcome: ReactionEffectOutcome;
  try {
    outcome = await act();
  } catch (err) {
    if (receiptId) await releaseWriteReceipt(receiptId);
    throw err;
  }
  if (receiptId) {
    if (outcome.status === "refused") await releaseWriteReceipt(receiptId);
    else
      await completeWriteReceipt(receiptId, {
        status: 200,
        body: "",
        contentType: null,
      });
  }
  return outcome;
}
