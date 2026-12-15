/**
 * A GOAL RESUMED FROM ITS HOLD OWES ITS `track.update` ONCE, THROUGH THE
 * OUTBOX (durable-events plan E2, FULL; follow-up of #1933), on one PGlite
 * with the REAL hold-resume (`handleHoldResume`, `resumeHeldThing`), the REAL
 * goal door (`TrackRepository.transitionStatus`), the REAL `oweEvent` /
 * `dispatchOwed` / sweeper and the REAL `event_outbox` (migration 0502):
 *
 *  - the resume owes ONE `track.update.completed` IN its move's transaction
 *    (`delivery: "full"`), delivered once the move committed: a reactor sees
 *    it ONCE, carrying the fact's id as a durable `eventId`, and ONE `events`
 *    row stands under that id;
 *  - a crash after the commit and before the dispatch is delivered by the
 *    sweep, once, and a second sweep delivers nothing more.
 *
 * The counting reactor stands for every reactor (the goal loop reads a
 * goal's status moves off this fact). Negative control: the older
 * `emitSideEffects` back in `resumeHeldThing`'s goal case, and nothing is
 * owed (the sweep never delivers it).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The inline dispatch is lost (the process died after the commit). */
    crash: false,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    // The REAL repository on this PGlite: the owed fact's ONE `events` row
    // is appended through it, as on a pod.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
    // The goal door's own receipt (`new EventRepository(sql)`, a pod's
    // postgres): not under test, logged nowhere here.
    EventRepository: class {
      async append() {
        return {};
      }
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const dispatch = actual.dispatchOwed as (o: unknown) => Promise<number>;
  return {
    ...actual,
    // The REAL dispatch, unless the test kills the process first.
    dispatchOwed: async (owed: unknown) => (h.crash ? 0 : dispatch(owed)),
  };
});

import { db, TrackRepository } from "@synap/database";
import { dispatchDueOwedEvents, registerReactor } from "@synap/events";
import { handleHoldResume } from "@synap/jobs/workers/hold-resume.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-goal-resume-owed";
const COUNTER = "test-goal-resume-counter";
const TYPE = "track.update.completed";
const DAY = 86_400_000;

/** Every delivery the counting reactor saw of a goal's resume, per goal. */
const seen = new Map<
  string,
  Array<{ eventId?: string | null; durable?: boolean }>
>();
const boss = { send: vi.fn(async () => "job") };

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = boss;
  registerReactor({
    id: COUNTER,
    match: (p) =>
      p.subjectType === "track" &&
      p.action === "update" &&
      (p.data as { toStatus?: string } | undefined)?.toStatus === "active",
    async handler(p) {
      seen.set(p.subjectId, [
        ...(seen.get(p.subjectId) ?? []),
        { eventId: p.eventId, durable: p.durable },
      ]);
    },
  });
}, 180_000);

beforeEach(() => {
  h.crash = false;
});

/** A goal held until tomorrow (paused through its own door). */
async function heldGoal(): Promise<string> {
  const projectId = randomUUID();
  const trackId = randomUUID();
  await q(`insert into projects (id, user_id, name) values ($1, $2, 'p')`, [
    projectId,
    USER,
  ]);
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status, metadata)
     values ($1, $2, $3, 'g', 'active', '{}'::jsonb)`,
    [trackId, projectId, USER]
  );
  await new TrackRepository(db, {
    append: async () => ({}),
  } as never).transitionStatus(
    trackId,
    {
      from: "active",
      to: "paused",
      actor: { kind: "human", userId: USER },
      hold: {
        on: "external",
        until: { date: new Date(Date.now() + DAY).toISOString() },
      },
    },
    USER
  );
  return trackId;
}

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from project_tracks where id = $1`,
      [id]
    )
  ).rows[0]!.status;

/** The goal's owed `track.update` facts. */
async function owedOf(id: string) {
  return (
    await q<{
      id: string;
      delivered: string[] | null;
      emitted: boolean;
      payload: { delivery: string; data: { toStatus?: string } };
    }>(
      `select id, delivered, emitted_at is not null as emitted, payload
         from event_outbox where subject_key = $1 and type = $2`,
      [`track:${id}`, TYPE]
    )
  ).rows;
}

async function eventRows(factId: string): Promise<number> {
  const r = await q<{ n: number }>(
    `select count(*)::int as n from events where id = $1 and type = $2`,
    [factId, TYPE]
  );
  return r.rows[0]!.n;
}

const AFTER = () => new Date(Date.now() + 2 * DAY);

describe("a goal resumed from its hold owes its track.update once, through the outbox", () => {
  it("inline: owed in the move's transaction, FULL, one delivery, one events row, the outbox row delivered", async () => {
    const id = await heldGoal();
    expect(await statusOf(id)).toBe("paused");

    expect((await handleHoldResume({}, AFTER())).resumed).toBe(1);
    expect(await statusOf(id)).toBe("active");

    const owed = await owedOf(id);
    expect(owed).toHaveLength(1);
    const [fact] = owed;
    expect(fact!.payload.delivery).toBe("full");
    expect(fact!.payload.data.toStatus).toBe("active");
    expect(seen.get(id)).toEqual([{ eventId: fact!.id, durable: true }]);
    expect(await eventRows(fact!.id)).toBe(1);
    expect(fact!.emitted).toBe(true);
    expect(fact!.delivered).toContain(COUNTER);

    // Resumed once: a second run and a sweep deliver nothing more.
    expect((await handleHoldResume({}, AFTER())).resumed).toBe(0);
    await q(
      `update event_outbox set created_at = now() - interval '5 minutes' where id = $1`,
      [fact!.id]
    );
    await dispatchDueOwedEvents();
    expect(await owedOf(id)).toHaveLength(1);
    expect(seen.get(id)).toHaveLength(1);
  });

  it("a crash after the commit is delivered by the sweep, once", async () => {
    const id = await heldGoal();
    h.crash = true;
    expect((await handleHoldResume({}, AFTER())).resumed).toBe(1);
    h.crash = false;
    expect(await statusOf(id)).toBe("active");

    const [owed] = await owedOf(id);
    expect(owed).toBeDefined();
    expect(owed!.emitted).toBe(false);
    expect(seen.get(id)).toBeUndefined();
    expect(await eventRows(owed!.id)).toBe(0);

    // Past the sweep grace (the inline dispatch's window).
    await q(
      `update event_outbox set created_at = now() - interval '5 minutes' where id = $1`,
      [owed!.id]
    );
    await dispatchDueOwedEvents();
    await dispatchDueOwedEvents(); // nothing left to deliver

    const [delivered] = await owedOf(id);
    expect(delivered!.emitted).toBe(true);
    expect(seen.get(id)).toEqual([{ eventId: owed!.id, durable: true }]);
    expect(await eventRows(owed!.id)).toBe(1);
  });
});
