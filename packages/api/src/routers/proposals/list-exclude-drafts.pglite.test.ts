/**
 * `proposals.list({ excludeDraftSessions: true })`: a page that lists and
 * approves everything waiting never reaches into a session that is still a
 * draft nobody accepted (founder's Requests page, 30 Dec 2026). Driven through
 * the REAL `list` procedure on PGlite.
 *
 * The rule is `groups`' own (`notUnderTriagePendingSessionWhere`), in SQL, so
 * it holds however many requests wait: checked with 5 and with 150, where a
 * filter after the page would let drafts fill it.
 *
 * What this CANNOT see: production Postgres constraints (tables are generated
 * from the Drizzle definitions with no FKs, NOT NULL or enums).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});
vi.mock("@synap/storage", () => ({ storage: {} }));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db } from "@synap/database";
import { proposalsRouter } from "../proposals.js";

const VIEWER = "viewer-drafts";
const WS = randomUUID();
const DRAFT = randomUUID();
const MINE = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const list = async (input: Record<string, unknown> = {}) => {
  const { items } = (await proposalsRouter
    .createCaller({ db, authenticated: true, userId: VIEWER } as never)
    .list({ status: "pending", limit: 100, ...input } as never)) as {
    items: Array<{ id: string }>;
  };
  return items.map((i) => i.id);
};

/** `n` waiting requests, newest first, each filed in `session`. */
async function seed(n: number, session: string | null): Promise<string[]> {
  const ids = Array.from({ length: n }, () => randomUUID());
  for (const [i, id] of ids.entries()) {
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by, session_id, created_at, updated_at)
       values ($1, $2, 'entity', $3, 'create', 'pending', '{}'::jsonb, $4, $5, now() - ($6 || ' seconds')::interval, now())`,
      [id, WS, randomUUID(), VIEWER, session, String(i)]
    );
  }
  return ids;
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(
    `insert into users (id, email, user_type) values ($1, 'v@test', 'human')`,
    [VIEWER]
  );
  await q(`insert into workspaces (id, name, owner_id) values ($1, 'WS', $2)`, [
    WS,
    VIEWER,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), WS, VIEWER]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from proposals`);
  await q(`delete from focus_sessions`);
  await q(
    `insert into focus_sessions (id, user_id, goal, status, origin, expected_outputs, agent_ids, metadata) values
      ($1, $3, 'Agent draft', 'active', 'agent', '[]'::jsonb, '{}', '{}'::jsonb),
      ($2, $3, 'My work', 'active', 'human', '[]'::jsonb, '{}', '{}'::jsonb)`,
    [DRAFT, MINE, VIEWER]
  );
});

describe("proposals.list: excludeDraftSessions", () => {
  it("with 5 waiting: the draft's request is absent, and only when asked", async () => {
    const mine = await seed(3, MINE);
    const loose = await seed(1, null);
    const draft = await seed(1, DRAFT);
    expect(new Set(await list())).toEqual(
      new Set([...mine, ...loose, ...draft])
    );
    expect(new Set(await list({ excludeDraftSessions: true }))).toEqual(
      new Set([...mine, ...loose])
    );
  });

  it("with 150 waiting: drafts never fill the page", async () => {
    // The newest 100 are the draft's: a filter after the page returns nothing.
    const draft = await seed(100, DRAFT);
    const mine = await seed(50, MINE);
    await q(
      `update proposals set created_at = now() - interval '1 day' where session_id = $1`,
      [MINE]
    );
    expect(new Set(await list())).toEqual(new Set(draft));
    expect(new Set(await list({ excludeDraftSessions: true }))).toEqual(
      new Set(mine)
    );
  });

  it("appears once the draft is accepted", async () => {
    const draft = await seed(1, DRAFT);
    expect(await list({ excludeDraftSessions: true })).toEqual([]);
    await q(
      `update focus_sessions set metadata = '{"triage":{"acceptedAt":"2026-12-30T00:00:00.000Z"}}'::jsonb where id = $1`,
      [DRAFT]
    );
    expect(await list({ excludeDraftSessions: true })).toEqual(draft);
  });

  it("on the draft's own page nothing is left out: that read does not ask for it", async () => {
    const draft = await seed(2, DRAFT);
    expect(new Set(await list({ sessionId: DRAFT }))).toEqual(new Set(draft));
  });
});
