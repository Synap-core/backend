/**
 * `addCredentialWithKeyUse` (the add door both tRPC and Hub REST call): adds the
 * key, and for a vault key with no context of its own re-points a tool whose
 * fixed key is gone; and a failing audit write never turns a written re-point
 * into a failed one.
 *
 * Rows rule out: a door that adds the key and forgets the re-point; a key with
 * its own context (an account hint) re-pointing tools; an audit failure folded
 * into `failed` while the tool was in fact re-pointed.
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
vi.mock("../../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isControlPlaneBrokered: () => false,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));

import { addCredentialWithKeyUse } from "./capability-connections.js";
import { auditLog } from "../../utils/audit-log.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const WS = randomUUID();
let CAP = "";
let TOOL = "";

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1, 'o@x.test', 'human')`,
    [OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Alpha', $2, '{}'::jsonb)`,
    [WS, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  vi.mocked(auditLog)
    .mockReset()
    .mockResolvedValue(null as never);
  for (const t of ["capabilities", "tools", "links", "secrets"])
    await q(`delete from ${t}`);
  CAP = randomUUID();
  TOOL = randomUUID();
  await q(
    `insert into capabilities (id, created_by, workspace_id, name, metadata)
     values ($1, $2, $3, 'Zed', '{}'::jsonb)`,
    [CAP, OWNER, WS]
  );
  // A fixed key that never existed: the ref is dead.
  await q(
    `insert into tools (id, name, created_by, workspace_id, credential_ref, approved, metadata)
     values ($1, 'zed_book', $2, $3, $4, true, '{}'::jsonb)`,
    [TOOL, OWNER, WS, `vault://${randomUUID()}`]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type)
     values (gen_random_uuid(), 'tool', $1, 'capability', $2, 'member_of')`,
    [TOOL, CAP]
  );
});

const add = (
  over: Record<string, unknown>,
  updateTool = vi.fn(async () => ({
    status: "updated" as const,
    proposalId: null,
  }))
) =>
  addCredentialWithKeyUse(
    {
      capabilityId: CAP,
      actorUserId: OWNER,
      label: "Key",
      value: "sk-new",
      ...over,
    },
    updateTool
  ).then((out) => ({ out, updateTool }));

describe("addCredentialWithKeyUse", () => {
  it("a vault key re-points a tool whose fixed key is gone, through the door it is given", async () => {
    const { out, updateTool } = await add({});
    expect(out.keyUse.repointed).toEqual([TOOL]);
    expect(updateTool).toHaveBeenCalledWith({
      id: TOOL,
      credentialRef: `vault://${out.id}`,
    });
  });

  it("a key with its own context re-points nothing", async () => {
    const { out, updateTool } = await add({ accountHint: "work" });
    expect(out.keyUse.repointed).toEqual([]);
    expect(updateTool).not.toHaveBeenCalled();
  });

  it("an audit write that fails does not mark the re-pointed tool as failed", async () => {
    vi.mocked(auditLog).mockRejectedValue(new Error("audit down"));
    const { out } = await add({});
    expect(out.keyUse).toMatchObject({ repointed: [TOOL], failed: [] });
  });

  it("a tool update that fails IS reported as failed, and is not audited (control)", async () => {
    const { out } = await add(
      {},
      vi.fn(async () => {
        throw new Error("refused");
      }) as never
    );
    expect(out.keyUse).toMatchObject({
      repointed: [],
      failed: [{ toolId: TOOL, reason: "refused" }],
    });
    expect(auditLog).not.toHaveBeenCalled();
  });
});
