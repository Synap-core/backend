/**
 * A request may name a space in its data. Its executor asks whoever approves
 * for a seat that writes in THAT space, whatever space the row is in.
 *
 * Real: the tables and the executors. Stood in for: the event log, the outside
 * call and the presence proof.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    call: vi.fn(async () => ({ success: true, status: 200, body: {} })),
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
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../connectors/external-dispatch.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerProviderAction: h.call,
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
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { reconcileApprovedProperties } from "../../services/proposals/reconcile-proposal-properties.js";
import { proposalExecRegistry } from "./execution-registry.js";
import "../proposals.js";

const ids = (n: number) => Array.from({ length: n }, () => randomUUID());
const [APPROVER, OTHER, AGENT] = ids(3) as [string, string, string];
/** The approver writes in OURS, only reads READ_ONLY, has no seat in THEIRS. */
const [OURS, READ_ONLY, THEIRS] = ids(3) as [string, string, string];
const SECRET = randomUUID();

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;
const count = async (sql: string, p?: unknown[]) =>
  Number((await q<{ n: number }>(sql, p))[0]!.n);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type] of [
    [APPROVER, "human"],
    [OTHER, "human"],
    [AGENT, "agent"],
  ])
    await q(`insert into users (id, email, user_type) values ($1, $2, $3)`, [
      id,
      `${id}@x.test`,
      type,
    ]);
  for (const id of [OURS, READ_ONLY, THEIRS])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
      [id, OTHER]
    );
  for (const [space, role] of [
    [OURS, "editor"],
    [READ_ONLY, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, APPROVER, role]
    );
  await q(
    `insert into secrets (id, user_id, name, type) values ($1, $2, 'Key', 'api_key')`,
    [SECRET, APPROVER]
  );
}, 120_000);

beforeEach(async () => {
  h.call.mockClear();
  await h.client!.exec(
    `delete from proposals; delete from vault_grants; delete from property_defs; update workspaces set settings = '{}'::jsonb;`
  );
});

/** Approve a request filed in OURS, its data as given. */
async function approve(
  key: string,
  targetType: string,
  proposalType: string,
  data: Record<string, unknown>
) {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, workspace_id, created_by, subject_user_id, created_at, updated_at)
     values ($1, 'pending', $2, $3, $4, $5::jsonb, '[]', '[]', $6, $7, $7, now(), now())`,
    [
      id,
      targetType,
      proposalType,
      randomUUID(),
      JSON.stringify(data),
      OURS,
      APPROVER,
    ]
  );
  const done = proposalExecRegistry.resolveExact(key)!.execute({
    proposal: {
      id,
      targetType,
      proposalType,
      // A secret's request is about the secret.
      targetId: proposalType === "grant" ? SECRET : OURS,
      workspaceId: OURS,
      sessionId: null,
      projectId: null,
      agentUserId: null,
      createdBy: APPROVER,
      subjectUserId: APPROVER,
      sourceMessageId: null,
      data,
    },
    payload: data,
    userId: APPROVER,
    input: { proposalId: id },
    ctx: {},
    deps: { reportProposalOutcome: vi.fn(), emitProposalReviewed: vi.fn() },
  } as never);
  return { id, done };
}

const settingsOf = (space: string, key: string) =>
  count(
    `select count(*) as n from workspaces where id = $1 and settings ? $2`,
    [space, key]
  );

interface Kind {
  /** The request's data, naming `space`. */
  data: (space: string) => Record<string, unknown>;
  /** How much of it is written, in `space`. */
  written: (space: string) => Promise<number>;
  /** False: a request in one's own space is proven by the kind's own tests. */
  appliesHere?: false;
}
const update = (
  operation: string,
  rest: Record<string, unknown>,
  settingsKey: string
): Kind => ({
  data: (space) => ({
    data: { operation, targetWorkspaceId: space, ...rest },
  }),
  written: (space) => settingsOf(space, settingsKey),
});

const KINDS: Record<string, [string, Kind]> = {
  "a field": [
    "property_def/create",
    {
      data: (space) => ({
        data: { workspaceId: space, slug: "mood", valueType: "string" },
      }),
      written: () =>
        count(`select count(*) as n from property_defs where slug = 'mood'`),
    },
  ],
  "access to a secret": [
    "vault/grant",
    {
      data: (space) => ({
        data: {
          secretId: SECRET,
          grantedTo: AGENT,
          workspaceId: space,
          scope: "once",
        },
      }),
      written: (space) =>
        count(
          `select count(*) as n from vault_grants where workspace_id = $1`,
          [space]
        ),
    },
  ],
  "a role": [
    "role/create",
    {
      data: (space) => ({
        data: { workspaceId: space, name: "Reader", permissions: {} },
      }),
      written: () => count(`select count(*) as n from roles`),
      appliesHere: false,
    },
  ],
  "an outside call": [
    "provider.action",
    {
      data: (space) => ({
        provider: "nango://mail",
        method: "POST",
        path: "/send",
        workspaceId: space,
      }),
      written: async () => h.call.mock.calls.length,
    },
  ],
  "a space's brief": [
    "workspace/update",
    update("update_brief", { patch: { purpose: "Work" } }, "onboarding"),
  ],
  "a space's icon": [
    "workspace/update",
    update("set_identity_icon", { icon: "glyph:rocket" }, "identity"),
  ],
  "a health finding set aside": [
    "workspace/update",
    update(
      "set_health_ignore",
      { key: "always-on-skills", reason: "Meant" },
      "healthIgnores"
    ),
  ],
  "a space's start page": [
    "workspace/update",
    {
      ...update("set_primary_surface", { primarySurface: null }, "layout"),
      appliesHere: false,
    },
  ],
};

describe.each(Object.entries(KINDS))("%s", (_what, [key, kind]) => {
  const [targetType, proposalType] = key.includes("/")
    ? (key.split("/") as [string, string])
    : ["provider", key];

  it.each([
    ["where they only read", READ_ONLY],
    ["where they hold no seat", THEIRS],
  ])("is refused in a space %s", async (_where, space) => {
    const { id, done } = await approve(
      key,
      targetType,
      proposalType,
      kind.data(space)
    );
    await expect(done).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await kind.written(space)).toBe(0);
    const [row] = await q<{ status: string }>(
      `select status from proposals where id = $1`,
      [id]
    );
    expect(row!.status).toBe("pending");
  });

  if (kind.appliesHere !== false)
    it("is applied in a space where they write", async () => {
      const { done } = await approve(
        key,
        targetType,
        proposalType,
        kind.data(OURS)
      );
      await expect(done).resolves.toMatchObject({ success: true });
      expect(await kind.written(OURS)).toBe(1);
    });
});

it("access to a secret names an agent or a space", async () => {
  const { done } = await approve("vault/grant", "vault", "grant", {
    data: { secretId: SECRET, scope: "once" },
  });
  await expect(done).rejects.toThrow();
  expect(await count(`select count(*) as n from vault_grants`)).toBe(0);
});

describe("a field its kind lacks, met while a record is approved", () => {
  const KIND = randomUUID();
  beforeAll(async () => {
    await q(
      `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, is_active)
       values ($1, 'visit', 'Visit', 'system', 'kind', 'pod', true)`,
      [KIND]
    );
  });

  it.each([
    ["where they write", OURS, ["mood"]],
    ["where they only read", READ_ONLY, []],
    ["where they hold no seat", THEIRS, []],
  ])("in a space %s", async (_where, space, made) => {
    const { properties, createdDefSlugs } = await reconcileApprovedProperties({
      properties: { mood: "calm" },
      profileId: KIND,
      workspaceId: space,
      userId: APPROVER,
    });
    // The record keeps its value, whether or not the kind gets the field.
    expect(properties).toEqual({ mood: "calm" });
    expect(createdDefSlugs).toEqual(made);
    expect(
      await count(`select count(*) as n from property_defs where slug = 'mood'`)
    ).toBe(made.length);
  });
});
