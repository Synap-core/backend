/**
 * A yes to a deletion, at the door a person uses, with the real gate, the real
 * review ladder and the real write, on PGlite: an editor asks, somebody who
 * may approve says yes. Then the record is gone and nothing else waits; a
 * request never reads approved over a record that is still there.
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
import { entitiesRouter } from "../entities.js";
import { proposalsRouter } from "../proposals.js";

const [OWNER, ADMIN, EDITOR] = [randomUUID(), randomUUID(), randomUUID()];
const MONEY = randomUUID();
const KIND = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1, 'o@x.test', 'human'), ($2, 'a@x.test', 'human'), ($3, 'e@x.test', 'human')`,
    [OWNER, ADMIN, EDITOR]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Money', $2, '{}'::jsonb)`,
    [MONEY, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [ADMIN, "admin"],
    [EDITOR, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), MONEY, user, role]
    );
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
     values ($1, 'invoice', 'Invoice', 'system', 'kind', 'workspace', true)`,
    [KIND]
  );
}, 120_000);

const as = async (userId: string) => ({
  db: (await h.init()) as never,
  authenticated: true,
  userId,
  workspaceId: MONEY,
});

/** An invoice the editor asks to delete: the request, and how things stand. */
async function askedByTheEditor() {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties)
     values ($1, $2, $3, $4, 'invoice', 'Invoice 12', '{}')`,
    [id, OWNER, MONEY, KIND]
  );
  const out = (await entitiesRouter
    .createCaller((await as(EDITOR)) as never)
    .delete({ id })) as { status: string; proposalId?: string };
  expect(out.status).toBe("proposed");
  return {
    proposalId: out.proposalId!,
    stands: async () => ({
      deleted: (
        await q<{ gone: boolean }>(
          `select deleted_at is not null as gone from entities where id = $1`,
          [id]
        )
      ).rows[0]!.gone,
      requests: (
        await q<{ status: string }>(
          `select status from proposals where target_id = $1 order by created_at`,
          [id]
        )
      ).rows.map((r) => r.status),
    }),
  };
}
const approve = async (userId: string, proposalId: string) =>
  proposalsRouter
    .createCaller((await as(userId)) as never)
    .approve({ proposalId });

describe("a yes to a deletion", () => {
  it.each([
    ["the owner of the space", OWNER],
    ["an admin of the space", ADMIN],
  ])("by %s takes the record away", async (_who, userId) => {
    const asked = await askedByTheEditor();
    expect(await asked.stands()).toEqual({
      deleted: false,
      requests: ["pending"],
    });
    const answer = await approve(userId, asked.proposalId).then(
      () => "answered",
      (err: unknown) => String(err)
    );
    expect({ answer, ...(await asked.stands()) }).toEqual({
      answer: "answered",
      deleted: true,
      requests: ["approved"],
    });
  });
});
