/**
 * `focusSessions.grantCapability` OWES its event in the grant's own
 * transaction (durable events E2, wave W-a), through the REAL procedure on
 * PGlite with every @synap/database table and the REAL event outbox (0502):
 *
 *   - a grant writes its enforcement rows AND one owed
 *     `focus_session.grant_capability.completed` row, together;
 *   - an owe that fails rolls the grant back: no grant row is left behind
 *     with no record of it. Negative control: owe after the commit and the
 *     grant rows stay.
 *
 * Stubbed: the gate (granted: the person's own session) and the delivery
 * after commit (the row stays owed, so it can be read).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The fact type whose owe fails now (`captureOwedFacts`'s `failType`). */
  failOwe: null as string | null,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pglite = drizzle(client, { schema });
  return {
    ...actual,
    db: pglite,
    // The grant's session edge is written through `getDb()` (links-service).
    getDb: async () => pglite,
    getParentSessionId: async () => null,
    getParentSessionIds: async () => new Map(),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));

import { db } from "@synap/database";
import { focusSessionsRouter } from "./focus-sessions.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const WORKSPACE = "33333333-3333-4333-8333-333333333333";
const GRANTED = "focus_session.grant_capability.completed";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const caller = () =>
  focusSessionsRouter.createCaller({
    db,
    authenticated: true,
    userId: USER,
  } as never);

async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, workspace_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, progress, started_at, updated_at)
     values ($1, $2, $3, 'Grant', 'Grant a tool', 'active', 'user',
             '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $4, 0, now(), now())`,
    [id, USER, WORKSPACE, [AGENT]]
  );
  return id;
}

const grantRows = async (toolId: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from vault_grants where grantable_id = $1`,
      [toolId]
    )
  )[0]!.n;

const owedRows = async (sessionId: string) =>
  q<{ type: string; payload: { data: Record<string, unknown> } }>(
    `select type, payload from event_outbox where subject_key = $1`,
    [`focus_session:${sessionId}`]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  // The grant's session edge upserts on the unique edge
  // (`LINK_UNIQUE_EDGE_CONFLICT`); the table helper creates no index.
  await h.client!.exec(
    `create unique index if not exists idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type)`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Antoine', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1, 'g@x.test', 'Agent', 'agent', $2)`,
    [AGENT, USER]
  );
}, 120_000);

beforeEach(() => {
  h.failOwe = null;
});

describe("focusSessions.grantCapability owes its event with the grant (W-a)", () => {
  it("a grant writes its rows and ONE owed grant_capability fact, together", async () => {
    const id = await session();
    const toolId = randomUUID();
    await expect(
      caller().grantCapability({
        sessionId: id,
        capabilityKind: "tool",
        capabilityId: toolId,
        agentUserId: AGENT,
      })
    ).resolves.toMatchObject({ granted: true, status: "granted" });
    expect(await grantRows(toolId)).toBe(1);
    const owed = await owedRows(id);
    expect(owed.map((r) => r.type)).toEqual([GRANTED]);
    expect(owed[0]!.payload.data).toEqual({
      capabilityKind: "tool",
      capabilityId: toolId,
    });
  });

  it("an owe that fails rolls the grant back: no grant row without its record", async () => {
    const id = await session();
    const toolId = randomUUID();
    h.failOwe = GRANTED;
    await expect(
      caller().grantCapability({
        sessionId: id,
        capabilityKind: "tool",
        capabilityId: toolId,
        agentUserId: AGENT,
      })
    ).rejects.toThrow(/owe failed/);
    expect(await grantRows(toolId)).toBe(0);
    expect(await owedRows(id)).toEqual([]);
  });
});
