/**
 * An identity's sync and its `user.updated` commit together (PGlite, the real
 * owe). Stubbed: Kratos, and the delivery.
 *
 * NEGATIVE CONTROL: owe on `db` after the transaction and "leaves the row as
 * it was" fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  refuseOwe: false,
  name: "Ada",
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return {
    ...actual,
    oweEvent: async (...args: Parameters<typeof actual.oweEvent>) => {
      if (h.refuseOwe) throw new Error("outbox refused");
      return actual.oweEvent(...args);
    },
    dispatchOwed: async () => 1,
  };
});
vi.mock("@synap/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  kratosAdmin: {
    getIdentity: async ({ id }: { id: string }) => ({
      data: { id, traits: { email: "ada@example.test", name: h.name } },
    }),
  },
}));

import { eventOutbox, users } from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { syncUserFromKratos } from "./kratos-sync.js";

const ID = randomUUID();
const q = async <T>(sql: string) => (await h.client!.query<T>(sql)).rows;
const names = async () =>
  (await q<{ name: string }>(`select name from users`)).map((r) => r.name);

beforeAll(async () => {
  for (const t of [users, eventOutbox])
    await h.client!.exec(pgliteTableDdl(t as never));
}, 120_000);

beforeEach(async () => {
  h.refuseOwe = false;
  h.name = "Ada";
  await h.client!.exec(`delete from users; delete from event_outbox;`);
});

describe("syncUserFromKratos", () => {
  it("owes one user.updated with the row", async () => {
    await syncUserFromKratos(ID);
    expect(await names()).toEqual(["Ada"]);
    expect(
      await q(
        `select type, user_id, payload->>'delivery' as d from event_outbox`
      )
    ).toEqual([{ type: "user.updated.completed", user_id: ID, d: "full" }]);
  });

  it("a fact that cannot be owed throws and leaves the row as it was", async () => {
    await syncUserFromKratos(ID);
    h.refuseOwe = true;
    h.name = "Ada L.";
    await expect(syncUserFromKratos(ID)).rejects.toThrow("outbox refused");
    expect(await names()).toEqual(["Ada"]);
    expect(await q(`select id from event_outbox`)).toHaveLength(1);
  });
});
