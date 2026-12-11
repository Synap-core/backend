/**
 * `focusSessions.detachAgent` — the Undo of pod admin's "Hand it to an
 * agent" (lane U2), through the REAL procedure on PGlite with every
 * @synap/database table.
 *
 * Pinned:
 *   - a person's act, signed in: a key (an agent's) is refused FORBIDDEN and
 *     nothing is written (an agent taking another off asks its own door);
 *   - someone else's session is NOT_FOUND;
 *   - ONE agent comes off, the others stay; a second call is idempotent
 *     (`removed: false`, nothing written).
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
    getParentSessionId: async () => null,
    getParentSessionIds: async () => new Map(),
  };
});

import { db } from "@synap/database";
import { focusSessionsRouter } from "./focus-sessions.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "77777777-7777-4777-8777-777777777777";
const A = "22222222-2222-4222-8222-222222222222";
const B = "33333333-3333-4333-8333-333333333333";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** A signed-in person (session), or an agent's key (no session). */
const caller = (userId: string, signedIn = true) =>
  focusSessionsRouter.createCaller({
    db,
    authenticated: true,
    userId,
    ...(signedIn
      ? { session: { id: "s" } }
      : { keyType: "hub_inbound", agentUserId: A }),
  } as never);

const roster = async (id: string): Promise<string[]> =>
  (
    await q<{ agent_ids: string[] | null }>(
      `select agent_ids from focus_sessions where id = $1`,
      [id]
    )
  )[0]!.agent_ids ?? [];

async function session(owner = USER, agentIds: string[] = [A, B]) {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, progress, started_at, updated_at)
     values ($1, $2, 'Undo', 'Hand it, then undo', 'active', 'user',
             '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, $3, 0, now(), now())`,
    [id, owner, agentIds]
  );
  return id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values
      ($1, 'a@x.test', 'Antoine', 'human'),
      ($2, 'o@x.test', 'Other', 'human')`,
    [USER, OTHER]
  );
}, 120_000);

describe("focusSessions.detachAgent — the Undo of a hand", () => {
  it("takes ONE agent off a session the person owns; the others stay", async () => {
    const id = await session();
    await expect(caller(USER).detachAgent({ id, agentId: A })).resolves.toEqual(
      { agentIds: [B], removed: true }
    );
    expect(await roster(id)).toEqual([B]);
  });

  it("idempotent: an agent not on it changes nothing", async () => {
    const id = await session(USER, [B]);
    await expect(caller(USER).detachAgent({ id, agentId: A })).resolves.toEqual(
      { agentIds: [B], removed: false }
    );
    expect(await roster(id)).toEqual([B]);
  });

  it("an agent's key is refused, and nothing is written", async () => {
    const id = await session();
    await expect(
      caller(USER, false).detachAgent({ id, agentId: B })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await roster(id)).toEqual([A, B]);
  });

  it("someone else's session is not found, and nothing is written", async () => {
    const id = await session(OTHER);
    await expect(
      caller(USER).detachAgent({ id, agentId: A })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await roster(id)).toEqual([A, B]);
  });
});
