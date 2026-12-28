/**
 * A pulled page whose event row could not be stored is not passed: the cursor
 * stays, the peer's error is recorded, and the next pull asks for the page
 * again. A row that is already here is no failure.
 *
 * Real: the worker and the page's materialize + store, on PGlite. Stubbed: the
 * peer's HTTP answer.
 *
 * NEGATIVE CONTROL: make `storeReceivedEvents` only log its failures and "the
 * cursor stays" fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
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

// The page is stored through the database package's OWN client.
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
}));

import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { handleSyncPull } from "./sync-pull.js";

const PEER = randomUUID();
const START = "2026-12-01T00:00:00.000Z";
const NEXT = "2026-12-02T00:00:00.000Z";
const AT = "2026-12-01T12:00:00.000Z";

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

/** A fact this pod has no projection for: only its row is at stake. */
const event = (id: string) => ({
  id,
  type: "role.create.completed",
  subjectType: "role",
  subjectId: randomUUID(),
  data: {},
  userId: "peer-user",
  timestamp: AT,
});
const pull = async (...events: unknown[]) => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ events, cursor: NEXT, hasMore: false })
  );
  await handleSyncPull();
};
const state = async () => {
  const [row] = await q<{ last_cursor: Date; error_count: number }>(
    `select last_cursor, error_count from sync_state`
  );
  return {
    cursor: new Date(row!.last_cursor).toISOString(),
    errors: row!.error_count,
  };
};
const stored = async () =>
  (await q<{ id: string }>(`select id from events`)).map((r) => r.id);

beforeAll(async () => {
  await h.init();
  for (const t of [
    schema.syncPeers,
    schema.syncState,
    schema.syncConflicts,
    schema.events,
  ]) {
    await h.client!.exec(pgliteTableDdl(t as unknown as PgTable));
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from events; delete from sync_state; delete from sync_peers;`
  );
  await q(
    `insert into sync_peers (id, peer_pod_url, direction, enabled) values ($1, 'https://peer.test', 'pull', true)`,
    [PEER]
  );
  await q(
    `insert into sync_state (id, sync_peer_id, last_cursor) values ($1, $2, $3)`,
    [randomUUID(), PEER, START]
  );
});

describe("a pulled page", () => {
  it("one row that cannot be stored: the others are, the cursor stays", async () => {
    const good = randomUUID();
    await pull(event("not-a-uuid"), event(good));
    expect(await stored()).toEqual([good]);
    expect(await state()).toEqual({ cursor: START, errors: 1 });
  });

  it("sent again with a row already here: that is no failure, the cursor moves", async () => {
    const [here, fresh] = [randomUUID(), randomUUID()];
    await pull(event("not-a-uuid"), event(here));
    await pull(event(here), event(fresh));
    expect((await stored()).sort()).toEqual([here, fresh].sort());
    expect(await state()).toEqual({ cursor: NEXT, errors: 0 });
  });
});
