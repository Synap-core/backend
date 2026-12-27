/**
 * A seat in a space is not a right to change it, at the real doors on PGlite:
 * each door that proved only the seat asks the role too, and whoever could
 * rightly use it still can.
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

vi.mock("../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../database/src/client-pg.js", () => h.clientPgModule());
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
vi.mock("../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../services/presence/mode.js", async () =>
  (
    await import("../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logEvent: vi.fn(async () => undefined),
}));
vi.mock("../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { intelligenceRouter } from "./intelligence.js";
import { messageLinksRouter } from "./message-links.js";
import { proactiveRouter } from "./proactive.js";
import { relationDefsRouter } from "./relation-defs.js";

const [OWNER, EDITOR, VIEWER] = Array.from({ length: 3 }, () =>
  randomUUID()
) as [string, string, string];
const [SPACE, RELATION, LINK] = Array.from({ length: 3 }, () =>
  randomUUID()
) as [string, string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, EDITOR, VIEWER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [EDITOR, "editor"],
    [VIEWER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, user, role]
    );
  await q(
    `insert into relation_defs (id, slug, display_name, workspace_id, user_id) values ($1, 'knows', 'Knows', $2, $3)`,
    [RELATION, SPACE, OWNER]
  );
  await q(
    `insert into message_links (id, message_id, target_type, target_id, relationship_type, user_id, workspace_id)
     values ($1, $2, 'entity', $3, 'mentions', $4, $5)`,
    [LINK, randomUUID(), randomUUID(), OWNER, SPACE]
  );
}, 120_000);

const as = async (userId: string) =>
  ({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: SPACE,
    session: {
      identity: { id: userId },
      authenticated_at: new Date().toISOString(),
    },
  }) as never;

const settings = async () =>
  (
    await q<{ settings: Record<string, unknown> }>(
      `select settings from workspaces where id = $1`,
      [SPACE]
    )
  )[0]!.settings;
const rows = async (table: string) =>
  (await q<{ n: number }>(`select count(*)::int as n from ${table}`))[0]!.n;

/** Each door: who is refused, who may, and what the space then holds. */
const doors: Array<{
  door: string;
  refused: Array<[string, string]>;
  may: string;
  act: (ctx: never) => Promise<unknown>;
  held: () => Promise<unknown>;
  before: unknown;
  after: unknown;
}> = [
  {
    door: "changing a kind of relation",
    refused: [["a viewer", VIEWER]],
    may: EDITOR,
    act: (ctx) =>
      relationDefsRouter
        .createCaller(ctx)
        .update({ id: RELATION, displayName: "Met" }),
    held: async () =>
      (
        await q<{ display_name: string }>(
          `select display_name from relation_defs where id = $1`,
          [RELATION]
        )
      )[0]!.display_name,
    before: "Knows",
    after: "Met",
  },
  {
    door: "the space's proactive settings",
    refused: [["a viewer", VIEWER]],
    may: EDITOR,
    act: (ctx) =>
      proactiveRouter.createCaller(ctx).updatePrefs({ enabled: false }),
    held: async () =>
      (await settings()).proactiveAi === undefined ? "as it was" : "changed",
    before: "as it was",
    after: "changed",
  },
  {
    door: "a command for the whole space",
    refused: [["a viewer", VIEWER]],
    may: EDITOR,
    act: (ctx) =>
      intelligenceRouter
        .createCaller(ctx)
        .createCommand({ title: "Sum up", promptTemplate: "Sum up" }),
    held: () => rows("intelligence_commands"),
    before: 0,
    after: 1,
  },
  {
    door: "a colleague's message link",
    refused: [["a viewer", VIEWER]],
    may: EDITOR,
    act: (ctx) => messageLinksRouter.createCaller(ctx).delete({ id: LINK }),
    held: () => rows("message_links"),
    before: 1,
    after: 0,
  },
];

describe.each(doors)("$door", ({ refused, may, act, held, before, after }) => {
  it.each(refused)("is not %s's to change", async (_who, userId) => {
    await expect(act(await as(userId))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("Nothing was changed."),
    });
    expect(await held()).toEqual(before);
  });

  it("still opens for whoever may", async () => {
    await act(await as(may));
    expect(await held()).toEqual(after);
  });
});

it("a command for oneself needs no more than a seat, until it is shared", async () => {
  const mine = intelligenceRouter.createCaller(await as(VIEWER));
  const { id } = await mine.createCommand({
    title: "Mine",
    promptTemplate: "Mine",
    sharedScope: "user",
  });
  await mine.updateCommand({ id, title: "Still mine" });
  await expect(
    mine.updateCommand({ id, sharedScope: "workspace" })
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it("a shared command is not its author's to change once they only read the space", async () => {
  const theirs = intelligenceRouter.createCaller(await as(EDITOR));
  const { id } = await theirs.createCommand({
    title: "Shared",
    promptTemplate: "Shared",
  });
  const role = (to: string) =>
    q(
      `update workspace_members set role = $1 where user_id = $2 and workspace_id = $3`,
      [to, EDITOR, SPACE]
    );
  await role("viewer");
  try {
    await expect(
      theirs.updateCommand({ id, title: "Rewritten" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  } finally {
    await role("editor");
  }
  await theirs.updateCommand({ id, title: "Rewritten" });
});
