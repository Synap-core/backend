/**
 * The `close_ask` effect (R3, an explicit-target effect): the target question
 * (a slot, `<session id>/<slot key>`) is retired `resolved` through THE close
 * a question's Wait uses (`closeAsk`, `focus-sessions/close-ask.ts`: the one
 * slot door under the session's lock, its owed → retired move carrying the
 * rule's cause, one line in the room). No answer is written (decision Q11:
 * the pod never invents the person's answer); the receipt names the move
 * that closed it.
 *
 * A question moving to retired lands in `lost`: D3 applies, so a rule closes
 * it only when it opts out (`terminal: "apply"`, saying why); otherwise the
 * write is skipped `needs_proposal` (this effect files no proposal). Planned
 * only on a question that is still the person's (`isOwedByYouIn`); under the
 * lock it is read again, and one answered or closed meanwhile is left as it
 * is (`moved_meanwhile`).
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import { db, eq, focusSessions } from "@synap/database";
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { isReactionFact } from "@synap/jobs/utils/reactions.js";
import { isOwedByYouIn } from "@synap-core/types/units";
import type { ExpectedOutput } from "@synap/playbooks";
import { closeAsk, questionWords } from "../focus-sessions/close-ask.js";
import { slotNamed, slotTargetParts } from "./effect-targets.js";

export const closeAskEffect: TargetedEffect<"close_ask"> = {
  key: "close_ask",
  async planFor(target) {
    const parts = slotTargetParts(target);
    if (!parts) return null;
    const [session] = await db
      .select({
        id: focusSessions.id,
        userId: focusSessions.userId,
        expectedOutputs: focusSessions.expectedOutputs,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, parts.sessionId))
      .limit(1);
    if (!session) return null;
    const outputs = Array.isArray(session.expectedOutputs)
      ? (session.expectedOutputs as ExpectedOutput[])
      : [];
    const slot = slotNamed(outputs, parts.slotKey);
    if (!slot || !isOwedByYouIn(slot, outputs)) return null;
    const name = questionWords(slot);
    return {
      target,
      to: "retired",
      toCategory: "lost",
      expectedFrom: "owed",
      ownerUserId: session.userId,
      detail: {
        sessionId: session.id,
        slot: { key: slot.key ?? null, label: slot.label ?? null },
      },
      say: {
        name,
        applied: `Closed “${name}”: what it asked about happened.`,
      },
    };
  },
  async apply(write, ctx) {
    const t = ctx.transition;
    let afterCommit: (() => Promise<void>) | null = null;
    const closed = await db.transaction(async (tx) => {
      const r = await closeAsk(tx, {
        sessionId: String(write.detail.sessionId),
        slot: write.detail.slot as { key: string | null; label: string | null },
        close: {
          reason: "resolved",
          resolvedBy: {
            ref: `${t.subjectType}:${t.subjectId}`,
            eventId: t.transitionId,
            at: t.occurredAt,
            // Where a move landed; a durable fact (R4) has no status.
            ...(isReactionFact(t) ? {} : { to: t.to }),
          },
        },
        cause: ctx.cause,
        now: new Date(),
        ownerUserId: write.ownerUserId,
        lineKey: `${ctx.reaction.id}:${t.transitionId}`,
      });
      afterCommit = r.afterCommit;
      return r.closed;
    });
    if (!closed) {
      return {
        status: "moved_meanwhile",
        detail: "the question is no longer the person's to answer",
      };
    }
    await (afterCommit as (() => Promise<void>) | null)?.();
    return { status: "applied", transitionIds: [] };
  },
};

export const closeAskReactionEffect = targetedReactionEffect(closeAskEffect);
