/**
 * Every api-side reaction effect, by area (`ReactionArea`, @synap/jobs
 * reactions) plus the ones no area owns. apps/api registers them all in ONE
 * loop (`registerReactionEffect`), so a lane adding an area's effect edits
 * only that area's file. An area with no api-side effect yet has no file.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import type { ReactionArea } from "@synap/jobs/utils/reactions.js";
import { IMPORTS_REACTION_EFFECTS } from "./imports.js";
import type { ReactionNoticeDeclaration } from "../notify-effect.js";
import { ACCESS_REACTION_EFFECTS, ACCESS_REACTION_NOTICES } from "./access.js";
import { GOALS_REACTION_EFFECTS, GOALS_REACTION_NOTICES } from "./goals.js";
import { PROPOSALS_REACTION_EFFECTS } from "./proposals.js";
import { QUESTIONS_REACTION_EFFECTS } from "./questions.js";
import {
  SESSIONS_REACTION_EFFECTS,
  SESSIONS_REACTION_NOTICES,
} from "./sessions.js";
import { SHARED_REACTION_EFFECTS } from "./shared.js";
import { THINGS_REACTION_EFFECTS } from "./things.js";

export const REACTION_EFFECTS_BY_AREA: {
  readonly [A in ReactionArea | "shared"]?: readonly ReactionEffect[];
} = {
  proposals: PROPOSALS_REACTION_EFFECTS,
  goals: GOALS_REACTION_EFFECTS,
  sessions: SESSIONS_REACTION_EFFECTS,
  questions: QUESTIONS_REACTION_EFFECTS,
  things: THINGS_REACTION_EFFECTS,
  imports: IMPORTS_REACTION_EFFECTS,
  access: ACCESS_REACTION_EFFECTS,
  shared: SHARED_REACTION_EFFECTS,
};

/** What apps/api registers at boot, in one loop. */
export const REACTION_AREA_EFFECTS: readonly ReactionEffect[] = Object.values(
  REACTION_EFFECTS_BY_AREA
).flatMap((effects) => effects ?? []);

/** Every area's notices, registered in the same loop. */
export const REACTION_AREA_NOTICES: readonly ReactionNoticeDeclaration[] = [
  ...SESSIONS_REACTION_NOTICES,
  ...GOALS_REACTION_NOTICES,
  ...ACCESS_REACTION_NOTICES,
];
