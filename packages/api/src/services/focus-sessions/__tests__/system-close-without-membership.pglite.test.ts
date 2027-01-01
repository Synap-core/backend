/**
 * THE POD'S OWN CLOSE of a session whose space no longer exists
 * (founder's live pod: two stale sessions, one in a space id that no longer
 * resolves, one in the all-zero space; the sweeps logged "User is not a member
 * of this workspace" every tick and never closed them).
 *
 * Through the REAL sweep, the REAL `completeFocusSession` and the REAL gate on
 * PGlite. The other half: everyone who is not the system is still refused.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));
vi.mock("../../proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { completeFocusSession } from "../complete-session.js";
import { cancelLongStaleWorkSessions } from "../session-lifecycle-sweep.js";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";

const OWNER = "user-not-a-member";
const ZERO_SPACE = "00000000-0000-0000-0000-000000000000";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  // Every table: the gate reads widely before it reaches the membership rung.
  const tables = new Map<string, PgTable>();
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) tables.set(getTableConfig(value).name, value);
  }
  for (const table of tables.values())
    await h.client!.exec(pgliteTableDdl(table));
}, 120_000);

async function staleSession(workspaceId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, origin, expected_outputs, updated_at)
     values ($1, $2, $3, 'g', 'stale', 'agent', '[]'::jsonb, now() - interval '60 days')`,
    [id, OWNER, workspaceId]
  );
  return id;
}
const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]?.status;

describe("a session whose owner is not a member of its space", () => {
  it("the long-stale sweep cancels it, in a gone space and in the zero space", async () => {
    const gone = await staleSession(randomUUID());
    const zero = await staleSession(ZERO_SPACE);

    expect(await cancelLongStaleWorkSessions()).toBe(2);
    expect(await statusOf(gone)).toBe("cancelled");
    expect(await statusOf(zero)).toBe("cancelled");
  });

  it("the jobs closer slot's close (system actor) goes through", async () => {
    const id = await staleSession(randomUUID());
    await completeFocusSession({
      sessionId: id,
      userId: OWNER,
      actor: { kind: "system", userId: OWNER },
    });
    expect(await statusOf(id)).toBe("closed");
  });

  it("in a space that exists, a removed member stays refused, even for the system", async () => {
    const space = randomUUID();
    await q(
      `insert into workspaces (id, owner_id, name) values ($1, 'someone-else', 'kept')`,
      [space]
    );
    const id = await staleSession(space);
    await expect(
      completeFocusSession({
        sessionId: id,
        userId: OWNER,
        actor: { kind: "system", userId: OWNER },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await statusOf(id)).toBe("stale");
  });

  it("a person's close is still refused", async () => {
    const id = await staleSession(randomUUID());
    await expect(
      completeFocusSession({ sessionId: id, userId: OWNER })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "User is not a member of this workspace",
    });
    expect(await statusOf(id)).toBe("stale");
  });

  it("an agent's close is still refused, even naming the system", async () => {
    const id = await staleSession(randomUUID());
    for (const actor of [
      undefined,
      { kind: "system" as const, userId: OWNER },
    ]) {
      await expect(
        completeFocusSession({
          sessionId: id,
          userId: OWNER,
          agentUserId: "agent-not-a-member",
          terminalStatus: "cancelled",
          actor,
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await statusOf(id)).toBe("stale");
  });
});
