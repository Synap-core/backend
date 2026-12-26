/**
 * The goals area's notices, registered at boot by apps/api
 * (`REACTION_AREA_NOTICES`, one loop). It has no effect of its own.
 */
import {
  GOAL_RECOUNTED_NOTIFICATION_TYPE,
  goalRecountedNotice,
} from "../../../notifications/goal-recount-notice.js";
import type { ReactionNoticeDeclaration } from "../notify-effect.js";

/** The words of the notices this area's rules send (`notify`). */
export const GOALS_REACTION_NOTICES: readonly ReactionNoticeDeclaration[] = [
  // A goal's check was wrongly counted as met (`builtin:recounted-goal-told`).
  { type: GOAL_RECOUNTED_NOTIFICATION_TYPE, build: goalRecountedNotice },
];
