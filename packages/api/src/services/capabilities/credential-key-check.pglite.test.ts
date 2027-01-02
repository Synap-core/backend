/**
 * `checkCredentialKey` (decision 746c54ba, the door behind tRPC
 * `capabilities.credentials.check` and Hub REST `.../credentials/:id/check`):
 * runs the package's declared cheap read with THIS credential and says whether
 * the service took the key.
 *
 * Rows rule out: a check claimed where the package declares none; a check run
 * with whatever key the tool points at instead of the one just saved; a
 * refused key, an unreachable service or a silent service read as `ok`; the
 * service's own words (which may echo the key) in the reason; another member's
 * private key checked at all. The HTTP call is stubbed at the dispatcher.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../connectors/external-dispatch.js", () => ({
  triggerProviderAction: vi.fn(),
}));

import { checkCredentialKey, keyCheckClock } from "./credential-key-check.js";
import { triggerProviderAction } from "../../connectors/external-dispatch.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";

const dispatch = vi.mocked(triggerProviderAction);
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const OTHER = randomUUID();
let CAP = "";
let TOOL = "";
let OLD_KEY = "";
let NEW_KEY = "";

async function secret(owner: string, podWide = false): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag, capability_id, is_pod_wide)
     values ($1, $2, 'Acme key', 'api_key', 'x', 'x', 'x', $3, $4)`,
    [id, owner, CAP, podWide]
  );
  return id;
}

async function declareCheck(skill: string | null): Promise<void> {
  await q(`update capabilities set metadata = $2::jsonb where id = $1`, [
    CAP,
    JSON.stringify(skill ? { keyCheck: { skill } } : {}),
  ]);
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, email] of [
    [OWNER, "o@x.test"],
    [OTHER, "p@x.test"],
  ])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, email]
    );
}, 120_000);

beforeEach(async () => {
  dispatch.mockReset();
  keyCheckClock.timeoutMs = 10_000;
  for (const t of ["capabilities", "tools", "skills", "links", "secrets"])
    await q(`delete from ${t}`);
  CAP = randomUUID();
  TOOL = randomUUID();
  const SKILL = randomUUID();
  await q(
    `insert into capabilities (id, created_by, name, metadata) values ($1, $2, 'Acme', '{}'::jsonb)`,
    [CAP, OWNER]
  );
  OLD_KEY = await secret(OWNER);
  NEW_KEY = await secret(OWNER);
  // The tool still points at the OLD key: the check must not use it.
  await q(
    `insert into tools (id, name, created_by, credential_ref, approved, kind, metadata)
     values ($1, 'acme_api', $2, $3, true, 'api', '{}'::jsonb)`,
    [TOOL, OWNER, `vault://${OLD_KEY}`]
  );
  await q(
    `insert into skills (id, name, kind, user_id, provider_spec) values ($1, 'acme_me', 'declarative', $2, $3::jsonb)`,
    [
      SKILL,
      OWNER,
      JSON.stringify({
        tool: "acme_api",
        method: "GET",
        pathTemplate: "/me",
        headers: { "acme-version": "2024-08-13" },
      }),
    ]
  );
  for (const [type, id] of [
    ["tool", TOOL],
    ["skill", SKILL],
  ])
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type)
       values (gen_random_uuid(), $1, $2, 'capability', $3, 'member_of')`,
      [type, id, CAP]
    );
});

const check = (credentialId = NEW_KEY, actorUserId = OWNER) =>
  checkCredentialKey({ capabilityId: CAP, credentialId, actorUserId });

describe("checkCredentialKey", () => {
  it("a package that declares no check answers none, and calls nothing", async () => {
    await declareCheck(null);
    expect(await check()).toEqual({ status: "none" });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("runs the declared read with THIS key (not the tool's), as a read, and answers ok on a 2xx", async () => {
    await declareCheck("acme_me");
    dispatch.mockResolvedValue({
      success: true,
      status: 200,
      headers: {},
      body: { id: 1 },
    });
    expect(await check()).toEqual({ status: "ok" });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]![0]).toMatchObject({
      userId: OWNER,
      provider: TOOL,
      method: "GET",
      path: "/me",
      headers: { "acme-version": "2024-08-13" },
      connectionSelector: { connectionId: NEW_KEY },
      verb: "acme_me",
      alreadyApproved: true,
      onlyIfToolOn: true,
    });
  });

  it("a key the service refuses is failed, with a reason that never repeats the service's words", async () => {
    await declareCheck("acme_me");
    dispatch.mockResolvedValue({
      success: false,
      status: 401,
      headers: {},
      body: { message: "Invalid key sk-secret" },
      error: "Invalid key sk-secret",
    });
    const out = await check();
    expect(out).toMatchObject({
      status: "failed",
      code: "refused",
      httpStatus: 401,
    });
    expect(JSON.stringify(out)).not.toContain("sk-secret");
  });

  it("a service the pod cannot reach is failed (unreachable), never ok", async () => {
    await declareCheck("acme_me");
    dispatch.mockResolvedValue({
      success: false,
      status: 502,
      errorCode: "unavailable",
      error: "Outbound request failed: ECONNREFUSED",
    });
    expect(await check()).toMatchObject({
      status: "failed",
      code: "unreachable",
    });
  });

  it("a service that does not answer in time is failed (timeout)", async () => {
    await declareCheck("acme_me");
    keyCheckClock.timeoutMs = 20;
    dispatch.mockReturnValue(new Promise(() => {}));
    expect(await check()).toMatchObject({ status: "failed", code: "timeout" });
  });

  it("another member's private key is not found, and nothing is called", async () => {
    await declareCheck("acme_me");
    const theirs = await secret(OTHER);
    await expect(check(theirs)).rejects.toThrow(/not found/i);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
