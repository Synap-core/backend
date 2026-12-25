/**
 * Run ONE rule's effect on a session fact, the way the reactions job does
 * (plan the fact, apply each write): for a test of what the effect does. The
 * job's guards, log and retry are `handleReactions`' own
 * (`session-end-rules.pglite.test.ts` drives the four rules through it).
 */
import { randomUUID } from "node:crypto";
import type {
  ReactionEffect,
  ReactionEffectOutcome,
} from "@synap/jobs/utils/reaction-effects.js";
import {
  BUILT_IN_REACTIONS,
  type ReactionFact,
} from "@synap/jobs/utils/reactions.js";
import {
  FOCUS_SESSION_CLOSED_EVENT_TYPE,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "../services/focus-sessions/close-event.js";

export async function runSessionRule(
  effect: ReactionEffect,
  sessionId: string,
  userId: string,
  more: Partial<ReactionFact> = {}
): Promise<ReactionEffectOutcome[]> {
  const reaction = BUILT_IN_REACTIONS.find((r) => r.do.effect === effect.key)!;
  const fact: ReactionFact = {
    kind: "fact",
    transitionId: randomUUID(),
    type: FOCUS_SESSION_CLOSED_EVENT_TYPE,
    subjectType: FOCUS_SESSION_SUBJECT_TYPE,
    subjectId: sessionId,
    userId,
    workspaceId: null,
    sessionId,
    agentUserId: null,
    occurredAt: new Date().toISOString(),
    data: { sessionId },
    ...more,
  };
  const out: ReactionEffectOutcome[] = [];
  for (const write of await effect.planFact!(fact, reaction)) {
    out.push(
      await effect.apply(write, {
        transition: fact,
        reaction,
        cause: {
          reactionId: reaction.id,
          transitionId: fact.transitionId,
          chainId: fact.transitionId,
          depth: 1,
        },
      })
    );
  }
  return out;
}
