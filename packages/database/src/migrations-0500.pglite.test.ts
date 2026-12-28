/**
 * REAL-POSTGRES (PGlite) test for migration 0500: `inbound_deliveries` also
 * holds the items of a door with no inbound source (decision E7/E8 of
 * the durable-events plan 0cd0e3bc).
 *  - idempotent, and mirrored in the baseline;
 *  - a row names its subscription OR its door, never both, never neither;
 *  - a door's delivery id is stored once per (door, person), and the
 *    subscription rows keep their own dedup untouched;
 *  - a door's row is claimed, settled and swept like any delivery.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  recordInboundDelivery,
  claimInboundDelivery,
  settleInboundDelivery,
} from "./services/inbound-delivery-outbox.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0372 = read("0372_inbound_deliveries_and_observation_keys.sql");
const M0500 = read("0500_inbound_deliveries_source.sql");
const M0577 = read("0577_inbound_source_service.sql");
const BASELINE = read("0000_baseline_schema.sql");

const SUB = "11111111-1111-4111-8111-111111111111";

let pg: PGlite;
let db: any;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`CREATE TABLE "webhook_subscriptions" ("id" uuid PRIMARY KEY)`);
  await pg.exec(`INSERT INTO "webhook_subscriptions" ("id") VALUES ('${SUB}')`);
  await pg.exec(M0372);
  await pg.exec(M0500);
  await pg.exec(M0500);
  await pg.exec(M0577);
  db = drizzle(pg);
}, 60_000);
afterAll(async () => pg?.close());

const fromDoor = (deliveryId: string | null, userId = "user-1") =>
  recordInboundDelivery(db, {
    source: "fireflies",
    userId,
    workspaceId: null,
    deliveryId,
    event: "transcript",
    payload: { externalId: deliveryId },
  });

describe("migration 0500", () => {
  it("is mirrored in the baseline", () => {
    const body = M0500.slice(M0500.indexOf("ALTER TABLE"));
    expect(body.length).toBeGreaterThan(200);
    expect(BASELINE).toContain(body.trim());
  });

  it("adds `source`, and the coherence list carries it", async () => {
    const r = await pg.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'inbound_deliveries' AND column_name IN ('source', 'subscription_id') ORDER BY column_name`
    );
    expect(r.rows).toEqual([
      { column_name: "source", is_nullable: "YES" },
      { column_name: "subscription_id", is_nullable: "YES" },
    ]);
    expect(REQUIRED_COLUMNS).toContainEqual({
      table: "inbound_deliveries",
      column: "source",
      addedBy: "0500_inbound_deliveries_source.sql",
    });
  });

  it("a row names its subscription or its door, exactly one", async () => {
    await expect(
      pg.exec(
        `INSERT INTO "inbound_deliveries" ("user_id", "payload") VALUES ('u', '{}')`
      )
    ).rejects.toThrow(/inbound_deliveries_origin_ck/);
    await expect(
      pg.exec(
        `INSERT INTO "inbound_deliveries" ("subscription_id", "source", "user_id", "payload") VALUES ('${SUB}', 'n8n', 'u', '{}')`
      )
    ).rejects.toThrow(/inbound_deliveries_origin_ck/);
  });
});

describe("a door's deliveries", () => {
  it("are stored once per (door, person) delivery id", async () => {
    const first = await fromDoor("gmail:me:m1");
    const again = await fromDoor("gmail:me:m1");
    const other = await fromDoor("gmail:me:m1", "user-2");
    expect(first.duplicate).toBe(false);
    expect(again).toEqual({ id: first.id, duplicate: true });
    expect(other.duplicate).toBe(false);
    expect(other.id).not.toBe(first.id);
  });

  it("leave the subscription rows' dedup as it was", async () => {
    const a = await recordInboundDelivery(db, {
      subscriptionId: SUB,
      userId: "user-1",
      workspaceId: null,
      deliveryId: "gmail:me:m1",
      payload: {},
    });
    const b = await recordInboundDelivery(db, {
      subscriptionId: SUB,
      userId: "user-1",
      workspaceId: null,
      deliveryId: "gmail:me:m1",
      payload: {},
    });
    expect(a.duplicate).toBe(false);
    expect(b).toEqual({ id: a.id, duplicate: true });
  });

  it("are claimed and settled like any delivery", async () => {
    const { id } = await fromDoor("gmail:me:m9");
    const row = await claimInboundDelivery(db, id);
    expect(row).toMatchObject({
      id,
      source: "fireflies",
      subscriptionId: null,
    });
    await settleInboundDelivery(db, id, { delivered: ["x"], complete: true });
    expect(await claimInboundDelivery(db, id)).toBeNull();
  });
});
