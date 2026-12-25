/**
 * What the stored answers cost: the statements that read them, counted at the
 * real doors on PGlite. A list and the request queue ask no act on a record,
 * so they read none; a write asks once.
 */
import { it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    statements: [] as string[],
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, {
          schema,
          logger: { logQuery: (text) => void state.statements.push(text) },
        });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../../services/presence/mode.js", async () =>
  (
    await import("../../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logEvent: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { entitiesRouter } from "../entities.js";
import { proposalsRouter } from "../proposals.js";

const [OWNER, EDITOR, SPACE, KIND] = Array.from({ length: 4 }, () =>
  randomUUID()
) as [string, string, string, string];
const RECORDS = Array.from({ length: 5 }, () => randomUUID() as string);
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [EDITOR, "editor"],
  ]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [user, `${user}@x.test`]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, user, role]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'invoice', 'Invoice', 'system', 'kind', 'workspace', true)`,
    [KIND]
  );
  for (const id of RECORDS)
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
       values ($1, $2, $3, $4, 'invoice', 'Invoice', '{}')`,
      [id, OWNER, SPACE, KIND]
    );
}, 120_000);

const ctx = async (userId: string) =>
  ({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: SPACE,
  }) as never;
/** The statements `run` sent, and how many of them read the stored answers. */
const cost = async (run: () => Promise<unknown>) => {
  h.statements.length = 0;
  await run();
  const reads = h.statements.filter((text) => /grant_roles/.test(text)).length;
  return { all: h.statements.length, reads };
};

it("a write on a record reads the answers once", async () => {
  const records = entitiesRouter.createCaller(await ctx(EDITOR));
  const spent = await cost(() =>
    records.update({ id: RECORDS[0]!, title: "Invoice 2" })
  );
  expect(spent.reads).toBe(1);
});

it("a list of records and the request queue read none", async () => {
  // Five requests wait, so a read for each row would show.
  const editor = entitiesRouter.createCaller(await ctx(EDITOR));
  for (const id of RECORDS)
    expect(await editor.delete({ id })).toMatchObject({ status: "proposed" });

  const owner = await ctx(OWNER);
  const list = await cost(() =>
    entitiesRouter.createCaller(owner).list({ limit: 50 } as never)
  );
  const queue = await cost(() =>
    proposalsRouter.createCaller(owner).list({ status: "pending" } as never)
  );
  expect({ list: list.reads, queue: queue.reads }).toEqual({
    list: 0,
    queue: 0,
  });
  // Something was asked: the count is not of an empty run.
  expect(list.all).toBeGreaterThan(0);
  expect(queue.all).toBeGreaterThan(0);
});
