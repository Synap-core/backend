/**
 * The `lift_access_block` effect (W1 S4): a decided access request lifts the
 * session blocks that named it, through THE blocks door (`session-blocks.ts`),
 * in one transaction. "Not now" lifts too: the door the card offered is gone,
 * so it must not keep offering it. Only open blocks are lifted, so a second
 * delivery changes nothing.
 */
import { db } from "@synap/database";
import { dispatchOwed } from "@synap/events";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { liftSessionBlocks } from "../focus-sessions/session-blocks.js";

export const liftAccessBlockReactionEffect: ReactionEffect = {
  key: "lift_access_block",
  async plan() {
    return [];
  },
  async planFact(fact) {
    const { requestId, status } = fact.data as {
      requestId?: string;
      status?: "allowed" | "dismissed";
    };
    if (!requestId) return [];
    return [
      {
        kind: "act",
        target: { subjectType: "access_request", subjectId: requestId },
        to: "lift_access_block",
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: fact.userId,
        detail: { requestId, status },
        say: {
          name: "access request",
          applied: "Unblocked the sessions that waited on your decision.",
        },
      },
    ];
  },
  async apply(write) {
    const owed = await db.transaction((tx) =>
      liftSessionBlocks(tx, {
        match: {
          what: ["access_refused"],
          refs: [String(write.detail.requestId)],
        },
        cause:
          write.detail.status === "allowed" ? "door_used" : "cleared_by_fact",
      })
    );
    if (owed.length === 0) return { status: "unchanged" };
    // The lift's facts are owed in the outbox: this is the fast path; if it
    // throws, the outbox sweep delivers them (a retry finds nothing to lift).
    await dispatchOwed(owed);
    return { status: "applied", transitionIds: [] };
  },
};
