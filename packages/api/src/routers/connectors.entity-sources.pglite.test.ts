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

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";

const { connectorsRouter } = await import("./connectors-trpc.js");

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    return `"${c.name}" ${type}${pk}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const ME = randomUUID();
const MATE = randomUUID();
const MINE = randomUUID();

const sourcesAs = (userId: string) =>
  connectorsRouter
    .createCaller({ authenticated: true, userId, workspaceId: null } as never)
    .entitySources({ entityId: MINE });

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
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
