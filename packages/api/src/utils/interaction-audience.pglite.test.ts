/**
 * A private meeting or conversation dates a record only when nobody else reads
 * that record. The API's real audience provider and read floors, the real
 * evidence reader and door, on PGlite.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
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

await import("../access/index.js");
const { noteInteractionsFrom, rebuildLastInteraction } =
  await import("@synap/database");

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
const W = randomUUID();
const ROLE = randomUUID();
/** Pod-wide, mine, unshared: only I read it, on a pod with a teammate too. */
const MY_CLIENT = randomUUID();
/** In the space the teammate is a member of. */
const TEAM_CLIENT = randomUUID();
const MEETING = randomUUID();
const WHEN = "2026-12-01T10:00:00.000Z";
const NOW = new Date("2026-12-31T00:00:00.000Z");

const db = () => h.db as typeof import("@synap/database").db;

async function attended(client: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into relations (id, user_id, source_entity_id, target_entity_id, type, source_kind, target_kind, state, created_at)
     values ($1,$2,$3,$4,'attended_by','entity','entity','active',now())`,
    [id, ME, MEETING, client]
  );
  return id;
}

async function lastContact(entityId: string): Promise<string | null> {
  const { rows } = (await q(
    `select properties->>'lastInteractionAt' as at from entities where id = $1`,
    [entityId]
  )) as { rows: Array<{ at: string | null }> };
  return rows[0]!.at;
}

const note = async (client: string) =>
  noteInteractionsFrom(db(), { relationIds: [await attended(client)] }, NOW);

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  for (const u of [ME, MATE]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@example.test`]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, ME]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor')`,
    [randomUUID(), W, ME, randomUUID(), MATE]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1,'guest-role','Role','role','workspace')`,
    [ROLE]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from entities`);
  await q(`delete from relations`);
  await q(`delete from entity_facets`);
  for (const [id, ws, props] of [
    [MY_CLIENT, null, {}],
    [TEAM_CLIENT, W, {}],
    [MEETING, null, { startDate: WHEN }],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, title, type, properties) values ($1,$2,$3,'r','note',$4::jsonb)`,
      [id, ME, ws, JSON.stringify(props)]
    );
  }
});

describe("a private meeting and the last-contact date", () => {
  it("dates a record nobody else reads, teammate on the pod or not", async () => {
    await note(MY_CLIENT);
    expect(await lastContact(MY_CLIENT)).toBe(WHEN);
  });

  it("dates nothing on a record a teammate reads", async () => {
    await note(TEAM_CLIENT);
    expect(await lastContact(TEAM_CLIENT)).toBeNull();
  });

  it("dates it once the meeting is shared and the link is read again", async () => {
    const edge = await attended(TEAM_CLIENT);
    await noteInteractionsFrom(db(), { relationIds: [edge] }, NOW);
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), MEETING, ROLE, ME, W]
    );
    expect(await lastContact(TEAM_CLIENT)).toBeNull();
    await noteInteractionsFrom(db(), { relationIds: [edge] }, NOW);
    expect(await lastContact(TEAM_CLIENT)).toBe(WHEN);
  });

  it("the rebuild takes back a date a private meeting set, and keeps a lone one", async () => {
    await attended(TEAM_CLIENT);
    await attended(MY_CLIENT);
    await q(
      `update entities set last_interaction_at = $1, properties = jsonb_build_object('lastInteractionAt', $1::text) where id = $2`,
      [WHEN, TEAM_CLIENT]
    );
    await rebuildLastInteraction(db(), { apply: true, now: NOW });
    expect(await lastContact(TEAM_CLIENT)).toBeNull();
    expect(await lastContact(MY_CLIENT)).toBe(WHEN);
  });
});
