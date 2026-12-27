/**
 * Every area's built-in rules, by area: each area is CLASSIFIED here (its
 * file, or an empty list with its reason), so a new member of
 * `REACTION_AREAS` does not build until someone says where its rules live, and
 * a rule declared in the wrong area's file does not build either
 * (`BuiltInReaction<A>`).
 */
import type { BuiltInReaction, ReactionArea } from "../../reactions.js";
import { IMPORTS_REACTIONS } from "./imports.js";
import { ACCESS_REACTIONS } from "./access.js";
import { GOALS_REACTIONS } from "./goals.js";
import { PROPOSALS_REACTIONS } from "./proposals.js";
import { QUESTIONS_REACTIONS } from "./questions.js";
import { SESSIONS_REACTIONS } from "./sessions.js";
import { THINGS_REACTIONS } from "./things.js";

export const BUILT_INS_BY_AREA: {
  readonly [A in ReactionArea]: readonly BuiltInReaction<A>[];
} = {
  sessions: SESSIONS_REACTIONS,
  proposals: PROPOSALS_REACTIONS,
  // A goal's own changes. A run ending in a goal is a rule in `sessions`; a
  // goal's end freeing what waited on it is still hand-wired (the
  // session-unblock reactor).
  goals: GOALS_REACTIONS,
  questions: QUESTIONS_REACTIONS,
  things: THINGS_REACTIONS,
  imports: IMPORTS_REACTIONS,
  access: ACCESS_REACTIONS,
};
