/**
 * REAL-POSTGRES (PGlite) test for migration 0372 and the two state machines
 * it backs (pipeline-health W1):
 *  - the migration and the baseline create both tables with EVERY column the
 *    drizzle schema declares, idempotently;
 *  - inbound deliveries: a sender's delivery id is stored ONCE per
 *    subscription (a redelivery returns the first row); a claim is a lease;
 *    an incomplete settle keeps progress and backs off, and the sweeper lists
 *    the row only once the backoff lapses; a complete settle is never claimed
 *    again; retention drops only delivered rows;
 *  - observation keys: one claim per fact, a second copy sees the first
 *    event; a claim with no event older than the lease is taken over (a
 *    writer that died).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  inboundDeliveries,
  observationKeyCopies,
  observationKeys,
} from "./schema/inbound-deliveries.js";
import {
  recordInboundDelivery,
  claimInboundDelivery,
  settleInboundDelivery,
  listDueInboundDeliveries,
  pruneInboundDeliveries,
} from "./services/inbound-delivery-outbox.js";
import {
  claimObservationKey,
  findObservationCopy,
  recordObservationCopy,
  settleObservationKey,
  lockLegacyObservationKey,
  supersedeObservationKey,
} from "./services/observation-keys.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0372 = readFileSync(
  resolve(
    HERE,
    "../migrations/0372_inbound_deliveries_and_observation_keys.sql"
  ),
  "utf8"
);
// 0500 changes the same table (a door with no inbound source): applied after
// 0372 here, so the columns check below compares with today's drizzle schema.
// Its own behaviour is pinned in migrations-0500.pglite.test.ts.
const M0500 = readFileSync(
  resolve(HERE, "../migrations/0500_inbound_deliveries_source.sql"),
  "utf8"
);
// 0555 adds the claim's trust and principal to the same table.
const M0555 = readFileSync(
  resolve(HERE, "../migrations/0555_observation_key_trust.sql"),
  "utf8"
);
// 0577 adds `arrival` to the same table (and `service` to the stub below).
const M0577 = readFileSync(
  resolve(HERE, "../migrations/0577_inbound_source_service.sql"),
  "utf8"
);
const BASELINE = readFileSync(
  resolve(HERE, "../migrations/0000_baseline_schema.sql"),
  "utf8"
);

const SUB = "11111111-1111-4111-8111-111111111111";
const SUB2 = "22222222-2222-4222-8222-222222222222";
const EVENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let pg: PGlite;
let db: any;

beforeAll(async () => {
  pg = new PGlite();
  // The one table 0372 references; its own columns are not under test here.
  await pg.exec(`CREATE TABLE "webhook_subscriptions" ("id" uuid PRIMARY KEY)`);
  await pg.exec(
    `INSERT INTO "webhook_subscriptions" ("id") VALUES ('${SUB}'), ('${SUB2}')`
  );
  await pg.exec(M0372);
  await pg.exec(M0372);
  await pg.exec(M0500);
  await pg.exec(M0577);
  // A row of 0372 to 0554, written before 0555 ran.
  await pg.exec(
    `INSERT INTO "observation_keys" ("key", "event_id") VALUES ('k-pre-0555', '${EVENT_A}')`
  );
  await pg.exec(M0555);
  await pg.exec(M0555);
  db = drizzle(pg);
}, 60_000);
afterAll(async () => pg?.close());

async function columnsOf(table: string): Promise<string[]> {
  const r = await pg.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}'`
  );
  return r.rows.map((x) => x.column_name).sort();
}

describe("migration 0372", () => {
  it("creates every declared column of both tables, idempotently", async () => {
    const inbound = getTableConfig(inboundDeliveries).columns.map(
      (c) => c.name
    );
    const keys = getTableConfig(observationKeys).columns.map((c) => c.name);
    expect(inbound.length).toBeGreaterThanOrEqual(13);
    // 0372's three, and 0555's trust, two principal columns and `legacy_key`.
    expect(keys.length).toBe(7);
    expect(await columnsOf("inbound_deliveries")).toEqual([...inbound].sort());
    expect(await columnsOf("observation_keys")).toEqual([...keys].sort());
  });

  it("the baseline carries the same tables and indexes", () => {
    const body = M0372.slice(M0372.indexOf("CREATE TABLE"));
    expect(body.length).toBeGreaterThan(500);
    expect(BASELINE).toContain(body.trim());
  });
});

async function store(deliveryId: string | null, sub = SUB) {
  return recordInboundDelivery(db, {
    subscriptionId: sub,
    userId: "owner-1",
    workspaceId: null,
    deliveryId,
    event: "pull_request",
    payload: { n: 1 },
  });
}

async function lapse(id: string) {
  await pg.exec(
    `UPDATE "inbound_deliveries" SET "claimed_until" = now() - interval '1 second', "received_at" = now() - interval '1 hour' WHERE "id" = '${id}'`
  );
}

describe("inbound delivery outbox", () => {
  it("a redelivered id is stored once per subscription; no id is never deduped", async () => {
    const first = await store("gh-1");
    const again = await store("gh-1");
    expect(first.duplicate).toBe(false);
    expect(again).toEqual({ id: first.id, duplicate: true });

    const otherSub = await store("gh-1", SUB2);
    expect(otherSub.duplicate).toBe(false);
    expect(otherSub.id).not.toBe(first.id);

    const a = await store(null);
    const b = await store(null);
    expect(a.duplicate || b.duplicate).toBe(false);
    expect(a.id).not.toBe(b.id);
  });

  it("claim is a lease; incomplete backs off and keeps progress; complete is final", async () => {
    const { id } = await store("gh-lease");
    const held = await claimInboundDelivery(db, id);
    expect(held?.attempts).toBe(1);
    expect(await claimInboundDelivery(db, id)).toBeNull(); // leased

    await settleInboundDelivery(db, id, {
      delivered: ["webhook-delivery"],
      complete: false,
      error: "automation-trigger-match",
    });
    // Backing off: not due, not claimable.
    await pg.exec(
      `UPDATE "inbound_deliveries" SET "received_at" = now() - interval '1 hour' WHERE "id" = '${id}'`
    );
    expect(await listDueInboundDeliveries(db)).not.toContain(id);

    await lapse(id);
    expect(await listDueInboundDeliveries(db)).toContain(id);
    const retry = await claimInboundDelivery(db, id);
    expect(retry?.delivered).toEqual(["webhook-delivery"]);
    expect(retry?.lastError).toBe("automation-trigger-match");
    expect(retry?.attempts).toBe(2);

    await settleInboundDelivery(db, id, {
      delivered: ["webhook-delivery", "automation-trigger-match"],
      complete: true,
    });
    await lapse(id);
    expect(await listDueInboundDeliveries(db)).not.toContain(id);
    expect(await claimInboundDelivery(db, id)).toBeNull();
  });

  it("the sweeper leaves a fresh row to the door's inline attempt", async () => {
    const { id } = await store("gh-fresh");
    expect(await listDueInboundDeliveries(db)).not.toContain(id);
  });

  it("retention drops old delivered rows, never an owed one", async () => {
    const done = await store("gh-old-done");
    const owed = await store("gh-old-owed");
    await settleInboundDelivery(db, done.id, { delivered: [], complete: true });
    await pg.exec(
      `UPDATE "inbound_deliveries" SET "dispatched_at" = now() - interval '30 days', "received_at" = now() - interval '30 days' WHERE "id" = '${done.id}'`
    );
    await pg.exec(
      `UPDATE "inbound_deliveries" SET "received_at" = now() - interval '30 days' WHERE "id" = '${owed.id}'`
    );
    expect(await pruneInboundDeliveries(db)).toBe(1);
    const left = await pg.query<{ id: string }>(
      `SELECT "id" FROM "inbound_deliveries" WHERE "id" IN ('${done.id}', '${owed.id}')`
    );
    expect(left.rows.map((r) => r.id)).toEqual([owed.id]);
  });
});

describe("observation keys", () => {
  it("one claim per fact; a second copy sees the first event", async () => {
    expect(await claimObservationKey(db, "dev.pr_merged:a/b#1")).toEqual({
      owned: true,
    });
    // In flight: the second copy is told so, not handed ownership.
    expect(await claimObservationKey(db, "dev.pr_merged:a/b#1")).toEqual({
      owned: false,
      eventId: null,
    });
    await settleObservationKey(db, "dev.pr_merged:a/b#1", EVENT_A);
    expect(await claimObservationKey(db, "dev.pr_merged:a/b#1")).toEqual({
      owned: false,
      eventId: EVENT_A,
    });
  });

  it("an abandoned claim (no event past the lease) is taken over; a recorded one never is", async () => {
    await claimObservationKey(db, "k-dead");
    await claimObservationKey(db, "k-done");
    await settleObservationKey(db, "k-done", EVENT_A);
    await pg.exec(
      `UPDATE "observation_keys" SET "claimed_at" = now() - interval '1 hour' WHERE "key" IN ('k-dead', 'k-done')`
    );
    expect(await claimObservationKey(db, "k-dead")).toEqual({ owned: true });
    expect(await claimObservationKey(db, "k-done")).toEqual({
      owned: false,
      eventId: EVENT_A,
    });
  });
});

describe("migration 0555 and the claim's trust", () => {
  const ME = { userId: "u-1", agentUserId: null };
  const AGENT = { userId: "u-1", agentUserId: "agent-1" };

  it("creates every declared column of the copies table, idempotently; an old row is `keyed` with no principal", async () => {
    const cols = getTableConfig(observationKeyCopies).columns.map(
      (c) => c.name
    );
    expect(await columnsOf("observation_key_copies")).toEqual([...cols].sort());
    await pg.exec(
      `INSERT INTO "observation_keys" ("key", "event_id") VALUES ('k-old', '${EVENT_A}')`
    );
    const r = await pg.query<Record<string, unknown>>(
      `SELECT "trust", "principal_user_id" FROM "observation_keys" WHERE "key" = 'k-old'`
    );
    expect(r.rows[0]).toEqual({ trust: "keyed", principal_user_id: null });
  });

  it("`legacy_key` is TRUE for a row that existed before 0555 (and a re-run keeps it), FALSE for every row a writer makes after; the lookup locks only the first", async () => {
    const flag = async (key: string) =>
      (
        await pg.query<{ legacy_key: boolean }>(
          `SELECT "legacy_key" FROM "observation_keys" WHERE "key" = '${key}'`
        )
      ).rows[0]!.legacy_key;
    expect(await flag("k-pre-0555")).toBe(true);
    await claimObservationKey(db, "k-post-0555", {
      trust: "keyed",
      principal: ME,
    });
    expect(await flag("k-post-0555")).toBe(false);
    expect(await lockLegacyObservationKey(db, "k-pre-0555")).toBe(true);
    expect(await lockLegacyObservationKey(db, "k-post-0555")).toBe(false);
    expect(await lockLegacyObservationKey(db, "k-nowhere")).toBe(false);
    // A supersede of a legacy row keeps it legacy.
    await supersedeObservationKey(db, "k-pre-0555", EVENT_A, {
      trust: "system",
      principal: ME,
    });
    expect(await flag("k-pre-0555")).toBe(true);
  });

  it("a weaker claim, then a stronger one: the stronger takes the key (supersedable, then replaced)", async () => {
    const k = "t-weak-first";
    expect(
      await claimObservationKey(db, k, { trust: "asserted", principal: ME })
    ).toEqual({ owned: true });
    await settleObservationKey(db, k, EVENT_A);
    const strong = { trust: "keyed" as const, principal: AGENT };
    expect(await claimObservationKey(db, k, strong)).toEqual({
      owned: false,
      eventId: EVENT_A,
      holder: {
        trust: "asserted",
        principalUserId: "u-1",
        principalAgentUserId: null,
        claimedAt: expect.any(Date),
      },
      supersedable: true,
    });
    const EVENT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    expect(await supersedeObservationKey(db, k, EVENT_B, strong)).toBe(true);
    const r = await pg.query<Record<string, unknown>>(
      `SELECT "event_id", "trust", "principal_agent_user_id" FROM "observation_keys" WHERE "key" = '${k}'`
    );
    expect(r.rows[0]).toEqual({
      event_id: EVENT_B,
      trust: "keyed",
      principal_agent_user_id: "agent-1",
    });
    // The replaced claim is not replaceable again by an equal one.
    expect(await claimObservationKey(db, k, strong)).toMatchObject({
      owned: false,
      supersedable: false,
    });
    expect(await supersedeObservationKey(db, k, EVENT_A, strong)).toBe(false);
  });

  it("a stronger claim, then a weaker one: not supersedable, and a compare-and-set refuses it", async () => {
    const k = "t-strong-first";
    await claimObservationKey(db, k, { trust: "keyed", principal: AGENT });
    await settleObservationKey(db, k, EVENT_A);
    const weak = { trust: "asserted" as const, principal: ME };
    expect(await claimObservationKey(db, k, weak)).toMatchObject({
      owned: false,
      supersedable: false,
    });
    expect(await supersedeObservationKey(db, k, EVENT_A, weak)).toBe(false);
  });

  it("a claim still in flight is never superseded (no event to replace)", async () => {
    const k = "t-in-flight";
    await claimObservationKey(db, k, { trust: "asserted", principal: ME });
    expect(
      await claimObservationKey(db, k, { trust: "system", principal: AGENT })
    ).toMatchObject({ owned: false, eventId: null, supersedable: false });
  });

  it("a copy is kept once per principal, never twice", async () => {
    const k = "t-copies";
    expect(await findObservationCopy(db, k, AGENT)).toBeNull();
    const copy = { eventId: EVENT_A, principal: AGENT, trust: "keyed" };
    expect(await recordObservationCopy(db, k, copy)).toBe(true);
    expect(await recordObservationCopy(db, k, copy)).toBe(false);
    expect(await findObservationCopy(db, k, AGENT)).toEqual({
      eventId: EVENT_A,
    });
    // Another principal of the same person is another copy.
    expect(await findObservationCopy(db, k, ME)).toBeNull();
    expect(await recordObservationCopy(db, k, { ...copy, principal: ME })).toBe(
      true
    );
    // The unique index is the backstop under the check.
    await expect(
      pg.exec(
        `INSERT INTO "observation_key_copies" ("key","user_id","agent_user_id","trust") VALUES ('${k}','u-1','agent-1','keyed')`
      )
    ).rejects.toThrow();
  });
});
