/**
 * REAL-POSTGRES (PGlite) test for migration 0502, the event outbox
 * (durable-events plan 0cd0e3bc, E2), and its store on the one outbox engine:
 *  - idempotent, mirrored in the baseline, its columns in the coherence list;
 *  - a producer's dedupe key is owed once (the first row comes back);
 *  - claim is a lease; an incomplete settle backs off and keeps progress;
 *  - THE LEASE: a settle lands only while its caller still holds the claim
 *    (its `attempts`): a stale dispatcher can neither null a later settle's
 *    `emitted_at` nor drop what it `delivered`;
 *  - ORDER PER SUBJECT: a later fact of a subject is neither claimed nor
 *    listed while an earlier one is owed; another subject is not held back;
 *  - PARKING: the 12th failed try parks the row: never claimed or listed
 *    again, no longer holding its subject back, counted;
 *  - prune drops delivered rows past retention, never an owed or parked one;
 *  - SIGNAL FOLD (W-b, plan E2): a minute's later signals fold into ONE
 *    trailing row held to the minute's end with the latest payload; a fold
 *    after that row was claimed or delivered changes nothing.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  claimOwedEvent,
  countParkedEvents,
  foldEventOutboxSignal,
  EVENT_OUTBOX_MAX_ATTEMPTS,
  insertEventOutbox,
  listDueOwedEvents,
  orderOwedEvents,
  pruneOwedEvents,
  settleOwedEvent,
  type EventOutboxInsert,
} from "./services/event-outbox.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0502 = read("0502_event_outbox.sql");
const BASELINE = read("0000_baseline_schema.sql");

let pg: PGlite;
let db: any;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(M0502);
  await pg.exec(M0502);
  db = drizzle(pg);
}, 60_000);
afterAll(async () => pg?.close());
beforeEach(async () => {
  await pg.exec(`DELETE FROM "event_outbox"`);
});

function fact(
  subject: string,
  over: Partial<EventOutboxInsert> = {}
): EventOutboxInsert {
  return {
    id: randomUUID(),
    type: "focus_session.closed.completed",
    subjectKey: `focus_session:${subject}`,
    payload: {
      subjectType: "focus_session",
      subjectId: subject,
      action: "closed",
      data: { status: "closed" },
      delivery: "shadow",
    },
    userId: "person-1",
    workspaceId: null,
    cause: null,
    dedupeKey: null,
    createdAt: new Date(),
    ...over,
  };
}

/** Age every row past the sweep grace. */
const ageAll = () =>
  pg.exec(
    `UPDATE "event_outbox" SET "created_at" = now() - interval '5 minutes'`
  );
/** Lift every backoff. */
const lapse = () =>
  pg.exec(
    `UPDATE "event_outbox" SET "claimed_until" = now() - interval '1 second'`
  );

/** The row's current claim (its `attempts`), as the last claim returned it. */
async function claimOf(id: string): Promise<{ attempts: number }> {
  const r = await pg.query<{ attempts: number }>(
    `SELECT "attempts" FROM "event_outbox" WHERE "id" = $1`,
    [id]
  );
  return { attempts: r.rows[0].attempts };
}
const done = async (id: string) =>
  settleOwedEvent(
    db,
    id,
    { eventId: id, delivered: ["x"], complete: true },
    await claimOf(id)
  );
const fail = async (id: string) =>
  settleOwedEvent(
    db,
    id,
    {
      eventId: null,
      delivered: [],
      complete: false,
      error: "queue unavailable",
    },
    await claimOf(id)
  );

describe("migration 0502", () => {
  it("is mirrored in the baseline", () => {
    const body = M0502.slice(M0502.indexOf("CREATE TABLE"));
    expect(body.length).toBeGreaterThan(500);
    expect(BASELINE).toContain(body.trim());
  });

  it("its load-bearing columns are in the coherence list", () => {
    const listed = REQUIRED_COLUMNS.filter((c) => c.table === "event_outbox");
    expect(listed.map((c) => c.column).sort()).toEqual([
      "claimed_until",
      "delivered",
      "parked_at",
      "subject_key",
    ]);
    for (const c of listed) expect(c.addedBy).toBe("0502_event_outbox.sql");
  });
});

describe("owe", () => {
  it("rows come back with their id and owed time, in owe order", async () => {
    const a = fact("s1");
    const b = fact("s1");
    const out = await insertEventOutbox(db, [a, b]);
    expect(out.map((o) => [o.id, o.duplicate])).toEqual([
      [a.id, false],
      [b.id, false],
    ]);
    expect(await orderOwedEvents(db, [b.id, a.id])).toEqual([a.id, b.id]);
  });

  it("a dedupe key is owed once: the first row comes back", async () => {
    const first = fact("s1", { dedupeKey: "ci:run:42" });
    const again = fact("s1", { dedupeKey: "ci:run:42" });
    await insertEventOutbox(db, [first]);
    const [second] = await insertEventOutbox(db, [again]);
    expect(second).toMatchObject({ id: first.id, duplicate: true });
    const n = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "event_outbox"`
    );
    expect(n.rows[0].n).toBe(1);
  });
});

describe("claim and settle", () => {
  it("a lease, then a backoff that keeps progress, then done for good", async () => {
    const f = fact("s1");
    await insertEventOutbox(db, [f]);
    const held = await claimOwedEvent(db, f.id);
    expect(held).toMatchObject({ id: f.id, attempts: 1 });
    expect(await claimOwedEvent(db, f.id)).toBeNull(); // leased

    await settleOwedEvent(
      db,
      f.id,
      {
        eventId: f.id,
        delivered: ["automation-trigger-match"],
        complete: false,
        error: "webhook-delivery",
      },
      held!
    );
    await ageAll();
    expect(await listDueOwedEvents(db)).not.toContain(f.id); // backing off
    await lapse();
    expect(await listDueOwedEvents(db)).toEqual([f.id]);
    const retry = await claimOwedEvent(db, f.id);
    expect(retry).toMatchObject({
      attempts: 2,
      eventId: f.id,
      delivered: ["automation-trigger-match"],
      lastError: "webhook-delivery",
    });

    await done(f.id);
    expect(await claimOwedEvent(db, f.id)).toBeNull();
    await lapse();
    expect(await listDueOwedEvents(db)).toEqual([]);
  });

  it("THE LEASE: a dispatcher whose lease a later claim took settles nothing", async () => {
    const f = fact("s1");
    await insertEventOutbox(db, [f]);
    const stale = await claimOwedEvent(db, f.id); // attempts 1
    expect(stale).toMatchObject({ attempts: 1 });
    // Its fan-out outlived the lease: the sweep claims the row again,
    // delivers everything and settles.
    await lapse();
    const later = await claimOwedEvent(db, f.id); // attempts 2
    expect(later).toMatchObject({ attempts: 2 });
    expect(
      await settleOwedEvent(
        db,
        f.id,
        {
          eventId: f.id,
          delivered: ["automation-trigger-match", "webhook-delivery"],
          complete: true,
        },
        later!
      )
    ).toEqual({ parked: false, settled: true });

    // The stale dispatcher's incomplete settle lands NOWHERE: the row stays
    // delivered, its progress whole.
    expect(
      await settleOwedEvent(
        db,
        f.id,
        {
          eventId: null,
          delivered: [],
          complete: false,
          error: "webhook-delivery",
        },
        stale!
      )
    ).toEqual({ parked: false, settled: false });
    const r = await pg.query<{
      emitted: boolean;
      delivered: string[];
      event_id: string | null;
      last_error: string | null;
      claimed_until: Date | null;
    }>(
      `SELECT "emitted_at" IS NOT NULL AS emitted, "delivered", "event_id", "last_error", "claimed_until" FROM "event_outbox" WHERE "id" = $1`,
      [f.id]
    );
    expect(r.rows[0]).toEqual({
      emitted: true,
      delivered: ["automation-trigger-match", "webhook-delivery"],
      event_id: f.id,
      last_error: null,
      claimed_until: null,
    });
    await lapse();
    await ageAll();
    expect(await listDueOwedEvents(db)).toEqual([]);
  });

  it("THE LEASE: a stale settle cannot drop what the later attempt delivered", async () => {
    const f = fact("s1");
    await insertEventOutbox(db, [f]);
    const stale = await claimOwedEvent(db, f.id);
    await lapse();
    const later = await claimOwedEvent(db, f.id);
    await settleOwedEvent(
      db,
      f.id,
      {
        eventId: f.id,
        delivered: ["automation-trigger-match"],
        complete: false,
        error: "webhook-delivery",
      },
      later!
    );
    // The stale one "completes" with an emptier progress: refused.
    expect(
      await settleOwedEvent(
        db,
        f.id,
        { eventId: f.id, delivered: [], complete: true },
        stale!
      )
    ).toEqual({ parked: false, settled: false });
    const r = await pg.query<{ emitted: boolean; delivered: string[] }>(
      `SELECT "emitted_at" IS NOT NULL AS emitted, "delivered" FROM "event_outbox" WHERE "id" = $1`,
      [f.id]
    );
    expect(r.rows[0]).toEqual({
      emitted: false,
      delivered: ["automation-trigger-match"],
    });
  });

  it("THE LEASE: a lapsed lease nobody took is still the caller's", async () => {
    const f = fact("s1");
    await insertEventOutbox(db, [f]);
    const mine = await claimOwedEvent(db, f.id);
    await lapse();
    expect(
      await settleOwedEvent(
        db,
        f.id,
        { eventId: f.id, delivered: ["x"], complete: true },
        mine!
      )
    ).toEqual({ parked: false, settled: true });
  });

  it("a fresh row is left to the inline dispatch (sweep grace)", async () => {
    const f = fact("s1");
    await insertEventOutbox(db, [f]);
    expect(await listDueOwedEvents(db)).toEqual([]);
    await ageAll();
    expect(await listDueOwedEvents(db)).toEqual([f.id]);
  });
});

describe("order per subject", () => {
  it("a later fact waits for the earlier one; another subject does not", async () => {
    const first = fact("s1");
    const second = fact("s1");
    const other = fact("s2");
    await insertEventOutbox(db, [first, second, other]);

    // The later fact of s1 is not its subject's turn.
    expect(await claimOwedEvent(db, second.id)).toBeNull();
    await ageAll();
    const due = await listDueOwedEvents(db);
    expect(due).toContain(first.id);
    expect(due).toContain(other.id);
    expect(due).not.toContain(second.id);

    // Another subject is never held back.
    expect(await claimOwedEvent(db, other.id)).not.toBeNull();

    // The earlier one delivered: the later one's turn.
    await claimOwedEvent(db, first.id);
    await done(first.id);
    expect(await claimOwedEvent(db, second.id)).not.toBeNull();
  });
});

describe("parking", () => {
  it(`the ${EVENT_OUTBOX_MAX_ATTEMPTS}th failed try parks the row; it stops holding its subject back`, async () => {
    const poison = fact("s1");
    const next = fact("s1");
    await insertEventOutbox(db, [poison, next]);

    // Eleven tries failed already.
    await pg.query(
      `UPDATE "event_outbox" SET "attempts" = $1 WHERE "id" = $2`,
      [EVENT_OUTBOX_MAX_ATTEMPTS - 2, poison.id]
    );
    await claimOwedEvent(db, poison.id); // the 11th
    expect(await fail(poison.id)).toEqual({ parked: false, settled: true });
    await lapse();
    await claimOwedEvent(db, poison.id); // the 12th
    expect(await fail(poison.id)).toEqual({ parked: true, settled: true });

    await lapse();
    await ageAll();
    expect(await claimOwedEvent(db, poison.id)).toBeNull();
    expect(await listDueOwedEvents(db)).toEqual([next.id]);
    expect(await claimOwedEvent(db, next.id)).not.toBeNull();

    const parked = await countParkedEvents(db);
    expect(parked.parked).toBe(1);
    expect(parked.oldest).toBeInstanceOf(Date);
  });

  it("a last try that never settled is listed again and parked by the next failure", async () => {
    const stuck = fact("s1");
    const next = fact("s1");
    await insertEventOutbox(db, [stuck, next]);
    // Its 12th claim happened and the process died before the settle: the
    // lease lapsed, nothing was parked.
    await pg.query(
      `UPDATE "event_outbox" SET "attempts" = $1, "claimed_until" = now() - interval '1 second' WHERE "id" = $2`,
      [EVENT_OUTBOX_MAX_ATTEMPTS, stuck.id]
    );
    await ageAll();
    // Still listed (never left unlisted and unparked), and still first.
    expect(await listDueOwedEvents(db)).toEqual([stuck.id]);
    expect(await claimOwedEvent(db, stuck.id)).not.toBeNull();
    expect(await fail(stuck.id)).toEqual({ parked: true, settled: true });
    // Its subject moves on.
    await lapse();
    expect(await listDueOwedEvents(db)).toEqual([next.id]);
  });

  it("a delivered row is never parked, whatever its tries", async () => {
    const f = fact("s1");
    await insertEventOutbox(db, [f]);
    await pg.query(
      `UPDATE "event_outbox" SET "attempts" = $1 WHERE "id" = $2`,
      [EVENT_OUTBOX_MAX_ATTEMPTS + 3, f.id]
    );
    await claimOwedEvent(db, f.id);
    expect(await done(f.id)).toEqual({ parked: false, settled: true });
    expect((await countParkedEvents(db)).parked).toBe(0);
  });
});

describe("prune", () => {
  it("drops delivered rows past retention, never an owed or parked one", async () => {
    const old = fact("s1");
    const recent = fact("s2");
    const owed = fact("s3");
    const parked = fact("s4");
    await insertEventOutbox(db, [old, recent, owed, parked]);
    await pg.query(
      `UPDATE "event_outbox" SET "emitted_at" = now() - interval '8 days' WHERE "id" = $1`,
      [old.id]
    );
    await pg.query(
      `UPDATE "event_outbox" SET "emitted_at" = now() - interval '6 days' WHERE "id" = $1`,
      [recent.id]
    );
    await pg.query(
      `UPDATE "event_outbox" SET "parked_at" = now() - interval '30 days' WHERE "id" = $1`,
      [parked.id]
    );
    expect(await pruneOwedEvents(db)).toBe(1);
    const left = await pg.query<{ id: string }>(
      `SELECT "id" FROM "event_outbox" ORDER BY "seq"`
    );
    expect(left.rows.map((r) => r.id)).toEqual([recent.id, owed.id, parked.id]);
  });
});

describe("a projection signal folds into its minute's ONE trailing row (W-b)", () => {
  const KEY =
    "signal:connection_sync.progress.completed:conn-1:29400000:trailing";
  const signal = (counts: number) =>
    fact("conn-1", {
      type: "connection_sync.progress.completed",
      subjectKey: "signal:connection_sync:conn-1",
      payload: {
        subjectType: "connection_sync",
        subjectId: "conn-1",
        action: "progress",
        data: { counts },
        delivery: "signal",
      },
      dedupeKey: KEY,
    });
  const rows = async () =>
    (
      await pg.query<{
        id: string;
        payload: { data: { counts: number } };
        held: boolean;
      }>(
        `SELECT "id", "payload", "claimed_until" > now() AS "held" FROM "event_outbox" WHERE "dedupe_key" = $1`,
        [KEY]
      )
    ).rows;

  it("the first fold makes the row, held; later folds keep ONE row with the latest payload", async () => {
    const due = new Date(Date.now() + 60_000);
    const first = await foldEventOutboxSignal(
      db,
      { ...signal(2), dedupeKey: KEY },
      due
    );
    expect(first.duplicate).toBe(false);
    const second = await foldEventOutboxSignal(
      db,
      { ...signal(3), dedupeKey: KEY },
      due
    );
    expect(second).toMatchObject({ id: first.id, duplicate: true });
    const left = await rows();
    expect(left).toHaveLength(1);
    expect(left[0]!.payload.data.counts).toBe(3);
    expect(left[0]!.held).toBe(true);
    // Held: no claim (inline or sweep) before the minute's end.
    expect(await claimOwedEvent(db, first.id)).toBeNull();
  });

  it("once delivered, a late fold changes nothing", async () => {
    const due = new Date(Date.now() + 60_000);
    const first = await foldEventOutboxSignal(
      db,
      { ...signal(5), dedupeKey: KEY },
      due
    );
    await pg.exec(`UPDATE "event_outbox" SET "emitted_at" = now()`);
    const late = await foldEventOutboxSignal(
      db,
      { ...signal(9), dedupeKey: KEY },
      due
    );
    expect(late).toMatchObject({ id: first.id, duplicate: true });
    expect((await rows())[0]!.payload.data.counts).toBe(5);
  });

  it("once a dispatcher claimed it, a late fold cannot change what it delivers", async () => {
    const due = new Date(Date.now() + 60_000);
    const first = await foldEventOutboxSignal(
      db,
      { ...signal(5), dedupeKey: KEY },
      due
    );
    // The minute ended: the sweeper takes the row, with the payload it read.
    await lapse();
    const claim = await claimOwedEvent(db, first.id);
    expect(claim).not.toBeNull();
    const late = await foldEventOutboxSignal(
      db,
      { ...signal(9), dedupeKey: KEY },
      due
    );
    expect(late).toMatchObject({ id: first.id, duplicate: true });
    // The row still holds what the dispatcher delivers: settling it as
    // delivered never marks an unsent payload sent.
    expect((await rows())[0]!.payload.data.counts).toBe(5);
    expect(claim!.payload).toMatchObject({ data: { counts: 5 } });
  });
});
