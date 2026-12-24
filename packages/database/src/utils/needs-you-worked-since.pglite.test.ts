/**
 * `sessionAgentWorkedSinceSql` (the reapers' "its agent worked within the
 * window"), on PGlite:
 *
 *  - it answers exactly `coalesce(sessionLastAgentWorkSql(s) > since, false)`
 *    for every fixture session and several windows (parity);
 *  - the plan reads `events` and the room `messages` with the window as a
 *    lower bound on `timestamp` (an index condition on `(key, timestamp)`):
 *    the bound is what lets the `events` hypertable exclude its older chunks
 *    and probe the newest by session. The unbounded `max(timestamp)` read
 *    walked the newest chunk's timestamp index backward per session (founder's
 *    pod, 13 Dec 2026: ~110 ms a session, ~3.5 s of each hourly stale sweep).
 *
 * Negative control: the helper's body set back to the unbounded
 * `coalesce(GREATEST(max…) > since, false)` keeps the parity green and turns
 * the plan test red (no `timestamp >` condition on either table).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import {
  needsYouSessionClassSql,
  openSessionStoppedSql,
  sessionAgentActedSinceSql,
  sessionAgentWorkedSinceSql,
  sessionLastAgentActivitySql,
  sessionLastAgentWorkSql,
} from "./needs-you-predicate.js";

const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
/** The clocks read per row from the epoch: every row, the exact value. */
const EXACT = { since: new Date(0) };

let client: PGlite;
const dialect = new PgDialect();
const ids: string[] = [];

/** The window's start as SQL (the reapers pass `now() - <hours>`; the test pins NOW). */
const since = (hours: number): SQL =>
  drizzleSql`${new Date(NOW - hours * HOUR).toISOString()}::timestamptz`;

async function rows(sql: SQL): Promise<Array<Record<string, unknown>>> {
  const q = dialect.sqlToQuery(sql);
  return (
    await client.query<Record<string, unknown>>(q.sql, q.params as unknown[])
  ).rows;
}

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Cond"?: string;
  Filter?: string;
  "Recheck Cond"?: string;
  Plans?: PlanNode[];
}

const flatten = (n: PlanNode): PlanNode[] => [
  n,
  ...(n.Plans ?? []).flatMap(flatten),
];

async function plan(sql: SQL): Promise<PlanNode[]> {
  const q = dialect.sqlToQuery(sql);
  const res = await client.query<Record<string, unknown>>(
    `EXPLAIN (FORMAT JSON) ${q.sql}`,
    q.params as unknown[]
  );
  const raw = Object.values(res.rows[0]!)[0];
  const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as Array<{
    Plan: PlanNode;
  }>;
  return flatten(parsed[0]!.Plan);
}

beforeAll(async () => {
  client = new PGlite();
  await client.exec(`
    create table focus_sessions (id uuid primary key, status text, channel_id uuid, started_at timestamptz not null);
    create table messages (id uuid primary key, channel_id uuid, author_type text, timestamp timestamptz, metadata jsonb);
    create index messages_channel_timestamp_idx on messages (channel_id, timestamp);
    create table chat_turns (id uuid primary key, channel_id uuid, status text, updated_at timestamptz);
    create index chat_turns_channel_idx on chat_turns (channel_id);
    create table proposals (id uuid primary key, session_id uuid, agent_user_id text, created_at timestamptz);
    create index proposals_session_id_idx on proposals (session_id);
    create table events (id uuid primary key, session_id uuid, agent_user_id text, timestamp timestamptz, type text);
    create index events_session_timestamp_idx on events (session_id, timestamp);
  `);
  // Each session gets one kind of evidence at one age (or none, or evidence
  // that is not work: a question, a coordination post, a person's post, an
  // ask event, a person's proposal), and a room shared by several. Ages sit
  // on both sides of every window, and one at exactly 7 days (the Stopped
  // cutoff, where `>=` and `<` meet). Starts: recent or old.
  const shared = randomUUID();
  const ages = [1, 23, 25, 100, 168, 400];
  // `started_at` is NOT NULL, as in the schema (0114).
  const starts = [ago(10), ago(1000)];
  const kinds = [
    "none",
    "post",
    "question",
    "coordination",
    "person-post",
    "turn",
    "agent-proposal",
    "person-proposal",
    "event",
    "ask-event",
  ] as const;
  let n = 0;
  for (const kind of kinds) {
    for (const age of ages) {
      const id = randomUUID();
      const room = n++ % 7 === 0 ? shared : randomUUID();
      ids.push(id);
      await client.query(
        `insert into focus_sessions (id, status, channel_id, started_at) values ($1, 'active', $2, $3)`,
        [id, room, starts[n % starts.length]]
      );
      const msg = (author: string, metadata: object) =>
        client.query(
          `insert into messages (id, channel_id, author_type, timestamp, metadata) values ($1, $2, $3, $4, $5::jsonb)`,
          [randomUUID(), room, author, ago(age), JSON.stringify(metadata)]
        );
      const event = (type: string) =>
        client.query(
          `insert into events (id, session_id, agent_user_id, timestamp, type) values ($1, $2, 'agent', $3, $4)`,
          [randomUUID(), id, ago(age), type]
        );
      const proposal = (agent: string | null) =>
        client.query(
          `insert into proposals (id, session_id, agent_user_id, created_at) values ($1, $2, $3, $4)`,
          [randomUUID(), id, agent, ago(age)]
        );
      if (kind === "post") await msg("ai_agent", {});
      if (kind === "question")
        await msg("ai_agent", { roomPost: { kind: "question" } });
      if (kind === "coordination")
        await msg("ai_agent", { sessionPost: { from: "x" } });
      if (kind === "person-post") await msg("user", {});
      if (kind === "turn")
        await client.query(
          `insert into chat_turns (id, channel_id, status, updated_at) values ($1, $2, 'done', $3)`,
          [randomUUID(), room, ago(age)]
        );
      if (kind === "agent-proposal") await proposal("agent");
      if (kind === "person-proposal") await proposal(null);
      if (kind === "event") await event("entity.created");
      if (kind === "ask-event")
        await event("focus_session.slot_asked.completed");
    }
  }
  // Rows of other sessions and rooms, so an index is worth reading.
  for (let i = 0; i < 400; i++) {
    await client.query(
      `insert into events (id, session_id, agent_user_id, timestamp, type) values ($1, $2, 'agent', $3, 'entity.created')`,
      [randomUUID(), randomUUID(), ago(i % 500)]
    );
    await client.query(
      `insert into messages (id, channel_id, author_type, timestamp, metadata) values ($1, $2, 'ai_agent', $3, '{}'::jsonb)`,
      [randomUUID(), randomUUID(), ago(i % 500)]
    );
  }
  await client.exec(`analyze;`);
}, 60_000);

afterAll(async () => {
  await client?.close();
});

function compare(hours: number): SQL {
  return drizzleSql`
    select focus_sessions.id::text as id,
           coalesce(${sessionLastAgentWorkSql("focus_sessions", EXACT)} > ${since(hours)}, false) as clock,
           ${sessionAgentWorkedSinceSql("focus_sessions", since(hours))} as bounded
      from focus_sessions`;
}

describe("sessionAgentWorkedSinceSql", () => {
  it("answers what the Working clock compared with the window answers", async () => {
    for (const hours of [24, 24 * 14, 2]) {
      const got = await rows(compare(hours));
      expect(got).toHaveLength(ids.length);
      // The fixtures exercise both answers at every window.
      expect(got.some((r) => r.clock === true)).toBe(true);
      expect(got.some((r) => r.clock === false)).toBe(true);
      for (const r of got) {
        expect(r.bounded, `${r.id} at ${hours} h`).toBe(r.clock);
      }
    }
  });

  it("reads events and room messages bounded by the window on their (key, timestamp) index", async () => {
    // Small tables: forbid the sequential scan so the plan shows which
    // conditions the read can put on an index.
    await client.exec(`set enable_seqscan = off;`);
    try {
      const nodes = await plan(
        drizzleSql`select focus_sessions.id from focus_sessions
                    where ${sessionAgentWorkedSinceSql("focus_sessions", since(24))}`
      );
      for (const table of ["events", "messages"]) {
        const scans = nodes.filter((n) => n["Relation Name"] === table);
        expect(scans.length, `a scan of ${table}`).toBeGreaterThan(0);
        for (const scan of scans) {
          const conds = [scan["Index Cond"], scan["Recheck Cond"]]
            .filter(Boolean)
            .join(" ");
          expect(conds, `${table}: ${JSON.stringify(scan)}`).toMatch(
            /"?timestamp"?\s*>/
          );
        }
      }
    } finally {
      await client.exec(`reset enable_seqscan;`);
    }
  });
});

function compareActed(hours: number): SQL {
  return drizzleSql`
    select focus_sessions.id::text as id,
           coalesce(${sessionLastAgentActivitySql("focus_sessions", EXACT)} >= ${since(hours)}, false) as clock,
           ${sessionAgentActedSinceSql("focus_sessions", since(hours))} as bounded
      from focus_sessions`;
}

describe("sessionAgentActedSinceSql and the open session's Stopped arm", () => {
  it("answers what the Activity clock compared with the cutoff answers (>=, the boundary included)", async () => {
    for (const hours of [24, 24 * 7, 24 * 14]) {
      const got = await rows(compareActed(hours));
      expect(got).toHaveLength(ids.length);
      expect(got.some((r) => r.clock === true)).toBe(true);
      expect(got.some((r) => r.clock === false)).toBe(true);
      for (const r of got) {
        expect(r.bounded, `${r.id} at ${hours} h`).toBe(r.clock);
      }
    }
  });

  it("reads Stopped exactly as needsYouSessionClassSql does for an open session", async () => {
    const now = new Date(NOW);
    const got = await rows(drizzleSql`
      select focus_sessions.id::text as id,
             (${needsYouSessionClassSql("focus_sessions", now)} = 'stopped') as class_stopped,
             ${openSessionStoppedSql("focus_sessions", now)} as bounded
        from focus_sessions`);
    expect(got).toHaveLength(ids.length);
    // Both answers, from a recent start and an old one.
    expect(got.some((r) => r.class_stopped === true)).toBe(true);
    expect(got.some((r) => r.class_stopped === false)).toBe(true);
    for (const r of got) {
      expect(r.bounded, r.id as string).toBe(r.class_stopped);
    }
  });

  it("reads events and room messages from the cutoff on, on their (key, timestamp) index", async () => {
    await client.exec(`set enable_seqscan = off;`);
    try {
      const nodes = await plan(
        drizzleSql`select focus_sessions.id from focus_sessions
                    where ${sessionAgentActedSinceSql("focus_sessions", since(24 * 7))}`
      );
      for (const table of ["events", "messages"]) {
        const scans = nodes.filter((n) => n["Relation Name"] === table);
        expect(scans.length, `a scan of ${table}`).toBeGreaterThan(0);
        for (const scan of scans) {
          const conds = [scan["Index Cond"], scan["Recheck Cond"]]
            .filter(Boolean)
            .join(" ");
          expect(conds, `${table}: ${JSON.stringify(scan)}`).toMatch(
            /"?timestamp"?\s*>=/
          );
        }
      }
    } finally {
      await client.exec(`reset enable_seqscan;`);
    }
  });
});
