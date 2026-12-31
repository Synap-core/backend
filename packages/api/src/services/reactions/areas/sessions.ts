/**
 * The sessions area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop). (`pause_session`, default 4, is
 * registered by @synap/jobs itself.)
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { pushNeedsYouReactionEffect } from "../push-needs-you-effect.js";
import {
  recheckAnswerReactionEffect,
  tellUnblockedReactionEffect,
} from "../unblock-effects.js";
import { advanceStageReactionEffect } from "../advance-stage-effect.js";
import {
  CRITERIA_UNMET_NOTIFICATION_TYPE,
  criteriaUnmetNotice,
} from "../../../notifications/session-criteria-unmet-notice.js";
import { runSubjectRefusedNotice } from "../../../notifications/run-subject-refused-notice.js";
import type { ReactionNoticeDeclaration } from "../notify-effect.js";
import { closingReportReactionEffect } from "../closing-report-effect.js";
import { goalLoopReactionEffect } from "../goal-loop-effect.js";
import { gradeEndedRunReactionEffect } from "../grade-ended-run-effect.js";
import { wakeSessionNewsReactionEffect } from "../wake-session-news-effect.js";
import { reachStageStatusReactionEffect } from "../reach-stage-status-effect.js";
import { tellAutomationBrokenReactionEffect } from "../tell-automation-broken-effect.js";
import { recapSessionReactionEffect } from "../recap-session-effect.js";
import { followOutsideFactReactionEffect } from "../../observations/record-observation.js";

export const SESSIONS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // An agent's hand-over is pushed; what a close, a delivered thing or
  // an answer unblocks is woken, told and re-checked.
  pushNeedsYouReactionEffect,
  tellUnblockedReactionEffect,
  recheckAnswerReactionEffect,
  // Pod default D2 (approval signal 1): a stage's approved work moves its
  // subject to the stage's `onApproved`, through the status door.
  reachStageStatusReactionEffect,
  // W6: a step whose work is all met moves on, through THE advance door.
  advanceStageReactionEffect,
  // A session whose event is over gets its recap.
  recapSessionReactionEffect,
  // An automation the pod turned off: the people it works for are told.
  tellAutomationBrokenReactionEffect,
  // Something ended outside: the work it is about moves, or its person is asked.
  followOutsideFactReactionEffect,
  // What a session's end owes, in this order: the ended run graded,
  // its closing report written, whoever waits on the news woken, its goal
  // moved on.
  gradeEndedRunReactionEffect,
  closingReportReactionEffect,
  wakeSessionNewsReactionEffect,
  goalLoopReactionEffect,
];

/** The words of the notices this area's rules send (`notify`). */
export const SESSIONS_REACTION_NOTICES: readonly ReactionNoticeDeclaration[] = [
  // R5d: a session that ENDED with required criteria still unmet. The notice
  // re-derives the verdict from `session_evaluations`.
  { type: CRITERIA_UNMET_NOTIFICATION_TYPE, build: criteriaUnmetNotice },
  // A run that could not start for its record
  // (`builtin:run-without-its-subject-told`): its owner is told.
  { type: "automation.notification", build: runSubjectRefusedNotice },
];
