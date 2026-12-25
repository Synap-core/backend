/**
 * For a suite that runs the reactions job to test ANOTHER rule: the room's
 * rules (`converge_asks`) hear the same facts and moves, so their effect is
 * filled with one that plans nothing. Without it the job logs them
 * `effect_unavailable`, which apps/api's boot never does.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";

export const quietRoomReactionEffect: ReactionEffect = {
  key: "converge_asks",
  plan: async () => [],
  planFact: async () => [],
  apply: async () => ({ status: "unchanged" }),
};
