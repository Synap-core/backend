/**
 * The `bind_session` effect: a proposal filed with no session, while its
 * person had no Pod care yet, is bound to it after the filing committed
 * (`@synap/database` `proposal-session-binder`, which holds the write). Run by
 * `builtin:proposal-joins-pod-care` on the row's `proposal.created`; a failure
 * throws, so the rules' job retries it.
 *
 * Registered at boot (`REACTION_AREA_EFFECTS`).
 */
import {
  bindPendingProposalSession,
  db,
  readPendingSessionBind,
} from "@synap/database";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { PodCareHeldError } from "../focus-sessions/standing-sessions.js";

export const bindSessionReactionEffect: ReactionEffect = {
  key: "bind_session",
  // A fact rule only: a move asks for nothing.
  async plan() {
    return [];
  },
  async planFact(fact) {
    const pending = await readPendingSessionBind(db, fact.subjectId);
    if (!pending) return [];
    return [
      {
        kind: "act",
        target: { subjectType: "proposal", subjectId: fact.subjectId },
        to: "bind_session",
        toCategory: "active",
        expectedFrom: null,
        ownerUserId: pending.userId,
        detail: {},
        say: {
          name: "a proposal",
          applied: "Filed a proposal in your Pod care session.",
        },
      },
    ];
  },
  async apply(write) {
    try {
      const bound = await bindPendingProposalSession(
        db,
        write.target.subjectId
      );
      return bound
        ? { status: "applied", transitionIds: [] }
        : { status: "unchanged" };
    } catch (err) {
      // A rule of the owner's holds the session's start: trying again would
      // only file that proposal again.
      if (err instanceof PodCareHeldError) {
        return { status: "refused", detail: err.message };
      }
      throw err;
    }
  },
};
