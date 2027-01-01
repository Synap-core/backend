/**
 * `POST /commands/execute`: a command runs at once only for a pod admin who
 * asks as themselves, and only when the permission check lets it through.
 * Every other request is filed and waits; with the operator's switch off,
 * nothing is filed.
 *
 * Real: the tables, the door, the permission check (but where a test gives its
 * answer). Stood in for: the shell, which records what it is given.
 */
import {
  describe,
  it,
  expect,
  afterEach,
  beforeAll,
  beforeEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** What the permission check answers; unset, it is asked for real. */
    answer: null as null | { granted: true },
    ran: [] as string[],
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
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
vi.mock(
  "../../../utils/chat-realtime-broadcast.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    emitChatEvent: () => undefined,
  })
);
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../../../services/presence/mode.js", async () =>
  (
    await import("../../../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

vi.mock("child_process", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  execFileSync: (_shell: string, args: string[]) => {
    h.ran.push(args[1]!);
    return "done";
  },
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../utils/permission-check.js")>();
  return {
    ...actual,
    checkPermissionOrPropose: async (
      opts: Parameters<typeof actual.checkPermissionOrPropose>[0]
    ) => h.answer ?? actual.checkPermissionOrPropose(opts),
  };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { registerCommandsRoutes } from "./commands.js";

const [ADMIN, MEMBER, ADMINS_AGENT, MEMBERS_AGENT, POD_ADMIN_SPACE] =
  Array.from({ length: 5 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
    string,
  ];
const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type, owner] of [
    [ADMIN, "human", null],
    [MEMBER, "human", null],
    [ADMINS_AGENT, "agent", ADMIN],
    [MEMBERS_AGENT, "agent", MEMBER],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id, agent_type) values ($1, $2, $3, $4, $5)`,
      [id, `${id}@x.test`, type, owner, type === "agent" ? "claude-code" : null]
    );
  // Each agent's key is linked to its person.
  for (const [agent, person] of [
    [ADMINS_AGENT, ADMIN],
    [MEMBERS_AGENT, MEMBER],
  ])
    await q(
      `insert into api_keys (id, user_id, linked_user_id, key_name, key_prefix, key_hash, scope, is_active) values ($1, $2, $3, 'Agent', 'synap', $2, '{}', true)`,
      [randomUUID(), agent, person]
    );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Pod', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_SPACE, ADMIN]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), POD_ADMIN_SPACE, ADMIN]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from proposals;`);
  h.answer = null;
  h.ran.length = 0;
  vi.stubEnv("SYNAP_LOCAL_TERMINAL", "1");
});
afterEach(() => vi.unstubAllEnvs());

interface Caller {
  userId: string;
  agentUserId?: string;
  keyType: string;
}
const CALLERS: Record<string, Caller> = {
  "a member": { userId: MEMBER, keyType: "user_pat" },
  "a member's agent": {
    userId: MEMBER,
    agentUserId: MEMBERS_AGENT,
    keyType: "hub_inbound",
  },
  "a pod admin's agent": {
    userId: ADMIN,
    agentUserId: ADMINS_AGENT,
    keyType: "hub_inbound",
  },
  "the AI service, for a pod admin": { userId: ADMIN, keyType: "is_internal" },
};
async function ask(caller: Caller) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", caller.userId);
    c.set("keyType", caller.keyType);
    if (caller.agentUserId) c.set("agentUserId", caller.agentUserId);
    await next();
  });
  registerCommandsRoutes(app);
  const res = await app.request("/commands/execute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command: "ls -la", reason: "To look" }),
  });
  return (await res.json()) as { status?: string; message?: string };
}
const filed = async () =>
  await q(`select target_type, proposal_type, status from proposals`);

describe.each(Object.entries(CALLERS))("%s", (_who, caller) => {
  it.each(["", "1"])(
    "is filed, and nothing runs (lab pod: %j)",
    async (lab) => {
      vi.stubEnv("SYNAP_LAB_POD", lab);
      expect(await ask(caller)).toMatchObject({ status: "proposed" });
      expect(await filed()).toEqual([
        { target_type: "command", proposal_type: "execute", status: "pending" },
      ]);
      expect(h.ran).toEqual([]);
    }
  );

  it("runs nothing at once, whatever the permission check answers", async () => {
    h.answer = { granted: true };
    expect(await ask(caller)).toMatchObject({
      status: "denied",
      message: expect.stringMatching(/once a pod admin approves it/),
    });
    expect(h.ran).toEqual([]);
  });

  it("with commands turned off, nothing is filed", async () => {
    vi.stubEnv("SYNAP_LOCAL_TERMINAL", "");
    expect(await ask(caller)).toMatchObject({ status: "denied" });
    expect(await filed()).toEqual([]);
    expect(h.ran).toEqual([]);
  });
});

it("a pod admin who asks as themselves runs what the check lets through", async () => {
  h.answer = { granted: true };
  expect(await ask({ userId: ADMIN, keyType: "user_pat" })).toMatchObject({
    status: "executed",
    exitCode: 0,
  });
  expect(h.ran).toEqual(["ls -la"]);
});
