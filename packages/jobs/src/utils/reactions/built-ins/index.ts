/**
 * Every area's built-in rules, by area: each area is CLASSIFIED here (its
 * file, or no built-in rule yet), so a new member of `REACTION_AREAS` does
 * not build until someone says where its rules live, and a rule declared in
 * the wrong area's file does not build either (`BuiltInReaction<A>`).
 */
import type { BuiltInReaction, ReactionArea } from "../../reactions.js";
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
  // The goal loop's session half is in `sessions` (W1 S3); its `track.update`
  // half is still a reactor (W2).
  goals: GOALS_REACTIONS,
  questions: QUESTIONS_REACTIONS,
  things: THINGS_REACTIONS,
  // No built-in rule yet: a declined import (W1 S2) lands here.
  imports: [],
  // No built-in rule yet: an access block lifted (W1 S4) lands here.
  access: [],
};
