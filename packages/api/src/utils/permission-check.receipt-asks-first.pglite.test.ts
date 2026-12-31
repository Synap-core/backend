/**
 * The receipt an agent's write is filed under (`resolveAgentRunReceipt`, the
 * one mint the gate uses) asks first when the request it opens in asks first.
 * A receipt born open inside such a request was a session of its own with no
 * rule: a write named into it applied.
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
 *  - an open receipt the client already holds takes the rule when a request
 *    that asks first reuses it (rules out "only a new receipt is stamped");
 *  - a receipt that asks first is never loosened by a later open request
 *    (rules out "the last request decides").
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

import { runWithNamedSession } from "@synap/database";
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

  it("an open receipt the client holds takes the rule when a request that asks first reuses it", async () => {
    const agent = await newAgent();
    const first = await receiptIn(OPEN, agent);
    expect(await asksFirst(first)).toBe(false);
    const again = await receiptIn(FORCED, agent);
    expect(again).toBe(first);
    expect(await asksFirst(first)).toBe(true);
  });

  it("a receipt that asks first is never loosened by a later open request", async () => {
    const agent = await newAgent();
    const first = await receiptIn(FORCED, agent);
    const again = await receiptIn(OPEN, agent);
    expect(again).toBe(first);
    expect(await asksFirst(first)).toBe(true);
  });
});
