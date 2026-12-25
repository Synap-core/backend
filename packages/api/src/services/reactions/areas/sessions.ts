/**
 * The sessions area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop). (`pause_session`, default 4, is
 * registered by @synap/jobs itself.)
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { advanceStageReactionEffect } from "../advance-stage-effect.js";
import { reachStageStatusReactionEffect } from "../reach-stage-status-effect.js";

export const SESSIONS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // Pod default D2 (approval signal 1): a stage's approved work moves its
  // subject to the stage's `onApproved`, through the status door.
  reachStageStatusReactionEffect,
  // W6: a step whose work is all met moves on, through THE advance door.
  advanceStageReactionEffect,
];
