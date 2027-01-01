/**
 * The goals area's notices and effects, registered at boot by apps/api
 * (`REACTION_AREA_NOTICES`, `REACTION_AREA_EFFECTS`, one loop each).
 */
import {
  GOAL_RECOUNTED_NOTIFICATION_TYPE,
  goalRecountedNotice,
} from "../../../notifications/goal-recount-notice.js";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { countGoalReactionEffect } from "../count-goal-effect.js";
import type { ReactionNoticeDeclaration } from "../notify-effect.js";

export const GOALS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // An approved change is counted in its goal.
  countGoalReactionEffect,
];

/** The words of the notices this area's rules send (`notify`). */
export const GOALS_REACTION_NOTICES: readonly ReactionNoticeDeclaration[] = [
  // A goal's check was wrongly counted as met (`builtin:recounted-goal-told`),
  // or somebody reopened it (`builtin:reopened-goal-told`).
  { type: GOAL_RECOUNTED_NOTIFICATION_TYPE, build: goalRecountedNotice },
];
