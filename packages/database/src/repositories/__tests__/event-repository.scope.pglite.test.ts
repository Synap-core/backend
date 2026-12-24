/**
 * `searchEvents({ scope })` as REAL SQL on PGlite: a resolved set of things
 * and sessions (a project's filed records and its sessions, `events.window`
 * `projectId`), read through two MATERIALIZED CTEs.
 *
 * Rows, each ruling out a wrong outcome:
 *  - an event ON a scoped record is in (the subject arm);
 *  - the same id recorded under another subject type is out (the arm is
 *    typed, so the subject index is probed on its leading column);
 *  - an event recorded INSIDE a scoped session about an unscoped thing is in
 *    (the session arm: a session's work counts);
 *  - an event ABOUT a scoped session is in;
 *  - an event on an unscoped thing outside the sessions is out;
 *  - the scope narrows the window, never widens it: a scoped row outside the
 *    time bound stays out.
 * And the plan: each CTE runs ONCE per query (loops = 1), never per row.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { EVENTS_SCOPE_MAX_IDS, EventRepository } from "../event-repository.js";

const S = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";
const ids = {
  onRecord: "00000000-0000-4000-8000-000000000001",
  sameIdOtherType: "00000000-0000-4000-8000-000000000002",
  inSession: "00000000-0000-4000-8000-000000000003",
  aboutSession: "00000000-0000-4000-8000-000000000004",
  unscoped: "00000000-0000-4000-8000-000000000005",
  otherSession: "00000000-0000-4000-8000-000000000006",
  tooEarly: "00000000-0000-4000-8000-000000000007",
};
const nameOf = new Map(Object.entries(ids).map(([k, v]) => [v, k]));
const names = (rows: Array<{ id: string }>) =>
  rows.map((r) => nameOf.get(r.id) ?? r.id).sort();

let pg: PGlite;
let repo: EventRepository;
const seen: Array<{ sql: string; params: unknown[] }> = [];

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE TABLE events (
    id uuid PRIMARY KEY,
    type text NOT NULL,
    subject_type text,
    subject_id text,
    user_id text,
    data jsonb,
    metadata jsonb,
    source text,
    is_agent boolean,
    agent_user_id text,
    workspace_id text,
    session_id uuid,
    timestamp timestamptz NOT NULL
  );`);
  const rows: Array<[string, string, string, string | null, string]> = [
    [ids.onRecord, "entity", "rec-1", null, "2026-12-10T10:00:00Z"],
    [ids.sameIdOtherType, "document", "rec-1", null, "2026-12-10T11:00:00Z"],
    [ids.inSession, "entity", "loose-1", S, "2026-12-10T12:00:00Z"],
    [ids.aboutSession, "focus_session", S, null, "2026-12-10T13:00:00Z"],
    [ids.unscoped, "entity", "loose-2", null, "2026-12-10T14:00:00Z"],
    [
      ids.otherSession,
      "entity",
      "loose-3",
      OTHER_SESSION,
      "2026-12-10T15:00:00Z",
    ],
    [ids.tooEarly, "entity", "rec-1", null, "2026-11-01T10:00:00Z"],
  ];
  for (const [id, subjectType, subjectId, sessionId, ts] of rows) {
    await pg.query(
      `INSERT INTO events (id, type, subject_type, subject_id, user_id, session_id, timestamp)
       VALUES ($1, 'entity.update.completed', $2, $3, 'u1', $4, $5)`,
      [id, subjectType, subjectId, sessionId, ts]
    );
  }
  repo = new EventRepository({
    unsafe: async (sql: string, params: unknown[]) => {
      seen.push({ sql, params });
      return (await pg.query(sql, params)).rows;
    },
  } as never);
});

const WINDOW = {
  fromDate: new Date("2026-12-01T00:00:00Z"),
  toDateExclusive: new Date("2026-12-31T00:00:00Z"),
};
const SCOPE = {
  subjectIds: ["rec-1"],
  subjectTypes: ["entity"],
  sessionIds: [S],
};

describe("searchEvents — a resolved scope of things and sessions", () => {
  it("reads the scoped records, and what happened inside and about the sessions", async () => {
    const rows = await repo.searchEvents({
      ...WINDOW,
      scope: SCOPE,
      lean: true,
      limit: 50,
    });
    expect(names(rows)).toEqual(["aboutSession", "inSession", "onRecord"]);
  });

  it("an empty scope reads nothing, never everything", async () => {
    const rows = await repo.searchEvents({
      ...WINDOW,
      scope: { subjectIds: [], subjectTypes: ["entity"], sessionIds: [] },
      lean: true,
      limit: 50,
    });
    expect(rows).toEqual([]);
  });

  it("a list past the bound is refused, never cut silently here", async () => {
    await expect(
      repo.searchEvents({
        ...WINDOW,
        scope: {
          ...SCOPE,
          subjectIds: Array.from(
            { length: EVENTS_SCOPE_MAX_IDS + 1 },
            (_, i) => `r${i}`
          ),
        },
        lean: true,
        limit: 50,
      })
    ).rejects.toThrow(/at most/);
  });

  it("each CTE runs once per query, never per row", async () => {
    seen.length = 0;
    await repo.searchEvents({ ...WINDOW, scope: SCOPE, lean: true, limit: 50 });
    const { sql, params } = seen.at(-1)!;
    expect(sql).toMatch(/^WITH scope_subjects AS MATERIALIZED/);
    const plan = (
      await pg.query<{ "QUERY PLAN": unknown }>(
        `EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
        params
      )
    ).rows[0]!["QUERY PLAN"];
    const ctes: Array<{ name: string; loops: number }> = [];
    const walk = (node: Record<string, unknown>) => {
      const sub = node["Subplan Name"];
      if (typeof sub === "string" && sub.startsWith("CTE scope_")) {
        ctes.push({ name: sub, loops: Number(node["Actual Loops"]) });
      }
      for (const child of (node.Plans as Record<string, unknown>[]) ?? [])
        walk(child);
    };
    walk((plan as Array<{ Plan: Record<string, unknown> }>)[0]!.Plan);
    expect(ctes.map((c) => c.name).sort()).toEqual([
      "CTE scope_sessions",
      "CTE scope_subjects",
    ]);
    for (const c of ctes) expect(c.loops).toBe(1);
  });
});
