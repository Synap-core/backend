/**
 * The access area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop).
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { liftAccessBlockReactionEffect } from "../lift-access-block-effect.js";

export const ACCESS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // A decided request lifts the sessions it blocked.
  liftAccessBlockReactionEffect,
];
