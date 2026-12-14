/**
 * `events.aggregateTimeSeries`, the browser's entity-detail chart door: counts
 * per day / week / month, in SQL, cut in the reader's zone, under the time
 * caps, and never silently short.
 *
 * Driven through the REAL door and the REAL `EventRepository` SQL on PGlite.
 * Each case rules out a wrong outcome:
 *  - 5,001 events in one day count 5,001 (the previous read fetched at most
 *    5,000 rows and counted those: the negative control);
 *  - an event at 00:30 in Paris (23:30 UTC the day before) counts on the Paris
 *    day, both with an explicit zone and with the person's stored one (UTC
 *    cutting puts it on the day before);
 *  - an ask wider than the cap is cut to whole periods inside it and says so
 *    (`truncated`), an ask inside it is not (the previous answer had no flag);
 *  - `eventTypes`, `profileSlug` (on `data` or `metadata`, direct or on the
 *    `entity`), the subject and the person narrow; another person's events
 *    never count.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema: {
      workspaceMembers: actual.workspaceMembers as never,
      workspaces: actual.workspaces as never,
      events: actual.events as never,
      users: actual.users as never,
    },
  });
  // The REAL repository over PGlite: `unsafe(sql, params)` is the one
  // postgres.js method its query wrapper uses.
  const Repo = actual.EventRepository as new (sql: unknown) => unknown;
  const repo = new Repo({
    unsafe: async (sql: string, params: unknown[]) =>
      (await client.query(sql, params)).rows,
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: repo,
    getEventRepository: () => repo,
  };
});

import { eventsRouter } from "./events.js";
import { allSchemaTables, pgliteSchemaDdl } from "../__tests__/pglite-ddl.js";

const ME = "me-chart";
const OTHER = "other-chart";
const PARIS_PERSON = "paris-chart";
const BULK = randomUUID(); // 5,001 events on 3 Dec (UTC noon)
const EDGE = randomUUID(); // one event at 00:30 Paris on 11 Dec
const FILTERED = randomUUID(); // typed and slugged events
const q = (text: string, params?: unknown[]) => h.client!.query(text, params);
const me = (userId = ME) => ({ authenticated: true, userId }) as never;
const chart = (input: Record<string, unknown>, userId = ME) =>
  eventsRouter.createCaller(me(userId)).aggregateTimeSeries(input as never);
const sum = (points: Array<{ y: number }>) =>
  points.reduce((n, p) => n + p.y, 0);

async function ev(
  userId: string,
  subjectId: string,
  at: string,
  type = "entity.updated.completed",
  data: object = {},
  metadata: object | null = null
) {
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, metadata, user_id)
     values ($1, $2, $3, $4, 'entity', $5::jsonb, $6::jsonb, $7)`,
    [
      randomUUID(),
      at,
      type,
      subjectId,
      JSON.stringify(data),
      metadata ? JSON.stringify(metadata) : null,
      userId,
    ]
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await q(
    `insert into users (id, user_type, timezone) values ($1, 'human', null), ($2, 'human', null), ($3, 'human', 'Europe/Paris')`,
    [ME, OTHER, PARIS_PERSON]
  );
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
     select gen_random_uuid(), '2026-12-03T12:00:00Z'::timestamptz + (g || ' seconds')::interval,
            'entity.updated.completed', $1, 'entity', '{}'::jsonb, $2
     from generate_series(1, 5001) g`,
    [BULK, ME]
  );
  await ev(OTHER, BULK, "2026-12-03T12:00:00Z");
  for (const who of [ME, PARIS_PERSON]) {
    await ev(who, EDGE, "2026-12-10T23:30:00Z");
  }
  await ev(ME, FILTERED, "2026-12-05T10:00:00Z", "entity.created.completed", {
    profileSlug: "deal",
  });
  await ev(ME, FILTERED, "2026-12-05T11:00:00Z", "entity.updated.completed", {
    entity: { type: "deal" },
  });
  await ev(
    ME,
    FILTERED,
    "2026-12-05T12:00:00Z",
    "entity.updated.completed",
    {},
    { profile_slug: "deal" }
  );
  await ev(ME, FILTERED, "2026-12-05T13:00:00Z", "entity.updated.completed", {
    profileSlug: "task",
    entity: { type: "deal" },
  });
});

const DECEMBER = {
  from: new Date("2026-12-01T00:00:00Z"),
  to: new Date("2026-12-15T00:00:00Z"),
};

describe("events.aggregateTimeSeries — counted in SQL, cut in the zone, capped out loud", () => {
  it("counts every event of the window: 5,001 in one day count 5,001", async () => {
    const answer = await chart({
      subjectId: BULK,
      subjectType: "entity",
      period: "day",
      timeZone: "UTC",
      range: DECEMBER,
    });
    expect(sum(answer.points)).toBe(5001);
    expect(answer.points.find((p) => p.y > 0)?.x).toBe(
      "2026-12-03T00:00:00.000Z"
    );
    expect(answer.truncated).toBe(false);
  });

  it("00:30 in Paris counts on the Paris day, not the UTC one before it", async () => {
    const days = (answer: { points: Array<{ x: string; y: number }> }) =>
      answer.points.filter((p) => p.y > 0).map((p) => p.x);
    const input = {
      subjectId: EDGE,
      subjectType: "entity",
      period: "day",
      range: DECEMBER,
    };
    // Paris midnight on 11 Dec is 23:00 UTC on 10 Dec.
    expect(days(await chart({ ...input, timeZone: "Europe/Paris" }))).toEqual([
      "2026-12-10T23:00:00.000Z",
    ]);
    expect(days(await chart(input, PARIS_PERSON))).toEqual([
      "2026-12-10T23:00:00.000Z",
    ]);
    expect(days(await chart({ ...input, timeZone: "UTC" }))).toEqual([
      "2026-12-10T00:00:00.000Z",
    ]);
  });

  it("an ask wider than the cap is cut to whole periods inside it, and says so", async () => {
    const to = new Date("2026-12-15T00:00:00Z");
    const wide = await chart({
      subjectId: BULK,
      subjectType: "entity",
      period: "month",
      timeZone: "UTC",
      range: { from: new Date("2024-12-01T00:00:00Z"), to },
    });
    expect(wide.truncated).toBe(true);
    // A named, typed subject reads a year (TIME_READ_CAPS.happened.namedDays).
    const first = new Date(wide.points[0]!.x).getTime();
    expect(first).toBeGreaterThanOrEqual(to.getTime() - 366 * 86_400_000);
    expect(wide.points[0]!.x).toBe("2026-01-01T00:00:00.000Z");
    expect(sum(wide.points)).toBe(5001);

    // Without a subject the cap is a month: a quarter is cut, a month is not.
    const broad = await chart({
      period: "day",
      timeZone: "UTC",
      range: { from: new Date("2026-09-15T00:00:00Z"), to },
    });
    expect(broad.truncated).toBe(true);
    expect(broad.points.length).toBeLessThanOrEqual(31);
    const month = await chart({
      period: "day",
      timeZone: "UTC",
      range: DECEMBER,
    });
    expect(month.truncated).toBe(false);
  });

  it("event types and the profile slug narrow; another person's events never count", async () => {
    const base = {
      subjectId: FILTERED,
      subjectType: "entity",
      period: "day",
      timeZone: "UTC",
      range: DECEMBER,
    };
    expect(sum((await chart(base)).points)).toBe(4);
    expect(
      sum(
        (await chart({ ...base, eventTypes: ["entity.created.completed"] }))
          .points
      )
    ).toBe(1);
    // `data.profileSlug`, `data.entity.type`, `metadata.profile_slug`; the
    // fourth names "task" directly, so its entity's "deal" is not read.
    expect(sum((await chart({ ...base, profileSlug: "deal" })).points)).toBe(3);
    // OTHER's event on BULK is not counted for ME (5,001, not 5,002) — above;
    // and ME's events are not counted for OTHER.
    expect(
      sum(
        (
          await chart(
            {
              subjectId: BULK,
              subjectType: "entity",
              period: "day",
              timeZone: "UTC",
              range: DECEMBER,
            },
            OTHER
          )
        ).points
      )
    ).toBe(1);
  });
});
