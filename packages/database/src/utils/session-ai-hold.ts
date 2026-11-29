/**
 * A session HELD ON AI: its run's Synap AI turn was refused because AI is not
 * available (out of credits, the plan, a failed payment, the AI budget paused,
 * the provider or the service down), so the run stays live and the session is
 * paused on a hold whose `ref` is {@link AI_HOLD_REF} (api `run-turn-end.ts`,
 * `holdRunOnAi`). It resumes on `ai:available` (a payer state) or on a date
 * (a service state), through the hold-resume worker.
 *
 * Such a session is WAITING, not idle: a payer's wait has no end the pod can
 * set (founder decision 3 of the AI credits wave: only the payer's credits
 * stop their AI), and a budget wait can last until the next month. The
 * playbook-run reaper and the session stale flip skip it. One rule, read by
 * both reapers (as `stageRunWaitsWhere`).
 */
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/** The `hold.ref` of a session paused because its AI turn was refused. */
export const AI_HOLD_REF = "ai";

/**
 * SQL: the session whose id is `sessionId` stands paused on a CURRENT hold
 * whose `ref` is {@link AI_HOLD_REF}. Current = the session's latest
 * transition (by record time, row time, id) paused it and it still stands in
 * that status: the reading `listHolds` makes, on the outbox's subject index
 * (0374). Raw table names, as `stageRunWaitsWhere`.
 */
export function sessionHeldOnAiWhere(sessionId: AnyPgColumn | SQL): SQL {
  const subjectId = (a: string) =>
    drizzleSql.raw(
      `coalesce(${a}.transition->>'subjectId', ${a}.transition->>'entityId')`
    );
  const subjectType = (a: string) =>
    drizzleSql.raw(`coalesce(${a}.transition->>'subjectType', 'entity')`);
  const recorded = (a: string) =>
    drizzleSql.raw(
      `coalesce((${a}.transition->>'recordedAt')::timestamptz, ${a}.created_at)`
    );
  return drizzleSql`EXISTS (
    SELECT 1 FROM focus_sessions ahs
      JOIN lifecycle_transition_outbox ah
        ON ${subjectId("ah")} = ahs.id::text
       AND ${subjectType("ah")} = 'focus_session'
     WHERE ahs.id = ${sessionId}
       AND ahs.status = 'paused'
       AND ah.transition->>'category' = 'paused'
       AND ah.transition->>'to' = ahs.status
       AND ah.transition->'hold'->>'ref' = ${AI_HOLD_REF}
       AND NOT EXISTS (
         SELECT 1 FROM lifecycle_transition_outbox ahn
          WHERE ${subjectId("ahn")} = ${subjectId("ah")}
            AND ${subjectType("ahn")} = ${subjectType("ah")}
            AND (${recorded("ahn")}, ahn.created_at, ahn.transition_id)
              > (${recorded("ah")}, ah.created_at, ah.transition_id)
       )
  )`;
}
