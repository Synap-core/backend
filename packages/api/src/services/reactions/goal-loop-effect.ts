/**
 * The `run_goal_loop` effect: the goal looks again, the next run, then the
 * pathway re-plan beside it (P9: a step that ended without delivering). Two
 * rules name it:
 *   - `builtin:ended-run-moves-its-goal`: a session filed into the goal ended;
 *   - `builtin:changed-goal-looks-for-next`: the goal itself changed (its
 *     status moved, its loop was switched on).
 * An act that only routes: each half re-reads every fact itself and proposes
 * at most one pending revision, however often it is asked. The hourly
 * re-check is the reaper's tick (`sweepGoalLoops`).
 */
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { createLogger } from "@synap-core/core";
import { db, eq, focusSessions } from "@synap/database";
import { runGoalLoop } from "../tracks/goal-loop.js";
import { runPathwayReplan } from "../tracks/pathway-replan.js";
import { readEffectTarget } from "./effect-targets.js";

const logger = createLogger({ module: "goal-loop-effect" });

/**
 * Each half runs even when the other failed; the first failure is then
 * thrown, so the job is retried. Answers whether either filed something.
 */
async function runGoalLoopFor(goalId: string): Promise<boolean> {
  let filed = false;
  let failure: unknown = null;
  try {
    const result = await runGoalLoop(goalId);
    if (result.status === "proposed") {
      filed = true;
      logger.info(
        { goalId, proposalId: result.proposalId, carry: result.carry },
        "goal loop proposed the next run"
      );
    }
  } catch (error) {
    failure = error;
    logger.error({ error, goalId }, "goal loop failed on an event");
  }
  try {
    // It logs its own filing (its audit line), whoever called it.
    if ((await runPathwayReplan(goalId)).status === "proposed") filed = true;
  } catch (error) {
    failure ??= error;
    logger.error({ error, goalId }, "pathway re-plan failed on an event");
  }
  if (failure) throw failure;
  return filed;
}

/** The goal an ended session was filed into: its ROW says, not the fact. */
async function goalOfSession(sessionId: string): Promise<string | null> {
  const [run] = await db
    .select({ trackId: focusSessions.trackId })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return run?.trackId ?? null;
}

const goalLoopEffect: TargetedEffect<"run_goal_loop"> = {
  key: "run_goal_loop",
  async planFor(target) {
    const onGoal = target.subjectType === "track";
    if (!onGoal && target.subjectType !== "focus_session") return null;
    const goalId = onGoal
      ? target.subjectId
      : await goalOfSession(target.subjectId);
    if (!goalId) return null;
    const facts = await readEffectTarget(target);
    if (!facts) return null;
    const it = `“${facts.name ?? "it"}”`;
    return {
      kind: "act",
      target,
      to: "run_goal_loop",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: facts.ownerUserId,
      detail: { goalId },
      say: {
        name: facts.name ?? "",
        applied: onGoal
          ? `Proposed what comes next for ${it}.`
          : `Proposed what comes next for the goal of ${it}.`,
      },
    };
  },
  async apply(write) {
    return (await runGoalLoopFor(String(write.detail.goalId)))
      ? { status: "applied", transitionIds: [] }
      : { status: "unchanged" };
  },
};

export const goalLoopReactionEffect = targetedReactionEffect(goalLoopEffect);
