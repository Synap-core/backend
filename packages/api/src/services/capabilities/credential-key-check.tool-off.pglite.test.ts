/**
 * A key is tested only with a tool that is switched on. Through the real doors
 * (`tools.update`, `setToolApproved`, `capabilities.credentials.add` and
 * `.check`) and the real dispatcher, read off what LEAVES the pod.
 *
 * Stubbed: the governance answer (granted), the vault's decrypt (a key's value
 * is its id), the outward HTTP, and the delivery of facts after the commit.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
    /** Each request that left the pod: `<address> <Authorization header>`. */
    sent: [] as string[],
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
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
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../utils/vault-resolver.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveVaultSecret: async (id: string) => id,
}));
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (url: string, init: RequestInit = {}) => {
    h.sent.push(
      `${url} ${new Headers(init.headers).get("authorization") ?? ""}`
    );
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  },
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { capabilitiesRouter } from "../../routers/capabilities.js";
import { toolsRouter } from "../../routers/tools.js";
import type { Context } from "../../types/context.js";
import { setToolApproved } from "./set-tool-approved.js";

const q = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const OWNER = randomUUID();
const EDITOR = randomUUID();
const MEMBER = randomUUID();
const TEAM = randomUUID();
const SERVICE = { baseUrl: "https://api.example.com" };
const ELSEWHERE = { baseUrl: "https://elsewhere.example.net" };
let CAP = "";
let TOOL = "";
/** The tool's own key, its owner's. */
let OWNERS_KEY = "";

const ctxOf = (userId: string) =>
  ({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: null,
  }) as unknown as Context;
const tools = (userId: string) => toolsRouter.createCaller(ctxOf(userId));
const keys = (userId: string) =>
  capabilitiesRouter.createCaller(ctxOf(userId)).credentials;

/** `userId` saves a key, then it is tested, as the page does. */
async function savedAndTested(userId: string) {
  const key = await keys(userId).add({
    capabilityId: CAP,
    label: "My key",
    value: "sk-mine",
  });
  const check = await keys(userId).check({
    capabilityId: CAP,
    credentialId: key.id,
  });
  return { key: key.id, check };
}

const stored = async (key: string) =>
  (await q(`select 1 from secrets where id = $1 and deleted_at is null`, [key]))
    .length === 1;
const isOn = async (tool: string) =>
  (
    await q<{ approved: boolean }>(`select approved from tools where id = $1`, [
      tool,
    ])
  )[0]!.approved;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, EDITOR, MEMBER])
    await q(
      `insert into users (id, email, user_type) values ($1, $1 || '@x.test', 'human')`,
      [id]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Team', $2, '{}'::jsonb)`,
    [TEAM, OWNER]
  );
  for (const [id, role] of [
    [OWNER, "owner"],
    [EDITOR, "editor"],
    [MEMBER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
      [TEAM, id, role]
    );
}, 120_000);

beforeEach(async () => {
  h.sent.length = 0;
  for (const t of ["capabilities", "tools", "skills", "links", "secrets"])
    await q(`delete from ${t}`);
  CAP = randomUUID();
  TOOL = randomUUID();
  OWNERS_KEY = randomUUID();
  const skill = randomUUID();
  await q(
    `insert into secrets (id, user_id, name, type) values ($1, $2, 'k', 'api_key')`,
    [OWNERS_KEY, OWNER]
  );
  await q(
    `insert into capabilities (id, created_by, workspace_id, name, metadata)
     values ($1, $2, $3, 'Acme', '{"keyCheck":{"skill":"acme_me"}}'::jsonb)`,
    [CAP, OWNER, TEAM]
  );
  await q(
    `insert into tools (id, name, kind, executor, created_by, workspace_id, credential_ref, approved, config, input_schema, metadata)
     values ($1, 'acme_api', 'api', 'is-agent', $2, $3, $4, true, $5::jsonb, '{}'::jsonb, '{}'::jsonb)`,
    [TOOL, OWNER, TEAM, `vault://${OWNERS_KEY}`, JSON.stringify(SERVICE)]
  );
  await q(
    `insert into skills (id, name, kind, user_id, provider_spec) values ($1, 'acme_me', 'declarative', $2, $3::jsonb)`,
    [
      skill,
      OWNER,
      JSON.stringify({ tool: "acme_api", method: "GET", pathTemplate: "/me" }),
    ]
  );
  for (const [type, id] of [
    ["tool", TOOL],
    ["skill", skill],
  ])
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type)
       values (gen_random_uuid(), $1, $2, 'capability', $3, 'member_of')`,
      [type, id, CAP]
    );
});

describe("testing a saved key", () => {
  it("the tool is on: the key goes to its service", async () => {
    const { key, check } = await savedAndTested(MEMBER);
    expect(check).toEqual({ status: "ok" });
    expect(h.sent).toEqual([`https://api.example.com/me Bearer ${key}`]);
  });

  it("somebody changed the tool: nothing leaves the pod, the key is kept, and the answer says why", async () => {
    await tools(EDITOR).update({ id: TOOL, config: ELSEWHERE });
    expect(await isOn(TOOL)).toBe(false);

    const { key, check } = await savedAndTested(MEMBER);
    expect(h.sent).toEqual([]);
    expect(await stored(key)).toBe(true);
    expect(check).toEqual({
      status: "failed",
      code: "not_runnable",
      httpStatus: null,
      reason:
        'The key is saved but was not tested: the tool "acme_api" is not switched on. The owner of its space or a pod admin checks it and switches it on first.',
    });

    // Looked at and switched on: the same key is tested, at the new address.
    await setToolApproved({ userId: OWNER, toolId: TOOL, approved: true });
    expect(
      await keys(MEMBER).check({ capabilityId: CAP, credentialId: key })
    ).toEqual({ status: "ok" });
    expect(h.sent).toEqual([`https://elsewhere.example.net/me Bearer ${key}`]);
  });

  it("a way to connect was changed: its tool is off, so nothing leaves the pod", async () => {
    const way = randomUUID();
    await q(`update tools set credential_ref = null where id = $1`, [TOOL]);
    await q(
      `insert into tools (id, name, kind, executor, created_by, workspace_id, credential_ref, approved, config, input_schema, metadata, method_of, auth_method)
       values ($1, 'acme_api_key', 'api', 'is-agent', $2, $3, $4, false, $5::jsonb, '{}'::jsonb, '{}'::jsonb, $6, 'key')`,
      [way, OWNER, TEAM, `vault://${OWNERS_KEY}`, JSON.stringify(SERVICE), TOOL]
    );
    await tools(EDITOR).update({ id: way, config: ELSEWHERE });
    expect(await isOn(TOOL)).toBe(false);

    const { key, check } = await savedAndTested(MEMBER);
    expect(h.sent).toEqual([]);
    expect(await stored(key)).toBe(true);
    expect(check).toMatchObject({
      status: "failed",
      code: "not_runnable",
      reason: expect.stringContaining("is not switched on"),
    });
  });
});
