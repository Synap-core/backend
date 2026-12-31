/**
 * A record's sources are part of the record: `connectors.entitySources`
 * answers only a caller who reads it, by the entity read floor, and answers
 * not found otherwise. Real router and floor on PGlite.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => {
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const { connectorsRouter } = await import("./connectors-trpc.js");

const ME = randomUUID();
const MATE = randomUUID();
const MINE = randomUUID();

const sourcesAs = (userId: string) =>
  connectorsRouter
    .createCaller({ authenticated: true, userId, workspaceId: null } as never)
    .entitySources({ entityId: MINE });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
  for (const u of [ME, MATE]) {
    await q(`insert into users (id, email) values ($1, $2)`, [
      u,
      `${u}@example.test`,
    ]);
  }
  await q(
    `insert into entities (id, user_id, title, type) values ($1, $2, 'Mine', 'note')`,
    [MINE, ME]
  );
  await q(
    `insert into entity_external_links (id, entity_id, provider, external_id, nango_connection_id, status) values ($1, $2, 'google', 'ext-1', 'conn-1', 'active')`,
    [randomUUID(), MINE]
  );
}, 120_000);

describe("connectors.entitySources", () => {
  it("answers the record's sources to someone who reads it", async () => {
    expect((await sourcesAs(ME)).map((s) => s.provider)).toEqual(["google"]);
  });

  it("answers not found for a record the caller cannot read", async () => {
    await expect(sourcesAs(MATE)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
