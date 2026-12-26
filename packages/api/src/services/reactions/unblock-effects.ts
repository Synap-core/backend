/**
 * The `tell_unblocked` and `recheck_answer` effects: the durable
 * halves of what frees a waiting session (a goal's end is the hand-wired
 * `session-unblock-notify` reactor). The work stays in
 * `notifications/session-unblock-reactor.ts`, which re-derives everything
 * from the rows, wakes through the status door, and tells once per
 * (dependent, blocker). Both are acts: a second delivery finds it done.
 */
import type {
  EffectTarget,
  ReactionEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import type { PlannedWrite } from "@synap/jobs/utils/reactions.js";
import {
  recheckAnsweredTarget,
  unblockAfterClose,
  unblockAfterEntityDelivered,
} from "../../notifications/session-unblock-reactor.js";
import { readEffectTarget } from "./effect-targets.js";

const DONE = { status: "applied", transitionIds: [] as string[] } as const;
const NOTHING = { status: "unchanged" } as const;

async function actOn(
  target: EffectTarget,
  to: string,
  detail: Record<string, unknown>,
  applied: (name: string) => string
): Promise<PlannedWrite[]> {
  const facts = await readEffectTarget(target);
  if (!facts) return [];
  const name = facts.name ?? "it";
  return [
    {
      kind: "act",
      target,
      to,
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail,
      say: { name, applied: applied(name) },
    },
  ];
}

const freedWords = (name: string) => `Freed what was waiting on “${name}”.`;

export const tellUnblockedReactionEffect: ReactionEffect = {
  key: "tell_unblocked",
  // A thing delivered (a move).
  async plan(t) {
    if (t.subjectType !== "entity") return [];
    return actOn(
      { subjectType: "entity", subjectId: t.subjectId },
      "tell_unblocked",
      {},
      freedWords
    );
  },
  // A session closed (the owed fact).
  async planFact(fact) {
    if (fact.subjectType !== "focus_session") return [];
    return actOn(
      { subjectType: "focus_session", subjectId: fact.subjectId },
      "tell_unblocked",
      {},
      freedWords
    );
  },
  async apply(write) {
    const { subjectType, subjectId } = write.target;
    const freed =
      subjectType === "entity"
        ? await unblockAfterEntityDelivered(subjectId)
        : await unblockAfterClose(subjectId);
    return freed > 0 ? DONE : NOTHING;
  },
};

export const recheckAnswerReactionEffect: ReactionEffect = {
  key: "recheck_answer",
  async plan() {
    return [];
  },
  async planFact(fact) {
    // Only an answer whose slot named what it re-checks.
    if (!fact.data.unblocksTarget) return [];
    return actOn(
      { subjectType: "focus_session", subjectId: fact.subjectId },
      "recheck_answer",
      { data: fact.data },
      (name) => `Checked again what your answer on “${name}” unblocks.`
    );
  },
  async apply(write) {
    const ran = await recheckAnsweredTarget({
      subjectId: write.target.subjectId,
      data: write.detail.data as Record<string, unknown>,
    });
    return ran ? DONE : NOTHING;
  },
};
