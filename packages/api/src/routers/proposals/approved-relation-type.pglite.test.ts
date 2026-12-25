/**
 * An approved relation type is made during the yes, once, and the request reads
 * approved only then.
 *
 * Asked at its real door, approved at the door a person uses, on PGlite.
 * Stubbed: storage, side effects, the event log's own append.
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
import { relationDefsRouter } from "../relation-defs.js";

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

const ctxOf = async (userId: string, agentUserId?: string) =>
  ({
    db: await h.init(),
    authenticated: true,
    userId,
    workspaceId: SPACE,
    ...(agentUserId ? { agentUserId } : {}),
  }) as never;

/** `person`, or an agent of theirs, asks for a relation type. */
async function asked(slug: string, person: string, through?: "agent") {
  const agent = through ? randomUUID() : undefined;
  if (agent)
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type)
       values ($1, $2, 'agent', $3, 'claude-code')`,
      [agent, `${agent}@x.test`, person]
    );
  const ctx = await ctxOf(person, agent);
  const ask = () =>
    relationDefsRouter.createCaller(ctx).create({
      slug,
      displayName: "Pays for",
      isDirectional: false,
    });
  const out = (await (agent ? runWithActingAgent(agent, ask) : ask())) as {
    proposalId?: string;
  };
  expect(out.proposalId, JSON.stringify(out)).toEqual(expect.any(String));
  const [row] = await q<{ data: { data: { id: string } } }>(
    `select data from proposals where id = $1`,
    [out.proposalId]
  );
  return { proposalId: out.proposalId!, defId: row!.data.data.id };
}
const approve = async (userId: string, proposalId: string) =>
  proposalsRouter.createCaller(await ctxOf(userId)).approve({ proposalId });
const types = (slug: string) =>
  q(
    `select id, display_name, is_directional, workspace_id from relation_defs where slug = $1`,
    [slug]
  );
const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from proposals where id = $1`, [
      id,
    ])
  )[0]!.status;

describe("an approved relation type", () => {
  it.each([
    ["an admin, asked by a viewer", "pays_for", ADMIN, VIEWER, undefined],
    ["the owner, asked by a viewer", "paid_by", OWNER, VIEWER, undefined],
    ["the person behind the agent that asked", "owes", EDITOR, EDITOR, "agent"],
  ] as const)(
    "is made on the yes of %s",
    async (_who, slug, who, by, through) => {
      const { proposalId, defId } = await asked(slug, by, through);
      expect(await types(slug)).toEqual([]);
      const requests = await q(`select id from proposals`);
      await approve(who, proposalId);
      expect(await types(slug)).toEqual([
        {
          id: defId,
          display_name: "Pays for",
          is_directional: false,
          workspace_id: SPACE,
        },
      ]);
      expect(await statusOf(proposalId)).toBe("approved");
      expect(await q(`select id from proposals`)).toHaveLength(requests.length);
    }
  );

  it("waits for somebody who may decide it", async () => {
    const { proposalId } = await asked("waits_for", VIEWER);
    await expect(approve(VIEWER, proposalId)).rejects.toThrow();
    expect(await types("waits_for")).toEqual([]);
    expect(await statusOf(proposalId)).toBe("pending");
  });

  it("does not rename a type somebody made in the meantime", async () => {
    const { proposalId } = await asked("invoices", VIEWER);
    await q(
      `insert into relation_defs (id, slug, display_name, workspace_id, user_id) values ($1, 'invoices', 'Theirs', $2, $3)`,
      [randomUUID(), SPACE, EDITOR]
    );
    await expect(approve(ADMIN, proposalId)).rejects.toThrow();
    expect(await types("invoices")).toMatchObject([{ display_name: "Theirs" }]);
    expect(await statusOf(proposalId)).toBe("approval_failed");
  });
});
