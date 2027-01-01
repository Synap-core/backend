/**
 * What one may change directly is what one may approve: a change to a
 * knowledge entry and a capability's own default look, asked for in no space
 * and approved by whoever asked.
 *
 * Real: the tables, the approve door, the review ladder, the executors and the
 * rule each direct door asks. Stood in for: the presence proof.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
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
import { proposalsRouter } from "../proposals.js";

const [OWNER, OTHER, CAPABILITY] = Array.from({ length: 3 }, () =>
  randomUUID()
) as [string, string, string];
const KEY = "deploy:backend";

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, OTHER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from proposals; delete from knowledge_keys; delete from capabilities;`
  );
  await q(
    `insert into knowledge_keys (id, key, namespace, slug, value, version, status, author)
     values ($1, $2, 'deploy', 'backend', 'before', 1, 'active', $3)`,
    [randomUUID(), KEY, OWNER]
  );
  await q(
    `insert into capabilities (id, created_by, name, approved, metadata) values ($1, $2, 'Mail', true, '{}')`,
    [CAPABILITY, OWNER]
  );
});

const stateOf = async () => ({
  key: await q(`select value, status from knowledge_keys`),
  look: await q(`select metadata from capabilities`),
});

/** Each asks for its own request, and approves it. */
async function asksAndApproves(
  person: string,
  kind: string,
  data: Record<string, unknown>
) {
  const id = randomUUID();
  const [targetType, proposalType] = kind.split("/");
  await q(
    `insert into proposals (id, status, target_type, proposal_type, target_id, data, comments, revision_history, created_by, subject_user_id, created_at, updated_at)
     values ($1, 'pending', $2, $3, $4, $5::jsonb, '[]', '[]', $6, $6, now(), now())`,
    [
      id,
      targetType,
      proposalType,
      randomUUID(),
      JSON.stringify({ sourceId: person, data }),
      person,
    ]
  );
  return proposalsRouter
    .createCaller({
      db: await h.init(),
      authenticated: true,
      userId: person,
      workspaceId: null,
    } as never)
    .approve({ proposalId: id });
}

describe.each([
  ["knowledgeKey/update", { key: KEY, value: "after", before: "before" }],
  ["knowledgeKey/archive", { key: KEY }],
  [
    "capability/renderer.set",
    {
      capabilityId: CAPABILITY,
      scope: "capability",
      pages: [
        {
          id: "p",
          label: "Page",
          ref: { kind: "cell", cellKey: "entity-card" },
        },
      ],
    },
  ],
])("%s, in no space", (kind, data) => {
  it("is not applied on the yes of somebody who may not make it", async () => {
    const before = await stateOf();
    await expect(asksAndApproves(OTHER, kind, data)).rejects.toThrow();
    expect(await stateOf()).toEqual(before);
  });

  it("is applied on its owner's", async () => {
    const before = await stateOf();
    await asksAndApproves(OWNER, kind, data);
    expect(await stateOf()).not.toEqual(before);
  });
});
