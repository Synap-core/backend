/**
 * A session born under one that asks first asks first too (the strictest
 * rule wins). A run whose session asks first (`forceProposeWrites`) could
 * escape its rule by opening a child (a hand-off's, a planned sub-session) or,
 * as an agent, any session of its own while its request belongs to the run:
 * the new session carried no rule, and every write named into it applied.
 *
 * Real: `createFocusSession` on PGlite, and the request context the Hub door
 * enters (`runWithNamedSession`). Stubbed: governance, room, realtime, project
 * placement, the lineage edge (same harness as create-session.derived-title).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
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
  return {
    ...actual,
    db: drizzle(client, { schema }),
    recordSessionSpawn: async () => ({
      linked: true,
      suspendedIntentRecorded: false,
    }),
    resolveSessionProjectPlacement: async () => ({ projectId: null }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});
vi.mock("../ensure-session-channel.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ensureSessionChannel: async () => null };
});
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitHubRealtimeEvent: () => undefined };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { runWithNamedSession } from "@synap/database";
import { createFocusSession } from "../create-session.js";

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const FORCED = "33333333-3333-4333-8333-333333333333";
const OPEN = "44444444-4444-4444-8444-444444444444";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]") ? t : BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const asksFirst = async (r: unknown) => {
  const id =
    (r as { session?: { id: string } }).session?.id ?? (r as { id: string }).id;
  const { rows } = await h.client!.query<{ force: string | null }>(
    `select metadata->'governance'->>'forceProposeWrites' as force from focus_sessions where id = $1`,
    [id]
  );
  return rows[0]!.force === "true";
};

const start = (extra: Record<string, unknown>) =>
  createFocusSession({
    userId: USER,
    goal: `Follow up ${randomUUID()}`,
    matchTemplate: false,
    forceCreate: true,
    ...extra,
  } as Parameters<typeof createFocusSession>[0]);

beforeAll(async () => {
  for (const t of Object.values(schema)) {
    if (is(t, PgTable)) await h.client!.exec(ddlFor(t));
  }
  await h.client!.query(
    `insert into users (id, email, name, user_type) values
      ($1, 'a@x.test', 'Person', 'human'),
      ($2, 'g@x.test', 'Agent', 'agent')`,
    [USER, AGENT]
  );
  await h.client!.query(
    `insert into focus_sessions (id, user_id, title, goal, status, metadata) values
      ($1, $3, 'Visit report run', 'Write the visit report', 'active', '{"governance":{"forceProposeWrites":true}}'::jsonb),
      ($2, $3, 'Open run', 'Tidy the notes', 'active', '{}'::jsonb)`,
    [FORCED, OPEN, USER]
  );
}, 120_000);

describe("a session born under one that asks first asks first too", () => {
  it("a child of a session that asks first asks first", async () => {
    expect(
      await asksFirst(
        await start({ parentSessionId: FORCED, agentUserId: AGENT })
      )
    ).toBe(true);
  });

  it("an agent's session started while its request belongs to such a session asks first", async () => {
    const res = await runWithNamedSession(FORCED, () =>
      start({ agentUserId: AGENT })
    );
    expect(await asksFirst(res)).toBe(true);
  });

  it("control: a child of an open session, and an agent's start in an open run, do not", async () => {
    expect(
      await asksFirst(
        await start({ parentSessionId: OPEN, agentUserId: AGENT })
      )
    ).toBe(false);
    expect(
      await asksFirst(
        await runWithNamedSession(OPEN, () => start({ agentUserId: AGENT }))
      )
    ).toBe(false);
  });

  it("control: a person's own start names no rule it did not ask for", async () => {
    expect(
      await asksFirst(await runWithNamedSession(FORCED, () => start({})))
    ).toBe(false);
  });
});
