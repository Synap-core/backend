/**
 * COMPUTED FIELDS (0620) through the real doors, on PGlite: the REAL 0620
 * migration (its functions, its triggers), tables built from the drizzle
 * schema, and every write through `EntityRepository` (the floor every entity
 * door reaches: tRPC, Hub, MCP, imports) and `PropertyDefRepository` (the
 * define door). The first real use: an invoice's `balance` =
 * amount − received − ISSUED credit notes − holdback until its release, and
 * `amount-paid` = the sum of its received payments.
 *
 * Each case names the wrong rule it rules out, and carries its control:
 *  - a payment added leaving the balance as it was (no recompute on a linked
 *    write), or a payment moved leaving its old invoice counted;
 *  - a DRAFT credit note counted (the `where` filter ignored); control: the
 *    same note once sent counts;
 *  - the holdback ignored, or subtracted for good; control: a release date in
 *    the past stops it, one in the future keeps it and leaves a timer;
 *  - a person's write to `balance` stored; control: re-sending the stored
 *    value and writing `amount` pass, and `balance` follows `amount`;
 *  - a cycle declared; control: the same pair without the loop is accepted;
 *  - 500 payments in one transaction recomputing the invoice 500 times;
 *  - a sum over a payment in another currency giving a number;
 *  - a field BECOMING computed dropping the values records held.
 * Not covered here: the tRPC update door's own preflight (the same function,
 * called before the gate) and the hidden-field mask (the rule is pure,
 * `@synap-core/types/derived` `hiddenWithDerived`; the mask itself is not on
 * main yet).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { eq } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import {
  ddlFor,
  makeLifecyclePglite,
} from "../services/lifecycle/__tests__/lifecycle-pglite.js";
import { EntityRepository } from "../repositories/entity-repository.js";
import { PropertyDefRepository } from "../repositories/property-def-repository.js";
import { PropertyValueType } from "../schema/property-defs.js";
import * as schema from "../schema/index.js";
import {
  DerivedDeclarationError,
  DerivedFieldWriteError,
  healDerivedFields,
} from "./derived-fields.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (name: string) =>
  readFileSync(resolve(HERE, `../../migrations/${name}`), "utf8");

let h: Awaited<ReturnType<typeof makeLifecyclePglite>>;
let db: any;
const events = { append: async () => ({ id: "ev" }) } as never;
const U = "u1";
let entitiesRepo: EntityRepository;
let defs: PropertyDefRepository;
let invoiceKind: string;
let paymentKind: string;

async function kind(slug: string): Promise<string> {
  const [p] = await db
    .insert(schema.profiles)
    .values({ slug, displayName: slug, profileKind: "kind", scope: "system" })
    .returning();
  return p.id as string;
}

async function field(
  profileId: string,
  slug: string,
  valueType: PropertyValueType,
  derived?: unknown
) {
  const def = await defs.create({ slug, valueType, profileId, derived });
  await db
    .insert(schema.profileProperties)
    .values({ profileId, propertyDefId: def.id });
  return def;
}

const create = async (
  profileSlug: string,
  properties: Record<string, unknown>
) =>
  (await entitiesRepo.create(
    { profileSlug, title: profileSlug, properties, skipEvent: true } as never,
    U
  )) as { id: string; properties: Record<string, unknown> };

const read = async (id: string) => {
  const [row] = await db
    .select({ properties: schema.entities.properties })
    .from(schema.entities)
    .where(eq(schema.entities.id, id));
  return row.properties as Record<string, unknown>;
};

const update = (id: string, properties: Record<string, unknown>) =>
  entitiesRepo.update(id, { properties, skipEvent: true } as never, U);

beforeAll(async () => {
  h = await makeLifecyclePglite();
  db = h.db;
  for (const t of [schema.entityPropertyIndex, schema.derivedRecompute])
    await h.pg.exec(ddlFor(t as unknown as PgTable));
  // 0479 holds the date reader 0620 uses (`synap_try_timestamptz`).
  await h.pg.exec(migration("0479_property_index_by_database.sql"));
  await h.pg.exec(migration("0620_computed_fields.sql"));
  entitiesRepo = new EntityRepository(db, events);
  defs = new PropertyDefRepository(db);

  invoiceKind = await kind("invoice");
  paymentKind = await kind("payment");
  for (const s of ["amount", "holdback"])
    await field(invoiceKind, s, PropertyValueType.NUMBER);
  for (const s of ["currency", "status", "invoice-type", "corrects-invoice"])
    await field(invoiceKind, s, PropertyValueType.STRING);
  await field(invoiceKind, "holdback-released", PropertyValueType.DATE);
  await field(invoiceKind, "amount-paid-noted", PropertyValueType.NUMBER);
  for (const s of ["payment-invoice", "payment-status", "payment-currency"])
    await field(paymentKind, s, PropertyValueType.STRING);
  await field(paymentKind, "payment-amount", PropertyValueType.NUMBER);

  await field(invoiceKind, "amount-paid", PropertyValueType.NUMBER, {
    op: "sum",
    kind: "payment",
    link: "payment-invoice",
    field: "payment-amount",
    where: { "payment-status": ["received", null] },
    currency: { field: "currency", from: "payment-currency" },
  });
  await field(invoiceKind, "credits", PropertyValueType.NUMBER, {
    op: "sum",
    kind: "invoice",
    link: "corrects-invoice",
    field: "amount",
    where: {
      "invoice-type": ["credit-note"],
      status: ["sent", "partially-paid", "paid", "overdue"],
    },
  });
  // Received = the larger of the payments and the legacy noted amount.
  await field(invoiceKind, "received", PropertyValueType.NUMBER, {
    op: "greatest",
    of: ["amount-paid", "amount-paid-noted"],
  });
  await field(invoiceKind, "balance", PropertyValueType.NUMBER, {
    op: "subtract",
    from: "amount",
    minus: [
      "received",
      "credits",
      { field: "holdback", until: "holdback-released" },
    ],
  });
}, 120_000);
afterAll(async () => h?.pg.close());

describe("an invoice's balance, kept by the pod", () => {
  it("a payment added updates the balance; one moved updates both invoices", async () => {
    const a = await create("invoice", { amount: 1000, currency: "EUR" });
    expect(a.properties.balance).toBe(1000);
    const p = await create("payment", {
      "payment-invoice": a.id,
      "payment-amount": 300,
      "payment-status": "received",
    });
    expect((await read(a.id)).balance).toBe(700);
    expect((await read(a.id))["amount-paid"]).toBe(300);

    // an expected payment is not received: not counted
    await create("payment", {
      "payment-invoice": a.id,
      "payment-amount": 50,
      "payment-status": "expected",
    });
    expect((await read(a.id)).balance).toBe(700);

    const b = await create("invoice", { amount: 500, currency: "EUR" });
    await update(p.id, { "payment-invoice": b.id });
    expect((await read(a.id)).balance).toBe(1000);
    expect((await read(b.id)).balance).toBe(200);
  });

  it("a draft credit note does not count; once sent it does", async () => {
    const inv = await create("invoice", { amount: 1000 });
    const note = await create("invoice", {
      amount: 200,
      "invoice-type": "credit-note",
      status: "draft",
      "corrects-invoice": inv.id,
    });
    expect((await read(inv.id)).balance).toBe(1000);
    await update(note.id, { status: "sent" });
    expect((await read(inv.id)).balance).toBe(800);
    // a void note leaves the sum again
    await update(note.id, { status: "void" });
    expect((await read(inv.id)).balance).toBe(1000);
  });

  it("the holdback is subtracted until its release date", async () => {
    const inv = await create("invoice", { amount: 1000, holdback: 50 });
    expect((await read(inv.id)).balance).toBe(950);

    await update(inv.id, { "holdback-released": "2099-01-01" });
    expect((await read(inv.id)).balance).toBe(950);
    const [timer] = (
      await h.pg.query<{ due_at: Date; at_commit: boolean }>(
        `select due_at, at_commit from derived_recompute where entity_id = $1`,
        [inv.id]
      )
    ).rows;
    expect(timer.at_commit).toBe(false);
    expect(new Date(timer.due_at).toISOString()).toBe(
      "2099-01-01T00:00:00.000Z"
    );

    await update(inv.id, { "holdback-released": "2020-01-01" });
    expect((await read(inv.id)).balance).toBe(1000);
  });

  it("a person's write to balance is refused; re-sending it and writing amount pass", async () => {
    const inv = await create("invoice", { amount: 1000 });
    await expect(update(inv.id, { balance: 1 })).rejects.toBeInstanceOf(
      DerivedFieldWriteError
    );
    await expect(update(inv.id, { balance: 1 })).rejects.toThrow(
      /computed by the pod/
    );
    await expect(
      entitiesRepo.update(
        inv.id,
        { deleteProperties: ["balance"], skipEvent: true } as never,
        U
      )
    ).rejects.toBeInstanceOf(DerivedFieldWriteError);
    await expect(
      create("invoice", { amount: 10, "amount-paid": 10 })
    ).rejects.toBeInstanceOf(DerivedFieldWriteError);
    // controls
    await update(inv.id, { balance: 1000, amount: 1200 });
    expect((await read(inv.id)).balance).toBe(1200);
  });

  it("a write around the door is overwritten by the computed value", async () => {
    const inv = await create("invoice", { amount: 400 });
    await h.pg.query(
      `update entities set properties = properties || '{"balance": 1}' where id = $1`,
      [inv.id]
    );
    expect((await read(inv.id)).balance).toBe(400);
  });

  it("a sum over a payment in another currency gives no number", async () => {
    const inv = await create("invoice", { amount: 1000, currency: "EUR" });
    await create("payment", {
      "payment-invoice": inv.id,
      "payment-amount": 100,
      "payment-currency": "EUR",
    });
    expect((await read(inv.id)).balance).toBe(900);
    await create("payment", {
      "payment-invoice": inv.id,
      "payment-amount": 100,
      "payment-currency": "USD",
    });
    const after = await read(inv.id);
    expect(after).not.toHaveProperty("amount-paid");
    expect(after).not.toHaveProperty("balance");
  });

  it("500 payments in one transaction recompute the invoice once", async () => {
    const inv = await create("invoice", { amount: 100000 });
    await h.pg.exec(`
      create table if not exists recompute_count (id uuid, n int);
      create or replace function count_recompute() returns trigger language plpgsql as $$
      begin
        update recompute_count set n = n + 1 where id = NEW.id;
        return null;
      end $$;
      drop trigger if exists zz_count_recompute on entities;
      create trigger zz_count_recompute after update on entities
        for each row execute function count_recompute();
    `);
    await h.pg.query(`insert into recompute_count values ($1, 0)`, [inv.id]);
    await h.pg.transaction(async (tx) => {
      for (let i = 0; i < 500; i++)
        await tx.query(
          `insert into entities (user_id, type, profile_id, properties) values ($1, 'payment', $2, $3)`,
          [
            U,
            paymentKind,
            JSON.stringify({ "payment-invoice": inv.id, "payment-amount": 1 }),
          ]
        );
    });
    expect((await read(inv.id))["amount-paid"]).toBe(500);
    const [{ n }] = (
      await h.pg.query<{ n: number }>(
        `select n from recompute_count where id = $1`,
        [inv.id]
      )
    ).rows;
    expect(n).toBe(1);
    await h.pg.exec(`drop trigger zz_count_recompute on entities`);
  });
});

describe("the define door", () => {
  it("a cycle is refused; the same pair without the loop is accepted", async () => {
    const deal = await kind("deal");
    await field(deal, "x", PropertyValueType.NUMBER);
    await field(deal, "a", PropertyValueType.NUMBER, { op: "add", of: ["x"] });
    const b = await field(deal, "b", PropertyValueType.NUMBER, {
      op: "add",
      of: ["a"],
    });
    expect(b.derived).toEqual({ op: "add", of: ["a"] });
    const a = await defs.getBySlug("a", deal, null);
    await expect(
      defs.update(a!.id, { derived: { op: "add", of: ["b", "x"] } })
    ).rejects.toBeInstanceOf(DerivedDeclarationError);
    await expect(
      defs.create({
        slug: "c",
        valueType: PropertyValueType.NUMBER,
        profileId: deal,
        derived: { op: "add", of: ["c"] },
      })
    ).rejects.toThrow(/reads itself/);
    await expect(
      defs.create({
        slug: "d",
        valueType: PropertyValueType.NUMBER,
        profileId: deal,
        derived: { op: "formula", expr: "x * 2" },
      })
    ).rejects.toBeInstanceOf(DerivedDeclarationError);
  });

  it("a field that BECOMES computed keeps the values records held, then the heal job recomputes", async () => {
    const bill = await kind("bill");
    await field(bill, "paid-noted", PropertyValueType.NUMBER);
    const paid = await field(bill, "paid", PropertyValueType.NUMBER);
    const rec = await create("bill", { paid: 70 });
    const other = await create("bill", {});
    for (const id of [rec.id, other.id])
      await create("payment", {
        "payment-invoice": id,
        "payment-amount": 20,
      });
    expect((await read(rec.id)).paid).toBe(70);

    await defs.update(paid.id, {
      derived: {
        op: "sum",
        kind: "payment",
        link: "payment-invoice",
        field: "payment-amount",
        keepPrevious: "paid-noted",
      },
    });
    // The value it held is kept; a record with nothing to keep waits for the
    // heal job (never recomputed inside the define's transaction).
    expect((await read(rec.id))["paid-noted"]).toBe(70);
    expect(await read(other.id)).not.toHaveProperty("paid");
    expect(await healDerivedFields(db, 500)).toBeGreaterThanOrEqual(2);
    expect((await read(other.id)).paid).toBe(20);
    expect((await read(rec.id)).paid).toBe(20);
    expect((await read(rec.id))["paid-noted"]).toBe(70);
  });
});
