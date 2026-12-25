/**
 * The `wake_session_news` effect (`builtin:session-news-wakes-who-waits`): a
 * run's end or a session's close binds the wake Waits owed to whoever waits on
 * that news (`focus-sessions/session-wake-waits.ts`). An act on a durable
 * fact: every Wait carries the key its wake runs under, so a second delivery
 * wakes nobody again.
 */
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import {
  isReactionFact,
  type ReactionFact,
} from "@synap/jobs/utils/reactions.js";
import {
  bindSessionNewsWakes,
  type SessionNewsFact,
} from "../focus-sessions/session-wake-waits.js";
import { readEffectTarget } from "./effect-targets.js";

/** The fact as the wake producers read it. */
function newsOf(fact: ReactionFact): SessionNewsFact {
  return {
    subjectId: fact.subjectId,
    // `<subjectType>.<action>.completed`
    action: fact.type.split(".")[1]!,
    eventId: fact.transitionId,
    data: fact.data,
    cause: fact.cause ?? null,
    agentUserId: fact.agentUserId,
  };
}

export const wakeSessionNewsEffect: TargetedEffect<"wake_session_news"> = {
  key: "wake_session_news",
  async planFor(target, _params, { transition }) {
    if (target.subjectType !== "focus_session") return null;
    if (!isReactionFact(transition)) return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    return {
      kind: "act",
      target,
      to: "wake_session_news",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: {},
      say: {
        name: facts.name ?? "",
        applied: `Passed the news of “${facts.name ?? "it"}” on to the agents waiting on it.`,
      },
    };
  },
  async apply(_write, ctx) {
    const made = await bindSessionNewsWakes(
      newsOf(ctx.transition as ReactionFact)
    );
    return made > 0
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const wakeSessionNewsReactionEffect = targetedReactionEffect(
  wakeSessionNewsEffect
);
