/**
 * A session's CURRENT hold, in SQL, and the one question the reapers ask of
 * it most: is the session HELD ON AI?
 *
 * Held on AI = paused because AI is not available, in either of its two
 * shapes:
 *   - a run whose Synap AI turn was refused (api `run-turn-end.ts`,
 *     `holdRunOnAi`): `ref` = {@link AI_HOLD_REF}, until `ai:available` or a
 *     date;
 *   - a check gate whose AI judge could not run for a payer state (api
 *     `stage-gate.ts`, `checkGatePause`): `ref` = `check:<stage>`, until
 *     `ai:available`.
 * Either is WAITING, not idle: a payer's wait has no end the pod sets
 * (founder decision 3 of the AI credits wave), and a budget wait can last
 * until the next month. The playbook-run reaper and the session stale flip
 * skip it. One rule, read by both reapers (as `stageRunWaitsWhere`).
 */
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { HOLD_AI_MOVES } from "@synap-core/types/lifecycle";

/** The `hold.ref` of a session paused because its AI turn was refused. */
export const AI_HOLD_REF = "ai";

/**
 * SQL: the session whose id is `sessionId`, standing in `status`, is paused on
 * a CURRENT hold that `holdWhere` accepts. Current = the session's latest
 * transition (by record time, row time, id) paused it and it still stands in
 * that status: the reading `listHolds` makes, on the outbox's subject index
 * (0374). `holdWhere` reads the hold's transition through `alias`
 * (`<alias>.transition->'hold'…`). Raw table names, as `stageRunWaitsWhere`.
 *
 * The ONE spelling of "the current hold" in SQL (the session reaper's wait
 * exemption reads it too); `listHolds` reads the same rule for any subject.
 */
export function sessionCurrentHoldWhere(
  sessionId: AnyPgColumn | SQL,
  status: AnyPgColumn | SQL,
  holdWhere: (alias: string) => SQL
): SQL {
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
    SELECT 1 FROM lifecycle_transition_outbox ch
     WHERE ${subjectType("ch")} = 'focus_session'
       AND ${subjectId("ch")} = ${sessionId}::text
       AND ch.transition->>'category' = 'paused'
       AND ch.transition->>'to' = ${status}
       AND ${holdWhere("ch")}
       AND NOT EXISTS (
         SELECT 1 FROM lifecycle_transition_outbox chn
          WHERE ${subjectId("chn")} = ${subjectId("ch")}
            AND ${subjectType("chn")} = ${subjectType("ch")}
            AND (${recorded("chn")}, chn.created_at, chn.transition_id)
              > (${recorded("ch")}, ch.created_at, ch.transition_id)
       )
  )`;
}

/**
 * SQL: the session whose id is `sessionId` stands paused on a CURRENT hold
 * that waits on AI: its `ref` is {@link AI_HOLD_REF}, or its `until.moves` is
 * `ai:available` (a check gate's payer hold).
 */
export function sessionHeldOnAiWhere(sessionId: AnyPgColumn | SQL): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM focus_sessions ahs
     WHERE ahs.id = ${sessionId}
       AND ahs.status = 'paused'
       AND ${sessionCurrentHoldWhere(
         drizzleSql.raw("ahs.id"),
         drizzleSql.raw("ahs.status"),
         (a) =>
           drizzleSql`(${drizzleSql.raw(`${a}.transition->'hold'->>'ref'`)} = ${AI_HOLD_REF}
             OR ${drizzleSql.raw(`${a}.transition->'hold'->'until'->>'moves'`)} = ${HOLD_AI_MOVES})`
       )}
  )`;
}
