/**
 * The sessions area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop). (`pause_session`, default 4, is
 * registered by @synap/jobs itself.)
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { advanceStageReactionEffect } from "../advance-stage-effect.js";
import { closingReportReactionEffect } from "../closing-report-effect.js";
import { goalLoopReactionEffect } from "../goal-loop-effect.js";
import { gradeEndedRunReactionEffect } from "../grade-ended-run-effect.js";
import { wakeSessionNewsReactionEffect } from "../wake-session-news-effect.js";
import { reachStageStatusReactionEffect } from "../reach-stage-status-effect.js";

export const SESSIONS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // Pod default D2 (approval signal 1): a stage's approved work moves its
  // subject to the stage's `onApproved`, through the status door.
  reachStageStatusReactionEffect,
  // W6: a step whose work is all met moves on, through THE advance door.
  advanceStageReactionEffect,
  // W1 S3: what a session's end owes, in this order: the ended run graded,
  // its closing report written, whoever waits on the news woken, its goal
  // moved on.
  gradeEndedRunReactionEffect,
  closingReportReactionEffect,
  wakeSessionNewsReactionEffect,
  goalLoopReactionEffect,
];
