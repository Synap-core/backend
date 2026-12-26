/**
 * What is hidden for the whole pod is a pod admin's to hide and to show
 * again, at the real door on PGlite.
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

import { POD_ADMIN_SYSTEM_SLUG } from "@synap-core/types/console";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../proposals.js";

const [POD_ADMIN, OWNER, VIEWER, POD, SPACE] = Array.from({ length: 5 }, () =>
  randomUUID()
) as [string, string, string, string, string];
const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The door's ON CONFLICT names this index (the generic DDL carries none).
  await h.client!.exec(
    `create unique index on proposal_cluster_mutes (fingerprint) where revoked_at is null`
  );
  for (const id of [POD_ADMIN, OWNER, VIEWER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  for (const [ws, owner, slug] of [
    [POD, POD_ADMIN, POD_ADMIN_SYSTEM_SLUG],
    [SPACE, OWNER, null],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Space', $2, $3, '{}'::jsonb)`,
      [ws, owner, slug]
    );
  for (const [ws, user, role] of [
    [POD, POD_ADMIN, "owner"],
    [SPACE, OWNER, "owner"],
    [SPACE, VIEWER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
}, 120_000);

const as = async (userId: string) =>
  proposalsRouter.createCaller({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: null,
    session: { identity: { id: userId } },
  } as never);
const hidden = async () =>
  (await q(`select id from proposal_cluster_mutes where revoked_at is null`))
    .length;
const shape = { fingerprint: "note/create" };

it("only a pod admin hides a refused shape for everybody, and shows it again", async () => {
  for (const userId of [OWNER, VIEWER])
    await expect(
      (await as(userId)).muteRejectionCluster(shape)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await hidden()).toBe(0);

  await (await as(POD_ADMIN)).muteRejectionCluster(shape);
  expect(await hidden()).toBe(1);

  for (const userId of [OWNER, VIEWER])
    await expect(
      (await as(userId)).unmuteRejectionCluster(shape)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await hidden()).toBe(1);

  await (await as(POD_ADMIN)).unmuteRejectionCluster(shape);
  expect(await hidden()).toBe(0);
});
