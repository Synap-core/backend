/**
 * A HOST'S SILENCE IS NOTICED ON THE POD (host connector, lane B), on one
 * PGlite with the REAL observation door, the REAL waits table and evaluator,
 * the REAL `oweEvent` / `dispatchOwed` and the REAL outbox: every keyed
 * `host.health` re-arms ONE date Wait per (owner, host); when its date passes
 * with no newer beat its `host_silent` effect owes ONE `host.silent.completed`;
 * the next beat owes ONE `host.recovered.completed` and re-arms. No poller.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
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
    uptimeS: 1e9,
    /** Every pg-boss send, in order. */
    sent: [] as Array<{ name: string; data: any; options: any }>,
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
    // The REAL repository on this PGlite: the ONE `events` row is appended
    // through it, as on a pod.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const owe = actual.oweEvent as (tx: unknown, f: unknown) => Promise<unknown>;
  const dispatch = actual.dispatchOwed as (o: unknown) => Promise<number>;
  return {
    ...actual,
    oweEvent: owe,
    dispatchOwed: dispatch,
  };
});
// The PR → session resolver (a read of sessions' outputs): not under test.

vi.mock("../../dev-loop/pr-session-resolver.js", () => ({
  sessionForDevLoopFact: async () => null,
  sessionsInDeploy: async () => [],
}));

import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import { recordObservation } from "../../observations/record-observation.js";
import { makeHostSilentWaitEffect } from "../host-silence.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-host-silence";
const WS = randomUUID();
const PERIOD = 120;
const GRACE = 60;
const DEADLINE_S = PERIOD + GRACE;
const T0 = new Date("2026-12-22T10:00:00.000Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async () => "job",
  };
  // A long-running process: the pod-just-started deferral has its own test.
  registerWaitEffect(
    "host_silent",
    makeHostSilentWaitEffect({ uptimeS: () => h.uptimeS })
  );
}, 180_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

/** A keyed beat (an agent's key), as the probe posts it. */
const beat = (
  host: string,
  over: { healthy?: boolean; keyed?: boolean } = {}
) =>
  recordObservation({
    type: "host.health",
    subjectRef: host,
    subjectType: "observation",
    data: {
      host,
      healthy: over.healthy ?? true,
      rootWritable: true,
      diskFreeGb: 50,
      maintenance: false,
      periodS: PERIOD,
      graceS: GRACE,
    },
    userId: over.userId ?? USER,
    workspaceId: WS,
    ...(over.keyed === false ? {} : { agentUserId: randomUUID() }),
  });

const waitsOf = (host: string) =>
  q<{
    id: string;
    state: string;
    outcome_code: string | null;
    until_at: Date;
  }>(
    `select id, state, outcome_code, until_at from waits
      where subject_type = 'host' and subject_id = $1 order by created_at, id`,
    [host]
  );
const liveOf = async (host: string) =>
  (await waitsOf(host)).filter((w) => w.state === "waiting");
const factsOf = (type: string, host: string) =>
  q<{ data: Record<string, unknown>; emitted: boolean }>(
    `select payload->'data' as data, emitted_at is not null as emitted
       from event_outbox where type = $1 and payload->'data'->>'host' = $2
      order by created_at`,
    [type, host]
  );
const expire = async (host: string, seconds: number) => {
  const [w] = await liveOf(host);
  return evaluateWait(
    { waitId: w!.id, eventId: null, why: "due" },
    at(seconds)
  );
};

describe("silence of a host", () => {
  it("arms ONE date Wait on the first beat, due at now + period + grace", async () => {
    await beat("arm-1");
    const live = await liveOf("arm-1");
    expect(live).toHaveLength(1);
    expect(new Date(live[0]!.until_at).toISOString()).toBe(
      at(DEADLINE_S).toISOString()
    );
    const [w] = await q<{ then: { kind: string }; origin: string }>(
      `select "then", origin from waits where id = $1`,
      [live[0]!.id]
    );
    expect(w).toMatchObject({
      then: { kind: "host_silent" },
      origin: "host_silence",
    });
  });

  it("re-dates the SAME Wait on the next beat: one row, no history per beat", async () => {
    await beat("rearm-1");
    const [first] = await waitsOf("rearm-1");
    vi.setSystemTime(at(100));
    await beat("rearm-1");
    vi.setSystemTime(at(200));
    await beat("rearm-1");
    const all = await waitsOf("rearm-1");
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: first!.id, state: "waiting" });
    expect(new Date(all[0]!.until_at).toISOString()).toBe(
      at(200 + DEADLINE_S).toISOString()
    );
    // A beat never ends a Wait: nothing was superseded.
    expect(
      await q(`select id from event_outbox where type = 'wait.superseded'`)
    ).toEqual([]);
  });

  it("expiry owes exactly ONE host.silent.completed; a second sweep adds none", async () => {
    await beat("silent-1");
    const [w] = await liveOf("silent-1");
    expect(await expire("silent-1", DEADLINE_S + 1)).toBe("fired");
    const facts = await factsOf("host.silent.completed", "silent-1");
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      emitted: true,
      data: {
        host: "silent-1",
        lastSeenAt: T0.toISOString(),
        periodS: PERIOD,
        graceS: GRACE,
      },
    });
    // The Wait ended once: a second evaluation finds nothing to do.
    expect(
      await evaluateWait(
        { waitId: w!.id, eventId: null, why: "due" },
        at(DEADLINE_S + 60)
      )
    ).toBe("ended");
    expect(await factsOf("host.silent.completed", "silent-1")).toHaveLength(1);
    const [done] = await waitsOf("silent-1");
    expect(done).toMatchObject({ state: "fired", outcome_code: "host_silent" });
  });

  it("a beat before the deadline keeps the host quiet: the old date finds the Wait not due", async () => {
    await beat("alive-1");
    const [w] = await waitsOf("alive-1");
    vi.setSystemTime(at(DEADLINE_S - 1));
    await beat("alive-1");
    expect(
      await evaluateWait(
        { waitId: w!.id, eventId: null, why: "due" },
        at(DEADLINE_S + 1)
      )
    ).toBe("waiting");
    expect(await factsOf("host.silent.completed", "alive-1")).toHaveLength(0);
  });

  it("recovery owes ONE host.recovered.completed with downForS, and re-arms", async () => {
    await beat("recover-1");
    await expire("recover-1", DEADLINE_S + 1);
    vi.setSystemTime(at(1000));
    await beat("recover-1");
    const facts = await factsOf("host.recovered.completed", "recover-1");
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      emitted: true,
      data: {
        host: "recover-1",
        silentSince: T0.toISOString(),
        downForS: 1000,
      },
    });
    expect(await liveOf("recover-1")).toHaveLength(1);
    // A further beat is an ordinary re-arm: no second recovery.
    vi.setSystemTime(at(1060));
    await beat("recover-1");
    expect(await factsOf("host.recovered.completed", "recover-1")).toHaveLength(
      1
    );
    expect(await liveOf("recover-1")).toHaveLength(1);
  });

  it("another host is unaffected by a host's silence", async () => {
    await beat("quiet-a");
    await beat("quiet-b");
    await expire("quiet-a", DEADLINE_S + 1);
    expect(await factsOf("host.silent.completed", "quiet-a")).toHaveLength(1);
    expect(await factsOf("host.silent.completed", "quiet-b")).toHaveLength(0);
    expect(await liveOf("quiet-b")).toHaveLength(1);
  });

  it("a beat with healthy=false is still a beat (the host is alive)", async () => {
    await beat("sick-1", { healthy: false });
    expect(await liveOf("sick-1")).toHaveLength(1);
    vi.setSystemTime(at(30));
    await beat("sick-1", { healthy: false });
    expect(await liveOf("sick-1")).toHaveLength(1);
    expect(await waitsOf("sick-1")).toHaveLength(1);
  });

  it("an unkeyed (asserted) beat is recorded but arms nothing", async () => {
    await beat("spoof-1", { keyed: false });
    expect(await waitsOf("spoof-1")).toHaveLength(0);
  });

  it("two owners with a host of the same name do not collide", async () => {
    await beat("twin-1");
    await beat("twin-1", { userId: "user-host-silence-2" });
    const rows = await q<{ user_id: string; state: string }>(
      `select user_id, state from waits where subject_id = 'twin-1' order by user_id`
    );
    expect(rows.map((r) => r.state)).toEqual(["waiting", "waiting"]);
    expect(rows).toHaveLength(2);
  });

  it("a beat that lands while the expiry runs is not lost: the stale run is not_yet", async () => {
    await beat("race-1");
    const [w] = await waitsOf("race-1");
    // What the evaluator read before the beat landed.
    const stale = {
      id: w!.id,
      userId: USER,
      subjectType: "host",
      subjectId: "race-1",
      then: { kind: "host_silent", params: {} },
    } as never;
    vi.setSystemTime(at(DEADLINE_S - 1));
    await beat("race-1"); // moves the date, commits
    const out = await (h.db as any).transaction((tx: never) =>
      makeHostSilentWaitEffect({ uptimeS: () => 1e9 }).apply(tx, {
        wait: stale,
        effect: (stale as any).then,
        target: { subjectType: "host", subjectId: "race-1" },
        phase: "fire",
        met: null,
        hold: null,
        cause: null,
        settledEventId: null,
        now: at(DEADLINE_S + 1),
      })
    );
    expect(out).toMatchObject({ status: "not_yet" });
    expect(await factsOf("host.silent.completed", "race-1")).toHaveLength(0);
  });

  it("a beat right after the expiry committed reads fired: it owes the recovery, never throws", async () => {
    await beat("race-2");
    await expire("race-2", DEADLINE_S + 1);
    vi.setSystemTime(at(DEADLINE_S + 2));
    await expect(beat("race-2")).resolves.toBeDefined();
    expect(await factsOf("host.recovered.completed", "race-2")).toHaveLength(1);
    expect(await liveOf("race-2")).toHaveLength(1);
  });

  it("pod downtime is not host silence: a process up for less than period + grace waits", async () => {
    await beat("boot-1");
    h.uptimeS = 5;
    try {
      expect(await expire("boot-1", DEADLINE_S + 1)).toBe("waiting");
      expect(await factsOf("host.silent.completed", "boot-1")).toHaveLength(0);
    } finally {
      h.uptimeS = 1e9;
    }
    expect(await expire("boot-1", DEADLINE_S + 2)).toBe("fired");
  });
});
