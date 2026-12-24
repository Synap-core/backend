/**
 * `getCorrelatedEventsBatch` as REAL SQL on PGlite: its constant lower time
 * bound (`since`, finding cb8a0090) is in the query, so an event of the same
 * correlation recorded before it is not read, and every statement it sends
 * carries `timestamp >=` (the shape that lets the `events` hypertable skip
 * older chunks). Unbounded, the read planned and scanned every chunk: 447 ms
 * a call on the founder's pod, 7-14 Dec 2026.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { EventRepository } from "../event-repository.js";

const CORRELATION = "5f0c8a52-8a4e-4c3b-9f43-7d1f6c1a2b01";
const OTHER = "5f0c8a52-8a4e-4c3b-9f43-7d1f6c1a2b02";
const USER = "user-a";

let pg: PGlite;
let repo: EventRepository;
const seen: string[] = [];

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE TABLE events (
    id text PRIMARY KEY,
    type text NOT NULL,
    subject_type text,
    subject_id text,
    user_id text,
    data jsonb,
    metadata jsonb,
    source text,
    correlation_id uuid,
    is_agent boolean,
    agent_user_id text,
    agent_type text,
    model text,
    provider text,
    cost_usd numeric,
    tokens_in integer,
    tokens_out integer,
    tokens_total integer,
    latency_ms integer,
    tool_count integer,
    run_status text,
    finish_reason text,
    workspace_id text,
    timestamp timestamptz NOT NULL
  );`);
  const rows: Array<[string, string, string, string]> = [
    // id, correlation, user, timestamp
    ["old", CORRELATION, USER, "2026-11-01T09:00:00Z"],
    ["requested", CORRELATION, USER, "2026-12-10T09:59:00Z"],
    ["completed", CORRELATION, USER, "2026-12-12T10:00:00Z"],
    ["other-user", CORRELATION, "user-b", "2026-12-11T10:00:00Z"],
    ["other-correlation", OTHER, USER, "2026-12-11T10:00:00Z"],
  ];
  for (const [id, correlation, user, ts] of rows) {
    await pg.query(
      `INSERT INTO events (id, type, correlation_id, user_id, timestamp)
       VALUES ($1, 'entity.create.completed', $2, $3, $4)`,
      [id, correlation, user, ts]
    );
  }
  repo = new EventRepository({
    unsafe: async (sql: string, params: unknown[]) => {
      seen.push(sql);
      return (await pg.query(sql, params)).rows;
    },
  } as never);
});

describe("getCorrelatedEventsBatch — bounded below by `since`", () => {
  it("reads the correlation's events from `since` on, oldest first, the owner's only", async () => {
    const rows = await repo.getCorrelatedEventsBatch(
      [CORRELATION],
      USER,
      new Date("2026-12-10T09:00:00Z")
    );
    expect(rows.map((r) => r.id)).toEqual(["requested", "completed"]);
  });

  it("an event recorded before `since` is not read", async () => {
    const rows = await repo.getCorrelatedEventsBatch(
      [CORRELATION],
      USER,
      new Date("2026-10-01T00:00:00Z")
    );
    // Non-vacuity: with an earlier bound the old event IS there.
    expect(rows.map((r) => r.id)).toEqual(["old", "requested", "completed"]);
  });

  it("every statement it sends carries a constant lower time bound", async () => {
    seen.length = 0;
    await repo.getCorrelatedEventsBatch(
      [CORRELATION, OTHER],
      USER,
      new Date("2026-12-10T09:00:00Z")
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/"?\btimestamp"? >= \$\d/);
  });
});

describe("the other raw readers take their window from the read door", () => {
  const since = new Date("2026-12-10T09:00:00Z");

  it("searchEvents: an event before `fromDate` is not read; with none, all history is", async () => {
    const bounded = await repo.searchEvents({ userId: USER, fromDate: since });
    expect(bounded.map((e) => e.id).sort()).toEqual([
      "completed",
      "other-correlation",
      "requested",
    ]);
    const all = await repo.searchEvents({ userId: USER });
    expect(all.map((e) => e.id)).toContain("old");
  });

  it("countEvents: the same window, counted", async () => {
    expect(await repo.countEvents({ userId: USER, fromDate: since })).toBe(3);
    expect(await repo.countEvents({ userId: USER })).toBe(4);
  });

  it("countEventsPerPeriod: [fromDate, toDate) from the door", async () => {
    const rows = await repo.countEventsPerPeriod({
      userId: USER,
      fromDate: since,
      toDate: new Date("2026-12-12T10:00:00Z"),
      period: "month",
      timeZone: "UTC",
    });
    // `old` is before the window, `completed` sits ON the exclusive end.
    expect(rows.map((r) => r.count)).toEqual([2]);
  });
});
