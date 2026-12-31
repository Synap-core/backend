/**
 * THE needs-you rule in SQL — the twin of `classifyOwedAsk`
 * (`@synap-core/types/needs-you/rule`, decision E, founder 2026-10-27).
 *
 * It lives HERE, beside the owed-slot predicate, for the same reason that one
 * does: `@synap/jobs` (the reapers) cannot import `@synap/api`. Every constant
 * it reads (the 7-day clocks, the working window, the ended statuses, the
 * agent-filed causes, the stamp pattern) is IMPORTED from the rule, never
 * restated; the clauses mirror the rule's order. The PGlite parity test
 * (`needs-you-predicate.parity.pglite.test.ts`) runs every fixture — the
 * session's real room, turns, proposals and events included — through both
 * twins and fails on any row where they disagree.
 *
 * "Last agent activity" is measured from agent EVIDENCE only, never
 * `focus_sessions.updated_at` (any unrelated write moves it):
 *   - an agent post in the session's room (`messages`, `ai_agent`), except a
 *     coordination post another session sent into it (`sessionPost` stamp,
 *     {@link notCoordinationPost}): a lead writing to a lane says nothing
 *     about the lane's own agent;
 *   - a chat turn in that room (`chat_turns.updated_at`, moved on every frame);
 *   - a proposal an agent filed under the session (`proposals.agent_user_id`);
 *   - an agent-attributed event on the session (`events.agent_user_id`), which
 *     is where an agent's `slot_asked` lands when it asks without posting.
 *
 * Reading MANY sessions: pass {@link sessionAgentEventClocks}. `events` is a
 * compressed hypertable that is not segmented by session, so the correlated
 * `events` terms below decompress every chunk once PER SESSION (measured on
 * the founder's pod, 2026-11-26: 2.7 ms × 100 sessions per term, ~555 ms of
 * a 594 ms owed read). The clocks read the same two maxima for the whole
 * page from their projection and slot in for exactly those terms; the rest
 * of each formula is unchanged, and the parity test runs both. They carry
 * the two room-`messages` terms too, grouped by channel (a room many
 * sessions share was walked once per session), and the proposal and turn
 * maxima, read once per session instead of once per caller row.
 *
 * Every per-row `events` read here takes a CONSTANT lower time bound (an
 * unbounded read of the hypertable plans every chunk): a reader that compares
 * the clock passes the earliest instant it compares with ({@link
 * AgentEvidence}), and that cuts no row the answer can tell from. The page
 * clocks read no `events` at all: the same two maxima per session are kept by
 * triggers on `events` (`session_agent_clock`, 0550), one key lookup per
 * session of the page; with `since`, a maximum older than it reads as none.
 *
 * Two choices keep the twins EXACT (see the rule's header): `owedSince` is
 * compared as text, `COLLATE "C"`, only in the canonical `toISOString()` form
 * (no cast that a malformed stamp could make throw), and JSON fields are read
 * by their JSON type, never by truthiness.
 */

import { sql as drizzleSql, type SQL } from "drizzle-orm";
import {
  ISO_STAMP_PATTERN,
  NEEDS_YOU_ASKING_EVENT_TYPES,
  NEEDS_YOU_QUESTION_POST_KIND,
  NEEDS_YOU_AGENT_FILED_CAUSES,
  NEEDS_YOU_ENDED_SESSION_STATUSES,
  NEEDS_YOU_REVIEW_LATER_AFTER_MS,
  NEEDS_YOU_STOPPED_AFTER_MS,
  NEEDS_YOU_WORKING_WINDOW_MS,
} from "@synap-core/types/needs-you/rule";
import { PLANNED_SESSION_STATUS } from "@synap-core/types/focus-sessions";
import { SESSION_POST_META_KEY } from "@synap-core/types/agents";
import { MessageAuthorType } from "../schema/messages.js";
import {
  checkTheAgentKeepsClause,
  owedSlotPredicateIn,
} from "./owed-slot-predicate.js";
import { awaitedGatePendingIn } from "./awaited-gate-wait.js";

function literals(values: readonly string[]): SQL {
  return drizzleSql.raw(values.map((v) => `'${v}'`).join(", "));
}

const ENDED_STATUSES = literals(NEEDS_YOU_ENDED_SESSION_STATUSES);
const AGENT_FILED_CAUSES = literals(NEEDS_YOU_AGENT_FILED_CAUSES);
const ASKING_EVENTS = literals(NEEDS_YOU_ASKING_EVENT_TYPES);

/**
 * SQL boolean: the message aliased `m` is not a coordination post from
 * another session (`metadata.sessionPost`, `post_message` with
 * `toSessionId`). Every agent-post term below reads it, so no reader of the
 * clocks (needs-you, the reapers, the runs feed) counts a lead's note to a
 * lane as the lane's agent at work (W0-g, #1383's narrowing made canonical).
 */
function notCoordinationPost(m: string): SQL {
  return drizzleSql`(${drizzleSql.raw(m)}.metadata -> ${SESSION_POST_META_KEY}::text) IS NULL`;
}

/** A session alias the caller's FROM names (`focus_sessions`, `owing`, …). */
function col(alias: string, column: string): SQL {
  return drizzleSql.raw(`${alias}.${column}`);
}

function at(ms: number): SQL {
  return drizzleSql`${new Date(ms).toISOString()}::timestamptz`;
}

/**
 * The `events` and room-`messages` terms of the agent evidence, read for a
 * PAGE of sessions in one grouped pass each and LEFT JOINed onto it
 * (`.leftJoin(c.table, c.on)`): `write` is the newest agent event on the
 * session, `work` the newest one that is not the asking itself; `post` is the
 * newest agent message in the session's room, `workPost` the newest one that
 * is not a question. Each is NULL when the session has none, exactly as the
 * correlated `max()` it replaces. Pass the clocks to the fragments below
 * (`sessionLastAgentActivitySql(s, clocks)`, …) of a query that joins them;
 * never to one that does not.
 *
 * The room terms are grouped by CHANNEL: many sessions share one room (the
 * GitHub dev-loop runs, measured on the founder's pod 2026-11-26: 57,207
 * sessions, one channel, 61,387 `bot` messages and no agent post), so the
 * correlated read walked that whole channel once PER SESSION on the
 * `(channel_id, timestamp)` index looking for an `ai_agent` row (29 ms each,
 * twice per session). The grouped pass reads each room of the page once.
 */
export interface SessionAgentEventClocks {
  /** The grouped read, aliased `ny_ev`: one row per session of the page. */
  table: SQL;
  /** The join condition onto the session alias. */
  on: SQL;
  /** SQL timestamptz: the newest agent event on the session, or NULL. */
  write: SQL;
  /** SQL timestamptz: the newest agent event that is not asking, or NULL. */
  work: SQL;
  /** SQL timestamptz: the newest agent post in the session's room, or NULL. */
  post: SQL;
  /** SQL timestamptz: the newest agent post that is not a question, or NULL. */
  workPost: SQL;
  /** SQL timestamptz: the newest proposal an agent filed in the session, or NULL. */
  proposal: SQL;
  /** SQL timestamptz: the newest turn in the session's room, or NULL. */
  turn: SQL;
}

/** Options of {@link sessionAgentEventClocks}. */
export interface SessionAgentEventClocksOptions {
  /**
   * Count only the agent events and room posts AT or AFTER this instant (an
   * older maximum reads as none; the posts are read from it, a constant
   * bound on `messages`' `(channel_id, timestamp)` index). A reader that only CLASSES sessions passes
   * `now - NEEDS_YOU_STOPPED_AFTER_MS` ({@link needsYouClassSince}): the class
   * compares the clocks with that instant and with the (shorter) working
   * window only, and `GREATEST` skips the NULL an older-only clock now reads
   * next to `started_at`, which is NOT NULL (`focus_sessions`, 0114), so the
   * class never moves. A reader that SHOWS the clock values passes nothing:
   * they stay exact, read from `session_agent_clock` (0550), the projection
   * of the same two maxima, never from the log.
   */
  since?: Date;
}

/** A Postgres `uuid[]` literal of `ids`: ONE bound parameter for the list. */
function uuidArray(ids: readonly string[]): SQL {
  return drizzleSql`${`{${ids.join(",")}}`}::uuid[]`;
}

/**
 * {@link SessionAgentEventClocks} for the sessions aliased `s` whose ids are
 * `sessionIds`: a list, bound ONCE as a `uuid[]` parameter (a materialized
 * `ny_ev_ids` the passes read), or SQL selecting them, rendered inside
 * `IN (...)` FIVE times (the events, posts, proposals and turns passes, the
 * page rows).
 * So pass SQL that is cheap to repeat: a read of a CTE that holds the page's
 * ids (`SELECT ny_page.id FROM ny_page`, `listOwedSlots`), never the
 * candidates' whole query, which would run three times over every candidate.
 * Name the page, not every session: the pass groups only those.
 */
export function sessionAgentEventClocks(
  s: string,
  sessionIds: readonly string[] | SQL,
  opts: SessionAgentEventClocksOptions = {}
): SessionAgentEventClocks {
  const list = Array.isArray(sessionIds)
    ? (sessionIds as readonly string[])
    : null;
  const idsCte = list
    ? drizzleSql`ny_ev_ids AS MATERIALIZED (
        SELECT unnest(${uuidArray(list)}) AS id
      ),`
    : drizzleSql``;
  const ids = (): SQL =>
    list ? drizzleSql`SELECT ny_ev_ids.id FROM ny_ev_ids` : (sessionIds as SQL);
  const since = opts.since ? at(opts.since.getTime()) : null;
  // The two maxima come from their projection, kept by triggers on `events`
  // (`session_agent_clock`, 0550): one primary-key lookup per session, never
  // the log. Bounded (`since`), a maximum older than `since` reads as none:
  // the newest row at or after `since` IS the overall newest when that one
  // is at or after `since`, and there is none otherwise, so the value is the
  // windowed scan's exactly. Read from the log, the unbounded pass planned
  // and decompressed every chunk (founder's pod, 19 Dec 2026: one session,
  // plan 108 ms + exec 98 ms) and the bounded one walked the stopped window
  // (333 open sessions: 44 ms; the projection, 1.4 ms).
  const inWindow = (c: string): SQL =>
    since
      ? drizzleSql`CASE WHEN ${drizzleSql.raw(c)} >= ${since} THEN ${drizzleSql.raw(c)} END`
      : drizzleSql.raw(c);
  const eventsPass = drizzleSql`(
          SELECT ny_ev_ac.session_id,
                 ${inWindow("ny_ev_ac.write_at")} AS write_at,
                 ${inWindow("ny_ev_ac.work_at")} AS work_at
            FROM session_agent_clock ny_ev_ac
           WHERE ny_ev_ac.session_id IN (${ids()})
        )`;
  const rooms = (sessions: SQL): SQL => drizzleSql`(
    SELECT ny_ev_c.channel_id FROM focus_sessions ny_ev_c
     WHERE ny_ev_c.id IN ${sessions}
  )`;
  const agentPostsWhere = (m: string, sessions: SQL): SQL => {
    const a = drizzleSql.raw(m);
    return drizzleSql`${a}.author_type = ${MessageAuthorType.AI_AGENT}
           AND ${notCoordinationPost(m)}
           AND ${a}.channel_id IN ${rooms(sessions)}`;
  };
  const postsFrom = drizzleSql`messages ny_ev_mm
           WHERE ${agentPostsWhere("ny_ev_mm", drizzleSql`(${ids()})`)}${
             since
               ? drizzleSql`
             AND ny_ev_mm.timestamp >= ${since}`
               : drizzleSql``
           }`;
  // The page's clocks are a MATERIALIZED CTE inside the joined subquery, so
  // they are computed ONCE per query. A plain subquery is flattened into the
  // caller's query, and the planner may then join each caller row to
  // `ny_ev_s` by id and re-run both grouped passes PER ROW (needs-you on the
  // founder's pod: the rooms pass 100 times, ~600 ms of one read; this form,
  // ~25 ms). A CTE is never pulled up, whatever plan the caller gets.
  // The proposal and turn maxima are per session (per room), read once for
  // the page here: as a correlated read in the fragments below they ran per
  // ROW of the caller, and a caller that reads one row per owed slot ran
  // them per slot, twice each (the owed count on the founder's pod, 19 Dec
  // 2026: 1,644 slots of 333 sessions, 65k buffers a call).
  return {
    table: drizzleSql`(
      WITH ${idsCte} ny_ev_page AS MATERIALIZED (
      SELECT ny_ev_s.id AS session_id,
             ny_ev_e.write_at, ny_ev_e.work_at,
             ny_ev_m.post_at, ny_ev_m.work_post_at,
             ny_ev_p.proposal_at, ny_ev_t.turn_at
        FROM focus_sessions ny_ev_s
        LEFT JOIN ${eventsPass} ny_ev_e ON ny_ev_e.session_id = ny_ev_s.id
        LEFT JOIN (
          SELECT ny_ev_pp.session_id, max(ny_ev_pp.created_at) AS proposal_at
            FROM proposals ny_ev_pp
           WHERE ny_ev_pp.session_id IN (${ids()})
             AND ny_ev_pp.agent_user_id IS NOT NULL
           GROUP BY ny_ev_pp.session_id
        ) ny_ev_p ON ny_ev_p.session_id = ny_ev_s.id
        LEFT JOIN (
          SELECT ny_ev_tt.channel_id, max(ny_ev_tt.updated_at) AS turn_at
            FROM chat_turns ny_ev_tt
           WHERE ny_ev_tt.channel_id IN ${rooms(drizzleSql`(${ids()})`)}
           GROUP BY ny_ev_tt.channel_id
        ) ny_ev_t ON ny_ev_t.channel_id = ny_ev_s.channel_id
        LEFT JOIN (
          SELECT ny_ev_mm.channel_id,
                 max(ny_ev_mm.timestamp) AS post_at,
                 max(ny_ev_mm.timestamp)
                   FILTER (WHERE (ny_ev_mm.metadata->'roomPost'->>'kind') IS DISTINCT FROM ${NEEDS_YOU_QUESTION_POST_KIND}) AS work_post_at
            FROM ${postsFrom}
           GROUP BY ny_ev_mm.channel_id
        ) ny_ev_m ON ny_ev_m.channel_id = ny_ev_s.channel_id
       WHERE ny_ev_s.id IN (${ids()})
      )
      SELECT * FROM ny_ev_page
    ) ny_ev`,
    on: drizzleSql`ny_ev.session_id = ${col(s, "id")}`,
    write: drizzleSql.raw("ny_ev.write_at"),
    work: drizzleSql.raw("ny_ev.work_at"),
    post: drizzleSql.raw("ny_ev.post_at"),
    workPost: drizzleSql.raw("ny_ev.work_post_at"),
    proposal: drizzleSql.raw("ny_ev.proposal_at"),
    turn: drizzleSql.raw("ny_ev.turn_at"),
  };
}

/** The page's joined clocks ({@link sessionAgentEventClocks}). */
type EventClocks = Pick<
  SessionAgentEventClocks,
  "write" | "work" | "post" | "workPost" | "proposal" | "turn"
>;

/**
 * Where a clock fragment reads the session's agent EVENTS and room POSTS:
 * the page's joined clocks ({@link sessionAgentEventClocks}), or `{ since }`,
 * its own per-row reads of the rows AT or AFTER `since` only, the constant
 * lower time bound `events` (a hypertable) needs: unbounded, each read plans
 * every chunk (`read-performance`). Pass the earliest instant the answer
 * compares the clock with, so no row it can tell from is cut: a class
 * ({@link needsYouClassSince}), a "since the turn began" (`judgeTurnEffect`).
 * An ISO string keeps a cursor's microseconds. Proposals and turns are not
 * on the hypertable: always read whole.
 */
export type AgentEvidence = EventClocks | { since: Date | string };

function isClocks(e: AgentEvidence): e is EventClocks {
  return "write" in e;
}

/** SQL timestamptz: the per-row reads' lower bound. */
function sinceOf(e: { since: Date | string }): SQL {
  const iso = e.since instanceof Date ? e.since.toISOString() : e.since;
  return drizzleSql`${iso}::timestamptz`;
}

/**
 * The per-row reads' bound for the needs-you CLASS at `now`: the Stopped
 * cutoff, `now - NEEDS_YOU_STOPPED_AFTER_MS`. The class compares the Activity
 * clock with that cutoff (next to `started_at`, NOT NULL) and the Working
 * clock with the shorter working window, so a row older than it moves no
 * class; the parity test (`needs-you-predicate.parity.pglite.test.ts`) runs
 * every fixture bounded.
 */
export function needsYouClassSince(now: Date): { since: Date } {
  return { since: new Date(now.getTime() - NEEDS_YOU_STOPPED_AFTER_MS) };
}

/**
 * SQL timestamptz: the newest proposal an agent filed in the session aliased
 * `s`, or NULL: the page's column, else a correlated read (proposals are not
 * on the hypertable: read whole).
 */
function sessionLastAgentProposalSql(s: string, evidence: AgentEvidence): SQL {
  return isClocks(evidence)
    ? evidence.proposal
    : drizzleSql`(SELECT max(ny_p.created_at) FROM proposals ny_p
       WHERE ny_p.session_id = ${col(s, "id")}
         AND ny_p.agent_user_id IS NOT NULL)`;
}

/**
 * SQL timestamptz: the newest turn in the room of the session aliased `s`,
 * or NULL: the page's column, else a correlated read (read whole).
 */
function sessionLastTurnSql(s: string, evidence: AgentEvidence): SQL {
  return isClocks(evidence)
    ? evidence.turn
    : drizzleSql`(SELECT max(ny_t.updated_at) FROM chat_turns ny_t
       WHERE ny_t.channel_id = ${col(s, "channel_id")})`;
}

/**
 * SQL timestamptz: the newest WRITE an agent filed in the session aliased
 * `s` (a proposal, applied or pending, or an event: outputs included), or
 * NULL. With `{ since }`, an event older than `since` reads as none.
 */
export function sessionLastAgentWriteSql(
  s: string,
  evidence: AgentEvidence
): SQL {
  return drizzleSql`GREATEST(
    ${sessionLastAgentProposalSql(s, evidence)},
    ${
      isClocks(evidence)
        ? evidence.write
        : drizzleSql`(SELECT max(ny_e.timestamp) FROM events ny_e
       WHERE ny_e.session_id = ${col(s, "id")}
         AND ny_e.agent_user_id IS NOT NULL
         AND ny_e.timestamp >= ${sinceOf(evidence)})`
    }
  )`;
}

/**
 * SQL timestamptz: the newest MARK an agent left on the session aliased `s`
 * — its writes ({@link sessionLastAgentWriteSql}) and its room messages — or
 * NULL. With `{ since }`, a post older than `since` reads as none.
 */
export function sessionLastAgentMarkSql(
  s: string,
  evidence: AgentEvidence
): SQL {
  return drizzleSql`GREATEST(
    ${
      isClocks(evidence)
        ? evidence.post
        : drizzleSql`(SELECT max(ny_m.timestamp) FROM messages ny_m
       WHERE ny_m.channel_id = ${col(s, "channel_id")}
         AND ny_m.timestamp >= ${sinceOf(evidence)}
         AND ny_m.author_type = ${MessageAuthorType.AI_AGENT}
         AND ${notCoordinationPost("ny_m")})`
    },
    ${sessionLastAgentWriteSql(s, evidence)}
  )`;
}

/**
 * SQL timestamptz: the newest agent evidence on the session aliased `s` — its
 * marks ({@link sessionLastAgentMarkSql}) and its turns — or NULL when there
 * is none (`GREATEST` skips NULLs).
 */
export function sessionLastAgentActivitySql(
  s: string,
  evidence: AgentEvidence
): SQL {
  return drizzleSql`GREATEST(
    ${sessionLastAgentMarkSql(s, evidence)},
    ${sessionLastTurnSql(s, evidence)}
  )`;
}

/**
 * SQL timestamptz: the newest agent evidence of WORK on the session aliased
 * `s` — {@link sessionLastAgentActivitySql} minus the asking itself (a
 * question post, a `slot_asked` event). Working's clock.
 */
export function sessionLastAgentWorkSql(
  s: string,
  evidence: AgentEvidence
): SQL {
  return drizzleSql`GREATEST(
    ${
      isClocks(evidence)
        ? evidence.workPost
        : drizzleSql`(SELECT max(ny_wm.timestamp) FROM messages ny_wm
       WHERE ny_wm.channel_id = ${col(s, "channel_id")}
         AND ny_wm.timestamp >= ${sinceOf(evidence)}
         AND ny_wm.author_type = ${MessageAuthorType.AI_AGENT}
         AND ${notCoordinationPost("ny_wm")}
         AND (ny_wm.metadata->'roomPost'->>'kind') IS DISTINCT FROM ${NEEDS_YOU_QUESTION_POST_KIND})`
    },
    ${sessionLastTurnSql(s, evidence)},
    ${sessionLastAgentProposalSql(s, evidence)},
    ${
      isClocks(evidence)
        ? evidence.work
        : drizzleSql`(SELECT max(ny_we.timestamp) FROM events ny_we
       WHERE ny_we.session_id = ${col(s, "id")}
         AND ny_we.agent_user_id IS NOT NULL
         AND ny_we.type NOT IN (${ASKING_EVENTS})
         AND ny_we.timestamp >= ${sinceOf(evidence)})`
    }
  )`;
}

/**
 * SQL boolean, never NULL: the session aliased `s` has agent evidence of WORK
 * newer than `since` (SQL timestamptz). The same answer as
 * `coalesce(sessionLastAgentWorkSql(s) > since, false)`: the newest of the
 * four terms is newer than `since` exactly when one of them has a row newer
 * than it, and `GREATEST` skips a term with none. The parity test
 * (`needs-you-worked-since.pglite.test.ts`) holds the two equal.
 *
 * The reapers ask only this yes/no, so each term reads the rows newer than
 * `since` on its `(key, timestamp)` index, never the newest row of all time:
 * on `events`, a hypertable, `max(timestamp)` per session walked the newest
 * chunk's timestamp index backward looking for that session (measured on the
 * founder's pod, 13 Dec 2026: ~110 ms a session, ~3.5 s of each hourly stale
 * sweep); bounded, the older chunks are excluded and the newest one is probed
 * by session. A reader that SHOWS the clock keeps {@link sessionLastAgentWorkSql}.
 */
export function sessionAgentWorkedSinceSql(s: string, since: SQL): SQL {
  return drizzleSql`(EXISTS (SELECT 1 FROM messages ny_wm
       WHERE ny_wm.channel_id = ${col(s, "channel_id")}
         AND ny_wm.timestamp > ${since}
         AND ny_wm.author_type = ${MessageAuthorType.AI_AGENT}
         AND ${notCoordinationPost("ny_wm")}
         AND (ny_wm.metadata->'roomPost'->>'kind') IS DISTINCT FROM ${NEEDS_YOU_QUESTION_POST_KIND})
    OR EXISTS (SELECT 1 FROM chat_turns ny_wt
       WHERE ny_wt.channel_id = ${col(s, "channel_id")}
         AND ny_wt.updated_at > ${since})
    OR EXISTS (SELECT 1 FROM proposals ny_wp
       WHERE ny_wp.session_id = ${col(s, "id")}
         AND ny_wp.agent_user_id IS NOT NULL
         AND ny_wp.created_at > ${since})
    OR EXISTS (SELECT 1 FROM events ny_we
       WHERE ny_we.session_id = ${col(s, "id")}
         AND ny_we.agent_user_id IS NOT NULL
         AND ny_we.type NOT IN (${ASKING_EVENTS})
         AND ny_we.timestamp > ${since}))`;
}

/**
 * SQL boolean, never NULL: the session aliased `s` has agent ACTIVITY at or
 * after `since` (SQL timestamptz). The same answer as
 * `coalesce(sessionLastAgentActivitySql(s) >= since, false)`: the newest of
 * the terms (every agent post but a coordination post, an agent proposal, any
 * agent event, a turn) is at or after `since` exactly when one of them has a
 * row there. `>=` because the class tests `< since` for Stopped. Bounded like
 * {@link sessionAgentWorkedSinceSql}, for the readers that only ask whether a
 * session moved since a cutoff. It is a second spelling of the Activity
 * clock ({@link sessionLastAgentActivitySql}): change one, change both. Two
 * tests hold them equal: `needs-you-worked-since.pglite.test.ts` (the clock
 * at three cutoffs) and the rule's parity tripwire
 * (`needs-you-predicate.parity.pglite.test.ts`, "openSessionStoppedSql ===
 * needsYouSessionClass").
 */
export function sessionAgentActedSinceSql(s: string, since: SQL): SQL {
  return drizzleSql`(EXISTS (SELECT 1 FROM messages ny_am
       WHERE ny_am.channel_id = ${col(s, "channel_id")}
         AND ny_am.timestamp >= ${since}
         AND ny_am.author_type = ${MessageAuthorType.AI_AGENT}
         AND ${notCoordinationPost("ny_am")})
    OR EXISTS (SELECT 1 FROM chat_turns ny_at
       WHERE ny_at.channel_id = ${col(s, "channel_id")}
         AND ny_at.updated_at >= ${since})
    OR EXISTS (SELECT 1 FROM proposals ny_ap
       WHERE ny_ap.session_id = ${col(s, "id")}
         AND ny_ap.agent_user_id IS NOT NULL
         AND ny_ap.created_at >= ${since})
    OR EXISTS (SELECT 1 FROM events ny_ae
       WHERE ny_ae.session_id = ${col(s, "id")}
         AND ny_ae.agent_user_id IS NOT NULL
         AND ny_ae.timestamp >= ${since}))`;
}

/**
 * SQL boolean, never NULL: the OPEN session aliased `s` reads Stopped at
 * `now` — `needsYouSessionClassSql(s, now) = 'stopped'` for a session whose
 * status is not ended, asked as a yes/no: `GREATEST(activity, started_at)`
 * is before the cutoff exactly when no activity is at or after it AND the
 * start is before it. `started_at` is NOT NULL (`focus_sessions`, 0114 and
 * the baseline schema), so no session reads its clock unbounded. A second
 * spelling of {@link needsYouSessionClassSql}'s Stopped arm: the rule's
 * parity tripwire (`needs-you-predicate.parity.pglite.test.ts`) holds it
 * equal to the class and to `needsYouSessionClass` on every fixture.
 */
export function openSessionStoppedSql(s: string, now: Date): SQL {
  const cutoff = at(now.getTime() - NEEDS_YOU_STOPPED_AFTER_MS);
  return drizzleSql`(NOT ${sessionAgentActedSinceSql(s, cutoff)}
    AND ${col(s, "started_at")} < ${cutoff})`;
}

/** SQL boolean: an IS turn is running in the room of the session aliased `s`. */
export function sessionTurnInFlightSql(s: string): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM chat_turns ny_run
    WHERE ny_run.channel_id = ${col(s, "channel_id")}
      AND ny_run.status = 'running'
  )`;
}

/**
 * SQL text: `needsYouSessionClass` — `'stopped' | 'working' | 'live'` for the
 * session aliased `s`, at `now`. The agent evidence is measured ONCE. Its
 * Stopped arm has a bounded twin for open sessions,
 * {@link openSessionStoppedSql} (the reaper's): a change here goes red in
 * the parity tripwire until the twin follows.
 */
export function needsYouSessionClassSql(
  s: string,
  now: Date,
  /** The page's joined clocks; else per-row reads from the Stopped cutoff. */
  evidence: AgentEvidence = needsYouClassSince(now)
): SQL {
  const t = now.getTime();
  return drizzleSql`(SELECT CASE
      WHEN ${col(s, "status")} IN (${ENDED_STATUSES}) THEN 'stopped'
      -- started_at is NOT NULL, so GREATEST is never NULL.
      WHEN GREATEST(ny_la.at, ${col(s, "started_at")}) < ${at(t - NEEDS_YOU_STOPPED_AFTER_MS)}
        THEN 'stopped'
      WHEN ${sessionTurnInFlightSql(s)} THEN 'working'
      WHEN ny_la.work >= ${at(t - NEEDS_YOU_WORKING_WINDOW_MS)} THEN 'working'
      ELSE 'live'
    END FROM (SELECT ${sessionLastAgentActivitySql(s, evidence)} AS at,
                     ${sessionLastAgentWorkSql(s, evidence)} AS work) ny_la)`;
}

/**
 * SQL boolean: the session aliased `s` is a PLANNED step that has not
 * started (`isPlannedSessionStatus`, P2): it owes nothing yet. Never NULL.
 */
function plannedSessionSql(s: string): SQL {
  return drizzleSql`coalesce(${col(s, "status")} = ${PLANNED_SESSION_STATUS}, false)`;
}

/** SQL text: the cause kind on `slot` (`needsYouAskCauseKind`), or NULL. */
function causeKindSql(): SQL {
  return drizzleSql.raw(`(CASE
      WHEN jsonb_typeof(slot->'askCause'->'kind') = 'string' THEN slot->'askCause'->>'kind'
      WHEN jsonb_typeof(slot->'criterionKey') = 'string' AND slot->>'criterionKey' <> '' THEN 'criterion'
      WHEN jsonb_typeof(slot->'paramName') = 'string' AND slot->>'paramName' <> '' THEN 'param'
    END)`);
}

/**
 * SQL boolean: `needsYouHasRealAsker`. Never NULL: a JSON field that is
 * absent makes its comparison NULL, and `NOT NULL` is NULL, which a CASE
 * reads as "no" — the three-valued trap the parity test caught (a decision
 * ask with no asker read as asked).
 */
function realAskerSql(): SQL {
  const cause = causeKindSql();
  return drizzleSql`coalesce(${cause} IS NULL
      OR ${cause} NOT IN (${AGENT_FILED_CAUSES})
      OR (jsonb_typeof(slot->'askedBy') = 'string'
          AND slot->>'askedBy' <> ''), false)`;
}

/** SQL boolean: `needsYouIsCommitment`. Never NULL (see {@link realAskerSql}). */
function commitmentSql(): SQL {
  return drizzleSql`coalesce(${causeKindSql()} IS NOT DISTINCT FROM 'gate'
      OR jsonb_typeof(slot->'pendingRelay') = 'object'
      OR (jsonb_typeof(slot->'ask') = 'object' AND (
            slot->'ask'->'stakes' = '"commitment"'::jsonb
            OR (slot->'ask'->'mode' = '"provide"'::jsonb
                AND jsonb_typeof(slot->'ask'->'provide') = 'object'
                AND slot->'ask'->'provide'->'kind' = '"secret"'::jsonb))), false)`;
}

/**
 * SQL text: `classifyOwedAsk` for the slot aliased `slot` on the session
 * aliased `s`, at `now` — `'needs_you' | 'from_system' | 'stopped' |
 * 'working' | 'review_later'`, or NULL when the slot is not owed. On a
 * PARKED slot (A4 check 3, `parkedAt`) is in no list; on a
 * stopped or working session only an ask that ends with it is Stopped /
 * Working ({@link SLOT_ENDS_WITH_SESSION_SQL}); on an ENDED one every other ask is
 * Review later (decision a93a7086) unless it blocks an open PR; a deliverable
 * on a quiet one goes on to the age arm.
 */
export function needsYouSlotClassSql(
  s: string,
  now: Date,
  /**
   * SQL boolean: the session holds an open pull request outcome
   * (`NeedsYouSessionFacts.blocksOpenPr`). That fact is folded from dev events
   * in TypeScript (`foldPullRequestState`), so the caller supplies it; the
   * default is "none" (today's rule).
   */
  blocksOpenPr: SQL = drizzleSql`false`,
  /**
   * The page's joined event clocks ({@link sessionAgentEventClocks}); else
   * per-row reads from the Stopped cutoff ({@link needsYouClassSince}).
   */
  clocks?: EventClocks
): SQL {
  const cutoff = new Date(
    now.getTime() - NEEDS_YOU_REVIEW_LATER_AFTER_MS
  ).toISOString();
  const session = needsYouSessionClassSql(s, now, clocks);
  return drizzleSql`(CASE
      -- IS NOT TRUE, never NOT (...): an open slot with no \`owner\` (an agent's
      -- own deliverable) makes the predicate NULL, and NOT NULL is NULL, so the
      -- WHEN would fall through to 'needs_you' (the count read 5, the list 1).
      WHEN (${owedSlotPredicateIn(col(s, "expected_outputs"))}) IS NOT TRUE THEN NULL
      WHEN ${plannedSessionSql(s)} THEN NULL
      -- Parked (A4 check 3, \`isParked\`): owed, in no list.
      WHEN coalesce(jsonb_typeof(slot->'parkedAt') = 'string'
        AND slot->>'parkedAt' <> '', false) THEN NULL
      -- Folded under a head still asked (A5, \`isFoldedHidden\`): no card.
      WHEN ${foldedHiddenSql(col(s, "expected_outputs"))} THEN NULL
      WHEN NOT ${realAskerSql()} THEN 'from_system'
      -- The person's own Later wins until its time (\`isSetAside\`). Only the
      -- stamp every server door writes (toISOString) is read; any other string
      -- is no Later, like an unreadable stamp in the rule. A NULL or failed
      -- match is not true, so the WHEN falls through.
      WHEN slot->>'laterUntil' ~ ${ISO_STAMP_PATTERN}
        AND (slot->>'laterUntil') COLLATE "C" > (${now.toISOString()}::text COLLATE "C")
        THEN 'review_later'
      WHEN ${session} = 'stopped' AND ${SLOT_ENDS_WITH_SESSION_SQL}
        AND NOT coalesce(${blocksOpenPr}, false) THEN 'stopped'
      -- An ask on ENDED work is never the headline (decision a93a7086),
      -- unless it blocks an open PR: live work, it goes on to the age arm.
      WHEN coalesce(${col(s, "status")} IN (${ENDED_STATUSES}), false)
        AND NOT coalesce(${blocksOpenPr}, false)
        THEN 'review_later'
      WHEN ${session} = 'working' AND ${SLOT_ENDS_WITH_SESSION_SQL} THEN 'working'
      WHEN slot->>'owedSince' ~ ${ISO_STAMP_PATTERN}
        AND NOT ${commitmentSql()}
        AND NOT coalesce(${blocksOpenPr}, false)
        AND (slot->>'owedSince') COLLATE "C" < (${cutoff}::text COLLATE "C")
        THEN 'review_later'
      ELSE 'needs_you'
    END)`;
}

/**
 * SQL boolean over `slot` in its session's `outputs`: folded under a head
 * that is still asked, or behind an earlier question folded under the same
 * head (A5). THE twin of `isFoldedHidden` (@synap-core/types/needs-you):
 * the same plain "still asked" facts, the same order (owedSince, then label).
 */
export function foldedHiddenSql(outputs: SQL): SQL {
  return drizzleSql`coalesce(jsonb_typeof(slot->'foldedInto') = 'object'
      AND coalesce(slot->'foldedInto'->>'key', '') <> ''
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(${outputs}) = 'array' THEN ${outputs} ELSE '[]'::jsonb END
        ) AS o
        WHERE o->>'owner' = 'human'
          AND o->'answer' IS NULL
          AND coalesce(o->>'retiredAt', '') = ''
          AND o->>'status' IS DISTINCT FROM 'done'
          AND NOT ${drizzleSql.raw(checkTheAgentKeepsClause("o"))}
          AND o IS DISTINCT FROM slot
          AND (o->>'key' = slot->'foldedInto'->>'key'
            OR (o->'foldedInto'->>'key' = slot->'foldedInto'->>'key'
              AND (coalesce(o->>'owedSince', '') COLLATE "C" < coalesce(slot->>'owedSince', '') COLLATE "C"
                OR (coalesce(o->>'owedSince', '') = coalesce(slot->>'owedSince', '')
                  AND coalesce(o->>'label', '') COLLATE "C" < coalesce(slot->>'label', '') COLLATE "C"))))
      ), false)`;
}

function slotsOf(s: string): SQL {
  const outputs = col(s, "expected_outputs");
  return drizzleSql`jsonb_array_elements(
      CASE WHEN jsonb_typeof(${outputs}) = 'array' THEN ${outputs} ELSE '[]'::jsonb END
    ) AS slot`;
}

/**
 * SQL boolean over `slot`: the ask ends with its session — `askEndsWithSession`
 * (`@synap-core/types/ask`): never a criterion grade (the person's verdict on
 * the work, graded after the session as before it), nor an ask the closing
 * agent kept owed past its session (`keptOwedAt`); else its ask's mode is
 * confirm / choose, or, with no ask, it is a decision blocker
 * (`deriveDecisionAsk`'s confirm).
 */
export const SLOT_ENDS_WITH_SESSION_SQL = drizzleSql.raw(`(CASE
    WHEN slot->>'kind' = 'criterion'
      OR (jsonb_typeof(slot->'criterionKey') = 'string' AND slot->>'criterionKey' <> '')
      THEN false
    WHEN jsonb_typeof(slot->'keptOwedAt') = 'string' AND slot->>'keptOwedAt' <> ''
      THEN false
    WHEN slot->'ask' IS NOT NULL AND jsonb_typeof(slot->'ask') <> 'null'
      THEN coalesce(jsonb_typeof(slot->'ask'->'mode') = 'string'
                    AND slot->'ask'->>'mode' IN ('confirm', 'choose'), false)
    ELSE coalesce(slot->>'owner' = 'human'
                  AND jsonb_typeof(slot->'owner') = 'string'
                  AND slot->>'blockedReason' = 'decision'
                  AND jsonb_typeof(slot->'blockedReason') = 'string'
                  AND slot->>'kind' IS DISTINCT FROM 'playbook_param', false)
  END)`);

/**
 * SQL boolean over `slot`: it carries an ask the person can answer —
 * `effectiveSlotAsk` (`@synap-core/types/ask`) read TRUTHY, the reading the
 * owed page keeps a draft's slot by (`projectOwedSlots`, then `ask != null`
 * under the needs-you lens): its own `ask` when one is stored (a JSON value
 * JavaScript reads as truthy), else the derived decision confirm. The exact
 * twin of that filter, so THE count (`countNeedsYouOwed`) keeps the same
 * slots of a draft the page keeps (parity test beside this one).
 */
export const SLOT_HAS_ASK_SQL = drizzleSql.raw(`(CASE
    WHEN slot->'ask' IS NOT NULL AND jsonb_typeof(slot->'ask') <> 'null' THEN
      CASE jsonb_typeof(slot->'ask')
        WHEN 'object' THEN true
        WHEN 'array' THEN true
        WHEN 'string' THEN slot->>'ask' <> ''
        WHEN 'number' THEN (slot->>'ask')::numeric <> 0
        WHEN 'boolean' THEN slot->>'ask' = 'true'
        ELSE false
      END
    ELSE coalesce(slot->>'owner' = 'human'
                  AND jsonb_typeof(slot->'owner') = 'string'
                  AND slot->>'blockedReason' = 'decision'
                  AND jsonb_typeof(slot->'blockedReason') = 'string'
                  AND slot->>'kind' IS DISTINCT FROM 'playbook_param', false)
  END)`);

/**
 * SQL: the open session aliased `s` has STOPPED on its own asks (decision E1,
 * the reaper's arm): no agent evidence for 7 days (`needsYouSessionClass`
 * `stopped`), it owes the person something, and EVERYTHING it owes is an
 * ask that ends with its session (confirm / choose). An act / provide / form
 * slot, or a pending plan/deploy gate, keeps it as it is: those are the
 * person's to do whatever happened to the agent.
 *
 * Only `active` / `paused`: a `stale` session was already reaped.
 */
export function sessionStoppedOnItsAsksWhere(
  now: Date = new Date(),
  s: string = "focus_sessions"
): SQL {
  // `needsYouSessionClassSql(s, now) = 'stopped'` for an open session, read
  // bounded (`openSessionStoppedSql`): the unbounded clock cost the hourly
  // reaper ~2.4 s a tick on the founder's pod (15 Dec 2026).
  return drizzleSql`(${col(s, "status")} IN ('active', 'paused')
    AND ${openSessionStoppedSql(s, now)}
    AND EXISTS (SELECT 1 FROM ${slotsOf(s)} WHERE ${owedSlotPredicateIn(col(s, "expected_outputs"))})
    AND NOT EXISTS (
      SELECT 1 FROM ${slotsOf(s)}
      WHERE ${owedSlotPredicateIn(col(s, "expected_outputs"))}
        AND (NOT ${SLOT_ENDS_WITH_SESSION_SQL}
          -- The person's Later holds until its time (\`isSetAside\`): an ask
          -- set aside is theirs, not the reaper's, and keeps its session. Only
          -- a readable toISOString stamp counts, as in the rule; an unreadable
          -- one protects nothing, so it never keeps an ask forever.
          OR (slot->>'laterUntil' ~ ${ISO_STAMP_PATTERN}
            AND (slot->>'laterUntil') COLLATE "C" > (${now.toISOString()}::text COLLATE "C")))
    )
    AND NOT ${awaitedGatePendingIn(col(s, "id"))})`;
}
