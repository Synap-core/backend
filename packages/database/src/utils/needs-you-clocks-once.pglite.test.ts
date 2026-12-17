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
 * exact query shapes: an id list (`readPageNeedsYou`, `readSessionAgentWorkAt`,
 * `listOwedSlots`), with the page's floors or without, and a page CTE named
 * from outside (`countNeedsYouOwed`'s `ny_owing`).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import {
  sessionAgentEventClocks,
  type SessionClockPage,
  sessionLastAgentActivitySql,
  sessionLastAgentWorkSql,
  sessionTurnInFlightSql,
} from "./needs-you-predicate.js";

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

/** The count's bound (`since`): every fixture is newer, so answers match. */
const SINCE = new Date(NOW - 7 * 24 * 60 * MIN);

/**
 * The page's floors (`readSessionClockPage`): every fixture is newer, and no
 * session lacks a start, so the no-start arm is left out.
 */
const PAGE: SessionClockPage = {
  eventsFloor: new Date(NOW - 10_000 * MIN),
  postsFloor: new Date(NOW - 10_000 * MIN),
  noStartIds: [],
};

/** The many-session readers' query: the page's ids, the clocks joined in. */
function pageQuery(since?: Date, page?: SessionClockPage): SQL {
  const clocks = sessionAgentEventClocks("focus_sessions", ids, {
    ...(since ? { since } : {}),
    ...(page ? { page } : {}),
  });
  return drizzleSql`
    select focus_sessions.id::text as id,
           ${sessionTurnInFlightSql("focus_sessions")} as in_flight,
           ${sessionLastAgentActivitySql("focus_sessions", clocks)} as activity,
           ${sessionLastAgentWorkSql("focus_sessions", clocks)} as work
      from focus_sessions
      left join ${clocks.table} on ${clocks.on}
     where focus_sessions.id in (${idList(ids)})`;
}

/** `countNeedsYouOwed`'s shape: the page is a CTE the clocks read by name. */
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

/** The same facts read per session, by the correlated terms (no clocks). */
function correlatedQuery(): SQL {
  return drizzleSql`
    select focus_sessions.id::text as id,
           ${sessionTurnInFlightSql("focus_sessions")} as in_flight,
           ${sessionLastAgentActivitySql("focus_sessions")} as activity,
           ${sessionLastAgentWorkSql("focus_sessions")} as work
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
  // Bounded (`since`), a pass groups a UNION ALL, whose columns the planner
  // names after its first arm (`ny_ev_eb`, `ny_ev_mb`).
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
    rooms: pass("ny_ev_mm.channel_id", "ny_ev_mb.channel_id"),
    events: pass("ny_ev_ee.session_id", "ny_ev_eb.session_id"),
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
        // Bounded too (the count's and the page's form, `since`): its two
        // arms (recent rows, a no-start session's old ones) feed ONE pass.
        for (const query of [
          pageQuery(),
          cteQuery(),
          pageQuery(SINCE),
          cteQuery(SINCE),
          // From the page's floors: the shower's form and the classer's.
          pageQuery(undefined, PAGE),
          pageQuery(SINCE, PAGE),
        ]) {
          const { keys, rooms, events } = groupedPasses(await plan(query));
          expect(rooms.length, keys.join(" | ")).toBe(1);
          expect(events.length, keys.join(" | ")).toBe(1);
          for (const { node, under } of [...rooms, ...events]) {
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
    expect(byId(await run(pageQuery(SINCE)))).toEqual(expected);
    expect(byId(await run(cteQuery(SINCE)))).toEqual(expected);
    expect(byId(await run(pageQuery(undefined, PAGE)))).toEqual(expected);
    expect(byId(await run(pageQuery(SINCE, PAGE)))).toEqual(expected);
  });
});
