/**
 * Clearing a space of its records, at the real door on PGlite: into the
 * trash, by the owner of the space signed in themselves; nobody else, and
 * never a key or an AI for them.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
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
        const db = drizzle(client, { schema });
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
import { runWithActingAgent } from "@synap/database";
import { auditLog } from "../../utils/audit-log.js";
import { entitiesRouter } from "../entities.js";
import { workspacesRouter } from "../workspaces.js";

const [OWNER, ADMIN, EDITOR, VIEWER, OUTSIDER, AGENT] = Array.from(
  { length: 6 },
  () => randomUUID()
) as [string, string, string, string, string, string];
const [MONEY, OTHER] = [randomUUID(), randomUUID()];

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, ADMIN, EDITOR, VIEWER, OUTSIDER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  for (const [ws, owner] of [
    [MONEY, OWNER],
    [OTHER, OUTSIDER],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
      [ws, owner]
    );
  for (const [ws, user, role] of [
    [MONEY, OWNER, "owner"],
    [MONEY, ADMIN, "admin"],
    [MONEY, EDITOR, "editor"],
    [MONEY, VIEWER, "viewer"],
    [OTHER, OUTSIDER, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
  for (const ws of [MONEY, MONEY, OTHER])
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'note', 'A note', '{}')`,
      [randomUUID(), OWNER, ws]
    );
}, 120_000);

type Caller = Record<string, unknown>;
const callerOf = async (userId: string, caller: Caller = {}) =>
  ({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: null,
    session: { identity: { id: userId } },
    ...caller,
  }) as never;
const reset = async (userId: string, caller?: Caller) =>
  workspacesRouter
    .createCaller(await callerOf(userId, caller))
    .resetEntities({ workspaceId: MONEY });
const count = async (where: string, ws: string = MONEY) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from entities where workspace_id = $1 and ${where}`,
      [ws]
    )
  ).rows[0]!.n;
const live = (ws?: string) => count("deleted_at is null", ws);
const inTrash = () => count("deleted_at is not null");

describe("clearing a space of its records", () => {
  it.each([
    ["an admin", ADMIN],
    ["an editor", EDITOR],
    ["a viewer", VIEWER],
    ["somebody outside", OUTSIDER],
  ])("%s cannot, and nothing is gone", async (_who, userId) => {
    await expect(reset(userId)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("Only the owner of this space"),
    });
    expect(await live()).toBe(2);
  });

  it.each([
    ["an agent", { agentUserId: AGENT }],
    ["a key", { session: null, keyType: "user", apiKeyId: randomUUID() }],
  ])("%s of the owner cannot, and nothing is gone", async (_who, caller) => {
    await expect(reset(OWNER, caller)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("signed in themselves"),
    });
    expect(await live()).toBe(2);
  });

  it("an agent acting in the owner's request cannot", async () => {
    await expect(
      runWithActingAgent(AGENT, () => reset(OWNER))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await live()).toBe(2);
  });

  it("the owner can: into the trash, that space only, noted, and each can be restored", async () => {
    vi.mocked(auditLog).mockClear();
    await q(`delete from event_outbox`);
    expect(await reset(OWNER)).toEqual({ deletedCount: 2 });
    expect(await live()).toBe(0);
    expect(await inTrash()).toBe(2);
    expect(await live(OTHER)).toBe(1);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: OWNER,
        workspaceId: MONEY,
        data: expect.objectContaining({ clearedRecords: 2 }),
      })
    );
    expect(
      (
        await q(
          `select id from event_outbox where type = 'entity.delete.completed' and workspace_id = $1 and user_id = $2`,
          [MONEY, OWNER]
        )
      ).rows
    ).toHaveLength(2);

    const { rows } = await q<{ id: string }>(
      `select id from entities where workspace_id = $1`,
      [MONEY]
    );
    const records = entitiesRouter.createCaller(await callerOf(OWNER));
    for (const { id } of rows) await records.restore({ id });
    expect(await live()).toBe(2);
  });
});
