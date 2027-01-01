/**
 * The receipt an agent's write is filed under (`resolveAgentRunReceipt`, the
 * one mint the gate uses) asks first when the request it opens in asks first.
 *
 * Real: `resolveAgentRunReceipt` (so `receiptSessionInput` and the strictest
 * rule of the request), the real `resolveOrCreateAgentProposalSession` and
 * `openRunSession` of @synap/database, all on one PGlite (the package's own
 * client is redirected to it). The request's session is entered as the doors
 * enter it (`runWithNamedSession`). Each row reads the receipt's row back.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a receipt opened under a session that asks first asks first (rules out
 *    "no stamp at the mint");
 *  - control: one opened under an open session does not (rules out "every
 *    receipt asks first");
 *  - a request that asks first never changes the open receipt the client
 *    holds: it gets its own, and the open one stays open (rules out "the rule
 *    is stamped on a reused session", which would hold later unrelated writes);
 *  - an open request does not take a receipt that asks first (rules out "the
 *    last request's receipt is anyone's");
 *  - requests of the same rule share one receipt (rules out "a receipt per
 *    call");
 *  - a session the client started is never changed: a client that named it
 *    (its conversation) has the request filed there, one that only shares the
 *    agent's key gets a receipt of its own.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 180_000 });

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
        sql: {
          unsafe: async (text: string, params: unknown[]) =>
            (await state.client!.query(text, params)).rows,
        },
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
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});

import { runWithClientKey, runWithNamedSession } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { resolveAgentRunReceipt } from "./permission-check.js";

const USER = "11111111-1111-4111-8111-111111111111";
const FORCED = "33333333-3333-4333-8333-333333333333";
const OPEN = "44444444-4444-4444-8444-444444444444";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const newAgent = async (): Promise<string> => {
  const id = randomUUID();
  await q(
    `insert into users (id, email, name, user_type) values ($1, $2, 'Agent', 'agent')`,
    [id, `${id}@x.test`]
  );
  return id;
};

const receiptIn = async (
  session: string,
  agentUserId: string
): Promise<string> => {
  const id = await runWithNamedSession(session, () =>
    resolveAgentRunReceipt({
      userId: USER,
      agentUserId,
      goal: "Agent create · task",
    })
  );
  if (!id) throw new Error("no receipt");
  return id;
};

const asksFirst = async (id: string) =>
  (
    await q<{ force: string | null }>(
      `select metadata->'governance'->>'forceProposeWrites' as force from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.force === "true";

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Person', 'human')`,
    [USER]
  );
  await q(
    `insert into focus_sessions (id, user_id, title, goal, status, metadata) values
      ($1, $3, 'Visit report run', 'Write the visit report', 'active', '{"governance":{"forceProposeWrites":true}}'::jsonb),
      ($2, $3, 'Open run', 'Tidy the notes', 'active', '{}'::jsonb)`,
    [FORCED, OPEN, USER]
  );
}, 180_000);

describe("an agent receipt keeps the rule of the request that opens it", () => {
  it("a receipt opened under a session that asks first asks first", async () => {
    const id = await receiptIn(FORCED, await newAgent());
    expect(id).not.toBe(FORCED);
    expect(await asksFirst(id)).toBe(true);
  });

  it("control: a receipt opened under an open session does not", async () => {
    expect(await asksFirst(await receiptIn(OPEN, await newAgent()))).toBe(
      false
    );
  });

  it("a request that asks first leaves the open receipt the client holds as it is, and gets its own", async () => {
    const agent = await newAgent();
    const open = await receiptIn(OPEN, agent);
    const forced = await receiptIn(FORCED, agent);
    expect(forced).not.toBe(open);
    expect(await asksFirst(forced)).toBe(true);
    expect(await asksFirst(open)).toBe(false);
  });

  it("an open request does not take the receipt that asks first", async () => {
    const agent = await newAgent();
    const forced = await receiptIn(FORCED, agent);
    const open = await receiptIn(OPEN, agent);
    expect(open).not.toBe(forced);
    expect(await asksFirst(open)).toBe(false);
    expect(await asksFirst(forced)).toBe(true);
  });

  it("requests of the same rule share one receipt", async () => {
    const agent = await newAgent();
    expect(await receiptIn(FORCED, agent)).toBe(await receiptIn(FORCED, agent));
    expect(await receiptIn(OPEN, agent)).toBe(await receiptIn(OPEN, agent));
  });

  const startedSession = async (clientKey: string) => {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, goal, status, metadata) values ($1, $2, 'Started', 'Its own work', 'active', $3::jsonb)`,
      [id, USER, JSON.stringify({ clientKey })]
    );
    return id;
  };

  it("a client that started a session of its own conversation: a request that asks first files there and leaves its rule alone", async () => {
    const agent = await newAgent();
    const clientKey = `claude-code:${randomUUID()}|conv:${randomUUID()}`;
    const started = await startedSession(clientKey);
    const id = await runWithClientKey(clientKey, () =>
      receiptIn(FORCED, agent)
    );
    expect(id).toBe(started);
    expect(await asksFirst(started)).toBe(false);
  });

  it("a client that only shares the agent's key, and named no session: a request that asks first gets a receipt of its own, and the client's session is unchanged", async () => {
    const agent = await newAgent();
    const started = await startedSession(`agent:${agent}`);
    const id = await receiptIn(FORCED, agent);
    expect(id).not.toBe(started);
    expect(await asksFirst(id)).toBe(true);
    expect(await asksFirst(started)).toBe(false);
  });
});
