/**
 * Focus Session Reaper (C8 lifecycle hygiene)
 *
 * Live dogfood found `focus_sessions` rows sitting `status:'active'` for 6+
 * days with zero updates — never closed, never surfaced as stale. A session
 * has no TTL of its own: `createSession`/`updateSession`/the automation
 * `session_update` step all leave it "active" until something explicitly
 * closes it (`completeFocusSession`, the automation run reaper's
 * `closeSessionIfOwned` door, or a user action). A crashed agent, an
 * abandoned chat, or a worker death between "open" and "close" orphans the
 * row forever with no signal to the user that the session is dead.
 *
 * This cron marks such rows `status:'stale'` — non-destructive (the row and
 * its history stay intact; a stale session can still be reopened/completed
 * like any other) — after `REAPER_STALE_HOURS` of no activity.
 *
 * "No activity" is measured off `updatedAt`, NOT `startedAt`: every real touch
 * (progress, stage, goal, output, metadata patch — see update-session.ts,
 * focus-sessions.ts PATCH, hub-protocol/rest/focus-sessions.ts PATCH) bumps
 * `updatedAt`, so a long-running-but-actively-worked session is never reaped
 * on age alone — only genuine silence trips this. Its agent's own evidence of
 * work is activity too (founder Q14, finding c573d32d): a lane that only
 * reports in its room never moves `updatedAt`. That is the needs-you rule's
 * Working clock, `sessionLastAgentWorkSql`, the one the playbook-run reaper
 * and the runs feed read.
 */

import {
  db,
  and,
  asc,
  inArray,
  drizzleSql,
  focusSessions,
  AGENT_PROPOSAL_PACKAGE_MARKER,
  RECEIPT_IDLE_WINDOW_HOURS,
  focusSessionWaitsOnPersonWhere,
  stageRunWaitsWhere,
  sessionStoppedOnItsAsksWhere,
  personTouchedSubjectIds,
  setSessionStatus,
  onlyOpenPullRequestsWhere,
  sessionAgentWorkedSinceSql,
  sessionHeldOnAiWhere,
  sessionCurrentHoldWhere,
  uuidFromTextSql,
} from "@synap/database";
import type { SQL } from "@synap/database";
import { createLogger } from "@synap-core/core";
import { workClockIn } from "@synap-core/types/work-clock";
import {
  closeSessionViaDoor,
  staleStoppedSessionViaDoor,
} from "../utils/session-close.js";
import { escalateUnacknowledgedReports } from "./track-report-escalation.js";

const logger = createLogger({ module: "focus-session-reaper" });

/**
 * The goal loop's hourly re-check (work model W4) — `sweepGoalLoops` in
 * @synap/api, which this package cannot import: apps/api fills the slot at
 * boot. It rides THIS tick so the loop has no scheduler of its own. Unfilled
 * (a jobs-only process), the tick skips it and says so.
 */
export type GoalLoopSweeper = () => Promise<{
  checked: number;
  proposed: number;
  failed: number;
}>;
let goalLoopSweeper: GoalLoopSweeper | null = null;
export function registerGoalLoopSweeper(fn: GoalLoopSweeper): void {
  goalLoopSweeper = fn;
}

/**
 * The session lifecycle sweep (plan d679e92c C6) — `sweepSessionLifecycle` in
 * @synap/api: closes met work, holds work waiting on a merge, cancels work
 * stale for a week that nobody owes or wrote on, and closes runs whose own run
 * ended. It rides THIS tick (not a second reaper) and hands back the session
 * kind's RUN predicate, so every stale sweep below leaves runs to their run.
 * apps/api fills the slot at boot. Unfilled (a jobs-only process), the tick
 * skips the sweep and the stale sweeps run as they did before, and says so.
 */
export interface SessionLifecycleSweeper {
  sweep: () => Promise<{
    metClosed: number;
    heldOnMerge: number;
    longStaleCancelled: number;
    runsClosed: number;
    failed: string[];
  }>;
  /** SQL, NULL-safe: the row is a RUN session (`sessionKindWhere("run")`). */
  runSessionWhere: () => SQL;
}
let lifecycleSweeper: SessionLifecycleSweeper | null = null;
export function registerSessionLifecycleSweeper(
  s: SessionLifecycleSweeper | null
): void {
  lifecycleSweeper = s;
}

/**
 * What every stale sweep leaves alone (C6): a RUN (it closes when its run
 * ends; the work reaper never touches it) and a work session whose only open
 * outcomes are pull requests (it waits on a merge, it is not abandoned).
 * And the person's standing Pod care session, which never ends.
 */
export function workReaperScope(): SQL {
  return and(
    drizzleSql`NOT ${onlyOpenPullRequestsWhere()}`,
    drizzleSql`coalesce(${focusSessions.metadata} ->> 'standing', '') <> 'pod-care'`,
    lifecycleSweeper
      ? drizzleSql`NOT ${lifecycleSweeper.runSessionWhere()}`
      : undefined
  ) as SQL;
}

export const FOCUS_SESSION_REAPER_QUEUE = "focus-session-reaper";
export const FOCUS_SESSION_REAPER_CRON = "0 * * * *"; // every hour

/** An `active`/`paused` session untouched this long is presumed abandoned. */
export const REAPER_STALE_HOURS = workClockIn("stale", "hours");

/**
 * SQL over a `focus_sessions` row: it stands paused on a CURRENT hold that
 * waits on the person — `until.moves` = `answer:<session>/<slot>` or
 * `proposal:<id>` (`HoldWaitRef`) — and that wait is still OPEN: the asking
 * session has not ended and its slot (by key or label, any case, as
 * `holdWaitSlotMatches`) carries no answer, or the proposal is pending. Such
 * a session is quiet because it waits (a session held for an orchestrator's
 * plan-approval, an agent asleep on its ask), not abandoned. A wait that is
 * met or over is the hold-resume job's to wake, so it is not exempt.
 *
 * The CURRENT hold is the one `listHolds` reads: the session's latest
 * transition (by record time, row time, id) paused it, and it still stands
 * in that status. Raw table names, as `stageRunWaitsWhere`.
 */
export function focusSessionHoldWaitsWhere(): SQL {
  return sessionCurrentHoldWhere(
    focusSessions.id,
    focusSessions.status,
    (a) => {
      const moves = drizzleSql.raw(
        `(${a}.transition->'hold'->'until'->>'moves')`
      );
      // The id a wait names is read out of the text and probed on the key
      // (`uuidFromTextSql`, rules/read-performance): `'answer:' ||
      // lower(asker.id::text)` cast every session's key, a sequential scan
      // of focus_sessions per hold (measured on the founder's pod, 13 Dec
      // 2026: 12 ms a probe, ~1 s of each hourly stale sweep). Same rows:
      // only a uuid's canonical lowercase text ever matched the cast key.
      // `answer:<36-char id>/<slot>`: the slot starts at character 45.
      const waitedSession = uuidFromTextSql(
        drizzleSql`substr(${moves}, 8, 36)`
      );
      const waitedProposal = uuidFromTextSql(drizzleSql`substr(${moves}, 10)`);
      return drizzleSql`${moves} ~ '^(answer|proposal):'
       AND (
         EXISTS (
           SELECT 1 FROM proposals wp
            WHERE starts_with(${moves}, 'proposal:')
              AND wp.id = ${waitedProposal}
              AND wp.status = 'pending'
         )
         OR EXISTS (
           SELECT 1 FROM focus_sessions asker
            WHERE starts_with(${moves}, 'answer:')
              AND substr(${moves}, 44, 1) = '/'
              AND asker.id = ${waitedSession}
              AND asker.status NOT IN ('closed', 'cancelled', 'failed')
              AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(
                  CASE WHEN jsonb_typeof(asker.expected_outputs) = 'array'
                       THEN asker.expected_outputs ELSE '[]'::jsonb END
                ) slot
                 WHERE (slot->'answer'->>'answeredAt') IS NOT NULL
                   AND lower(trim(substr(${moves}, 45)))
                       IN (lower(trim(slot->>'key')), lower(trim(slot->>'label')))
              )
         )
       )`;
    }
  );
}

/**
 * SQL boolean: the session's agent left evidence of work in the last `hours`
 * (the Working clock, `sessionAgentWorkedSinceSql`: no evidence reads false).
 * Bounded by the window, never the clock's newest row of all time.
 */
function agentWorkedWithinHours(hours: number) {
  return sessionAgentWorkedSinceSql(
    "focus_sessions",
    drizzleSql`now() - (${hours}::int * interval '1 hour')`
  );
}

/**
 * The staleness predicate, exported so a test can lock its SHAPE: it must key
 * off `updated_at` (bumped by every real touch — progress/stage/goal/output/
 * metadata patch), NEVER `started_at`, or a long-running-but-actively-worked
 * session would be wrongly reaped on age alone.
 *
 * NEVER a session that still owes the person something (W2 calm). A session
 * waiting on the person is QUIET by definition — silence is the person's, not
 * an abandoned agent's — so `updated_at` alone read "waiting on you" as
 * "dead" and staled it while its slot stayed in the needs-you tray (census
 * §3d). The owed predicate is THE one the tray counts with — plus an agent
 * question still open in the room (`focusSessionWaitsOnPersonWhere`): an
 * external agent asks and stops until the answer starts its next run.
 */
export const SESSION_IS_STALE = and(
  drizzleSql`${focusSessions.status} IN ('active', 'paused')`,
  drizzleSql`${focusSessions.updatedAt} < now() - (${REAPER_STALE_HOURS}::int * interval '1 hour')`,
  // Its agent's work is activity (the run reaper's clock, #1383).
  drizzleSql`NOT ${agentWorkedWithinHours(REAPER_STALE_HOURS)}`,
  drizzleSql`NOT ${focusSessionWaitsOnPersonWhere()}`,
  // A step that waits on a child run or on tools being installed (0422) is
  // waiting, not idle (runner engine spec 7111934d, risk 3).
  drizzleSql`NOT ${stageRunWaitsWhere(focusSessions.id)}`,
  // A session paused on a wait for the person's answer or decision (held
  // for an orchestrator's plan-approval, asleep on its own ask) is waiting,
  // not idle.
  drizzleSql`NOT ${focusSessionHoldWaitsWhere()}`,
  // A session held on AI (its run's AI turn was refused: out of credits, the
  // AI budget paused...; or a check gate whose AI judge could not run) waits
  // for AI to come back, not idle: a payer's wait
  // has no end the pod sets (founder decision 3, AI credits wave).
  drizzleSql`NOT ${sessionHeldOnAiWhere(focusSessions.id)}`,
  // An open import waits on the person (curating can take days): its
  // `importCuration.phase` is the liveness signal, not `updatedAt`. A LIBRARY
  // run ("Kept from <device>, <day>") is not a curation: it is done once its
  // day has passed — its items live on in the Library regardless.
  drizzleSql`(coalesce(${focusSessions.metadata} -> 'importCuration' ->> 'phase', 'done') = 'done'
    OR ((${focusSessions.metadata} -> 'libraryRun' ->> 'day') < to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')))`
);

/**
 * W-B4 (supervision plan B3, founder Q-B1/Q-B2): an AGENT-opened session that
 * waits on the person but has had no activity for this many days was walked
 * away from. The W2-calm exemption above (a session that owes the person is
 * quiet, not dead) holds for a week of silence, not forever: its agent never
 * came back to withdraw or hand over its asks.
 */
export const AGENT_SESSION_ABANDONED_DAYS = 14;

/**
 * SQL half of the abandoned rule: open, opened by an agent, silent for
 * {@link AGENT_SESSION_ABANDONED_DAYS}, and waiting on the person (the
 * sessions `SESSION_IS_STALE` exempts). The other half — no PERSON ever wrote
 * on it — is `personTouchedSubjectIds`, applied in
 * {@link staleAbandonedAgentSessions}: a session a person worked in is theirs
 * too, and stays exactly as it is.
 */
export const AGENT_SESSION_MAY_BE_ABANDONED = and(
  drizzleSql`${focusSessions.status} IN ('active', 'paused')`,
  drizzleSql`${focusSessions.origin} = 'agent'`,
  drizzleSql`${focusSessions.updatedAt} < now() - (${AGENT_SESSION_ABANDONED_DAYS}::int * interval '1 day')`,
  // An agent still at work has not walked away.
  drizzleSql`NOT ${agentWorkedWithinHours(AGENT_SESSION_ABANDONED_DAYS * 24)}`,
  focusSessionWaitsOnPersonWhere()
);

/** Most abandoned sessions staled per tick. */
const ABANDONED_BATCH = 200;

/**
 * Mark abandoned agent sessions `stale` — only the agent's own: a session a
 * person ever wrote on is never touched. Its asks stay owed, never retired
 * here: the agent sees the session in orient's `looseEnds`, the weekly cleanup
 * pack proposes withdrawing what it still owes (`withdraw_ask` takes a stale
 * session, founder decision a93a7086 Q8), and once it has been stale for 30
 * days, closing it. `updatedAt` is left alone, as in the main sweep. A failed
 * person-touch read stales nothing (it throws).
 */
export async function staleAbandonedAgentSessions(): Promise<number> {
  const candidates = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(and(AGENT_SESSION_MAY_BE_ABANDONED, workReaperScope()))
    .limit(ABANDONED_BATCH);
  if (candidates.length === 0) return 0;
  const ids = candidates.map((c) => c.id);
  const touched = await personTouchedSubjectIds(db, "focus_session", ids);
  const abandoned = ids.filter((id) => !touched.has(id));
  if (abandoned.length === 0) return 0;
  // Through the one session status write: the compare-and-set re-checks the
  // rule under the row lock, and each staled session owes its transition.
  const { rows: staled } = await setSessionStatus(db, {
    where: and(
      inArray(focusSessions.id, abandoned),
      AGENT_SESSION_MAY_BE_ABANDONED,
      workReaperScope()
    )!,
    from: ["active", "paused"],
    to: "stale",
    actor: { kind: "system" },
    reason: `Waiting on the person, no activity for ${AGENT_SESSION_ABANDONED_DAYS} days.`,
  });
  return staled.length;
}

/**
 * A write RECEIPT (the session the gate auto-opened to group an agent's writes)
 * that is DONE: idle for the receipt window — no row touch and no proposal
 * filed under it — with nothing left pending. Nothing ever closed receipts, so
 * every one sat open until the stale sweep below mislabelled it abandoned work.
 *
 * Receipts only (`metadata.kind` marker): a session an agent adopted by
 * starting it explicitly lost the marker and is real work, reaped as `stale`
 * like any other. A receipt still holding a pending proposal stays open — its
 * review is not done — and falls to the stale sweep only after 24h.
 *
 * `stale` included: that sweep stales a receipt whose proposal sat pending for
 * 24h, and once the proposal is decided nothing else would ever close it (~50
 * on the founder's pod since 31 Aug). `stale` is not terminal, so the close
 * door takes it, and the stale write leaves `updated_at` alone, so the idle
 * window below still holds.
 */
export const RECEIPT_IS_DONE = and(
  drizzleSql`${focusSessions.status} IN ('active', 'paused', 'stale')`,
  drizzleSql`${focusSessions.metadata} ->> 'kind' = ${AGENT_PROPOSAL_PACKAGE_MARKER}`,
  drizzleSql`${focusSessions.updatedAt} < now() - (${RECEIPT_IDLE_WINDOW_HOURS}::int * interval '1 hour')`,
  drizzleSql`NOT EXISTS (select 1 from proposals p where p.session_id = ${focusSessions.id} and (p.status = 'pending' or p.created_at > now() - (${RECEIPT_IDLE_WINDOW_HOURS}::int * interval '1 hour')))`,
  // Nothing left to review INCLUDES nothing the person still owes (W2 calm).
  drizzleSql`NOT ${focusSessionWaitsOnPersonWhere()}`
);

/** Most receipts closed per tick — each close runs the full door. */
const RECEIPT_CLOSE_BATCH = 200;

/**
 * Close finished receipts through the ONE close door (`completeFocusSession`
 * via the IoC slot) — status `closed`, never a raw stamp. One failing close is
 * logged and skipped; the rest still close.
 */
export async function closeIdleReceipts(): Promise<number> {
  const done = await db
    .select({ id: focusSessions.id, userId: focusSessions.userId })
    .from(focusSessions)
    .where(RECEIPT_IS_DONE)
    .limit(RECEIPT_CLOSE_BATCH);
  let closed = 0;
  for (const row of done) {
    try {
      const result = await closeSessionViaDoor({
        sessionId: row.id,
        userId: row.userId,
        terminalStatus: "closed",
        summary:
          "Closed automatically: no activity and nothing left to review.",
      });
      if (result) closed++;
    } catch (err) {
      logger.error(
        { err, sessionId: row.id },
        "receipt close failed — will retry next tick"
      );
    }
  }
  return closed;
}

/** Most stopped sessions staled per tick — each runs the full door. */
const STOPPED_STALE_BATCH = 200;

/**
 * Stale the sessions that STOPPED ON THEIR OWN ASKS (decision E1, founder
 * 2026-10-27): no agent evidence for 7 days (`needsYouSessionClass`, never
 * `updated_at`), and all they owe the person is their agent's confirm / choose
 * asks. Those asks end with the session (`session_ended`), so they leave
 * needs-you instead of keeping a dead session there forever. One failing
 * session is logged and skipped; the rest still go.
 */
export async function staleSessionsStoppedOnTheirAsks(): Promise<number> {
  const stopped = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(and(sessionStoppedOnItsAsksWhere(new Date()), workReaperScope()))
    // A stable order, oldest first: the batch is the same rows the SQL and
    // the in-lock re-check agree on, never an arbitrary 200.
    .orderBy(asc(focusSessions.startedAt), asc(focusSessions.id))
    .limit(STOPPED_STALE_BATCH);
  let staled = 0;
  for (const row of stopped) {
    try {
      const result = await staleStoppedSessionViaDoor({ sessionId: row.id });
      if (result) staled++;
    } catch (err) {
      logger.error(
        { err, sessionId: row.id },
        "stopped-session stale failed — will retry next tick"
      );
    }
  }
  return staled;
}

/** Called by the cron scheduler every hour. */
export async function handleFocusSessionReaper(): Promise<void> {
  // R10 (W3) rides this hourly tick: an "impossible" report on a goal that
  // nobody acknowledged for 48 h is escalated to the goal's owner, once. Its
  // own failure never stops the session sweep below.
  try {
    const told = await escalateUnacknowledgedReports();
    if (told > 0) {
      logger.info({ told }, "Escalated unacknowledged goal reports");
    }
  } catch (err) {
    logger.error({ err }, "Goal report escalation failed");
  }
  // The goal loop's re-check (W4). Its own failure never stops the session
  // sweep below.
  if (goalLoopSweeper) {
    try {
      const swept = await goalLoopSweeper();
      if (swept.proposed > 0 || swept.failed > 0) {
        logger.info(swept, "Goal loop re-check");
      }
    } catch (err) {
      logger.error({ err }, "Goal loop re-check failed");
    }
  } else {
    logger.debug("Goal loop sweeper not registered — skipped");
  }
  try {
    // Receipts first, so a finished one is CLOSED rather than swept to stale.
    const receiptsClosed = await closeIdleReceipts();
    if (receiptsClosed > 0) {
      logger.info(
        { receiptsClosed },
        "Focus session reaper closed idle receipts"
      );
    }

    // Then the session lifecycle (C6): runs whose run ended, met work, work
    // waiting on a merge, work stale for a week. Its own failure never stops
    // the sweep.
    if (lifecycleSweeper) {
      try {
        const swept = await lifecycleSweeper.sweep();
        if (
          swept.metClosed +
            swept.heldOnMerge +
            swept.longStaleCancelled +
            swept.runsClosed >
            0 ||
          swept.failed.length > 0
        ) {
          logger.info(swept, "Focus session reaper: session lifecycle sweep");
        }
      } catch (err) {
        logger.error({ err }, "Session lifecycle sweep failed");
      }
    } else {
      logger.debug(
        "Session lifecycle sweeper not registered — skipped; runs are staled like work"
      );
    }

    // Then the sessions whose agent left them waiting on its own questions:
    // their asks end with them (decision E1).
    const stoppedStaled = await staleSessionsStoppedOnTheirAsks();
    if (stoppedStaled > 0) {
      logger.info(
        { stoppedStaled },
        "Focus session reaper staled sessions stopped on their asks"
      );
    }

    // Then abandoned agent sessions (W-B4), AFTER the stopped-on-asks door so a
    // session both rules match goes through that door and its asks end with it
    // (decision E1); this rule keeps the asks owed. Its own failure never stops
    // the sweep.
    try {
      const abandoned = await staleAbandonedAgentSessions();
      if (abandoned > 0) {
        logger.info(
          { abandoned },
          "Focus session reaper marked abandoned agent sessions stale"
        );
      }
    } catch (err) {
      logger.error({ err }, "Abandoned agent session sweep failed");
    }

    // Cutoff computed in SQL (int * interval), no Date param bound — mirrors
    // automation-run-reaper: postgres.js 3.4.8 crashes on Date bind params on
    // the pod image.
    // Only the status changes — `updatedAt` is deliberately LEFT ALONE: it is the
    // last-real-activity signal SESSION_IS_STALE keys off, so overwriting it would
    // erase when the session actually went quiet (and a stale row no longer matches
    // the predicate, so it is never re-reaped regardless). Not binding a `new Date()`
    // here also avoids the postgres.js 3.4.8 Date-bind crash the cutoff above dodges.
    // Through the one session status write: each staled session owes its
    // transition, the system's move.
    const { rows: reaped } = await setSessionStatus(db, {
      where: and(SESSION_IS_STALE, workReaperScope())!,
      from: ["active", "paused"],
      to: "stale",
      actor: { kind: "system" },
      reason: `No activity for ${REAPER_STALE_HOURS} hours.`,
      // Idle: nobody is on it (a session already paused keeps its own hold).
      defaultHold: {
        on: "nobody",
        reason: `No activity for ${REAPER_STALE_HOURS} hours.`,
      },
    });

    if (reaped.length === 0) {
      logger.debug("No stale focus sessions to reap");
      return;
    }

    logger.info(
      { reaped: reaped.length },
      "Focus session reaper marked stale sessions"
    );
  } catch (err) {
    logger.error({ err }, "Focus session reaper failed");
    throw err; // Let pg-boss handle retry.
  }
}
