/**
 * Every api-side reaction effect, by area (`ReactionArea`, @synap/jobs
 * reactions) plus the ones no area owns. apps/api registers them all in ONE
 * loop (`registerReactionEffect`), so a lane adding an area's effect edits
 * only that area's file. An area with no api-side effect yet has no file.
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import type { ReactionArea } from "@synap/jobs/utils/reactions.js";
import { IMPORTS_REACTION_EFFECTS } from "./imports.js";
import { PROPOSALS_REACTION_EFFECTS } from "./proposals.js";
import { QUESTIONS_REACTION_EFFECTS } from "./questions.js";
import { SESSIONS_REACTION_EFFECTS } from "./sessions.js";
import { SHARED_REACTION_EFFECTS } from "./shared.js";
import { THINGS_REACTION_EFFECTS } from "./things.js";

export const REACTION_EFFECTS_BY_AREA: {
  readonly [A in ReactionArea | "shared"]?: readonly ReactionEffect[];
} = {
  proposals: PROPOSALS_REACTION_EFFECTS,
  sessions: SESSIONS_REACTION_EFFECTS,
  questions: QUESTIONS_REACTION_EFFECTS,
  things: THINGS_REACTION_EFFECTS,
  imports: IMPORTS_REACTION_EFFECTS,
  shared: SHARED_REACTION_EFFECTS,
};

/** What apps/api registers at boot, in one loop. */
export const REACTION_AREA_EFFECTS: readonly ReactionEffect[] = Object.values(
  REACTION_EFFECTS_BY_AREA
).flatMap((effects) => effects ?? []);
