/**
 * The page floors of the agent clocks (`readSessionClockPage`,
 * `sessionAgentEventClocks` `page`) keep every clock value exact. On PGlite.
 *
 * Why: an unbounded clock read planned every chunk of the `events`
 * hypertable (founder's pod, 17 Dec 2026: 76 ms of planning a call for one
 * session). Read from the page's floors (its oldest session's creation, its
 * oldest room's creation, minus `SESSION_CLOCK_FLOOR_SLACK_MS`) only the
 * chunks that can hold its evidence are planned. The value stays the one the
 * unbounded read gives because no agent evidence lies under a floor: an event
 * stamped seconds before the request opened its session (measured on the
 * pod), a post in a borrowed room older than the session, a no-start
 * session's old clock. The one late writer, the playbook run's back-stamp,
 * carries `eventWithinSessionClockFloorSql`.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import {
  SESSION_CLOCK_FLOOR_SLACK_MS,
  needsYouSessionClassSql,
  sessionAgentEventClocks,
  type SessionAgentEventClocksOptions,
  sessionLastAgentActivitySql,
  sessionLastAgentWorkSql,
} from "./needs-you-predicate.js";
import {
  eventWithinSessionClockFloorSql,
  readSessionClockPage,
  sessionClockPageOf,
} from "./session-clock-page.js";

const NOW = new Date("2026-12-17T12:00:00.000Z");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

let client: PGlite;
const dialect = new PgDialect();

async function run(sql: SQL): Promise<Array<Record<string, unknown>>> {
  const q = dialect.sqlToQuery(sql);
  return (
    await client.query<Record<string, unknown>>(q.sql, q.params as unknown[])
  ).rows;
}

/** `readSessionClockPage` with the PGlite client as its database. */
const pglite = {
  execute: async (sql: SQL) => ({ rows: await run(sql) }),
} as unknown as Parameters<typeof readSessionClockPage>[1];

const iso = (v: unknown) =>
  v == null ? null : new Date(v as string | Date).toISOString();

/** Fixtures, by name. */
const S = {
  /** An agent event 5 s before its session was created (the request stamped it first). */
  early: randomUUID(),
  /** A borrowed room: an agent post 20 days before the session, after the room. */
  borrowed: randomUUID(),
  /** No start: its only evidence is 30 days old (Stopped by it). */
  noStart: randomUUID(),
  /** No evidence at all. */
  quiet: randomUUID(),
};
const ALL = Object.values(S);

function valuesQuery(
  ids: readonly string[],
  opts?: SessionAgentEventClocksOptions
): SQL {
  const clocks = opts
    ? sessionAgentEventClocks("focus_sessions", ids, opts)
    : undefined;
  const list = drizzleSql.join(
    ids.map((id) => drizzleSql`${id}::uuid`),
    drizzleSql`, `
  );
  return drizzleSql`
    select focus_sessions.id::text as id,
           ${sessionLastAgentActivitySql("focus_sessions", clocks)} as activity,
           ${sessionLastAgentWorkSql("focus_sessions", clocks)} as work,
           ${needsYouSessionClassSql("focus_sessions", NOW, clocks)} as cls
      from focus_sessions
      ${clocks ? drizzleSql`left join ${clocks.table} on ${clocks.on}` : drizzleSql``}
     where focus_sessions.id in (${list})`;
}

async function values(
  ids: readonly string[],
  opts?: SessionAgentEventClocksOptions
) {
  return Object.fromEntries(
    (await run(valuesQuery(ids, opts))).map((r) => [
      r.id as string,
      { activity: iso(r.activity), work: iso(r.work), cls: r.cls },
    ])
  );
}

beforeAll(async () => {
  client = new PGlite();
  await client.exec(`
    create table channels (id uuid primary key, created_at timestamptz not null);
    create table focus_sessions (id uuid primary key, status text, channel_id uuid,
      created_at timestamptz not null, started_at timestamptz);
    create table messages (id uuid primary key, channel_id uuid, author_type text, timestamp timestamptz, metadata jsonb);
    create table chat_turns (id uuid primary key, channel_id uuid, status text, updated_at timestamptz);
    create table proposals (id uuid primary key, session_id uuid, agent_user_id text, created_at timestamptz);
    create table events (id uuid primary key, session_id uuid, agent_user_id text, timestamp timestamptz, type text);
  `);
  const session = async (
    id: string,
    createdAgo: number,
    roomCreatedAgo: number,
    started: boolean
  ) => {
    const room = randomUUID();
    await client.query(
      `insert into channels (id, created_at) values ($1, $2)`,
      [room, ago(roomCreatedAgo)]
    );
    await client.query(
      `insert into focus_sessions (id, status, channel_id, created_at, started_at) values ($1, 'active', $2, $3, $4)`,
      [id, room, ago(createdAgo), started ? ago(createdAgo) : null]
    );
    return room;
  };
  const event = (sessionId: string, at: number, type = "entity.created") =>
    client.query(
      `insert into events (id, session_id, agent_user_id, timestamp, type) values ($1, $2, 'agent', $3, $4)`,
      [randomUUID(), sessionId, ago(at), type]
    );
  const post = (room: string, at: number) =>
    client.query(
      `insert into messages (id, channel_id, author_type, timestamp, metadata) values ($1, $2, 'ai_agent', $3, '{}'::jsonb)`,
      [randomUUID(), room, ago(at)]
    );

  await session(S.early, 2 * DAY, 2 * DAY, true);
  await event(S.early, 2 * DAY + 5_000);

  const borrowed = await session(S.borrowed, 3 * DAY, 40 * DAY, true);
  await post(borrowed, 20 * DAY);

  await session(S.noStart, 31 * DAY, 31 * DAY, false);
  await event(S.noStart, 30 * DAY);

  await session(S.quiet, 1 * DAY, 1 * DAY, true);
}, 60_000);

afterAll(async () => {
  await client?.close();
});

describe("readSessionClockPage: the page's floors", () => {
  it("is the oldest session's and the oldest room's creation, minus the slack", async () => {
    const page = await readSessionClockPage(ALL, pglite);
    expect(page?.eventsFloor.toISOString()).toBe(
      ago(31 * DAY + SESSION_CLOCK_FLOOR_SLACK_MS)
    );
    expect(page?.postsFloor.toISOString()).toBe(
      ago(40 * DAY + SESSION_CLOCK_FLOOR_SLACK_MS)
    );
    expect(page?.noStartIds).toEqual([S.noStart]);
    expect(await readSessionClockPage([], pglite)).toBeNull();
    expect(await readSessionClockPage([randomUUID()], pglite)).toBeNull();
  });

  it("reads no post floor older than its events floor when no session has a room", () => {
    const page = sessionClockPageOf([
      { id: S.quiet, createdAt: ago(DAY), startedAt: ago(DAY), roomCreatedAt: null },
    ]);
    expect(page?.postsFloor).toEqual(page?.eventsFloor);
    expect(page?.noStartIds).toEqual([]);
  });
});

describe("sessionAgentEventClocks from the page's floors", () => {
  it("shows exactly the unbounded clock values, and the class with `since`", async () => {
    const unbounded = await values(ALL);
    // The fixtures must exercise every edge the floors stand on.
    expect(unbounded[S.early]!.activity).toBe(ago(2 * DAY + 5_000));
    expect(unbounded[S.borrowed]!.activity).toBe(ago(20 * DAY));
    expect(unbounded[S.noStart]!.cls).toBe("stopped");
    expect(unbounded[S.quiet]!.activity).toBeNull();

    const page = (await readSessionClockPage(ALL, pglite))!;
    expect(await values(ALL, { page })).toEqual(unbounded);
    const since = new Date(NOW.getTime() - 7 * DAY);
    const classed = await values(ALL, { page, since });
    for (const id of ALL) expect(classed[id]!.cls).toBe(unbounded[id]!.cls);
  });

  it("reads nothing under a floor (why the back-stamp is floored)", async () => {
    const page = (await readSessionClockPage([S.early], pglite))!;
    const higher = {
      ...page,
      eventsFloor: new Date(NOW.getTime() - 2 * DAY + 60_000),
    };
    expect((await values([S.early], { page: higher }))[S.early]!.activity).toBeNull();
  });

  it("leaves the no-start arm out when the page has no such session", async () => {
    const since = new Date(NOW.getTime() - 7 * DAY);
    const text = (noStartIds: readonly string[]) =>
      dialect.sqlToQuery(
        sessionAgentEventClocks("focus_sessions", [S.early], {
          page: {
            eventsFloor: new Date(0),
            postsFloor: new Date(0),
            noStartIds,
          },
          since,
        }).table
      ).sql;
    expect(text([])).not.toMatch(/ny_ev_eo|ny_ev_mo/);
    expect(text([S.noStart])).toMatch(/ny_ev_eo/);
    expect(text([S.noStart])).toMatch(/ny_ev_mo/);
  });
});

describe("eventWithinSessionClockFloorSql: the back-stamp's guard", () => {
  it("admits an event inside the slack and refuses an older one or an unknown session", async () => {
    const created = 2 * DAY;
    const check = async (at: number, sessionId = S.early) =>
      (
        await run(
          drizzleSql`select ${eventWithinSessionClockFloorSql(
            drizzleSql`${ago(at)}::timestamptz`,
            sessionId
          )} as ok`
        )
      )[0]!.ok;
    expect(await check(created + SESSION_CLOCK_FLOOR_SLACK_MS - DAY)).toBe(true);
    expect(await check(created + SESSION_CLOCK_FLOOR_SLACK_MS + DAY)).toBe(false);
    expect(await check(created, randomUUID())).toBe(false);
  });
});
