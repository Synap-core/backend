/**
 * The reaction effects no one area owns: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop). Any rule (and a Wait) may name them.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { closeAskReactionEffect } from "../close-ask-effect.js";
import { notifyReactionEffect } from "../notify-effect.js";
import { resumeReactionEffect } from "../resume-effect.js";
import { rollUpReactionEffect } from "../roll-up-effect.js";
import { runFlowReactionEffect } from "../run-flow-effect.js";
import { startPlaybookReactionEffect } from "../start-playbook-effect.js";

export const SHARED_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // A parent rolls up along a relation that declares it (pod default 1,
  // `things`) or a lane into its parent session (R5b, `sessions`), through
  // the parent's own door.
  rollUpReactionEffect,
  // The explicit-target effects (R3): a rule acts on the thing that moved
  // through that thing's own door: tell its owner (the notification door),
  // resume its pause, close it as a question (the close a question's Wait
  // uses), run an automation's steps on it (the matcher's run door), start
  // a playbook on it (the run door).
  notifyReactionEffect,
  resumeReactionEffect,
  closeAskReactionEffect,
  runFlowReactionEffect,
  startPlaybookReactionEffect,
];
