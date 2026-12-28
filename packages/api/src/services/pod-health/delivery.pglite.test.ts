/**
 * The delivery read on a real Postgres (PGlite): what is due (the outbox
 * engine's definition), what a backoff or a hold leaves out, what was given
 * up on, each threshold edge, and a lane that cannot be read.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const h = vi.hoisted(() => ({
  retried: [] as Array<[string, string[]]>,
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
  return { ...actual, db: drizzle(client) };
});

vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    retry: async (name: string, ids: string[]) => {
      h.retried.push([name, ids]);
    },
  }),
}));

import {
  db,
  eventOutbox,
  inboundDeliveries,
  listDueOwedEvents,
  putBackParkedEvents,
} from "@synap/database";
import { lifecycleTransitionOutbox } from "@synap/database/schema";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import {
  DELIVERY_GIVEN_UP_STUCK_MS,
  DELIVERY_LATE_SECONDS,
  DELIVERY_STUCK_SECONDS,
  deliveryState,
  readDeliveryHealth,
  retryGivenUpDeliveries,
  type DeliveryLane,
  type DeliveryLaneId,
} from "./delivery.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([eventOutbox, inboundDeliveries, lifecycleTransitionOutbox])
  );
  // pg-boss's own tables, as it builds them (a dependency of the jobs package).
  const PgBoss = createRequire(
    new URL("../../../../jobs/package.json", import.meta.url)
  )("pg-boss") as { getConstructionPlans(schema: string): string };
  await h.client!.exec(PgBoss.getConstructionPlans("pgboss"));
  for (const queue of ["reactions", "other-queue"])
    await q(`select pgboss.create_queue($1, '{"policy":"standard"}'::json)`, [
      queue,
    ]);
});

beforeEach(async () => {
  await h.client!.exec(
    `delete from event_outbox; delete from inbound_deliveries;
     delete from lifecycle_transition_outbox; delete from pgboss.job;`
  );
});

/** An owed event `age` seconds old; `extra` sets its lease, error or park. */
async function owed(age: number, extra: Record<string, string> = {}) {
  const cols = Object.keys(extra);
  await q(
    `insert into event_outbox (id, type, subject_key, attempts, created_at${cols.map((c) => `, ${c}`).join("")})
     values ($1, 'focus_session.closed.completed', $2, 0,
       now() - make_interval(secs => ${age})${cols.map((c) => `, ${extra[c]}`).join("")})`,
    [randomUUID(), `focus_session:${randomUUID()}`]
  );
}

const job = (
  state: string,
  startAfterAgo: number,
  age: number,
  name = "reactions"
) =>
  q(
    `insert into pgboss.job (name, state, start_after, created_on, completed_on)
     values ($1, $2, now() - make_interval(secs => ${startAfterAgo}),
       now() - make_interval(secs => ${age}), now() - make_interval(secs => ${age}))`,
    [name, state]
  );

async function lane(id: DeliveryLaneId) {
  const read = await readDeliveryHealth();
  const found = read.lanes.find((l) => l.lane === id);
  if (!found?.read) throw new Error(`${id} was not read`);
  return { state: read.state, ...found };
}

describe("the delivery read", () => {
  it("an empty pod is on time", async () => {
    expect((await readDeliveryHealth()).state).toBe("on_time");
  });

  it("a row not due yet is neither waiting nor late", async () => {
    // Held for later (a signal's minute), younger than the sweep grace.
    await owed(3600, { claimed_until: "now() + interval '1 minute'" });
    await owed(5);
    await job("created", -60, 3600);
    await job("created", 3600, 3600, "other-queue");
    const read = await readDeliveryHealth();
    expect(read.state).toBe("on_time");
    for (const l of read.lanes)
      expect(l).toMatchObject({ read: true, waiting: 0, retrying: 0 });
  });

  it("counts what is due, with the oldest one's age", async () => {
    await owed(600 + 120);
    await owed(60, { claimed_until: "now() - interval '1 second'" });
    const events = await lane("events");
    expect(events.waiting).toBe(2);
    expect(events.oldestWaitingSeconds).toBeGreaterThanOrEqual(720);
    expect(events.oldestWaitingSeconds).toBeLessThan(730);
    expect(events.state).toBe("stuck");
  });

  it("a failed row in backoff is retrying, and an old one is late", async () => {
    await owed(180, {
      claimed_until: "now() + interval '5 minutes'",
      last_error: "'boom'",
    });
    const events = await lane("events");
    expect(events).toMatchObject({ waiting: 0, retrying: 1, state: "late" });
  });

  it("a parked event is given up on: its type in words and its time", async () => {
    await owed(30, { parked_at: "now()", last_error: "'boom'" });
    const events = await lane("events");
    expect(events).toMatchObject({ waiting: 0, retrying: 0, parked: 1 });
    expect(events.newestParked?.type).toBe("Session closed");
    expect(events.state).toBe("stuck");
  });

  it("an incoming delivery past its last try is given up on", async () => {
    await q(
      `insert into inbound_deliveries (id, event, attempts, last_error, received_at)
       values ($1, 'push', 20, 'boom', now() - interval '1 day')`,
      [randomUUID()]
    );
    const incoming = await lane("incoming");
    expect(incoming).toMatchObject({ waiting: 0, retrying: 0, parked: 1 });
    expect(incoming.newestParked?.type).toBe("push");
  });

  it("the follow-ups queue: due, to be retried, given up on", async () => {
    await job("created", 200, 200);
    await job("retry", -60, 90);
    await job("failed", 500, 400);
    const followUps = await lane("follow_ups");
    expect(followUps).toMatchObject({ waiting: 1, retrying: 1, parked: 1 });
    expect(followUps.oldestWaitingSeconds).toBeGreaterThanOrEqual(200);
    expect(followUps.newestParked?.type).toBeNull();
  });

  it("a lane that cannot be read is unknown, never on time", async () => {
    await h.client!.exec(`alter table pgboss.job rename to job_gone`);
    try {
      const read = await readDeliveryHealth();
      expect(read.state).toBe("unknown");
      expect(read.lanes).toContainEqual({ lane: "follow_ups", read: false });
    } finally {
      await h.client!.exec(`alter table pgboss.job_gone rename to job`);
    }
  });
});

describe("putting back what was given up on", () => {
  const rows = () =>
    h.client!.query<{
      attempts: number;
      parked_at: unknown;
      emitted_at: unknown;
      last_error: string | null;
    }>(`select attempts, parked_at, emitted_at, last_error from event_outbox`);

  it("a put-back row is due again; a delivered row is never touched", async () => {
    await owed(3600, { parked_at: "now()", last_error: "'boom'" });
    await owed(3600, { emitted_at: "now()", last_error: "'kept'" });
    expect(await listDueOwedEvents(db)).toHaveLength(0);
    const out = await retryGivenUpDeliveries();
    expect(out.putBack.events).toBe(1);
    expect(out.failed).toEqual([]);
    expect(await listDueOwedEvents(db)).toHaveLength(1);
    const delivered = (await rows()).rows.find((r) => r.emitted_at !== null);
    expect(delivered?.last_error).toBe("kept");
  });

  it("puts back at most the cap, oldest first", async () => {
    await owed(100, { parked_at: "now()", last_error: "'new'" });
    await owed(900, { parked_at: "now()", last_error: "'old'" });
    expect(await putBackParkedEvents(db, 1)).toBe(1);
    const left = (await rows()).rows.filter((r) => r.parked_at !== null);
    expect(left.map((r) => r.last_error)).toEqual(["new"]);
  });

  it("an incoming delivery past its last try, and failed follow-ups", async () => {
    await q(
      `insert into inbound_deliveries (id, attempts, last_error, received_at)
       values ($1, 20, 'boom', now() - interval '1 day')`,
      [randomUUID()]
    );
    await job("failed", 500, 400);
    await job("completed", 500, 400);
    h.retried = [];
    const out = await retryGivenUpDeliveries();
    expect(out.putBack).toEqual({ events: 0, incoming: 1, follow_ups: 1 });
    expect(await lane("incoming")).toMatchObject({ waiting: 1, parked: 0 });
    expect(h.retried).toHaveLength(1);
    expect(h.retried[0]?.[1]).toHaveLength(1);
  });
});

describe("the state's edges", () => {
  const at = (seconds: number): DeliveryLane => ({
    lane: "events",
    read: true,
    waiting: 1,
    oldestWaitingSeconds: seconds,
    retrying: 0,
    oldestRetryingSeconds: null,
    parked: 0,
    newestParked: null,
  });

  it.each([
    [DELIVERY_LATE_SECONDS - 1, "on_time"],
    [DELIVERY_LATE_SECONDS, "late"],
    [DELIVERY_STUCK_SECONDS - 1, "late"],
    [DELIVERY_STUCK_SECONDS, "stuck"],
  ])("%i seconds is %s", (seconds, state) => {
    expect(deliveryState([at(seconds)])).toBe(state);
  });

  it("given up on is stuck for 7 days, then no longer", () => {
    const now = Date.now();
    const lost = (ago: number): DeliveryLane => ({
      ...(at(0) as Extract<DeliveryLane, { read: true }>),
      parked: 1,
      newestParked: { type: null, at: new Date(now - ago).toISOString() },
    });
    expect(deliveryState([lost(DELIVERY_GIVEN_UP_STUCK_MS - 1000)], now)).toBe(
      "stuck"
    );
    expect(deliveryState([lost(DELIVERY_GIVEN_UP_STUCK_MS)], now)).toBe(
      "on_time"
    );
  });

  it("known trouble beats unknown", () => {
    const unread: DeliveryLane = { lane: "incoming", read: false };
    expect(deliveryState([at(DELIVERY_LATE_SECONDS), unread])).toBe("late");
    expect(deliveryState([at(0), unread])).toBe("unknown");
  });
});
