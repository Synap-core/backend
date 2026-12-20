/**
 * The page clocks (`sessionAgentEventClocks`) are computed ONCE per query,
 * whatever plan the caller's query gets, and answer exactly what the
 * per-session correlated terms answer. On PGlite.
 *
 * Why: joined as a plain subquery, the clocks were flattened into the
 * caller's query, and the planner could join each caller row to the clocks'
 * session by id and re-run both grouped passes (rooms and events) PER ROW:
 * on the founder's pod, `GET /api/hub/needs-you` ran the rooms pass 100 times
 * in one read (~600 ms of its ~850 ms). The plan below is read with EXPLAIN
 * ANALYZE under the default planner and under a nested-loop-only planner
 * (the join shape that re-runs them): each grouped pass runs once.
 *
 * Sameness is also proven by `needs-you-predicate.parity.pglite.test.ts`
 * (every class fixture through the clocks); this file adds the readers'
 * exact query shapes: an id list (`readPageNeedsYou`, `readSessionAgentWorkAt`)
 * and a page CTE named from outside (`listOwedSlots`' `ny_page`).
 *
 * The events terms come from their projection (`session_agent_clock`, 0550,
 * kept by its triggers here as on a pod), never from `events`: no plan reads
 * `events` at all. With `since` (the readers that only CLASS) a maximum older
 * than `since` reads as none, as the windowed scan answers: a session whose
 * only agent event predates `since`, and one with an older and a newer one,
 * tell the two apart. The values equal the per-session scan's, a human's
 * newer event and the asking (a `slot_asked` event) included.
 *
 * The proposal and turn maxima are per session too: read once in the page
 * CTE, never per caller row (the owed count reads one row per SLOT: on the
 * founder's pod, 1,644 slots of 333 sessions ran them twice each, 65k
 * buffers a call).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import {
  sessionAgentEventClocks,
  sessionLastAgentActivitySql,
  sessionLastAgentWorkSql,
  sessionTurnInFlightSql,
} from "./needs-you-predicate.js";
import { SESSION_AGENT_CLOCK_SQL } from "../testing/event-projections.js";

const NOW = Date.parse("2026-11-20T12:00:00.000Z");
const MIN = 60_000;
const ago = (mins: number) => new Date(NOW - mins * MIN).toISOString();

let client: PGlite;
const dialect = new PgDialect();
const ids: string[] = [];

async function run(sql: SQL): Promise<Array<Record<string, unknown>>> {
  const q = dialect.sqlToQuery(sql);
  return (
    await client.query<Record<string, unknown>>(q.sql, q.params as unknown[])
  ).rows;
}

const idList = (xs: readonly string[]) =>
  drizzleSql.join(
    xs.map((id) => drizzleSql`${id}::uuid`),
    drizzleSql`, `
  );

/** The count's bound (`since`): the stopped window. */
const SINCE = new Date(NOW - 7 * 24 * 60 * MIN);
/** Minutes before NOW that fall before SINCE (eight days). */
const BEFORE_SINCE = 8 * 24 * 60;

/** The many-session readers' query: the page's ids, the clocks joined in. */
function pageQuery(since?: Date): SQL {
  const clocks = sessionAgentEventClocks(
    "focus_sessions",
    ids,
    since ? { since } : undefined
  );
  return drizzleSql`
    select focus_sessions.id::text as id,
           ${sessionTurnInFlightSql("focus_sessions")} as in_flight,
           ${sessionLastAgentActivitySql("focus_sessions", clocks)} as activity,
           ${sessionLastAgentWorkSql("focus_sessions", clocks)} as work
      from focus_sessions
      left join ${clocks.table} on ${clocks.on}
     where focus_sessions.id in (${idList(ids)})`;
}

/** `listOwedSlots`' shape: the page is a CTE the clocks read by name. */
function cteQuery(since?: Date): SQL {
  const clocks = sessionAgentEventClocks(
    "focus_sessions",
    drizzleSql`SELECT ny_page.id FROM ny_page`,
    since ? { since } : undefined
  );
  return drizzleSql`
    with ny_page as (select id from focus_sessions where status = 'active')
    select focus_sessions.id::text as id,
           ${sessionTurnInFlightSql("focus_sessions")} as in_flight,
           ${sessionLastAgentActivitySql("focus_sessions", clocks)} as activity,
           ${sessionLastAgentWorkSql("focus_sessions", clocks)} as work
      from focus_sessions
      left join ${clocks.table} on ${clocks.on}
     where focus_sessions.id in (select ny_page.id from ny_page)`;
}

/** The same facts read per session, by the correlated terms from `since` (default: the epoch, every row). */
function correlatedQuery(since: Date = new Date(0)): SQL {
  return drizzleSql`
    select focus_sessions.id::text as id,
           ${sessionTurnInFlightSql("focus_sessions")} as in_flight,
           ${sessionLastAgentActivitySql("focus_sessions", { since })} as activity,
           ${sessionLastAgentWorkSql("focus_sessions", { since })} as work
      from focus_sessions
     where focus_sessions.id in (${idList(ids)})`;
}

const iso = (v: unknown) =>
  v == null ? null : new Date(v as string | Date).toISOString();

function byId(rows: Array<Record<string, unknown>>) {
  return Object.fromEntries(
    rows.map((r) => [
      r.id as string,
      { inFlight: r.in_flight, activity: iso(r.activity), work: iso(r.work) },
    ])
  );
}

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Group Key"?: string[];
  "Actual Loops"?: number;
  "Subplan Name"?: string;
  Plans?: PlanNode[];
}

function nodes(
  n: PlanNode,
  under: string[] = []
): Array<{
  node: PlanNode;
  under: string[];
}> {
  const here = n["Subplan Name"] ? [...under, n["Subplan Name"]] : under;
  return [
    { node: n, under: here },
    ...(n.Plans ?? []).flatMap((c) => nodes(c, here)),
  ];
}

async function plan(sql: SQL): Promise<PlanNode> {
  const q = dialect.sqlToQuery(sql);
  const res = await client.query<Record<string, unknown>>(
    `EXPLAIN (ANALYZE, FORMAT JSON) ${q.sql}`,
    q.params as unknown[]
  );
  const raw = Object.values(res.rows[0]!)[0];
  const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as Array<{
    Plan: PlanNode;
  }>;
  return parsed[0]!.Plan;
}

/** The grouped passes: the rooms one (by channel), the events one (by session). */
function groupedPasses(root: PlanNode) {
  const all = nodes(root);
  const pass = (...keys: string[]) =>
    all.filter(
      ({ node }) =>
        node["Node Type"] === "Aggregate" &&
        (node["Group Key"] ?? []).some((k) => keys.includes(k))
    );
  return {
    // Every Aggregate's group key: said on a miss, so a renamed pass is seen.
    keys: all
      .filter(({ node }) => node["Node Type"] === "Aggregate")
      .map(({ node }) => (node["Group Key"] ?? []).join(",")),
    rooms: pass("ny_ev_mm.channel_id"),
    proposals: pass("ny_ev_pp.session_id"),
    turns: pass("ny_ev_tt.channel_id"),
    // Every node reading `proposals`: none may sit outside the page CTE.
    proposalReads: all.filter(
      ({ node }) => node["Relation Name"] === "proposals"
    ),
    // Every table the plan reads: the unbounded clocks read the projection.
    relations: all.map(({ node }) => node["Relation Name"]).filter(Boolean),
  };
}

beforeAll(async () => {
  client = new PGlite();
  await client.exec(`
    create table focus_sessions (id uuid primary key, status text, channel_id uuid, started_at timestamptz);
    create table messages (id uuid primary key, channel_id uuid, author_type text, timestamp timestamptz, metadata jsonb);
    create index messages_channel_id_idx on messages (channel_id);
    create table chat_turns (id uuid primary key, channel_id uuid, status text, updated_at timestamptz);
    create table proposals (id uuid primary key, session_id uuid, agent_user_id text, created_at timestamptz);
    create index proposals_session_id_idx on proposals (session_id);
    create table events (id uuid primary key, session_id uuid, agent_user_id text, timestamp timestamptz, type text);
  `);
  // The agent clock's projection and its triggers, from its migration (0550).
  await client.exec(SESSION_AGENT_CLOCK_SQL);
  // A shared room (many sessions, one channel) and rooms of their own; each
  // session gets a different mix of evidence, some none at all.
  const shared = randomUUID();
  for (let i = 0; i < 24; i++) {
    const id = randomUUID();
    const room = i % 4 === 0 ? shared : randomUUID();
    ids.push(id);
    await client.query(
      `insert into focus_sessions (id, status, channel_id, started_at) values ($1, 'active', $2, $3)`,
      [id, room, ago(5000)]
    );
    const msg = (author: string, mins: number, metadata: object = {}) =>
      client.query(
        `insert into messages (id, channel_id, author_type, timestamp, metadata) values ($1, $2, $3, $4, $5::jsonb)`,
        [randomUUID(), room, author, ago(mins), JSON.stringify(metadata)]
      );
    if (i % 3 !== 2) await msg("ai_agent", 10 + i);
    if (i % 5 === 1)
      await msg("ai_agent", 2 + i, { roomPost: { kind: "question" } });
    if (i % 6 === 3) await msg("ai_agent", 1, { sessionPost: { from: "x" } });
    await msg("user", 1 + i);
    if (i % 4 === 1)
      await client.query(
        `insert into events (id, session_id, agent_user_id, timestamp, type) values ($1, $2, 'agent', $3, $4)`,
        [
          randomUUID(),
          id,
          ago(3 + i),
          i % 8 === 1 ? "focus_session.slot_asked.completed" : "entity.created",
        ]
      );
    // A person's event, newer than every agent one: never the agent's clock.
    if (i % 4 === 1 || i % 5 === 0)
      await client.query(
        `insert into events (id, session_id, agent_user_id, timestamp, type) values ($1, $2, NULL, $3, 'entity.created')`,
        [randomUUID(), id, ago(0)]
      );
    if (i % 7 === 2)
      await client.query(
        `insert into proposals (id, session_id, agent_user_id, created_at) values ($1, $2, 'agent', $3)`,
        [randomUUID(), id, ago(4 + i)]
      );
    if (i % 9 === 4)
      await client.query(
        `insert into chat_turns (id, channel_id, status, updated_at) values ($1, $2, $3, $4)`,
        [randomUUID(), room, i === 4 ? "running" : "done", ago(6 + i)]
      );
  }
  // Before `since`: a session whose only agent event is older (the bounded
  // clock reads none), and one with an older and a newer one (it reads the
  // newer). Rooms of their own, no posts: the events terms decide.
  for (const both of [false, true]) {
    const id = randomUUID();
    ids.push(id);
    await client.query(
      `insert into focus_sessions (id, status, channel_id, started_at) values ($1, 'active', $2, $3)`,
      [id, randomUUID(), ago(BEFORE_SINCE + 60)]
    );
    const ev = (mins: number) =>
      client.query(
        `insert into events (id, session_id, agent_user_id, timestamp, type) values ($1, $2, 'agent', $3, 'entity.created')`,
        [randomUUID(), id, ago(mins)]
      );
    await ev(BEFORE_SINCE);
    if (both) await ev(30);
    // A person's proposal, recent: never the agent's clock. On the session
    // whose only agent event predates `since`, its bounded clocks read none,
    // so a pass that counted a person's proposal would answer it here.
    if (!both)
      await client.query(
        `insert into proposals (id, session_id, agent_user_id, created_at) values ($1, $2, NULL, $3)`,
        [randomUUID(), id, ago(20)]
      );
  }
  await client.exec(`analyze;`);
}, 60_000);

afterAll(async () => {
  await client?.close();
});

describe("sessionAgentEventClocks: one grouped pass per query", () => {
  for (const planner of ["default", "nested loops only"] as const) {
    it(`runs the rooms and events passes once (${planner} planner)`, async () => {
      if (planner === "nested loops only") {
        await client.exec(
          `set enable_hashjoin = off; set enable_mergejoin = off;`
        );
      }
      try {
        // Every form, bounded (`since`) or not: the events terms from the
        // projection, never `events`; ONE rooms, proposals and turns pass.
        for (const query of [
          pageQuery(),
          cteQuery(),
          pageQuery(SINCE),
          cteQuery(SINCE),
        ]) {
          const { keys, rooms, proposals, turns, proposalReads, relations } =
            groupedPasses(await plan(query));
          expect(rooms.length, keys.join(" | ")).toBe(1);
          expect(proposals.length, keys.join(" | ")).toBe(1);
          expect(turns.length, keys.join(" | ")).toBe(1);
          expect(relations).not.toContain("events");
          expect(relations).toContain("session_agent_clock");
          // No correlated proposals read per caller row.
          for (const { under } of proposalReads)
            expect(under).toContain("CTE ny_ev_page");
          for (const { node, under } of [...rooms, ...proposals, ...turns]) {
            // Inside the page CTE: computed once, never pulled into the
            // caller's join, so no plan can re-run it per caller row.
            expect(under).toContain("CTE ny_ev_page");
            expect(node["Actual Loops"]).toBe(1);
          }
        }
      } finally {
        await client.exec(`reset enable_hashjoin; reset enable_mergejoin;`);
      }
    });
  }

  it("answers what the per-session terms answer, for both reader shapes", async () => {
    const expected = byId(await run(correlatedQuery()));
    expect(Object.keys(expected)).toHaveLength(ids.length);
    // The fixtures must exercise the clocks: some sessions with evidence,
    // some without, some whose activity and work differ (a question post).
    const values = Object.values(expected);
    expect(values.some((v) => v.activity === null)).toBe(true);
    expect(values.some((v) => v.activity !== null)).toBe(true);
    expect(values.some((v) => v.activity !== v.work)).toBe(true);
    expect(byId(await run(pageQuery()))).toEqual(expected);
    expect(byId(await run(cteQuery()))).toEqual(expected);
    // Bounded: what the windowed scan answers, which differs from the
    // unbounded answer on the sessions whose events predate `since`.
    const bounded = byId(await run(correlatedQuery(SINCE)));
    expect(bounded).not.toEqual(expected);
    expect(byId(await run(pageQuery(SINCE)))).toEqual(bounded);
    expect(byId(await run(cteQuery(SINCE)))).toEqual(bounded);
  });
});
