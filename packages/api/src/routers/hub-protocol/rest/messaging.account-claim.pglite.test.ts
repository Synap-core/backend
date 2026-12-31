/**
 * An account belongs only to the person who connected it.
 *
 * The provider lists every account of the pod's key. On a pod of one person
 * the live accounts nobody holds are that person's; on a pod of several they
 * could be anyone's, so the account list and the sync no longer hand them to
 * whoever asks: an account is claimed only through the hosted sign-in (its
 * signed `state`, tested in `messaging-claim-state.test.ts` and
 * `UnipileConnector.test.ts`). Rows that already exist stay as they are.
 *
 * Through the REAL routes on PGlite; the connector is a stub that lists one
 * account no one holds.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../../../connectors/index.js", () => ({
  getMessagingConnector: async () => ({
    requiresAccount: () => true,
    getAccounts: async () => [
      {
        id: "free-acct",
        externalId: "free-acct",
        provider: "linkedin",
        displayName: "Free account",
        status: "connected",
      },
    ],
    ensureWebhooksRegistered: async () => undefined,
  }),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { registerMessagingRoutes } from "./messaging.js";
import type { HubHono, HubVariables } from "./_shared.js";

const ALICE = "alice-claim";
const BOB = "bob-claim";
const q = <T = unknown>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function call(userId: string, method: string, path: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerMessagingRoutes(app);
  return app.request(path, { method });
}

const rowsOf = async (userId: string) =>
  (
    await q<{ external_id: string }>(
      `select external_id from messaging_accounts where user_id = $1`,
      [userId]
    )
  ).rows;

async function joinPod(userId: string) {
  const ws = randomUUID();
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'S', '{}'::jsonb)`,
    [ws, userId]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), ws, userId]
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The sync upserts on the account's identity; the schema-derived tables
  // carry no unique index, so the one the route relies on is added here.
  await h.client!.exec(
    `create unique index if not exists messaging_accounts_identity on messaging_accounts (user_id, provider, external_id)`
  );
  for (const u of [ALICE, BOB])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@x`]
    );
  await joinPod(ALICE);
  // An agent on the pod is not a person: it does not make the pod several.
  await q(
    `insert into users (id, email, user_type) values ('agent-claim', 'agent-claim@x', 'agent')`
  );
  await joinPod("agent-claim");
});

describe("a live account nobody holds", () => {
  it("CONTROL — on a pod of one person the account list gives it to them", async () => {
    const res = await call(ALICE, "GET", "/messaging/accounts");
    expect(res.status).toBe(200);
    expect(await rowsOf(ALICE)).toEqual([{ external_id: "free-acct" }]);
    await q(`delete from messaging_accounts`);
  });

  it("CONTROL — on a pod of one person the sync gives it to them", async () => {
    const res = await call(ALICE, "POST", "/messaging/accounts/sync");
    expect(res.status).toBe(200);
    expect(await rowsOf(ALICE)).toEqual([{ external_id: "free-acct" }]);
    await q(`delete from messaging_accounts`);
  });

  it("is not given to a second member through the account list", async () => {
    await joinPod(BOB);
    const res = await call(BOB, "GET", "/messaging/accounts");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(await rowsOf(BOB)).toEqual([]);
  });

  it("is not given to a second member through the sync", async () => {
    const res = await call(BOB, "POST", "/messaging/accounts/sync");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ synced: 0 });
    expect(await rowsOf(BOB)).toEqual([]);
  });

  it("is not given to the first member either once the pod has several", async () => {
    await call(ALICE, "POST", "/messaging/accounts/sync");
    expect(await rowsOf(ALICE)).toEqual([]);
  });

  it("an account a member already holds stays theirs and is refreshed", async () => {
    await q(
      `insert into messaging_accounts (id, user_id, provider, external_id, display_name) values ($1, $2, 'linkedin', 'free-acct', 'Old name')`,
      [randomUUID(), ALICE]
    );
    const res = await call(ALICE, "POST", "/messaging/accounts/sync");
    expect(await res.json()).toEqual({ synced: 1 });
    expect(await rowsOf(ALICE)).toEqual([{ external_id: "free-acct" }]);
    expect(await rowsOf(BOB)).toEqual([]);
  });
});
