/**
 * AN OPEN GOAL'S COUNTED CHECKS, MEASURED AGAIN EVERY HOUR.
 *
 * A count is right at the moment it is made. "No invoice is overdue" was met
 * last week and an invoice became late since; nothing measured it again,
 * because a run never repeats a check that passed. So the goals' hourly sweep
 * does, for goals that are open.
 *
 * WHAT A PERSON DECIDED, and why it differs from the recount: there the POD had
 * counted wrongly, so their word stands; here the WORK changed after it. So a
 * count that falls takes a yes back (`deriveGoalCriteria`) and they are told,
 * when the yes stood on a count that passed. Given without one, or against it,
 * it is their own word, and no count takes it back. One that can no longer be
 * made takes nothing back either: it says nothing against the yes. And
 * a check they sent back or rejected is never met by the count alone.
 *
 * A NEW PERIOD starts at 0. A check that counts over a calendar period
 * (`period: "month"`, in the goal owner's zone) and was met in an earlier one
 * is not "taken back" when the next begins: "12 books this year", met in
 * December, reads 0 on 1 January. The new count is written and nobody is
 * told. A person's yes belongs to the period it was given in: the new
 * period's count asks again, whether the yes stood on a count or not. A
 * check with no period keeps the rule above.
 *
 * WHICH: every check that counts for its goal (`measure.check` naming it), with
 * a date in it or not, from its latest grade on any run: one whose tries are
 * spent and one whose run is closed too. A check no run has graded yet is not
 * here: `goal-first-count.ts` has it.
 *
 * WRITES ONLY A CHANGE, both ways: met → not met (or not measurable any more),
 * not met → met. The new grade goes on the run that gave the last one, through
 * the one evaluation door, and spends none of its tries. While the answer is
 * the same nothing is written and nobody is told.
 *
 * A READ THAT FAILED is no answer: the grade stays as it is, and the sweep
 * reports the failure. Never a 0.
 *
 * WHO IS TOLD: the goal's owner, once per change from met to not met, in the
 * goal's own words (`goal-recount-notice.ts`).
 *
 * COST: one count per check, at most {@link GOAL_RECHECK_PER_TICK} an hour;
 * the next hour goes on where this one stopped. The place is kept in memory:
 * a restart begins again at the first goal.
 */
import { createLogger } from "@synap-core/core";
import { getDb, personTimeZone } from "@synap/database";
import { factJobId, getBoss } from "@synap/events";
import {
  GOAL_COUNT_DELAY_SECONDS,
  GOAL_COUNT_QUEUE,
  type GoalCountJobData,
} from "@synap/jobs/workers/goal-count-worker.js";
import { periodStartIn, todayInTimeZone } from "@synap-core/types/time";
import { sameCriterionCheck } from "@synap-core/types/units";
import {
  MEASURE_PERIODS,
  describeMeasure,
  describeTurned,
  type MeasurePeriod,
} from "../capabilities/measure-check.js";
import { readGoalCriteria } from "./goal-content.js";
import {
  correct,
  countNow,
  countedLine,
  decisionOn,
  markAndTell,
  measuredGrades,
  stoodOnCount,
  tellOwed,
  type MeasuredGrade,
} from "./goal-measured.js";
import type { RecountedLine } from "./goal-recount-mark.js";

const logger = createLogger({ module: "goal-recheck" });

export const GOAL_RECHECK_PER_TICK = 100;

/** The last goal the previous tick measured. */
let after: string | null = null;

/** Tests only. */
export function resetGoalRecheckForTests(): void {
  after = null;
}

/** Is this run's check still the one the goal asks? */
export function stillAsked(g: MeasuredGrade): boolean {
  const asked = readGoalCriteria(g.asked).find((c) => c.key === g.criterionKey);
  return (
    !!asked &&
    sameCriterionCheck(g.criterionKey, asked, {
      statement: g.statement,
      check: g.check,
    })
  );
}

/**
 * Measure again, record what changed, tell the owners. One check's failure
 * never stops the others. A failed listing THROWS.
 */
export async function recheckGoalCounts(
  limit: number = GOAL_RECHECK_PER_TICK,
  /** False: the caller tells the owners (`tellOwed`), with its own lines. */
  tell = true
): Promise<{ checked: number; changed: number; failed: number }> {
  const { grades, more } = await measuredGrades({
    listing: "measured",
    limit,
    after,
  });
  // No more: the round is over, and the next tick starts at the first goal.
  after = more ? (grades.at(-1)?.trackId ?? null) : null;
  const out = await recheckGrades(grades);
  if (tell) out.failed += (await tellOwed(limit)).failed;
  return out;
}

/**
 * The same for ONE goal, now: an approval may have changed what it counts
 * (`count-goal-effect.ts`). The hourly round keeps its place. THROWS when the
 * goal cannot be listed or its owner told; both stay due for the hour.
 */
export async function recheckGoal(
  trackId: string
): Promise<{ checked: number; changed: number; failed: number }> {
  const { grades } = await measuredGrades({
    listing: "measured",
    limit: GOAL_RECHECK_PER_TICK,
    trackId,
  });
  const out = await recheckGrades(grades);
  // A run that closed ungraded has no grade to measure again: its first count
  // is made here too, or an approval that met it would show nothing for an
  // hour. Lazy: `goal-first-count.ts` imports this module (`stillAsked`).
  const { countUngradedChecks } = await import("./goal-first-count.js");
  out.failed += (
    await countUngradedChecks(GOAL_RECHECK_PER_TICK, trackId)
  ).failed;
  await markAndTell(trackId);
  return out;
}

/**
 * Queue {@link recheckGoal} for shortly after an approval. The job id comes
 * from the approval's fact, so a second delivery queues nothing more.
 */
export async function enqueueGoalCount(
  trackId: string,
  factId: string,
  reactionId: string
): Promise<void> {
  await getBoss().send(
    GOAL_COUNT_QUEUE,
    { trackId } satisfies GoalCountJobData,
    {
      id: factJobId(factId, reactionId, GOAL_COUNT_QUEUE, 0),
      startAfter: GOAL_COUNT_DELAY_SECONDS,
      retryLimit: 3,
      retryDelay: 60,
    }
  );
}

async function recheckGrades(
  grades: readonly MeasuredGrade[]
): Promise<{ checked: number; changed: number; failed: number }> {
  let checked = 0;
  let changed = 0;
  let failed = 0;
  for (const g of grades) {
    if (!stillAsked(g)) continue;
    const decision = decisionOn(g.asked, g.criterionKey);
    if (decision && decision.decision !== "accepted") continue;
    checked++;
    try {
      const now = await countNow(g);
      const verdict =
        "passed" in now ? (now.passed ? "pass" : "fail") : "unmeasured";
      const was = g.verdict;
      // Graded, or answered, in an earlier period, and not met in this one:
      // the new period starts at 0, untold, and asks again (once: its grade
      // is then this period's).
      const began =
        verdict !== "pass" && (was === "pass" || decision)
          ? await newPeriodOf(g, decision?.at)
          : null;
      // Not measurable is news only where a count alone said it was met.
      if (
        !began &&
        (verdict === was ||
          (verdict === "unmeasured" && (was !== "pass" || decision)))
      )
        continue;
      // Any later grade but a pass takes a yes back: only a fall from the
      // count it stood on may, within one period.
      if (
        !began &&
        decision &&
        verdict !== "pass" &&
        !(await stoodOnCount(g, decision.at))
      )
        continue;
      const day = todayInTimeZone(
        await personTimeZone(await getDb(), g.userId)
      );
      const words =
        "detail" in now
          ? describeMeasure(now.detail)
          : `Not measured. ${now.reason}`;
      const line: RecountedLine | null =
        was === "pass" && !began
          ? {
              ...countedLine(
                g,
                describeTurned("detail" in now ? now.detail : now)
              ),
              turned: true,
            }
          : null;
      const said = began
        ? `A new ${began} began; checked again on ${day}. ${words}`
        : `Checked again on ${day}. ${words}`;
      if (await correct(g, now, said, line)) changed++;
    } catch (err) {
      failed++;
      logger.error(
        { err, goalId: g.trackId, criterionKey: g.criterionKey },
        "goal re-check: a count could not be read; its grade stays as it is"
      );
    }
  }
  return { checked, changed, failed };
}

/**
 * The calendar period of a check whose latest grade, and the person's yes if
 * there is one, were made before the period running now began, in the goal
 * owner's zone; `null` for a check with no period, or graded or answered in
 * this one.
 */
async function newPeriodOf(
  g: MeasuredGrade,
  decidedAt?: string
): Promise<MeasurePeriod | null> {
  const period = (g.params as { period?: unknown }).period;
  if (!(MEASURE_PERIODS as readonly unknown[]).includes(period)) return null;
  if (g.gradedAt === undefined) return null;
  const tz = await personTimeZone(await getDb(), g.goalUserId);
  const start = periodStartIn(new Date(), period as MeasurePeriod, tz);
  return Number(g.gradedAt) < start.getTime() &&
    (decidedAt === undefined || Date.parse(decidedAt) < start.getTime())
    ? (period as MeasurePeriod)
    : null;
}
