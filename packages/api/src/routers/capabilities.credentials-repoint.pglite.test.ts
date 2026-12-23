/**
 * Adding a key for a capability whose fixed key is GONE re-points the tool to
 * the new key, in one governed write; a live fixed key is never replaced.
 * Through the real `capabilities.credentials.add` and `connectors.intakeOffers`
 * (what Sources reads) on real Postgres (PGlite).
 *
 * THE DEFECT (S5, 22 Dec 2026): the tool kept `vault://<deleted>`; the new key
 * was never used and Sources kept saying the capability was not connected.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the fixed key is gone, a new key is added: the tool reads the new key, the
 *    history has an entry, and Sources says "connected";
 *  - the fixed key is live: nothing is replaced, and the answer says so;
 *  - another person adds a key: this person's tool is not touched;
 *  - an agent adds the key: a proposal is filed, the tool is not written.
 *
 * Stubbed: the connection broker, the audit event append (asserted as a call),
 * the request logging / read-only middleware.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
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
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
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
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isControlPlaneBrokered: () => false,
  resolveBroker: async () => ({
    ok: true,
    broker: {
      listIntegrationsResult: async () => ({ ok: true, integrations: [] }),
      listConnectionsResult: async () => ({ ok: true, connections: [] }),
    },
  }),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn(async () => null) }));
vi.mock("../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { runWithActingAgent } from "@synap/database";
import { capabilitiesRouter } from "./capabilities.js";
import { connectorsRouter } from "./connectors-trpc.js";
import { auditLog } from "../utils/audit-log.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const OTHER = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();

const ctxOf = (userId: string, agentUserId?: string) =>
  ({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: null,
    ...(agentUserId ? { agentUserId } : {}),
  }) as unknown as Context;

const addKey = (userId: string, capabilityId: string, agentUserId?: string) => {
  const call = () =>
    capabilitiesRouter
      .createCaller(ctxOf(userId, agentUserId))
      .credentials.add({ capabilityId, label: "New key", value: "sk-new" });
  return agentUserId ? runWithActingAgent(agentUserId, call) : call();
};

const sourcesState = async (userId: string) => {
  const res = await connectorsRouter
    .createCaller(ctxOf(userId))
    .intakeOffers({ intake: "booking" });
  return res.offers.find((o) => o.packageSlug === "zed")?.state;
};

/** A capability with one tool on a fixed key (the secret is seeded unless `gone`). */
async function install(opts: { keyOwner: string | null; deleted?: boolean }) {
  const [cap, tool, oldSecret] = [randomUUID(), randomUUID(), randomUUID()];
  if (opts.keyOwner) {
    await q(
      `insert into secrets (id, user_id, name, type, deleted_at) values ($1, $2, 'old', 'api_key', $3)`,
      [oldSecret, opts.keyOwner, opts.deleted ? new Date() : null]
    );
  }
  await q(
    `insert into capabilities (id, created_by, workspace_id, name, metadata)
     values ($1, $2, $3, 'Zed Bookings', $4::jsonb)`,
    [cap, OWNER, WS, JSON.stringify({ templateKey: "zed" })]
  );
  await q(
    `insert into tools (id, name, created_by, workspace_id, credential_ref, approved, metadata)
     values ($1, 'zed_book', $2, $3, $4, true, $5::jsonb)`,
    [
      tool,
      OWNER,
      WS,
      `vault://${oldSecret}`,
      JSON.stringify({ sync: { kinds: { booking: { arrival: "push" } } } }),
    ]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type)
     values (gen_random_uuid(), 'tool', $1, 'capability', $2, 'member_of')`,
    [tool, cap]
  );
  return { cap, tool, oldSecret };
}

const refOf = async (tool: string) =>
  (
    await q<{ credential_ref: string; approved: boolean }>(
      `select credential_ref, approved from tools where id = $1`,
      [tool]
    )
  ).rows[0]!;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The access floor reads `users`: an owner with no row reads as invisible.
  for (const [id, type] of [
    [OWNER, "human"],
    [OTHER, "human"],
  ] as const) {
    await q(
      `insert into users (id, email, user_type) values ($1, $1 || '@x.test', $2)`,
      [id, type]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'owner')`,
    [OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Alpha', $2, '{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $1, $3, 'editor')`,
    [WS, OWNER, AGENT]
  );
}, 120_000);

beforeEach(async () => {
  vi.mocked(auditLog).mockClear();
  for (const t of ["capabilities", "tools", "links", "secrets", "proposals"])
    await q(`delete from ${t}`);
});

describe("capabilities.credentials.add re-points a tool whose fixed key is gone", () => {
  it("a deleted fixed key + a new key: the tool reads the new key, it is in the history, and Sources says connected", async () => {
    const { cap, tool } = await install({ keyOwner: OWNER, deleted: true });
    expect(await sourcesState(OWNER)).toBe("installed");

    const out = await addKey(OWNER, cap);

    expect(out.keyUse).toMatchObject({ repointed: [tool], failed: [] });
    expect((await refOf(tool)).credential_ref).toBe(`vault://${out.id}`);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "tool",
        subjectId: tool,
        action: "update",
        data: expect.objectContaining({ to: `vault://${out.id}` }),
      })
    );
    expect(await sourcesState(OWNER)).toBe("connected");
  });

  it("a fixed key that never existed re-points the same way", async () => {
    const { cap, tool } = await install({ keyOwner: null });
    const out = await addKey(OWNER, cap);
    expect(out.keyUse.repointed).toEqual([tool]);
    expect((await refOf(tool)).credential_ref).toBe(`vault://${out.id}`);
  });

  it("a LIVE fixed key is never replaced, and the answer says it is kept", async () => {
    const { cap, tool, oldSecret } = await install({ keyOwner: OWNER });
    const out = await addKey(OWNER, cap);
    expect(out.keyUse).toMatchObject({
      repointed: [],
      proposed: [],
      keptFixedKey: [tool],
    });
    expect((await refOf(tool)).credential_ref).toBe(`vault://${oldSecret}`);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("a key added by another person never re-points this person's tool", async () => {
    const { cap, tool, oldSecret } = await install({
      keyOwner: OWNER,
      deleted: true,
    });
    const out = await addKey(OTHER, cap);
    // Not even attempted: the tool is not the caller's, so it is never handed
    // to the tool door (which would refuse it, landing in `failed`).
    expect(out.keyUse).toEqual({
      repointed: [],
      proposed: [],
      keptFixedKey: [],
      failed: [],
    });
    expect((await refOf(tool)).credential_ref).toBe(`vault://${oldSecret}`);
  });

  it("an agent's key files a proposal instead of writing the tool", async () => {
    const { cap, tool, oldSecret } = await install({
      keyOwner: OWNER,
      deleted: true,
    });
    const out = await addKey(OWNER, cap, AGENT);
    expect(out.keyUse.repointed).toEqual([]);
    expect(out.keyUse.proposed).toEqual([
      { toolId: tool, proposalId: expect.any(String) },
    ]);
    expect((await refOf(tool)).credential_ref).toBe(`vault://${oldSecret}`);
    const [p] = (
      await q<{ status: string }>(
        `select status from proposals where id = $1`,
        [out.keyUse.proposed[0]!.proposalId]
      )
    ).rows;
    expect(p).toMatchObject({ status: "pending" });
  });
});
