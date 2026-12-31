/**
 * WHAT A GOAL'S COUNTED CHECKS STAND ON, for the hourly sweeps that measure
 * them again: the recount of what was counted in one space only
 * (`goal-recount.ts`) and the re-check of open goals (`goal-recheck.ts`). The
 * latest measured grade per goal and criterion, the count made now, the
 * corrected grade, and the mark that tells the goal's owner.
 */
import {
  and,
  asc,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  getDb,
  lte,
  projectTracks,
  projects,
  sessionEvaluations,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { dispatchOwed, oweEvent } from "@synap/events";
import type { SessionCriterion } from "@synap/playbooks";
import { DAY_MS } from "@synap-core/types/time";
import {
  GOAL_ACCEPTANCE_DECISIONS,
  LIVE_TRACK_STATUSES,
  sameCriterionCheck,
  type CriterionCheckContract,
} from "@synap-core/types/units";
import {
  MEASURE_CHECK_VERB,
  type MeasureDetail,
} from "../capabilities/measure-check.js";
import {
  NotAllSeen,
  isNotMeasurable,
  runMeasureCheck,
  type MeasureOptions,
} from "../capabilities/measure-check-read.js";
import { evaluateSession } from "../focus-sessions/evaluations/evaluate.js";
import type { EvaluationTx } from "../focus-sessions/evaluations/record.js";
import { BOARD_WINDOW_DAYS } from "../lifecycle/board.js";
import { readGoalCriteria } from "./goal-content.js";
import { goalCountOf } from "./goal-count-reader.js";
import {
  RECOUNTED_KEY,
  readRecounted,
  type GoalRecounted,
  type RecountedLine,
} from "./goal-recount-mark.js";

const logger = createLogger({ module: "goal-measured" });

/** The verdict of a check nobody has graded (`goal-first-count.ts`). */
export const UNGRADED = "none";

export interface MeasuredGrade {
  trackId: string;
  sessionId: string;
  /** The run's owner: whose rights count. */
  userId: string;
  criterionKey: string;
  capability: string;
  statement: string;
  params: Record<string, unknown>;
  /** The run's whole check, to compare with the goal's. */
  check: SessionCriterion["check"];
  verdict: string;
  /**
   * The goal's last count of this check when it was listed ({@link lastCount});
   * absent on an {@link UNGRADED} one, which has none.
   */
  lastCountId?: string;
  /** The number it holds; null when it was not measured. */
  before: string | null;
  goalUserId: string;
  /** The goal's own criteria: as it asks them today, with what a person decided. */
  asked: unknown;
  /** When the goal began, in ms. */
  goalBegan: number | string;
  /** When the latest grade was made, in ms; absent on an {@link UNGRADED} one. */
  gradedAt?: number | string;
}

export type Counted =
  | { passed: boolean; detail: MeasureDetail }
  /** `short`: it was counted, and did not reach the bar for this reader. */
  | { reason: string; short?: true };

/**
 * The grades a sweep asks for. The first three hold a number counted in one
 * space only, and are listed apart, each up to the limit, so none takes
 * another's places:
 *   accepted — open goals, checks a person accepted, until looked at once. One
 *              sent back or rejected is never listed: nothing is owed on it;
 *   open     — open goals, checks nobody decided;
 *   reached  — goals already reached, whole;
 *   measured — open goals, any other grade, whoever decided.
 */
export type Listing = "accepted" | "open" | "reached" | "measured";

/**
 * The id of the last count recorded for this check on any run of the goal.
 * Read by the listing and again in the write, the SAME way: another id then
 * means somebody counted it meanwhile.
 */
const lastCount = (trackId: unknown, criterionKey: unknown) => drizzleSql`(
  SELECT n.id FROM ${sessionEvaluations} n
  JOIN ${focusSessions} ns ON ns.id = n.session_id
  WHERE ns.track_id = ${trackId}
    AND n.criterion_key = ${criterionKey}
    AND n.evaluator_kind = 'capability'
    AND n.evaluator_id = ${MEASURE_CHECK_VERB}
  ORDER BY n.created_at DESC, n.attempt DESC NULLS LAST, n.id
  LIMIT 1)`;

/**
 * The latest measured grade per goal and criterion, on a run that still
 * carries the check. A run's criterion a person graded is left out: their
 * word is final (`measured`: on any run of the goal). THROWS. By goal, after
 * `after`.
 */
export async function measuredGrades(p: {
  listing: Listing;
  limit: number;
  after?: string | null;
  /** This goal alone. */
  trackId?: string;
}): Promise<{ grades: MeasuredGrade[]; more: boolean }> {
  const db = await getDb();
  const ofGoals =
    p.listing !== "reached"
      ? drizzleSql`t.status IN (${drizzleSql.join(
          LIVE_TRACK_STATUSES.map((s) => drizzleSql`${s}`),
          drizzleSql`, `
        )})`
      : drizzleSql`t.status = 'completed' AND coalesce(t.metadata#>>'{recounted,reached}', '') <> 'true'`;
  const oneSpace = drizzleSql`(latest."before" IS NOT NULL AND latest."scope" IS NULL)`;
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
    measured: drizzleSql``,
    reached: drizzleSql`AND NOT ${decidedAs(["accepted"], drizzleSql`AND ${lookedAt}`)}`,
  }[p.listing];
  const result: unknown = await db.execute(drizzleSql`
    SELECT latest.*, ${lastCount(
      drizzleSql`latest."trackId"`,
      drizzleSql`latest."criterionKey"`
    )} AS "lastCountId"
    FROM (
      SELECT DISTINCT ON (s.track_id, e.criterion_key)
             s.track_id AS "trackId",
             s.id AS "sessionId",
             s.user_id AS "userId",
             e.criterion_key AS "criterionKey",
             coalesce(carried.c->>'statement', e.criterion_key) AS "statement",
             carried.c#>>'{check,capability}' AS "capability",
             carried.c#>'{check,params}' AS "params",
             carried.c->'check' AS "check",
             e.verdict AS "verdict",
             e.evidence#>>'{result,value}' AS "before",
             e.evidence#>>'{result,scope}' AS "scope",
             t.user_id AS "goalUserId",
             t.criteria AS "asked",
             extract(epoch FROM t.created_at) * 1000 AS "goalBegan",
             extract(epoch FROM e.created_at) * 1000 AS "gradedAt"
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
        ${p.after ? drizzleSql`AND s.track_id > ${p.after}::uuid` : drizzleSql``}
        ${p.trackId ? drizzleSql`AND s.track_id = ${p.trackId}::uuid` : drizzleSql``}
        AND e.evaluator_kind = 'capability'
        AND e.evaluator_id = ${MEASURE_CHECK_VERB}
        AND NOT EXISTS (
          SELECT 1 FROM ${sessionEvaluations} h
          JOIN ${focusSessions} hs ON hs.id = h.session_id
          WHERE hs.track_id = s.track_id
            ${p.listing === "measured" ? drizzleSql`` : drizzleSql`AND h.session_id = e.session_id`}
            AND h.criterion_key = e.criterion_key
            AND h.evaluator_kind = 'human'
        )
      ORDER BY s.track_id, e.criterion_key, e.created_at DESC,
               e.attempt DESC NULLS LAST
    ) latest
    WHERE ${p.listing === "measured" ? drizzleSql`NOT ${oneSpace}` : oneSpace}
      ${p.listing === "reached" ? drizzleSql`AND latest."verdict" = 'pass'` : drizzleSql``}
    ORDER BY latest."trackId"
    LIMIT ${p.limit}
  `);
  // `execute` resolves to the rows (postgres-js) or to `{ rows }` (pglite).
  const rows = (
    Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
  ) as MeasuredGrade[];
  // A full page may stop inside a goal: that goal waits, so it is told whole.
  const last = rows.at(-1)?.trackId;
  const whole = rows.filter((r) => r.trackId !== last);
  const more = rows.length === p.limit;
  return { grades: more && whole.length > 0 ? whole : rows, more };
}

async function count(
  g: MeasuredGrade,
  opts?: MeasureOptions
): Promise<Counted> {
  try {
    return await runMeasureCheck(
      g.params,
      { userId: g.userId, workspaceId: null },
      // One that reads as met stays so while there is nothing to count.
      { ...opts, emptyPasses: g.verdict === "pass" }
    );
  } catch (err) {
    if (!isNotMeasurable(err)) throw err;
    return {
      reason: err.message,
      ...(err instanceof NotAllSeen ? { short: true as const } : {}),
    };
  }
}

/**
 * The check, counted now. A read that FAILED throws: nothing is recorded or
 * said, and the check is still due.
 *
 * TIME ALONE NEVER MAKES IT FALL. A finished column counts only what entered it
 * in the last {@link BOARD_WINDOW_DAYS} days, so "two deals are won" would stop
 * being met a month after they were, with nothing changed. An "at least" that
 * has been met is counted from where it was the FIRST time (the sweeps write
 * passes of their own: the last one would move the window): what had entered by
 * that window, or since the goal began if that is earlier (the pod's first
 * count looks back so far), and STILL stands there, with no end. So a deal
 * moved back or deleted is missed, and one from before both never fills its
 * place. A check that names its own `windowDays` or `period` asks about a
 * period, and falls with it. One that was refused is not counted twice.
 * A number field (`entities.aggregate`) is read since the goal began by the
 * verb itself (`runMeasureCheck`), here as on its first count.
 */
export async function countNow(g: MeasuredGrade): Promise<Counted> {
  const now = await count(g);
  if ("passed" in now ? now.passed : !now.short) return now;
  if (!leavesByTime(g)) return now;
  const metAt = await firstMetAt(g);
  if (metAt === null) return now;
  const from = Math.min(
    metAt - BOARD_WINDOW_DAYS * DAY_MS,
    Number(g.goalBegan)
  );
  const since = await count(g, {
    boardDays: Math.ceil((Date.now() - from) / DAY_MS),
  });
  return "passed" in since ? since : now;
}

/**
 * The check counted by the pod for a goal no run counted for (the founder, 26
 * December 2026): only what was FINISHED since the goal began, by the day a
 * thing moved into its status, never its last edit; with no logged move, the
 * day it was made (an old invoice imported as paid today counts as today's). A
 * check that names its own window stays inside it too. A number field
 * (`entities.aggregate`) reads only the records dated (its `dateField`, else
 * when they were made) from the later of its window's start and the day the
 * goal began. `null`: neither, so nothing says when.
 */
export async function countSinceGoalBegan(
  g: MeasuredGrade
): Promise<Counted | null> {
  const began = new Date(Number(g.goalBegan));
  const { op, params } = g.params as {
    op?: unknown;
    params?: Record<string, unknown>;
  };
  // The read takes the later of the two itself.
  if (op === "entities.aggregate") return count(g, { notBefore: began });
  if (op !== "lifecycle.board") return null;
  return count(g, {
    notBefore: began,
    ...(params?.windowDays === undefined
      ? { boardDays: Math.ceil((Date.now() - began.getTime()) / DAY_MS) + 1 }
      : {}),
  });
}

/** "At least N" of a board column, with no period of its own. */
function leavesByTime(g: MeasuredGrade): boolean {
  const { op, params, comparator, period } = g.params as {
    op?: unknown;
    params?: Record<string, unknown>;
    comparator?: unknown;
    period?: unknown;
  };
  return (
    op === "lifecycle.board" &&
    typeof params?.column === "string" &&
    params.windowDays === undefined &&
    period === undefined &&
    [undefined, "gte", "gt"].includes(comparator as string | undefined)
  );
}

/** When this very check was first counted as met, on any run of the goal. */
async function firstMetAt(g: MeasuredGrade): Promise<number | null> {
  const passes = await (
    await getDb()
  )
    .select({
      at: sessionEvaluations.createdAt,
      criterion: sessionEvaluations.criterion,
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
        eq(sessionEvaluations.evaluatorKind, "capability"),
        eq(sessionEvaluations.evaluatorId, MEASURE_CHECK_VERB),
        eq(sessionEvaluations.verdict, "pass")
      )
    )
    .orderBy(asc(sessionEvaluations.createdAt));
  const met = passes.find((p) => {
    const graded = p.criterion as CriterionCheckContract | null;
    // Null on a row older than 0571: it counts as it always did.
    return (
      !graded ||
      sameCriterionCheck(g.criterionKey, graded, {
        statement: g.statement,
        check: g.check,
      })
    );
  });
  return met ? new Date(met.at).getTime() : null;
}

/** The line of a check: what it says, and what it counted for whom. */
export function countedLine(g: MeasuredGrade, counted: string): RecountedLine {
  const count = goalCountOf(g);
  return {
    statement: g.statement,
    counted,
    profileSlug: count?.profileSlug ?? "",
    ...(count?.status ? { status: count.status } : {}),
  };
}

/** What a person decided about this check on the goal, or `null`. */
export function decisionOn(goalCriteria: unknown, key: string) {
  return (
    readGoalCriteria(goalCriteria).find((c) => c.key === key)?.acceptance ??
    null
  );
}

/**
 * The count a person's yes stood on: the check read as met, by a count, when
 * they decided. `null`: it did not, so the yes was their own word. `value` is
 * null when that grade kept no number.
 */
export async function stoodOnCount(
  g: MeasuredGrade,
  at: string
): Promise<{ value: number | null } | null> {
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
  if (stood?.kind !== "capability" || stood.verdict !== "pass") return null;
  return { value: stood.value === null ? null : Number(stood.value) };
}

/**
 * The goal, held until the transaction ends. `noWait` inside a grade's write:
 * a goal's move takes the goal first and its sessions after, so waiting there
 * could block both; it throws instead, and the check stays due.
 */
export async function holdGoal(
  tx: EvaluationTx,
  trackId: string,
  noWait = false
) {
  const [goal] = await tx
    .select({
      id: projectTracks.id,
      projectId: projectTracks.projectId,
      userId: projectTracks.userId,
      status: projectTracks.status,
      criteria: projectTracks.criteria,
      metadata: projectTracks.metadata,
    })
    .from(projectTracks)
    .where(eq(projectTracks.id, trackId))
    .for("update", noWait ? { noWait: true } : {});
  return goal ?? null;
}

export async function writeMark(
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
 * Has anybody graded THIS check, on any run of the goal? A grade of another
 * check under the same key (the goal's bar or wording changed since) is not
 * one. A grade made before grades kept what they graded counts, as it always
 * did.
 */
async function isGraded(tx: EvaluationTx, g: MeasuredGrade): Promise<boolean> {
  const rows = await tx
    .select({ criterion: sessionEvaluations.criterion })
    .from(sessionEvaluations)
    .innerJoin(
      focusSessions,
      eq(focusSessions.id, sessionEvaluations.sessionId)
    )
    .where(
      and(
        eq(focusSessions.trackId, g.trackId),
        eq(sessionEvaluations.criterionKey, g.criterionKey)
      )
    );
  const mine = { statement: g.statement, check: g.check };
  return rows.some(
    (r) =>
      !r.criterion ||
      sameCriterionCheck(g.criterionKey, mine, r.criterion as typeof mine)
  );
}

/**
 * An open goal's check: the new grade, and in the SAME write the line its owner
 * is owed, so a met check never opens without the notice. A decision a person
 * made since the listing refuses the grade, and so does a goal that ended, or
 * a newer count: the hourly round and an approval's count may be at the same
 * goal, and its row, held here, lets one write at a time.
 */
export async function correct(
  g: MeasuredGrade,
  now: Counted,
  said: string,
  line: RecountedLine | null
): Promise<boolean> {
  const decidedAt = decisionOn(g.asked, g.criterionKey)?.at;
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
        if (
          !goal ||
          !(LIVE_TRACK_STATUSES as readonly string[]).includes(goal.status)
        )
          return "The goal is not open any more.";
        if (decisionOn(goal.criteria, g.criterionKey)?.at !== decidedAt)
          return "A person decided this check on the goal meanwhile.";
        if (g.verdict === UNGRADED) {
          if (await isGraded(tx, g)) return "It was graded meanwhile.";
        } else {
          const res: unknown = await tx.execute(
            drizzleSql`SELECT ${lastCount(drizzleSql`${g.trackId}::uuid`, g.criterionKey)} AS "id"`
          );
          const [last] = (
            Array.isArray(res) ? res : (res as { rows: unknown[] }).rows
          ) as Array<{ id: string | null }>;
          if (last?.id !== g.lastCountId)
            return "It was counted again meanwhile.";
        }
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
 * Tell the owners what was written and not told: read from the goals, so what
 * a tick that stopped left behind is told by the next one. A failed listing
 * THROWS.
 */
export async function tellOwed(
  limit: number
): Promise<{ told: number; failed: number }> {
  let told = 0;
  let failed = 0;
  for (const trackId of await untoldGoals(limit)) {
    try {
      if (await markAndTell(trackId)) told++;
    } catch (err) {
      failed++;
      logger.error({ err, goalId: trackId }, "goal count: owner not told");
    }
  }
  return { told, failed };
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
export async function markAndTell(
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
        recounted: reached
          ? "reached"
          : lines.every((l) => l.turned)
            ? "turned"
            : "open",
      },
      source: "system",
      delivery: "full",
    });
  });
  if (owed) await dispatchOwed(owed);
  return owed !== null;
}
