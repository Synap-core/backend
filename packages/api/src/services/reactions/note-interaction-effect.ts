/**
 * The `note_interaction` effect: a link an interaction is read from (a meeting
 * attended, a note about someone) was made, or an outreach was sent or
 * answered, so "when did we last speak to them" moves forward for the people
 * it names (`noteInteractionsFrom`, @synap/database, THE one reader and door).
 *
 * Whether it really is an interaction (a PAST meeting, a DATED note, a message
 * that went out) is that reader's rule, not the WHEN's. A synced meeting that
 * happened counts too. A meeting linked before it happened moves nobody yet:
 * the daily sweep (`@synap/jobs` `interaction-note.ts`) reads it again.
 *
 * An act: the date only moves forward, so a second delivery changes nothing.
 * A failure throws and the job retries.
 */
import { db, noteInteractionsFrom } from "@synap/database";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import type {
  PlannedAct,
  ReactionTrigger,
} from "@synap/jobs/utils/reactions.js";

function noteOf(
  t: ReactionTrigger,
  subjectType: "relation" | "entity"
): PlannedAct[] {
  if (t.subjectType !== subjectType) return [];
  return [
    {
      kind: "act",
      target: { subjectType, subjectId: t.subjectId },
      to: "note_interaction",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: t.userId,
      detail: {},
      say: {
        name: "a person you know",
        applied: "Updated when you last spoke to someone.",
      },
    },
  ];
}

export const noteInteractionReactionEffect: ReactionEffect = {
  key: "note_interaction",
  async plan(t) {
    return noteOf(t, "entity");
  },
  async planFact(fact) {
    return noteOf(fact, "relation");
  },
  async apply(write) {
    const ids = [write.target.subjectId];
    const { moved } = await noteInteractionsFrom(
      db,
      write.target.subjectType === "relation"
        ? { relationIds: ids }
        : { touchIds: ids }
    );
    return moved.length > 0
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
