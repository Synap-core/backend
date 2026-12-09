/**
 * work.closed_properly — the share of work sessions that ended with nothing
 * required left open.
 *
 * Measures: of the work sessions (`./population.ts`) that ENDED (closed,
 *   failed, cancelled) in the window, the share that ended with NO open
 *   required work: no failing required criterion, no open required outcome,
 *   nothing owed by the person, no unread hand-off (`loadOpenRequiredWork` /
 *   `hasOpenRequiredWork`, `services/focus-sessions/close-not-done.ts`, the
 *   rule the close door applies to an agent's close).
 * EVERY close counts (founder decision Q7), stored when it happens and
 *   computed in the background: an agent's close-anyway already carries
 *   `verification_report.closedNotDone` (the close door's record,
 *   `complete-session.ts`); every other ended session is stamped by
 *   `prepare` (the health tick, never a read path) on
 *   `metadata.healthCloseCheck` ({@link CLOSE_CHECK_KEY}), at most
 *   {@link CLOSE_CHECK_BATCH} per run, oldest end first (during a backlog the
 *   rest waits, counted in `breakdown.notYetChecked`). A session whose check
 *   THROWS is stamped `checkFailed` (never read as passing, never as
 *   unchecked: `breakdown.checkFailed`, named in the reason), the others go
 *   on, and it is tried again after the unchecked ones.
 * EACH STAMP IS AN UPDATE of `focus_sessions`, so it fires
 *   `trg_focus_sessions_changed_notify` (0277): the api's listener
 *   (`utils/session-changed-listener.ts`) coalesces per id, reads the
 *   session's readers (`sessionReaderIds`, one query) and pushes an id-only
 *   `focus_session:updated` to each; an open page of that session refetches.
 *   Hence the small batch.
 * WHY `metadata` and not `verification_report`: `verification_report` is the
 *   session's closing report; it is served whole (Hub REST, MCP) and fed whole
 *   to the criterion judge (`judge-material.ts`), and `closedNotDone` in it
 *   means "an agent closed anyway" to a dozen readers (`session-closed-as.ts`,
 *   `status-work-model.ts`...). `metadata` is read key by key; no reader
 *   reads this key. The write is a raw jsonb merge: `updated_at` does not
 *   move (no `$onUpdate` on the column, no trigger sets it).
 * The stamp is computed AFTER the end, on the session as it stands then (an
 *   outcome met later counts as met).
 * Left out of the rate: a session whose run stopped at its token budget or
 *   step limit (its run is a budget stop, `budgetStopWhere`: nothing broke,
 *   `breakdown.budgetStopped`), and a session not stamped yet
 *   (`breakdown.notYetChecked`).
 * Window: 7 days, by the end time (`closed_at`, else `updated_at` for an end
 *   that stamped none).
 * Marks: ≥ {@link CLOSED_PROPERLY_OK} ok, ≥ {@link CLOSED_PROPERLY_ATTENTION}
 *   attention, else degraded; null (neutral) when nothing checked ended.
 * Sample: the sessions that ended with work open, newest first.
 */

import {
  and,
  asc,
  db,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  playbookRuns,
  type SQL,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { rowsOf } from "../../../../utils/execute-rows.js";
import {
  hasOpenRequiredWork,
  loadOpenRequiredWork,
} from "../../../focus-sessions/close-not-done.js";
import { closedNotDoneRecordedSql } from "../../../focus-sessions/session-closed-as.js";
import { budgetStopWhere } from "../../../runs/index.js";
import type {
  MetricContext,
  MetricDefinition,
  MetricMark,
  MetricValue,
} from "../types.js";
import {
  ENDED_STATUSES,
  pct,
  sessionLabelSql,
  windowOf,
  workSessionWhere,
} from "./population.js";

/** Default (INFER): at least this share closed properly reads ok. */
export const CLOSED_PROPERLY_OK = 0.9;
/** Default (INFER): below this share reads degraded (between: attention). */
export const CLOSED_PROPERLY_ATTENTION = 0.7;
/** At most this many sessions are stamped per tick (bounded background write). */
export const CLOSE_CHECK_BATCH = 50;
/** The `focus_sessions.metadata` key the stamp lives under. */
export const CLOSE_CHECK_KEY = "healthCloseCheck";

const WINDOW_DAYS = 7;
/** The key as a SQL literal (a constant, never a bound parameter). */
const KEY_SQL = drizzleSql.raw(`'${CLOSE_CHECK_KEY}'`);
const SAMPLE_MAX = 10;
const logger = createLogger({ module: "health-work-closed-properly" });

/** The stamp: what was still open when the session was checked. */
export interface CloseCheckStamp {
  /** True when required work was still open. */
  open: boolean;
  criteria: number;
  outcomes: number;
  owedByPerson: number;
  unreadMessages: number;
  /** When it was checked, ISO. */
  at: string;
}

/** What a check that threw is stamped with (no counts: nothing was read). */
export interface CloseCheckFailedStamp {
  checkFailed: true;
  at: string;
}

/** SQL: when the session ended. */
const endedAt = (): SQL =>
  drizzleSql`coalesce(${focusSessions.closedAt}, ${focusSessions.updatedAt})`;

/** SQL: its run stopped at its budget (left out of the rate). */
const budgetStopped = (): SQL =>
  drizzleSql`exists (select 1 from ${playbookRuns} where ${playbookRuns.sessionId} = ${focusSessions.id} and ${budgetStopWhere(
    { status: playbookRuns.status, stopReason: playbookRuns.stopReason }
  )})`;

/** SQL: the row carries the background stamp. */
const stamped = (): SQL =>
  drizzleSql`(${focusSessions.metadata} -> ${KEY_SQL}) is not null`;

/** SQL: the stamp says the check threw. */
const checkFailed = (): SQL =>
  drizzleSql`coalesce((${focusSessions.metadata} -> ${KEY_SQL} ->> 'checkFailed')::boolean, false)`;

/** SQL: ended with required work open (an agent's close-anyway, or the stamp says so). */
const notDone = (): SQL =>
  drizzleSql`(${closedNotDoneRecordedSql()} or coalesce((${focusSessions.metadata} -> ${KEY_SQL} ->> 'open')::boolean, false))`;

/** SQL: a work session that ended inside the window. */
function endedInWindow(ctx: MetricContext): SQL {
  const { since, until } = windowOf(ctx.now, WINDOW_DAYS);
  return and(
    workSessionWhere(),
    inArray(focusSessions.status, [...ENDED_STATUSES]),
    drizzleSql`${endedAt()} >= ${since}::timestamptz`,
    drizzleSql`${endedAt()} < ${until}::timestamptz`
  ) as SQL;
}

/** PURE: the stamp of one checked session. */
export function closeCheckStampOf(
  work: Parameters<typeof hasOpenRequiredWork>[0],
  at: Date
): CloseCheckStamp {
  return {
    open: hasOpenRequiredWork(work),
    criteria: work.criteria.length,
    outcomes: work.outcomes.length,
    owedByPerson: work.owedByPerson.length,
    unreadMessages: work.unreadMessages.length,
    at: at.toISOString(),
  };
}

/** Write one stamp: a raw jsonb merge, `updated_at` is not touched. */
async function writeStamp(
  sessionId: string,
  stamp: CloseCheckStamp | CloseCheckFailedStamp
): Promise<void> {
  await db
    .update(focusSessions)
    .set({
      metadata: drizzleSql`coalesce(${focusSessions.metadata}, '{}'::jsonb) || jsonb_build_object(${KEY_SQL}::text, ${JSON.stringify(stamp)}::jsonb)`,
    })
    .where(eq(focusSessions.id, sessionId));
}

/**
 * BACKGROUND: stamp the ended sessions of the window that carry no record yet
 * (oldest end first), then retry the ones whose check failed, at most
 * {@link CLOSE_CHECK_BATCH} in all. A check that throws is stamped
 * `checkFailed` (never passing) and the run goes on with the next session.
 */
export async function stampClosedSessions(
  ctx: MetricContext
): Promise<{ stamped: number; failed: number }> {
  const rows = await db
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      criteria: focusSessions.criteria,
      expectedOutputs: focusSessions.expectedOutputs,
      channelId: focusSessions.channelId,
    })
    .from(focusSessions)
    .where(
      and(
        endedInWindow(ctx),
        drizzleSql`(not ${stamped()} or ${checkFailed()})`,
        drizzleSql`not ${closedNotDoneRecordedSql()}`,
        drizzleSql`not ${budgetStopped()}`
      )
    )
    // Unchecked first, a failed check's retry after them; oldest end first.
    .orderBy(asc(checkFailed()), asc(endedAt()))
    .limit(CLOSE_CHECK_BATCH);
  let failed = 0;
  for (const row of rows) {
    let stamp: CloseCheckStamp | CloseCheckFailedStamp;
    try {
      stamp = closeCheckStampOf(await loadOpenRequiredWork(row), ctx.now);
    } catch (err) {
      failed += 1;
      logger.warn(
        { err, sessionId: row.id },
        "health: a closed session's open work could not be read"
      );
      stamp = { checkFailed: true, at: ctx.now.toISOString() };
    }
    await writeStamp(row.id, stamp);
  }
  return { stamped: rows.length - failed, failed };
}

export interface ClosedProperlyCounts {
  proper: number;
  notDone: number;
  notYetChecked: number;
  /** Stamped, but its check threw: out of the rate, said in the reason. */
  checkFailed: number;
  budgetStopped: number;
}

/** PURE: the mark of a rate. */
export function closedProperlyMark(rate: number): MetricMark {
  if (rate >= CLOSED_PROPERLY_OK) return "ok";
  if (rate >= CLOSED_PROPERLY_ATTENTION) return "attention";
  return "degraded";
}

/** PURE: the reading of the counts. */
export function shapeClosedProperly(
  c: ClosedProperlyCounts,
  sample: MetricValue["sample"] = []
): MetricValue {
  const breakdown = {
    proper: c.proper,
    notDone: c.notDone,
    notYetChecked: c.notYetChecked,
    checkFailed: c.checkFailed,
    budgetStopped: c.budgetStopped,
  };
  const checked = c.proper + c.notDone;
  const failed =
    c.checkFailed > 0 ? ` ${c.checkFailed} could not be checked.` : "";
  if (checked === 0) {
    return {
      value: null,
      mark: "neutral",
      reason:
        (c.notYetChecked + c.checkFailed > 0
          ? `${c.notYetChecked + c.checkFailed} work sessions ended in the last ${WINDOW_DAYS} days and none is checked yet.`
          : `No work session ended in the last ${WINDOW_DAYS} days.`) + failed,
      breakdown,
    };
  }
  const rate = c.proper / checked;
  const mark = closedProperlyMark(rate);
  const pending =
    c.notYetChecked > 0 ? ` ${c.notYetChecked} more are not checked yet.` : "";
  return {
    value: rate,
    numerator: c.proper,
    denominator: checked,
    mark,
    reason:
      `${pct(c.proper, checked)} of the ${checked} work sessions that ended in the last ${WINDOW_DAYS} days ended with nothing required left open` +
      (c.notDone > 0 ? `; ${c.notDone} ended with work still open.` : ".") +
      pending +
      failed,
    breakdown,
    ...(sample.length > 0 ? { sample } : {}),
  };
}

/** The read: one grouped count, and the newest sessions that ended with work open. */
export async function readClosedProperly(
  ctx: MetricContext
): Promise<MetricValue> {
  const where = endedInWindow(ctx);
  const [countRows, sampleRows] = await Promise.all([
    db.execute(drizzleSql`
      select
        count(*) filter (where budget)::int as "budgetStopped",
        count(*) filter (where not budget and not_done)::int as "notDone",
        count(*) filter (where not budget and not not_done and checked and not failed)::int as "proper",
        count(*) filter (where not budget and not not_done and not checked)::int as "notYetChecked",
        count(*) filter (where not budget and not not_done and failed)::int as "checkFailed"
      from (
        select ${budgetStopped()} as budget, ${notDone()} as not_done, ${stamped()} as checked, ${checkFailed()} as failed
        from ${focusSessions}
        where ${where}
      ) ended`),
    db
      .select({ id: focusSessions.id, label: sessionLabelSql() })
      .from(focusSessions)
      .where(and(where, notDone(), drizzleSql`not ${budgetStopped()}`))
      .orderBy(drizzleSql`${endedAt()} desc`)
      .limit(SAMPLE_MAX),
  ]);
  const c = rowsOf<ClosedProperlyCounts>(countRows)[0];
  if (!c) throw new Error("closed_properly: the count read returned no row");
  return shapeClosedProperly(
    {
      proper: Number(c.proper),
      notDone: Number(c.notDone),
      notYetChecked: Number(c.notYetChecked),
      checkFailed: Number(c.checkFailed),
      budgetStopped: Number(c.budgetStopped),
    },
    sampleRows.map((r) => ({
      kind: "session" as const,
      id: r.id,
      label: String(r.label ?? "A session"),
      note: "ended with required work still open",
    }))
  );
}

export const closedProperlyMetric: MetricDefinition = {
  key: "work.closed_properly",
  section: "work",
  label: "Sessions closed properly",
  unit: "rate",
  cadence: "live",
  windowDays: WINDOW_DAYS,
  subject: "session",
  async prepare(ctx) {
    await stampClosedSessions(ctx);
  },
  read: readClosedProperly,
};
