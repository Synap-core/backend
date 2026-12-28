/**
 * The `ask_decision` effect (`builtin:proposed-decision-asks-you`,
 * `builtin:moved-decision-asks-or-closes`): a decision an agent proposed asks
 * its person once, and one that is decided stops asking
 * (`convergeDecisionAsk`, which re-reads the row and does nothing twice).
 *
 * An act: the question and its session move through their own doors. A failure
 * throws and the job retries.
 */
import type {
  ReactionEffect,
  ReactionEffectContext,
} from "@synap/jobs/utils/reaction-effects.js";
import type {
  PlannedAct,
  ReactionTrigger,
} from "@synap/jobs/utils/reactions.js";
import { convergeDecisionAsk } from "../decisions/decision-ask-reactor.js";
import { readEffectTarget } from "./effect-targets.js";

async function askOf(t: ReactionTrigger): Promise<PlannedAct[]> {
  if (t.subjectType !== "entity") return [];
  const target = { subjectType: "entity" as const, subjectId: t.subjectId };
  const facts = await readEffectTarget(target);
  if (!facts) return [];
  const name = facts.name ?? "a decision";
  return [
    {
      kind: "act",
      target,
      to: "ask_decision",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: {},
      say: {
        name,
        applied: `Kept the question about \u201c${name}\u201d in step with it.`,
      },
    },
  ];
}

export const askDecisionReactionEffect: ReactionEffect = {
  key: "ask_decision",
  plan: askOf,
  planFact: askOf,
  async apply(_write, ctx: ReactionEffectContext) {
    return (await convergeDecisionAsk(ctx.transition))
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};
