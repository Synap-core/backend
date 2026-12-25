/**
 * THE owed-slot predicate in SQL — "this session still owes the person
 * something" — shared by the needs-you read (`@synap/api`
 * `services/focus-sessions/owed-outputs.ts`, which re-exports it with its
 * TypeScript twin `isOwedSlot`) and by the jobs that must NEVER close or stale
 * a session the person still owes (the W2 reaper guard: focus-session,
 * automation-run and playbook-run reapers, and the executor's close).
 *
 * It lives HERE, not in api, because `@synap/jobs` cannot import `@synap/api`
 * (api depends on jobs). One definition in the lowest package both read is the
 * only way the reapers and the needs-you tray can never disagree about what
 * "owed" means — a second copy in jobs is how the reapers closed sessions the
 * tray was still counting (census §3d).
 *
 * The trap (kept from its original home): `status` is normally ABSENT on a
 * slot and means `pending`, so `slot->>'status' != 'done'` silently rejects
 * half the rows — `IS DISTINCT FROM` is the operator that means what it says.
 * The `jsonb_typeof` guard: `jsonb_array_elements` ERRORS on a non-array, and
 * `expected_outputs` is untyped JSONB a legacy row can hold anything in.
 *
 * THE RULE THIS MIRRORS is `deliverableOwedBy(slot) === "you"`, whose floor
 * (`isDeliverableOutstanding`) counts a decision the person answered as
 * delivered (`isDecidedByAnswer`, the last clause)
 * (`@synap-core/types/units`, `deliverable.ts`) — the one deliverable rule
 * every surface calls; the api's `isOwedSlot` calls it directly. A WHERE clause
 * cannot call TypeScript, so the SQL is a mirror held to the rule by a
 * behavioural parity test on PGlite
 * (`owed-slot-predicate.parity.pglite.test.ts`) over the inputs where naive
 * spellings disagree — `retiredAt: ""` above all: any stamp, even an empty
 * one, is a retirement on both sides (`IS NULL` here, `== null` there).
 */

import { sql as drizzleSql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  PLANNED_SESSION_STATUS,
  UNDERWAY_SESSION_STATUSES,
} from "@synap-core/types/focus-sessions";
import { focusSessions } from "../schema/focus-sessions.js";

/**
 * NOT a decision the person answered (`isDecidedByAnswer`,
 * `@synap-core/types/units`): delivered when the slot names a non-empty
 * string `decisionId`, its answer is an object whose `askSnapshot.mode` is
 * confirm / choose, its answer is not a REFUSAL (`answer.value.type` is not
 * `declined`: a refused decision decides nothing), and it is not a
 * criterion's grade slot. The whole test
 * sits in `coalesce(…, false)`: a missing field reads NULL, and a NULL here
 * would drop the row instead of keeping it owed.
 */
function decidedByAnswerClause(alias: string): string {
  return `NOT coalesce(${[
    `jsonb_typeof(${alias}->'decisionId') = 'string'`,
    `${alias}->>'decisionId' <> ''`,
    `${alias}->>'kind' IS DISTINCT FROM 'criterion'`,
    `NOT coalesce(jsonb_typeof(${alias}->'criterionKey') = 'string' AND ${alias}->>'criterionKey' <> '', false)`,
    `jsonb_typeof(${alias}->'answer') = 'object'`,
    `jsonb_typeof(${alias}->'answer'->'askSnapshot') = 'object'`,
    `${alias}->'answer'->'askSnapshot'->>'mode' IN ('confirm', 'choose')`,
    `${alias}->'answer'->'value'->>'type' IS DISTINCT FROM 'declined'`,
  ].join(" AND ")}, false)`;
}

const DECIDED_BY_ANSWER_CLAUSE = decidedByAnswerClause("slot");

/**
 * SQL text over a slot aliased `alias`: a failed check the AGENT keeps —
 * `isCheckTheAgentKeeps` (`@synap-core/types/units`, decision 472bad3b): a
 * `criterion` slot that names neither the output it grades nor an asker, each
 * a non-empty JSON string. Never NULL.
 */
export function checkTheAgentKeepsClause(alias: string): string {
  const text = (field: string) =>
    `coalesce(jsonb_typeof(${alias}->'${field}') = 'string' AND ${alias}->>'${field}' <> '', false)`;
  return `coalesce(${alias}->>'kind' = 'criterion' AND NOT ${text("outputKey")} AND NOT ${text("askedBy")}, false)`;
}

/**
 * The clause SET, as data — a WHERE and an ORDER BY composing the same value
 * cannot drift apart, and a guard can assert the set rather than membership.
 */
export const OWED_SLOT_CLAUSES = [
  // By WHOM: one clause, so {@link OUTSTANDING_SLOT_SQL} drops all of it. A
  // failed check is the session's, whatever owner its slot carries.
  `slot->>'owner' = 'human' AND NOT ${checkTheAgentKeepsClause("slot")}`,
  "slot->>'status' IS DISTINCT FROM 'done'",
  "slot->>'retiredAt' IS NULL",
  // An OPTIONAL slot is owed by nobody (`isDeliverableOutstanding`). `->>`
  // renders a jsonb `true` as 'true'; only that lets go — absent, `false` or
  // a string "false" stay owed, exactly as `optional !== true` reads them.
  "slot->>'optional' IS DISTINCT FROM 'true'",
  // A DECISION the person answered, whose `decision` the pod filed, is
  // delivered, so owed by nobody (see the clause above).
  DECIDED_BY_ANSWER_CLAUSE,
] as const;

/** The slot-only clauses as ONE fragment, over a row aliased `slot`. */
const SLOT_CLAUSES_SQL = OWED_SLOT_CLAUSES.join("\n      AND ");

/** The `expected_outputs` value as an array, `[]` for anything else. */
function slotArray(expectedOutputs: AnyPgColumn | SQL): SQL {
  return drizzleSql`CASE WHEN jsonb_typeof(${expectedOutputs}) = 'array'
           THEN ${expectedOutputs}
           ELSE '[]'::jsonb END`;
}

/**
 * SQL boolean over `slot`: a declared grade slot waiting on the output its
 * criterion checks — `isGradeAwaitingOutput` (`@synap-core/types/units`). The
 * slot is a `criterion` slot naming a non-empty string `outputKey`, and no slot
 * of the same `expected_outputs` (not a grade slot) carrying that string `key`
 * is MADE: delivered (`done`, or decided by the person's answer), claimed
 * (`claimedDone` JSON `true`), retired, or optional (JSON `true`). An output
 * not declared yet is not made. Never NULL: a missing field on the grade reads
 * "not waiting", so it stays owed.
 */
export function gradeAwaitsOutputSql(expectedOutputs: AnyPgColumn | SQL): SQL {
  return drizzleSql`coalesce(slot->>'kind' = 'criterion'
      AND jsonb_typeof(slot->'outputKey') = 'string'
      AND slot->>'outputKey' <> ''
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(${slotArray(expectedOutputs)}) AS graded
        WHERE jsonb_typeof(graded) = 'object'
          AND jsonb_typeof(graded->'key') = 'string'
          AND graded->>'key' = slot->>'outputKey'
          AND graded->>'kind' IS DISTINCT FROM 'criterion'
          AND (graded->>'status' = 'done'
            OR NOT ${drizzleSql.raw(decidedByAnswerClause("graded"))}
            OR graded->'claimedDone' = 'true'::jsonb
            OR graded->>'retiredAt' IS NOT NULL
            OR graded->'optional' = 'true'::jsonb)
      ), false)`;
}

/**
 * THE owed-slot predicate over a row aliased `slot` of `expectedOutputs`:
 * the slot-only clauses ({@link OWED_SLOT_CLAUSES}) and, read in its session,
 * not a grade waiting on its output ({@link gradeAwaitsOutputSql}). The twin
 * of `isOwedByYouIn(slot, outputs)`. `expectedOutputs` is the same value the
 * caller unnests into `slot`.
 */
export function owedSlotPredicateIn(expectedOutputs: AnyPgColumn | SQL): SQL {
  return drizzleSql`${drizzleSql.raw(SLOT_CLAUSES_SQL)}
      AND NOT ${gradeAwaitsOutputSql(expectedOutputs)}`;
}

/** SQL: the given `expected_outputs` value holds at least one owed slot. */
export function owedSlotExistsIn(expectedOutputs: AnyPgColumn | SQL): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM jsonb_array_elements(${slotArray(expectedOutputs)}) AS slot
    WHERE ${owedSlotPredicateIn(expectedOutputs)}
  )`;
}

/**
 * SQL: the session behind `status` has STARTED owing: it is not a PLANNED
 * step (`forming`, founder P2, 21 Nov 2026). A step that has not started
 * owes nothing yet, whatever slots it declares; they become owed when it
 * wakes. THE session clause of the owed predicate: its TypeScript twin is
 * `projectOwedSlots` (api) and the needs-you rule's (`classifyOwedAsk`),
 * held to it by `owed-slot-predicate.parity.pglite.test.ts`.
 */
export function sessionOwesWhere(status: AnyPgColumn | SQL): SQL {
  return drizzleSql`${status} IS DISTINCT FROM ${PLANNED_SESSION_STATUS}`;
}

/** SQL: this `focus_sessions` row owes the person at least one slot. */
export function owedSlotWhere(): SQL {
  return drizzleSql`(${sessionOwesWhere(focusSessions.status)} AND ${owedSlotExistsIn(focusSessions.expectedOutputs)})`;
}

/**
 * The session statuses in which an owed slot can still PARK a run: started
 * and not ended (`UNDERWAY_SESSION_STATUSES`, read off the session
 * declaration). A closed, failed or cancelled session with a leftover owed
 * slot still counts in the needs-you tray (the slot is owed), but it must not
 * hold a run in `waiting_on_you` forever: nothing will ever resume that
 * session's run.
 */
const OPEN_SESSION_SQL_LIST = drizzleSql.raw(
  UNDERWAY_SESSION_STATUSES.map((s) => `'${s}'`).join(", ")
);

/**
 * SQL: the OPEN session behind `owing` (an alias the caller joins) owes the
 * person something. Shared by every run-parking predicate.
 */
export function openOwingSessionSql(alias: string): SQL {
  return drizzleSql`${drizzleSql.raw(`${alias}.status`)} IN (${OPEN_SESSION_SQL_LIST})
      AND ${owedSlotExistsIn(drizzleSql.raw(`${alias}.expected_outputs`))}`;
}

/**
 * SQL: the session whose id is `sessionId` (a correlated column or
 * expression, e.g. `playbook_runs.session_id`) is OPEN and owes the person
 * something. False when the id is NULL, names no session, or the session is
 * closed/failed/cancelled.
 */
export function sessionOwesHumanWhere(sessionId: AnyPgColumn | SQL): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM focus_sessions owing
    WHERE owing.id = ${sessionId}
      AND ${openOwingSessionSql("owing")}
  )`;
}

// ─── A session whose only open work is a pull request (plan d679e92c C6) ────

/**
 * An OUTSTANDING slot (`isDeliverableOutstanding`, `@synap-core/types/units`):
 * not done, not retired, not optional — whoever owns it. THE owed clauses
 * minus the owner, so the two can never spell "outstanding" differently.
 */
const OUTSTANDING_SLOT_SQL = drizzleSql.raw(
  OWED_SLOT_CLAUSES.filter((c) => !c.includes("'owner'")).join("\n      AND ")
);

/**
 * A pull request outcome as `rules/work-units` records it: `kind:
 * 'pull_request'` and a `ref.url` that names a GitHub pull request. The url
 * is what the hold resumes on (`pr:<owner/name>#<n>`), so a slot without one
 * is ordinary work.
 */
export const PULL_REQUEST_URL_PATTERN =
  "^https://github\\.com/[^/]+/[^/]+/pull/[0-9]+";

/** SQL: the given `expected_outputs` value holds at least one outstanding slot. */
export function outstandingSlotExistsIn(
  expectedOutputs: AnyPgColumn | SQL
): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(${expectedOutputs}) = 'array'
           THEN ${expectedOutputs}
           ELSE '[]'::jsonb END
    ) AS slot
    WHERE ${OUTSTANDING_SLOT_SQL}
  )`;
}

// Never NULL: a slot with no kind or no url must read "not a PR", or the
// `NOT (…)` below is NULL and the slot silently drops out of NOT EXISTS.
const PULL_REQUEST_SLOT_SQL = drizzleSql.raw(
  `coalesce(slot->>'kind' = 'pull_request' AND (slot->'ref'->>'url') ~ '${PULL_REQUEST_URL_PATTERN}', false)`
);

/**
 * SQL: this session's ONLY outstanding outcomes are pull requests — at least
 * one is outstanding, and every outstanding one is a pull request. Such a
 * session is not abandoned: it waits on a merge. The focus-session reaper
 * holds it ("waiting on merge") instead of marking it stale.
 */
export function onlyOpenPullRequestsWhere(
  expectedOutputs: AnyPgColumn | SQL = focusSessions.expectedOutputs
): SQL {
  const slots = drizzleSql`jsonb_array_elements(
      CASE WHEN jsonb_typeof(${expectedOutputs}) = 'array'
           THEN ${expectedOutputs}
           ELSE '[]'::jsonb END
    ) AS slot`;
  return drizzleSql`(EXISTS (
    SELECT 1 FROM ${slots}
    WHERE ${OUTSTANDING_SLOT_SQL}
  ) AND NOT EXISTS (
    SELECT 1 FROM ${slots}
    WHERE ${OUTSTANDING_SLOT_SQL}
      AND NOT (${PULL_REQUEST_SLOT_SQL})
  ))`;
}
