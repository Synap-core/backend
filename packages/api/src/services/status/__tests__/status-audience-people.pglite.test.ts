/**
 * The live-update audience is people only, on real SQL (PGlite): an agent
 * account that may read a pod-wide entity is neither in the audience nor
 * asked the read rule. "Asked" is observed on the wire: the read rule binds
 * the reader's id, so the agent's id must appear in no query.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual, getDb: async () => holder.db };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL, is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { canReadStatus, entityAudience } from "../status-floor.js";

const PERSON = "user-person";
const AGENT = "user-agent";
const SPACE = randomUUID();
const KIND = randomUUID();
const ROLE = randomUUID();
/** Pod-wide, roled in a space both are members of. */
const LIVE = randomUUID();
/** The same, soft-deleted. */
const DELETED = randomUUID();

let client: PGlite;
const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
/** Every value bound by a query since the last reset. */
let bound: unknown[] = [];

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${columns.join(", ")});`;
}

beforeAll(async () => {
  client = new PGlite();
  // Every table of the schema: the floor joins widely.
  const tables = (Object.values(schema) as unknown[]).filter(
    (t): t is PgTable => is(t, PgTable)
  );
  for (const t of tables) await client.exec(ddlFor(t));
  holder.db = drizzle(client, {
    schema,
    logger: { logQuery: (_sql, params) => bound.push(...params) },
  });

  for (const [id, type] of [
    [PERSON, "human"],
    [AGENT, "agent"],
  ] as const) {
    await q(`insert into users (id, email, user_type) values ($1, $2, $3)`, [
      id,
      `${id}@example.test`,
      type,
    ]);
  }
  await q(
    `insert into workspaces (id, owner_id, name, workspace_type) values ($1, $2, 'Space', 'team')`,
    [SPACE, PERSON]
  );
  for (const [user, role] of [
    [PERSON, "owner"],
    [AGENT, "editor"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, user, role]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, 'task', 'Task', 'kind', 'pod')`,
    [KIND]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1, 'client', 'Client', 'role', 'workspace')`,
    [ROLE]
  );
  for (const [id, deleted] of [
    [LIVE, false],
    [DELETED, true],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, created_at, updated_at, deleted_at)
       values ($1, $2, null, $3, 'task', 'A task', '{}'::jsonb, now(), now(), ${deleted ? "now()" : "null"})`,
      [id, PERSON, KIND]
    );
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, status_category, created_at, updated_at)
       values ($1, $2, $3, $4, $5, 'active', 'active', now(), now())`,
      [randomUUID(), id, ROLE, PERSON, SPACE]
    );
  }
});

describe("the live-update audience asks people only", () => {
  beforeEach(() => {
    bound = [];
  });

  it("the agent may read the live entity, so leaving it out is not the floor", async () => {
    expect(await canReadStatus(AGENT, { type: "entity", id: LIVE })).toBe(true);
  });

  it.each([
    ["a live entity", LIVE, false],
    ["a deleted entity", DELETED, true],
  ])("%s: only the person; the agent is not asked", async (_n, id, deleted) => {
    expect(await entityAudience(id, { deleted })).toEqual([PERSON]);
    // The log sees the read rule: the person was asked through it.
    expect(bound).toContain(PERSON);
    expect(bound).not.toContain(AGENT);
  });
});
