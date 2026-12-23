/**
 * The `settle_merged_asks` effect (plan aad5dabc S4): an ask, or the session
 * holding it, ended, and other sessions' asks were merged into it. Each is
 * settled by the same answer or comes back as the card
 * (`focus-sessions/merged-asks.ts`, which says when). An act: the asks' own
 * doors move them. Plans nothing when nothing was merged there.
 *
 * Registered at boot by apps/api (`registerReactionEffect`).
 */
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import {
  listMergedAsks,
  settleMergedAsks,
  type AskAt,
} from "../focus-sessions/merged-asks.js";
import { readEffectTarget, slotTargetParts } from "./effect-targets.js";

export const settleMergedAsksEffect: TargetedEffect<"settle_merged_asks"> = {
  key: "settle_merged_asks",
  async planFor(target) {
    const slot = slotTargetParts(target);
    if (!slot && target.subjectType !== "focus_session") return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    const merged = await listMergedAsks(
      facts.ownerUserId,
      slot
        ? { sessionId: slot.sessionId, key: slot.slotKey }
        : { sessionId: target.subjectId }
    );
    if (merged.length === 0) return null;
    const firsts = new Map(merged.map((m) => [m.into.key, m.into]));
    const name = facts.name ?? "";
    return {
      kind: "act",
      target,
      to: "settle_merged_asks",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: { firsts: [...firsts.values()] },
      say: {
        name,
        applied: `Carried “${name}” over to the other sessions that asked for the same thing.`,
      },
    };
  },
  async apply(write) {
    let moved = 0;
    for (const first of write.detail.firsts as AskAt[]) {
      moved += await settleMergedAsks(first);
    }
    return moved > 0
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const settleMergedAsksReactionEffect = targetedReactionEffect(
  settleMergedAsksEffect
);
