/**
 * The questions area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop).
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  askReactionEffect,
  routeAnswerReactionEffect,
} from "../answer-router.js";
import { askDecisionReactionEffect } from "../ask-decision-effect.js";
import { convergeAsksReactionEffect } from "../converge-asks-effect.js";
import { settleMergedAsksReactionEffect } from "../settle-merged-asks-effect.js";

export const QUESTIONS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // The question kinds (R5c): a run nobody started asks its person
  // (`builtin:blocked-run-asks-you`), and every answer reaches the kind
  // that asked it (`builtin:answer-reaches-its-question`): the agent chosen
  // re-dispatches the run, a blocked run's choice starts, keeps or stops
  // it, the self-healing card links each agent, the pod-care card runs the
  // fix the pod owner picked.
  askReactionEffect,
  routeAnswerReactionEffect,
  // A decision an agent proposed asks its person; a decided one stops asking.
  askDecisionReactionEffect,
  // One card per cause (`builtin:ended-ask-settles-merged`,
  // `builtin:ended-session-frees-merged`): the asks merged into one that
  // ended are settled by it, or the next one becomes the card.
  settleMergedAsksReactionEffect,
  // Every ask lands in its session's room (`builtin:asks-land-in-room` and
  // the two room-follows rules): the one card writer.
  convergeAsksReactionEffect,
];
