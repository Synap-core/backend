/**
 * `personTouchedSubjectIds` reads the `events` hypertable from the subjects'
 * creation on (finding cb8a0090), as REAL SQL on PGlite.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a person's touch after creation is found; an agent's and the system's are
 *    not (rules out "the bound changed who counts");
 *  - a touch up to `SUBJECT_EVENT_LEAD_MS` before creation is still found
 *    (rules out "a clock skew between two writes hides a touch");
 *  - a row two hours before its subject's creation is NOT read, and the
 *    statement carries a constant `timestamp >=` (rules out "unbounded": the
 *    read planned every chunk, 73-93 ms planning on the founder's pod);
 *  - a subject whose creation cannot be read (no row, not an id) leaves the
 *    read unbounded (rules out "a guessed bound hides an older touch").
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  SUBJECT_EVENT_LEAD_MS,
  personTouchedSubjectIds,
} from "./own-fresh-work.js";

let pg: PGlite;
let db: never;
const statements: string[] = [];

const MADE = new Date("2026-12-01T12:00:00Z");
const at = (ms: number) => new Date(MADE.getTime() + ms).toISOString();
const HOUR = 60 * 60 * 1000;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE TABLE focus_sessions (id uuid PRIMARY KEY, created_at timestamptz NOT NULL);
    CREATE TABLE entities (id uuid PRIMARY KEY, created_at timestamptz NOT NULL);
    CREATE TABLE events (
      id uuid PRIMARY KEY,
      type text NOT NULL,
      subject_type text,
      subject_id text,
      is_agent boolean,
      agent_user_id text,
      source text,
      timestamp timestamptz NOT NULL
    );
  `);
  db = drizzle(pg, {
    logger: { logQuery: (query: string) => void statements.push(query) },
  }) as never;
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

async function session(): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO focus_sessions (id, created_at) VALUES ($1, $2)`,
    [id, MADE.toISOString()]
  );
  return id;
}

async function wrote(
  subjectId: string,
  when: string,
  by: "person" | "agent" | "system" = "person"
) {
  await pg.query(
    `INSERT INTO events (id, type, subject_type, subject_id, is_agent, agent_user_id, source, timestamp)
     VALUES ($1, 'focus_session.update.completed', 'focus_session', $2, $3, $4, $5, $6)`,
    [
      randomUUID(),
      subjectId,
      by === "agent",
      by === "agent" ? "agent-1" : null,
      by === "system" ? "system" : "api",
      when,
    ]
  );
}

/** The `events` statement of one call (the other reads the subjects). */
async function touched(ids: string[]) {
  statements.length = 0;
  const found = await personTouchedSubjectIds(db, "focus_session", ids);
  const read = statements.filter((s) => /from "events"/i.test(s));
  expect(read).toHaveLength(1);
  return { found, sql: read[0]! };
}

describe("personTouchedSubjectIds — read from the subjects' creation on", () => {
  it("a person's touch after creation counts; an agent's or the system's does not", async () => {
    const person = await session();
    const agent = await session();
    const system = await session();
    await wrote(person, at(HOUR));
    await wrote(agent, at(HOUR), "agent");
    await wrote(system, at(HOUR), "system");
    const { found } = await touched([person, agent, system]);
    expect([...found]).toEqual([person]);
  });

  it("a touch within the lead before creation still counts", async () => {
    const s = await session();
    await wrote(s, at(-SUBJECT_EVENT_LEAD_MS / 2));
    expect((await touched([s])).found.has(s)).toBe(true);
  });

  it("the read carries a constant lower bound: a row two hours before creation is not read", async () => {
    const s = await session();
    await wrote(s, at(-2 * HOUR));
    const { found, sql } = await touched([s]);
    expect(sql).toMatch(/"timestamp" >= \$\d+/);
    expect(sql).not.toMatch(/now\(\)|interval/i);
    expect(found.has(s)).toBe(false);
  });

  it("a subject whose creation cannot be read leaves the read unbounded", async () => {
    const s = await session();
    const gone = randomUUID();
    await wrote(gone, at(-2 * HOUR));
    await wrote("not-an-id", at(-2 * HOUR));
    for (const ids of [
      [s, gone],
      [s, "not-an-id"],
    ]) {
      const { found, sql } = await touched(ids);
      expect(sql).not.toMatch(/"timestamp" >=/);
      expect(found.has(ids[1]!)).toBe(true);
    }
  });
});
