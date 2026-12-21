/**
 * THE TEMPORAL FOLD'S WINDOW (founder decision 3ecea0df): `getTemporalNeighbors`
 * reads the events of an object from the last `TEMPORAL_NEIGHBOR_WINDOW_MS`
 * (90 days) only, through `readEvents`. An event inside the window yields its
 * session as a neighbour; one outside it yields nothing.
 *
 * Real SQL on PGlite (tables generated from the Drizzle definitions, `events`
 * a plain table): this proves the predicate, never the chunk pruning.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client);
  return { ...actual, db, getDb: async () => db };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { DAY_MS } from "@synap-core/types/time";
import {
  getTemporalNeighbors,
  TEMPORAL_NEIGHBOR_WINDOW_MS,
} from "./graph-service.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const ago = (days: number) =>
  new Date(Date.now() - days * DAY_MS).toISOString();

const OWNER = "owner-window";
const SPACE = randomUUID();
const SESSION_IN = randomUUID();
const SESSION_OUT = randomUUID();
const ENTITY = randomUUID();
const scope = {
  userId: OWNER,
  workspaceId: SPACE,
  allowedWorkspaceIds: [SPACE],
};

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  await q(`insert into users (id, user_type) values ($1, 'human')`, [OWNER]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), SPACE, OWNER]
  );
  await q(`insert into workspaces (id, name, owner_id) values ($1, 'W', $2)`, [
    SPACE,
    OWNER,
  ]);
  for (const sid of [SESSION_IN, SESSION_OUT]) {
    await q(
      `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, created_at, updated_at, started_at)
       values ($1, $2, $3, 'goal', 'active', '{}'::jsonb, now(), now(), now())`,
      [sid, OWNER, SPACE]
    );
  }
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, created_at, updated_at)
     values ($1, $2, $3, 'note', 'N', '{}'::jsonb, now(), now())`,
    [ENTITY, OWNER, SPACE]
  );
  for (const [sid, at] of [
    [SESSION_IN, ago(80)],
    [SESSION_OUT, ago(100)],
  ]) {
    await q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, session_id)
       values ($1, $2, 'entities.update.validated', $3, 'entity', '{}'::jsonb, $4, $5)`,
      [randomUUID(), at, ENTITY, OWNER, sid]
    );
  }
});

describe("getTemporalNeighbors window", () => {
  it("the window is 90 days", () => {
    expect(TEMPORAL_NEIGHBOR_WINDOW_MS).toBe(90 * DAY_MS);
  });

  it("keeps the session of an event inside the window, drops one outside", async () => {
    const out = await getTemporalNeighbors(
      OWNER,
      "entity",
      ENTITY,
      scope as never,
      SPACE
    );
    const sessions = out.filter((n) => n.kind === "session").map((n) => n.id);
    expect(sessions).toContain(SESSION_IN);
    expect(sessions).not.toContain(SESSION_OUT);
  });
});
