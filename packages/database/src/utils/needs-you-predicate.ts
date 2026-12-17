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
 * a 594 ms owed read). The clocks read the same two maxima in ONE grouped
 * pass for the whole page (~40 ms) and slot in for exactly those terms; the
 * rest of each formula is unchanged, and the parity test runs both. They
 * carry the two room-`messages` terms too, grouped by channel (a room many
 * sessions share was walked once per session).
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
import { owedSlotPredicateIn } from "./owed-slot-predicate.js";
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
}

/**
 * How far an agent's evidence may predate what it belongs to: no agent event
 * of a session is older than the session's `created_at` minus this, and no
 * agent post in a room is older than the room's `created_at` minus this. The
 * floors of {@link SessionClockPage} rest on it, so a clock read from them is
 * the clock read over every row. Measured on the founder's pod (17 Dec 2026):
 * 30,041 agent session events, none more than 5.3 s before their session (an
 * event stamped earlier in the request that opened the session); 14,601
 * agent posts, none before their room. The one writer that dates evidence
 * after the fact, the playbook run's back-stamp of its trigger event
 * (`events.session_id`), stamps only an event inside this slack
 * (`backStampEventSession`); `clock-floor-writers.tripwire.test.ts` lists
 * every write that moves an event to a session or a post to a room.
 */
export const SESSION_CLOCK_FLOOR_SLACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The constant floors of a page of sessions (read with
 * `readSessionClockPage`): the bounds that let {@link sessionAgentEventClocks}
 * plan only the `events` chunks that can hold the page's evidence. An
 * unbounded read plans and probes every chunk of the hypertable, compressed
 * ones included (founder's pod, 17 Dec 2026: 47 chunks, 22 ms of planning
 * for one session, 109 ms for 50); from the floor, 0.4 ms and 2.9 ms.
 */
export interface SessionClockPage {
  /** `min(created_at)` of the sessions, minus the slack. */
  eventsFloor: Date;
  /** `min(created_at)` of their rooms, minus the slack. */
  postsFloor: Date;
  /** The sessions with no `started_at` (their old clock decides Stopped). */
  noStartIds: readonly string[];
}

/** Options of {@link sessionAgentEventClocks}. */
export interface SessionAgentEventClocksOptions {
  /**
   * The page's floors: every pass reads only rows at or after them, which is
   * every row the page's sessions can have ({@link SESSION_CLOCK_FLOOR_SLACK_MS}),
   * so the clock values stay exact. A reader that SHOWS the clock values passes
   * only this. Without it the passes read unbounded (the tests' form).
   */
  page?: SessionClockPage;
  /**
   * Read only the agent events and room posts AT or AFTER this instant: the
   * tighter constant bound a reader that only CLASSES sessions may add
   * (`read-performance`). It passes `now - NEEDS_YOU_STOPPED_AFTER_MS`: the
   * class compares the clocks with that instant and with the (shorter) working
   * window only, and `GREATEST` skips the NULL an older-only clock now reads,
   * so the class never moves. One exception, read from the floor: a session
   * with no `started_at`, whose only clock may be an old one (stopped by it;
   * NULL would read it live). With `page`, those sessions are its
   * `noStartIds`, a constant list, and the arm is left out when it is empty.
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
 * `IN (...)` THREE times (the events pass, the rooms pass, the page rows).
 * So pass SQL that is cheap to repeat: a read of a CTE that holds the page's
 * ids (`SELECT ny_owing.id FROM ny_owing`, `countNeedsYouOwed`), never the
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
  const page = opts.page;
  // A floor, when the page gave one: AND-ed into every arm. Constant, so the
  // planner keeps only the chunks at or after it.
  const floor = (column: SQL, which: "eventsFloor" | "postsFloor"): SQL =>
    page ? drizzleSql` AND ${column} >= ${at(page[which].getTime())}` : drizzleSql``;
  // Bounded: the recent rows of every session, plus every row (from the
  // floor) of a session with no start (its old clock decides stopped).
  // UNION ALL, so the bounded arm keeps its plain time predicate (chunk
  // exclusion on `events`). The planner names an Append's columns after its
  // FIRST arm (`ny_ev_eb`, `ny_ev_mb`): the plan test finds the grouped passes
  // by those names. With a page, the no-start sessions are its constant list
  // and the arm is left out when the list is empty (a correlated
  // `IN (SELECT … started_at IS NULL)` planned every chunk older than `since`:
  // 94 ms of planning for the 333 open sessions of the founder's pod).
  // Unbounded: the plain read, from the floor when the page gave one.
  const noStart = (): SQL | null =>
    page
      ? page.noStartIds.length > 0
        ? drizzleSql`(SELECT unnest(${uuidArray(page.noStartIds)}))`
        : null
      : drizzleSql`(
    SELECT ny_ev_ns.id FROM focus_sessions ny_ev_ns
     WHERE ny_ev_ns.id IN (${ids()}) AND ny_ev_ns.started_at IS NULL
  )`;
  const noStartIds = since ? noStart() : null;
  const eventsFrom = since
    ? drizzleSql`(
        SELECT ny_ev_eb.session_id, ny_ev_eb.timestamp, ny_ev_eb.type
          FROM events ny_ev_eb
         WHERE ny_ev_eb.agent_user_id IS NOT NULL
           AND ny_ev_eb.session_id IN (${ids()})
           AND ny_ev_eb.timestamp >= ${since}${
             noStartIds
               ? drizzleSql`
        UNION ALL
        SELECT ny_ev_eo.session_id, ny_ev_eo.timestamp, ny_ev_eo.type
          FROM events ny_ev_eo
         WHERE ny_ev_eo.agent_user_id IS NOT NULL
           AND ny_ev_eo.session_id IN ${noStartIds}
           AND ny_ev_eo.timestamp < ${since}${floor(drizzleSql.raw("ny_ev_eo.timestamp"), "eventsFloor")}`
               : drizzleSql``
           }
      ) ny_ev_ee`
    : drizzleSql`events ny_ev_ee
           WHERE ny_ev_ee.agent_user_id IS NOT NULL
             AND ny_ev_ee.session_id IN (${ids()})${floor(drizzleSql.raw("ny_ev_ee.timestamp"), "eventsFloor")}`;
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
  const postsFrom = since
    ? drizzleSql`(
        SELECT ny_ev_mb.channel_id, ny_ev_mb.timestamp, ny_ev_mb.metadata
          FROM messages ny_ev_mb
         WHERE ${agentPostsWhere("ny_ev_mb", drizzleSql`(${ids()})`)}
           AND ny_ev_mb.timestamp >= ${since}${
             noStartIds
               ? drizzleSql`
        UNION ALL
        SELECT ny_ev_mo.channel_id, ny_ev_mo.timestamp, ny_ev_mo.metadata
          FROM messages ny_ev_mo
         WHERE ${agentPostsWhere("ny_ev_mo", noStartIds)}
           AND ny_ev_mo.timestamp < ${since}${floor(drizzleSql.raw("ny_ev_mo.timestamp"), "postsFloor")}`
               : drizzleSql``
           }
      ) ny_ev_mm`
    : drizzleSql`messages ny_ev_mm
           WHERE ${agentPostsWhere("ny_ev_mm", drizzleSql`(${ids()})`)}${floor(drizzleSql.raw("ny_ev_mm.timestamp"), "postsFloor")}`;
  // The page's clocks are a MATERIALIZED CTE inside the joined subquery, so
  // they are computed ONCE per query. A plain subquery is flattened into the
  // caller's query, and the planner may then join each caller row to
  // `ny_ev_s` by id and re-run both grouped passes PER ROW (needs-you on the
  // founder's pod: the rooms pass 100 times, ~600 ms of one read; this form,
  // ~25 ms). A CTE is never pulled up, whatever plan the caller gets.
  return {
    table: drizzleSql`(
      WITH ${idsCte} ny_ev_page AS MATERIALIZED (
      SELECT ny_ev_s.id AS session_id,
             ny_ev_e.write_at, ny_ev_e.work_at,
             ny_ev_m.post_at, ny_ev_m.work_post_at
        FROM focus_sessions ny_ev_s
        LEFT JOIN (
          SELECT ny_ev_ee.session_id,
                 max(ny_ev_ee.timestamp) AS write_at,
                 max(ny_ev_ee.timestamp)
                   FILTER (WHERE ny_ev_ee.type NOT IN (${ASKING_EVENTS})) AS work_at
            FROM ${eventsFrom}
           GROUP BY ny_ev_ee.session_id
        ) ny_ev_e ON ny_ev_e.session_id = ny_ev_s.id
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
  };
}

/** The joined evidence of a session: the page's clocks, else its own reads. */
type EventClocks = Pick<
  SessionAgentEventClocks,
  "write" | "work" | "post" | "workPost"
>;

/**
 * SQL timestamptz: the newest WRITE an agent filed in the session aliased
 * `s` (a proposal, applied or pending, or an event: outputs included), or
 * NULL.
 */
export function sessionLastAgentWriteSql(s: string, clocks?: EventClocks): SQL {
  return drizzleSql`GREATEST(
    (SELECT max(ny_p.created_at) FROM proposals ny_p
       WHERE ny_p.session_id = ${col(s, "id")}
         AND ny_p.agent_user_id IS NOT NULL),
    ${
      clocks?.write ??
      drizzleSql`(SELECT max(ny_e.timestamp) FROM events ny_e
       WHERE ny_e.session_id = ${col(s, "id")}
         AND ny_e.agent_user_id IS NOT NULL)`
    }
  )`;
}

/**
 * SQL timestamptz: the newest MARK an agent left on the session aliased `s`
 * — its writes ({@link sessionLastAgentWriteSql}) and its room messages — or
 * NULL.
 */
export function sessionLastAgentMarkSql(s: string, clocks?: EventClocks): SQL {
  return drizzleSql`GREATEST(
    ${
      clocks?.post ??
      drizzleSql`(SELECT max(ny_m.timestamp) FROM messages ny_m
       WHERE ny_m.channel_id = ${col(s, "channel_id")}
         AND ny_m.author_type = ${MessageAuthorType.AI_AGENT}
         AND ${notCoordinationPost("ny_m")})`
    },
    ${sessionLastAgentWriteSql(s, clocks)}
  )`;
}

/**
 * SQL timestamptz: the newest agent evidence on the session aliased `s` — its
 * marks ({@link sessionLastAgentMarkSql}) and its turns — or NULL when there
 * is none (`GREATEST` skips NULLs).
 */
export function sessionLastAgentActivitySql(
  s: string,
  clocks?: EventClocks
): SQL {
  return drizzleSql`GREATEST(
    ${sessionLastAgentMarkSql(s, clocks)},
    (SELECT max(ny_t.updated_at) FROM chat_turns ny_t
       WHERE ny_t.channel_id = ${col(s, "channel_id")})
  )`;
}

/**
 * SQL timestamptz: the newest agent evidence of WORK on the session aliased
 * `s` — {@link sessionLastAgentActivitySql} minus the asking itself (a
 * question post, a `slot_asked` event). Working's clock.
 */
export function sessionLastAgentWorkSql(s: string, clocks?: EventClocks): SQL {
  return drizzleSql`GREATEST(
    ${
      clocks?.workPost ??
      drizzleSql`(SELECT max(ny_wm.timestamp) FROM messages ny_wm
       WHERE ny_wm.channel_id = ${col(s, "channel_id")}
         AND ny_wm.author_type = ${MessageAuthorType.AI_AGENT}
         AND ${notCoordinationPost("ny_wm")}
         AND (ny_wm.metadata->'roomPost'->>'kind') IS DISTINCT FROM ${NEEDS_YOU_QUESTION_POST_KIND})`
    },
    (SELECT max(ny_wt.updated_at) FROM chat_turns ny_wt
       WHERE ny_wt.channel_id = ${col(s, "channel_id")}),
    (SELECT max(ny_wp.created_at) FROM proposals ny_wp
       WHERE ny_wp.session_id = ${col(s, "id")}
         AND ny_wp.agent_user_id IS NOT NULL),
    ${
      clocks?.work ??
      drizzleSql`(SELECT max(ny_we.timestamp) FROM events ny_we
       WHERE ny_we.session_id = ${col(s, "id")}
         AND ny_we.agent_user_id IS NOT NULL
         AND ny_we.type NOT IN (${ASKING_EVENTS}))`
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
 * start is before it (or, with no start, some activity exists at all: no
 * readable clock is never Stopped). The bounded read answers the first half;
 * only a session with no `started_at` reads its clock unbounded (the CASE
 * keeps the other arm from running it; none on the founder's pod, 15 Dec
 * 2026). A second spelling of {@link needsYouSessionClassSql}'s Stopped arm:
 * the rule's parity tripwire (`needs-you-predicate.parity.pglite.test.ts`)
 * holds it equal to the class and to `needsYouSessionClass` on every fixture.
 */
export function openSessionStoppedSql(s: string, now: Date): SQL {
  const cutoff = at(now.getTime() - NEEDS_YOU_STOPPED_AFTER_MS);
  return drizzleSql`(NOT ${sessionAgentActedSinceSql(s, cutoff)}
    AND CASE WHEN ${col(s, "started_at")} IS NOT NULL
             THEN ${col(s, "started_at")} < ${cutoff}
             ELSE ${sessionLastAgentActivitySql(s)} IS NOT NULL
        END)`;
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
  clocks?: EventClocks
): SQL {
  const t = now.getTime();
  return drizzleSql`(SELECT CASE
      WHEN ${col(s, "status")} IN (${ENDED_STATUSES}) THEN 'stopped'
      -- No readable clock at all (NULL) is never stopped: fails toward keeping.
      WHEN GREATEST(ny_la.at, ${col(s, "started_at")}) < ${at(t - NEEDS_YOU_STOPPED_AFTER_MS)}
        THEN 'stopped'
      WHEN ${sessionTurnInFlightSql(s)} THEN 'working'
      WHEN ny_la.work >= ${at(t - NEEDS_YOU_WORKING_WINDOW_MS)} THEN 'working'
      ELSE 'live'
    END FROM (SELECT ${sessionLastAgentActivitySql(s, clocks)} AS at,
                     ${sessionLastAgentWorkSql(s, clocks)} AS work) ny_la)`;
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
 * stopped session only an ask that ends with it is Stopped
 * ({@link SLOT_ENDS_WITH_SESSION_SQL}); on an ENDED one every other ask is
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
  /** The page's joined event clocks ({@link sessionAgentEventClocks}). */
  clocks?: EventClocks
): SQL {
  const cutoff = new Date(
    now.getTime() - NEEDS_YOU_REVIEW_LATER_AFTER_MS
  ).toISOString();
  const session = needsYouSessionClassSql(s, now, clocks);
  return drizzleSql`(CASE
      WHEN NOT (${owedSlotPredicateIn(col(s, "expected_outputs"))}) THEN NULL
      WHEN ${plannedSessionSql(s)} THEN NULL
      -- Parked (A4 check 3, \`isParked\`): owed, in no list.
      WHEN coalesce(jsonb_typeof(slot->'parkedAt') = 'string'
        AND slot->>'parkedAt' <> '', false) THEN NULL
      -- Folded under a head still asked (A5, \`isFoldedHidden\`): no card.
      WHEN ${foldedHiddenSql(col(s, "expected_outputs"))} THEN NULL
      WHEN NOT ${realAskerSql()} THEN 'from_system'
      WHEN ${session} = 'stopped' AND ${SLOT_ENDS_WITH_SESSION_SQL}
        AND NOT coalesce(${blocksOpenPr}, false) THEN 'stopped'
      -- An ask on ENDED work is never the headline (decision a93a7086),
      -- unless it blocks an open PR: live work, it goes on to the age arm.
      WHEN coalesce(${col(s, "status")} IN (${ENDED_STATUSES}), false)
        AND NOT coalesce(${blocksOpenPr}, false)
        THEN 'review_later'
      WHEN ${session} = 'working' THEN 'working'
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
      WHERE ${owedSlotPredicateIn(col(s, "expected_outputs"))} AND NOT ${SLOT_ENDS_WITH_SESSION_SQL}
    )
    AND NOT ${awaitedGatePendingIn(col(s, "id"))})`;
}
