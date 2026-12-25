/**
 * COUNT AGAIN what a goal's checks counted in one space only.
 *
 * Until 2026-12-25 a goal's counted check (`measure.check` naming the goal)
 * read the RUN's space, not the project across spaces. Two wrongs stay behind
 * on goals that ran: a pass that was never true ("none is overdue", counted
 * where there are none) and is never measured again, and a fail that was never
 * true, whose spent tries stop the check for good.
 *
 * WHICH: per goal and criterion, the LATEST measured grade, when it holds a
 * number with no `scope` (`MeasureDetail.scope`, written since). A run or a
 * criterion a person graded is left alone: their word is final.
 *
 * WHAT A PERSON DECIDED ON THE GOAL (accepted, sent back, rejected) IS NOT
 * CHANGED, whatever the new number says: no grade is written, for any later
 * grade could undo it (`deriveGoalCriteria`). When they accepted it on a count
 * that read as met and today's does not pass, the owner is told once, and that
 * the yes stands. This corrects the POD's error; a count that changes because
 * the work changed after the yes is another matter, and may open the check.
 *
 *   · An OPEN goal: counted again through the one evaluation door
 *     (`evaluateSession`, `recount`) on the run that gave the grade. The old
 *     grade stays; the new one says the day and both numbers. That new grade
 *     is what makes it once.
 *   · A goal already REACHED: its passes are counted again, its grades and its
 *     status are left as they are, and the mark on it
 *     (`goal-recount-mark.ts`) makes it once.
 *
 * A read that FAILED (the database was away) is not an answer: nothing is
 * recorded or said, and the check stays due.
 *
 * WHOSE RIGHTS: the run's owner's, as every grade of that run.
 *
 * WHO IS TOLD: the goal's owner, when a check that read as met does not pass:
 * a fact owed with the mark, and a built-in rule (`goal-recount-notice.ts`).
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  getDb,
  lte,
  personTimeZone,
  sessionEvaluations,
} from "@synap/database";
import { todayInTimeZone } from "@synap-core/types/time";
import type { GoalCriterionAcceptance } from "@synap-core/types/units";
import {
  describeKept,
  describeRecount,
} from "../capabilities/measure-check.js";
import { goalOwnerToAsk } from "./goal-content.js";
import {
  correct,
  countNow,
  countedLine,
  decisionOn,
  holdGoal,
  markAndTell,
  measuredGrades,
  tellOwed,
  writeMark,
  type MeasuredGrade,
} from "./goal-measured.js";
import {
  decidedKey,
  readRecounted,
  type RecountedLine,
} from "./goal-recount-mark.js";

const logger = createLogger({ module: "goal-recount" });

/** Checks of each listing (`goal-measured.ts`) one tick counts again. */
export const GOAL_RECOUNT_PER_TICK = 100;

const LISTINGS = ["accepted", "open", "reached"] as const;

/**
 * The number a person's yes stood on: the check read as met, by a count, when
 * they decided. `null`: it did not, so the yes was their own word.
 */
async function stoodOnCount(
  g: MeasuredGrade,
  at: string
): Promise<number | null> {
  const [stood] = await (
    await getDb()
  )
    .select({
      kind: sessionEvaluations.evaluatorKind,
      verdict: sessionEvaluations.verdict,
      value: drizzleSql<
        string | null
      >`${sessionEvaluations.evidence}#>>'{result,value}'`,
    })
    .from(sessionEvaluations)
    .innerJoin(
      focusSessions,
      eq(focusSessions.id, sessionEvaluations.sessionId)
    )
    .where(
      and(
        eq(focusSessions.trackId, g.trackId),
        eq(sessionEvaluations.criterionKey, g.criterionKey),
        lte(sessionEvaluations.createdAt, new Date(at))
      )
    )
    .orderBy(desc(sessionEvaluations.createdAt))
    .limit(1);
  return stood?.kind === "capability" &&
    stood.verdict === "pass" &&
    stood.value !== null
    ? Number(stood.value)
    : null;
}

/**
 * The line for a check a person decided, or `null`: nothing to say. Only a yes
 * given on a count that read as met, when today's count clearly does not pass.
 * One that cannot be counted, or a yes given against the count, says nothing.
 */
async function keptLine(
  g: MeasuredGrade,
  decision: GoalCriterionAcceptance
): Promise<RecountedLine | null> {
  if (decision.decision !== "accepted") return null;
  const before = await stoodOnCount(g, decision.at);
  if (before === null) return null;
  const now = await countNow(g);
  if (!("passed" in now) || now.passed) return null;
  const db = await getDb();
  const owner = await goalOwnerToAsk({ id: g.trackId, userId: g.goalUserId });
  const day = todayInTimeZone(await personTimeZone(db, owner));
  return {
    ...countedLine(g, describeKept(before, now.detail, day)),
    keptBy: decision.by,
  };
}

/** An open goal's check a person decided: looked at once, no grade written. */
async function leaveDecided(
  g: MeasuredGrade,
  decision: GoalCriterionAcceptance
): Promise<void> {
  const line = await keptLine(g, decision);
  await (
    await getDb()
  ).transaction(async (tx) => {
    const goal = await holdGoal(tx, g.trackId);
    // Decided again meanwhile: looked at again at the next tick.
    if (decisionOn(goal?.criteria, g.criterionKey)?.at !== decision.at) return;
    const mark = readRecounted(goal!.metadata);
    await writeMark(tx, goal!, {
      decided: [
        ...(mark?.decided ?? []),
        decidedKey(g.criterionKey, decision.at),
      ],
      untold: [...(mark?.untold ?? []), ...(line ? [line] : [])],
    });
  });
}

/**
 * Count again, and tell the owners. One check's failure never stops the
 * others; it is still due at the next tick. A failed listing THROWS.
 */
export async function recountGoalChecks(
  limit: number = GOAL_RECOUNT_PER_TICK
): Promise<{ recounted: number; corrected: number }> {
  let recounted = 0;
  let corrected = 0;
  const tell = async (trackId: string, reached: RecountedLine[]) => {
    try {
      if (await markAndTell(trackId, reached)) corrected++;
    } catch (err) {
      logger.error({ err, goalId: trackId }, "goal recount: owner not told");
    }
  };
  for (const listing of LISTINGS) {
    const open = listing !== "reached";
    const lines = new Map<string, RecountedLine[]>();
    const failed = new Set<string>();
    const { grades } = await measuredGrades({ listing, limit });
    for (const g of grades) {
      if (!lines.has(g.trackId)) lines.set(g.trackId, []);
      try {
        const decision = decisionOn(g.asked, g.criterionKey);
        if (decision) {
          if (open) {
            await leaveDecided(g, decision);
          } else {
            const kept = await keptLine(g, decision);
            if (kept) lines.get(g.trackId)!.push(kept);
          }
          continue;
        }
        const now = await countNow(g);
        const db = await getDb();
        const said = describeRecount(
          Number(g.before),
          "detail" in now ? now.detail : now,
          todayInTimeZone(await personTimeZone(db, g.userId))
        );
        const line =
          g.verdict === "pass" && !("passed" in now && now.passed)
            ? countedLine(g, said)
            : null;
        if (open && !(await correct(g, now, said, line))) continue;
        recounted++;
        if (line) lines.get(g.trackId)!.push(line);
      } catch (err) {
        failed.add(g.trackId);
        logger.error(
          { err, goalId: g.trackId, criterionKey: g.criterionKey },
          "goal recount: one check failed"
        );
      }
    }
    // Both are told in one notice.
    if (listing === "accepted") continue;
    if (listing === "open") {
      corrected += (await tellOwed(limit)).told;
      continue;
    }
    for (const [trackId, wrong] of lines) {
      // A reached goal is told as a whole: a failed read leaves all of it for
      // the next tick.
      if (!failed.has(trackId)) await tell(trackId, wrong);
    }
  }
  return { recounted, corrected };
}
