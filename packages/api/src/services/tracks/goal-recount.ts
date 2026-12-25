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
  projectTracks,
  projects,
  sessionEvaluations,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { todayInTimeZone } from "@synap-core/types/time";
import {
  GOAL_ACCEPTANCE_DECISIONS,
  LIVE_TRACK_STATUSES,
  type GoalCriterionAcceptance,
} from "@synap-core/types/units";
import {
  MEASURE_CHECK_VERB,
  describeKept,
  describeRecount,
  type MeasureDetail,
} from "../capabilities/measure-check.js";
import {
  isNotMeasurable,
  runMeasureCheck,
} from "../capabilities/measure-check-read.js";
import { evaluateSession } from "../focus-sessions/evaluations/evaluate.js";
import type { EvaluationTx } from "../focus-sessions/evaluations/record.js";
import { goalOwnerToAsk, readGoalCriteria } from "./goal-content.js";
import { goalCountOf } from "./goal-count-reader.js";
import {
  RECOUNTED_KEY,
  decidedKey,
  readRecounted,
  type GoalRecounted,
  type RecountedLine,
} from "./goal-recount-mark.js";

const logger = createLogger({ module: "goal-recount" });

/** Checks of each {@link Listing} one tick counts again. */
export const GOAL_RECOUNT_PER_TICK = 100;

interface OneSpaceGrade {
  trackId: string;
  sessionId: string;
  userId: string;
  criterionKey: string;
  capability: string;
  statement: string;
  params: Record<string, unknown>;
  verdict: string;
  before: string;
  goalUserId: string;
  /** The goal's own criteria, with what a person decided on each. */
  goalCriteria: unknown;
}

type Counted = { passed: boolean; detail: MeasureDetail } | { reason: string };

/**
 * Listed apart, each up to the limit, so none takes another's places:
 *   accepted — open goals, checks a person accepted, until looked at once. One
 *              sent back or rejected is never listed: nothing is owed on it;
 *   open     — open goals, checks nobody decided;
 *   reached  — goals already reached, whole.
 */
const LISTINGS = ["accepted", "open", "reached"] as const;
type Listing = (typeof LISTINGS)[number];

/** The checks whose latest measured grade counted one space. THROWS. */
async function oneSpaceGrades(
  listing: Listing,
  limit: number
): Promise<OneSpaceGrade[]> {
  const db = await getDb();
  const ofGoals =
    listing !== "reached"
      ? drizzleSql`t.status IN (${drizzleSql.join(
          LIVE_TRACK_STATUSES.map((s) => drizzleSql`${s}`),
          drizzleSql`, `
        )})`
      : drizzleSql`t.status = 'completed' AND coalesce(t.metadata#>>'{recounted,reached}', '') <> 'true'`;
  const decidedAs = (
    decisions: readonly string[],
    and = drizzleSql``
  ) => drizzleSql`EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(t.criteria) = 'array'
           THEN t.criteria ELSE '[]'::jsonb END
    ) AS y(c)
    WHERE y.c->>'key' = e.criterion_key
      AND y.c#>>'{acceptance,decision}' IN (${drizzleSql.join(
        decisions.map((d) => drizzleSql`${d}`),
        drizzleSql`, `
      )}) ${and}
  )`;
  // Looked at once per decision; a mark of the first version names the check.
  const lookedAt = drizzleSql`coalesce(
    t.metadata#>'{recounted,decided}' @> to_jsonb(e.criterion_key)
    OR t.metadata#>'{recounted,decided}' @> to_jsonb(
      e.criterion_key || '@' || (y.c#>>'{acceptance,at}')
    ), false)`;
  const ofDecision = {
    open: drizzleSql`AND NOT ${decidedAs(GOAL_ACCEPTANCE_DECISIONS)}`,
    accepted: drizzleSql`AND ${decidedAs(["accepted"], drizzleSql`AND NOT ${lookedAt}`)}`,
    reached: drizzleSql`AND NOT ${decidedAs(["accepted"], drizzleSql`AND ${lookedAt}`)}`,
  }[listing];
  const result: unknown = await db.execute(drizzleSql`
    SELECT * FROM (
      SELECT DISTINCT ON (s.track_id, e.criterion_key)
             s.track_id AS "trackId",
             s.id AS "sessionId",
             s.user_id AS "userId",
             e.criterion_key AS "criterionKey",
             coalesce(carried.c->>'statement', e.criterion_key) AS "statement",
             carried.c#>>'{check,capability}' AS "capability",
             carried.c#>'{check,params}' AS "params",
             t.user_id AS "goalUserId",
             t.criteria AS "goalCriteria",
             e.verdict AS "verdict",
             e.evidence#>>'{result,value}' AS "before",
             e.evidence#>>'{result,scope}' AS "scope"
      FROM ${sessionEvaluations} e
      JOIN ${focusSessions} s ON s.id = e.session_id
      JOIN ${projectTracks} t ON t.id = s.track_id
      JOIN LATERAL (
        SELECT x.c FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(s.criteria) = 'array'
               THEN s.criteria ELSE '[]'::jsonb END
        ) AS x(c)
        WHERE x.c->>'key' = e.criterion_key
          AND x.c#>>'{check,capability}' = ${MEASURE_CHECK_VERB}
          AND x.c#>>'{check,params,params,trackId}' = s.track_id::text
        LIMIT 1
      ) carried ON true
      WHERE ${ofGoals} ${ofDecision}
        AND e.evaluator_kind = 'capability'
        AND e.evaluator_id = ${MEASURE_CHECK_VERB}
        AND NOT EXISTS (
          SELECT 1 FROM ${sessionEvaluations} h
          WHERE h.session_id = e.session_id
            AND h.criterion_key = e.criterion_key
            AND h.evaluator_kind = 'human'
        )
      ORDER BY s.track_id, e.criterion_key, e.created_at DESC,
               e.attempt DESC NULLS LAST
    ) latest
    WHERE latest."before" IS NOT NULL
      AND latest."scope" IS NULL
      ${listing === "reached" ? drizzleSql`AND latest."verdict" = 'pass'` : drizzleSql``}
    ORDER BY latest."trackId"
    LIMIT ${limit}
  `);
  // `execute` resolves to the rows (postgres-js) or to `{ rows }` (pglite).
  const rows = (
    Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
  ) as OneSpaceGrade[];
  // A full page may stop inside a goal: that goal waits, so it is told whole.
  const last = rows.at(-1)?.trackId;
  const whole = rows.filter((r) => r.trackId !== last);
  return rows.length < limit || whole.length === 0 ? rows : whole;
}

/**
 * The check, counted now. A read that FAILED throws: nothing is recorded or
 * said, and the check is still due.
 */
async function countNow(g: OneSpaceGrade): Promise<Counted> {
  try {
    return await runMeasureCheck(g.params, {
      userId: g.userId,
      workspaceId: null,
    });
  } catch (err) {
    if (!isNotMeasurable(err)) throw err;
    return { reason: err.message };
  }
}

/** The line of a check: what it says, and what it counted for whom. */
function countedLine(g: OneSpaceGrade, counted: string): RecountedLine {
  const count = goalCountOf(g);
  return {
    statement: g.statement,
    counted,
    profileSlug: count?.profileSlug ?? "",
    ...(count?.status ? { status: count.status } : {}),
  };
}

/** What a person decided about this check on the goal, or `null`. */
function decisionOn(goalCriteria: unknown, key: string) {
  return (
    readGoalCriteria(goalCriteria).find((c) => c.key === key)?.acceptance ??
    null
  );
}

/**
 * The number a person's yes stood on: the check read as met, by a count, when
 * they decided. `null`: it did not, so the yes was their own word.
 */
async function stoodOnCount(
  g: OneSpaceGrade,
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
 * The goal, held until the transaction ends. `noWait` inside a grade's write:
 * a goal's move takes the goal first and its sessions after, so waiting there
 * could block both; it throws instead, and the check stays due.
 */
async function holdGoal(tx: EvaluationTx, trackId: string, noWait = false) {
  const [goal] = await tx
    .select({
      id: projectTracks.id,
      projectId: projectTracks.projectId,
      userId: projectTracks.userId,
      criteria: projectTracks.criteria,
      metadata: projectTracks.metadata,
    })
    .from(projectTracks)
    .where(eq(projectTracks.id, trackId))
    .for("update", noWait ? { noWait: true } : {});
  return goal ?? null;
}

async function writeMark(
  tx: EvaluationTx,
  goal: { id: string; metadata: unknown },
  change: Partial<GoalRecounted>
): Promise<void> {
  const mark: GoalRecounted = {
    reached: false,
    lines: [],
    untold: [],
    decided: [],
    ...readRecounted(goal.metadata),
    ...change,
    at: new Date().toISOString(),
  };
  await tx
    .update(projectTracks)
    .set({
      metadata: drizzleSql`coalesce(${projectTracks.metadata}, '{}'::jsonb) || ${JSON.stringify({ [RECOUNTED_KEY]: mark })}::jsonb`,
    })
    .where(eq(projectTracks.id, goal.id));
}

/**
 * The line for a check a person decided, or `null`: nothing to say. Only a yes
 * given on a count that read as met, when today's count clearly does not pass.
 * One that cannot be counted, or a yes given against the count, says nothing.
 */
async function keptLine(
  g: OneSpaceGrade,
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
  g: OneSpaceGrade,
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
 * An open goal's check nobody decided: the new grade, and in the SAME write the
 * line its owner is owed, so a met check never opens without the notice. A
 * decision made since the listing refuses the grade.
 */
async function correct(
  g: OneSpaceGrade,
  now: Counted,
  said: string,
  line: RecountedLine | null
): Promise<boolean> {
  const out = await evaluateSession({
    sessionId: g.sessionId,
    userId: g.userId,
    kinds: ["capability"],
    criterionKeys: [g.criterionKey],
    recount: {
      said,
      now,
      inWrite: async (tx) => {
        const goal = await holdGoal(tx, g.trackId, true);
        if (!goal) return "The goal is gone.";
        if (decisionOn(goal.criteria, g.criterionKey))
          return "A person decided this check on the goal.";
        if (line) {
          const untold = readRecounted(goal.metadata)?.untold ?? [];
          await writeMark(tx, goal, { untold: [...untold, line] });
        }
        return null;
      },
    },
  });
  return (
    out.status === "evaluated" &&
    out.results.some((r) => r.key === g.criterionKey && r.status === "recorded")
  );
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
  const tell = async (trackId: string, reached?: RecountedLine[]) => {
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
    for (const g of await oneSpaceGrades(listing, limit)) {
      if (!lines.has(g.trackId)) lines.set(g.trackId, []);
      try {
        const decision = decisionOn(g.goalCriteria, g.criterionKey);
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
      // Read from the goals, not from `lines`: what a tick that stopped wrote
      // and did not tell is told by the next one.
      for (const trackId of await untoldGoals(limit)) await tell(trackId);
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

/** The goals with lines written and not told. THROWS. */
async function untoldGoals(limit: number): Promise<string[]> {
  const rows = await (
    await getDb()
  )
    .select({ id: projectTracks.id })
    .from(projectTracks)
    .where(
      drizzleSql`${projectTracks.metadata}#>'{recounted,untold,0}' IS NOT NULL`
    )
    .orderBy(projectTracks.id)
    .limit(limit);
  return rows.map((r) => r.id);
}

/**
 * Move what the goal's owner is owed into its mark and owe the notice, in ONE
 * transaction, so a crash leaves both or neither. The fact is the goal's own
 * update; the built-in rule `builtin:recounted-goal-told` listens to its
 * `recounted`. `reached`: the lines of a goal already reached, which is then
 * never counted again. Returns whether there was something to tell. THROWS:
 * it stays due.
 */
async function markAndTell(
  trackId: string,
  reached?: RecountedLine[]
): Promise<boolean> {
  const db = await getDb();
  const owed = await db.transaction(async (tx) => {
    const goal = await holdGoal(tx, trackId);
    const mark = readRecounted(goal?.metadata);
    if (!goal || (reached && mark?.reached)) return null;
    const lines = [...(mark?.untold ?? []), ...(reached ?? [])];
    if (!reached && lines.length === 0) return null;
    await writeMark(tx, goal, {
      lines,
      untold: [],
      ...(reached ? { reached: true } : {}),
    });
    if (lines.length === 0) return null;
    const [project] = await tx
      .select({ workspaceId: projects.workspaceId })
      .from(projects)
      .where(eq(projects.id, goal.projectId));
    return oweEvent(tx, {
      subjectType: "track",
      action: "update",
      subjectId: trackId,
      userId: goal.userId,
      workspaceId: project?.workspaceId ?? null,
      data: {
        trackId,
        projectId: goal.projectId,
        recounted: reached ? "reached" : "open",
      },
      source: "system",
      delivery: "full",
    });
  });
  if (owed) await dispatchOwed(owed);
  return owed !== null;
}
