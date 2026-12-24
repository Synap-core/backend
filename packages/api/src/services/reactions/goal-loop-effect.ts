/**
 * The `run_goal_loop` effect (`builtin:ended-run-moves-its-goal`): a session
 * filed into a goal ended, so the goal looks again (`tracks/goal-loop-reactor.ts`
 * `runGoalLoopAfterClose`: the next run, then the pathway re-plan). An act:
 * each proposes at most one pending revision, however often it is asked.
 */
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { db, eq, focusSessions } from "@synap/database";
import { runGoalLoopAfterClose as unlistedGoalCall } from "../tracks/goal-loop-reactor.js";
import { readEffectTarget } from "./effect-targets.js";

export const goalLoopEffect: TargetedEffect<"run_goal_loop"> = {
  key: "run_goal_loop",
  async planFor(target) {
    if (target.subjectType !== "focus_session") return null;
    // The ROW says which goal the run was filed into, not the fact.
    const [run] = await db
      .select({ trackId: focusSessions.trackId })
      .from(focusSessions)
      .where(eq(focusSessions.id, target.subjectId))
      .limit(1);
    if (!run?.trackId) return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    return {
      kind: "act",
      target,
      to: "run_goal_loop",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: { goalId: run.trackId },
      say: {
        name: facts.name ?? "",
        applied: `Proposed what comes next for the goal of “${facts.name ?? "it"}”.`,
      },
    };
  },
  async apply(write) {
    return (await unlistedGoalCall(String(write.detail.goalId)))
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const goalLoopReactionEffect = targetedReactionEffect(goalLoopEffect);
