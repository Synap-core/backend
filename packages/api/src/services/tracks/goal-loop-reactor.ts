/**
 * The goal loop's EVENT seams (work model W4) — the moments a goal may need
 * its next run, read off events that already exist:
 *
 *   · `focus_session.closed` — a run ended; if it was filed into a goal, that
 *     goal looks again. A built-in rule, `builtin:ended-run-moves-its-goal`
 *     (`services/reactions/goal-loop-effect.ts`), through
 *     {@link runGoalLoopAfterClose}: a failure fails the rule and is retried;
 *   · `track.update` — the goal's status moved (`applyTrackStatus`) or a
 *     person switched its loop on (`applyTrackDirection`). Still the reactor
 *     below (its fact is not owed yet: W2).
 *
 * Both only route: the goal id → `runGoalLoop`, then the pathway re-plan
 * beside it (`runPathwayReplan`, P9: a step of a pathway that ended without
 * delivering), each re-reading every fact itself (a replayed event can never
 * make either propose twice past its one-pending rule). The hourly re-check is
 * the reaper's tick (`sweepGoalLoops`), not this file.
 */

import { createLogger } from "@synap-core/core";
import { registerReactor, type Reactor } from "@synap/events";
import { runGoalLoop } from "./goal-loop.js";
import { runPathwayReplan } from "./pathway-replan.js";

const logger = createLogger({ module: "goal-loop-reactor" });

/**
 * The goal looks again: the next run, then the pathway re-plan beside it.
 * Each runs even when the other failed; the first failure is then thrown.
 * Answers whether either filed something.
 */
export async function runGoalLoopAfterClose(goalId: string): Promise<boolean> {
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

export const goalLoopReactor: Reactor = {
  id: "goal-loop",
  match: (payload) =>
    payload.subjectType === "track" && payload.action === "update",
  async handler(payload) {
    const goalId =
      (payload.data?.trackId as string | undefined) ??
      payload.subjectId ??
      null;
    if (!goalId) return;
    // A reactor's failure is only a warning nobody reads: already logged above.
    await runGoalLoopAfterClose(goalId).catch(() => undefined);
  },
};

let registered = false;

/** Register the reactor. Called once at API boot (`apps/api/src/index.ts`). */
export function registerGoalLoopReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(goalLoopReactor);
  logger.info("Registered goal loop reactor");
}
