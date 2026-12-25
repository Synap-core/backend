/**
 * The `grade_ended_run` effect (`builtin:ended-run-is-graded`): a closed run
 * the pod ran, or a session an agent closed itself, gets ONE grading job
 * (`focus-sessions/grade-ended-run.ts`, which says which). An act: the job id comes from the close fact, so a
 * second delivery queues nothing more.
 */
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { isReactionFact } from "@synap/jobs/utils/reactions.js";
import {
  endedRunDue,
  enqueueEndedRunGrade,
} from "../focus-sessions/grade-ended-run.js";
import { readEffectTarget } from "./effect-targets.js";

export const gradeEndedRunEffect: TargetedEffect<"grade_ended_run"> = {
  key: "grade_ended_run",
  async planFor(target, _params, source) {
    if (target.subjectType !== "focus_session") return null;
    // The close says whose rule grades it: an agent's carries its promise.
    const close = source.transition;
    const due = await endedRunDue(
      target.subjectId,
      isReactionFact(close) ? close.data : {}
    );
    if (!due) return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    return {
      kind: "act",
      target,
      to: "grade_ended_run",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: { factId: source.transition.transitionId, ...due },
      say: {
        name: facts.name ?? "",
        applied: `Asked for “${facts.name ?? "it"}” to be graded.`,
      },
    };
  },
  async apply(write) {
    return (await enqueueEndedRunGrade(
      write.target.subjectId,
      String(write.detail.factId),
      write.detail.agentClose === true ? true : undefined
    ))
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const gradeEndedRunReactionEffect =
  targetedReactionEffect(gradeEndedRunEffect);
