/**
 * A CLOSE SAYS WHAT STILL WAITS. Whoever asked for a request on another's
 * account is told its id and that it waits, and nothing of it; somebody else
 * closing is told nothing.
 *
 * Through the REAL close door (`completeFocusSession`) on PGlite. The close's
 * own permission check is granted: it is not what is tested.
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
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));
vi.mock("../../../services/proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { completeFocusSession } from "../../../services/focus-sessions/complete-session.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const [ANA, BEN, CAL] = [randomUUID(), randomUUID(), randomUUID()];
const SPACE = randomUUID();
const WORDS = "the words of the message";
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [ANA, BEN, CAL])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Shared',$2)`,
    [SPACE, BEN]
  );
});

/** A session of `owner` holding one request Ben asked for on Ana's account. */
async function sessionWithRequest(owner: string) {
  const [session, id] = [randomUUID(), randomUUID()];
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status) values ($1,$2,$3,'work','active')`,
    [session, owner, SPACE]
  );
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, session_id)
     values ($1,$2,'entity',$3,'create',$4::jsonb,'pending',$5,$5,$6)`,
    [
      id,
      SPACE,
      randomUUID(),
      JSON.stringify({ actsWithAccountOf: ANA, summary: WORDS }),
      BEN,
      session,
    ]
  );
  return { session, id };
}

const close = (sessionId: string, userId: string) =>
  completeFocusSession({ sessionId, userId, terminalStatus: "closed" });

describe("closing a session with a request on another's account", () => {
  it("tells whoever asked that it waits, and nothing of it", async () => {
    const { session, id } = await sessionWithRequest(BEN);
    const closed = await close(session, BEN);
    expect(closed?.pendingProposals).toMatchObject([
      { id, status: "waiting", summary: null, proposalType: null },
    ]);
    expect(JSON.stringify(closed?.pendingProposals)).not.toContain(WORDS);
  });

  it("tells somebody who did not ask for it nothing", async () => {
    const { session } = await sessionWithRequest(CAL);
    expect((await close(session, CAL))?.pendingProposals).toEqual([]);
  });
});
