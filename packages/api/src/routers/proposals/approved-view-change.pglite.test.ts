/**
 * An approved change to a view is made during the yes, through the door a
 * person's change goes through, and the request reads approved only then.
 *
 * Asked at the agent's real door, approved at the door a person uses, on
 * PGlite. Stubbed: storage, side effects, the event log's own append.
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
vi.mock("../../middleware/api-key-auth.js", async (importOriginal) => {
  const { t } =
    await vi.importActual<typeof import("../../trpc.js")>("../../trpc.js");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    scopedProcedure: () => t.procedure,
  };
});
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

import { runWithActingAgent } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../proposals.js";
import { buildProposalChanges } from "./changes.js";
import { viewsRouter as hubViewsRouter } from "../hub-protocol/views.js";
import { viewsRouter } from "../views.js";

const [OWNER, ADMIN, EDITOR, VIEWER, SPACE, KIND] = Array.from(
  { length: 6 },
  () => randomUUID()
) as [string, string, string, string, string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [ADMIN, "admin"],
    [EDITOR, "editor"],
    [VIEWER, "viewer"],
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
}, 120_000);

const ctxOf = async (userId: string, over: Record<string, unknown> = {}) =>
  ({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: SPACE,
    ...over,
  }) as never;

async function agentOf(person: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, $2, 'agent', $3, 'claude-code')`,
    [id, `${id}@x.test`, person]
  );
  return id;
}

/** A list of invoices that belongs to `person`. */
async function view(person: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into views (id, user_id, workspace_id, type, category, name, scope_profile_ids, config, query, metadata)
     values ($1, $2, $3, 'table', 'structured', 'Invoices', $4, '{}'::jsonb, '{}'::jsonb, '{"kept": true}'::jsonb)`,
    [id, person, SPACE, [KIND]]
  );
  return id;
}

/** `person`'s agent asks to change their view. */
async function asked(person: string, change: Record<string, unknown>) {
  const viewId = await view(person);
  const agent = await agentOf(person);
  const ctx = await ctxOf(person, {
    agentUserId: agent,
    scopes: ["hub-protocol.read", "hub-protocol.write"],
  });
  const out = (await runWithActingAgent(agent, () =>
    hubViewsRouter
      .createCaller(ctx)
      .updateView({ userId: person, viewId, agentUserId: agent, ...change })
  )) as { proposalId?: string };
  expect(out.proposalId, JSON.stringify(out)).toEqual(expect.any(String));
  return { viewId, proposalId: out.proposalId! };
}
/** What an agent asks is filed in its person's session: `userId` takes part. */
async function takesPart(userId: string, proposalId: string) {
  const [row] = await q<{ session_id: string }>(
    `select session_id from proposals where id = $1`,
    [proposalId]
  );
  expect(row!.session_id).toEqual(expect.any(String));
  const room = randomUUID();
  await q(
    `insert into channels (id, user_id, workspace_id, title, channel_type, status, context_object_type, context_object_id)
     values ($1, $2, $3, 'Room', 'group', 'active', 'focus_session', $4)`,
    [room, EDITOR, SPACE, row!.session_id]
  );
  await q(`update focus_sessions set channel_id = $1 where id = $2`, [
    room,
    row!.session_id,
  ]);
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind) values ($1, $2, $3, 'human')`,
    [randomUUID(), room, userId]
  );
}
const approve = async (userId: string, proposalId: string) =>
  proposalsRouter.createCaller(await ctxOf(userId)).approve({ proposalId });
const stored = async (id: string) =>
  (
    await q<{
      name: string;
      user_id: string;
      metadata: Record<string, unknown>;
    }>(`select name, user_id, metadata from views where id = $1`, [id])
  )[0];
const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from proposals where id = $1`, [
      id,
    ])
  )[0]!.status;

describe("an approved change to a view", () => {
  it.each([
    ["the person whose view it is", EDITOR],
    ["an admin who takes part in the session", ADMIN],
  ])("is made on the yes of %s", async (_who, approver) => {
    const { viewId, proposalId } = await asked(EDITOR, {
      name: "Unpaid",
      metadata: { note: "by hand" },
    });
    expect((await stored(viewId))!.name).toBe("Invoices");
    if (approver !== EDITOR) await takesPart(approver, proposalId);
    await approve(approver, proposalId);
    // It stays its person's, and what the change does not name stays.
    expect(await stored(viewId)).toEqual({
      name: "Unpaid",
      user_id: EDITOR,
      metadata: { kept: true, note: "by hand" },
    });
    expect(await statusOf(proposalId)).toBe("approved");
  });

  it("waits for somebody who may decide it", async () => {
    const { viewId, proposalId } = await asked(EDITOR, { name: "Unpaid" });
    for (const other of [VIEWER, ADMIN, OWNER])
      await expect(approve(other, proposalId)).rejects.toThrow();
    expect((await stored(viewId))!.name).toBe("Invoices");
    expect(await statusOf(proposalId)).toBe("pending");
  });

  it("that cannot be made does not read approved, and can be approved again", async () => {
    const { viewId, proposalId } = await asked(EDITOR, { name: "Unpaid" });
    await q(`delete from views where id = $1`, [viewId]);
    await expect(approve(EDITOR, proposalId)).rejects.toThrow();
    expect(await statusOf(proposalId)).toBe("approval_failed");

    await q(
      `insert into views (id, user_id, workspace_id, type, category, name, scope_profile_ids, config, query, metadata)
       values ($1, $2, $3, 'table', 'structured', 'Back', $4, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb)`,
      [viewId, EDITOR, SPACE, [KIND]]
    );
    await approve(EDITOR, proposalId);
    expect((await stored(viewId))!.name).toBe("Unpaid");
    expect(await statusOf(proposalId)).toBe("approved");
  });

  it("opens no other view: a colleague's own change is still refused", async () => {
    const { viewId } = await asked(EDITOR, { name: "Unpaid" });
    await expect(
      viewsRouter
        .createCaller(await ctxOf(ADMIN))
        .update({ id: viewId, name: "Mine now" })
    ).rejects.toThrow();
    expect((await stored(viewId))!.name).toBe("Invoices");
  });

  it("is shown whole before it is approved", () => {
    const shown = buildProposalChanges(
      { id: "v", name: "Unpaid", metadata: { note: "by hand" } },
      "update"
    ).map((change) => change.path);
    expect(shown).toEqual(expect.arrayContaining(["name", "metadata"]));
  });
});
