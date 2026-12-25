/**
 * The proposals area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop). Unfilled, a rule's writes are skipped
 * and logged `effect_unavailable`.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { meetOutcomesReactionEffect } from "../meet-outcomes-effect.js";

export const PROPOSALS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // An outcome met wherever it was filed (pod default 3) goes through THE
  // done door.
  meetOutcomesReactionEffect,
];
