/**
 * `sourceConfigs.create` with a key given inline (Add a source, From scratch:
 * an HTTP API with a key), through the real procedure on real Postgres
 * (PGlite): the stored config holds only a `vault://<uuid>` reference, never
 * the key; neither does the answer; `testConnection` reaches the API with the
 * key (resolved by the REAL vault resolver); a pod with no vault key refuses
 * with the words that name the fix and stores nothing; a member is refused.
 *
 * Stubbed: the pod-admin probe (a set of ids), `fetch` (the API answers a
 * plain JSON list, read with no mapping). The resolver reads `secrets`
 * through its own `client-pg`, so both its module paths are pinned to the
 * same PGlite.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  afterEach,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.VAULT_SERVER_KEY = "cd".repeat(32);
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
      close: () => Promise<void>;
    },
    db: null as unknown,
    admins: new Set<string>(),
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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
// An API is read through the pod's guarded fetch; here it answers from the
// stand-in `fetch`.
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { sourceConfigsRouter, NO_VAULT_KEY_MESSAGE } from "./source-configs.js";
import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

const ADMIN = randomUUID();
const MEMBER = randomUUID();
const KEY = "sk-live-PLAIN-KEY-0123456789";
const VAULT_REF = /^vault:\/\/[0-9a-f-]{36}$/;

const caller = (userId: string) =>
  sourceConfigsRouter.createCaller({
    authenticated: true,
    userId,
  } as unknown as Context);

/** The create input pod admin sends for "An HTTP API with a key". */
const apiInput = (name: string) => ({
  providerType: "http-api",
  name,
  config: { endpoint: "https://api.example.test/releases" },
  secrets: [{ field: "headers.Authorization", value: `Bearer ${KEY}` }],
});

beforeAll(async () => {
  await h.init();
  for (const table of [schema.secrets, schema.sourceConfigs]) {
    await h.client!.exec(pgliteTableDdl(table as unknown as PgTable));
  }
  h.admins.add(ADMIN);
}, 120_000);

afterAll(async () => {
  await h.client?.close();
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env.VAULT_SERVER_KEY = "cd".repeat(32);
});

describe("sourceConfigs.create with an inline key", () => {
  it("stores only a vault reference: never the key, in the row or the answer", async () => {
    const created = await caller(ADMIN).create(apiInput("api-a"));

    const auth = (created.config as { headers?: Record<string, string> })
      .headers?.Authorization;
    expect(auth).toMatch(VAULT_REF);
    expect(JSON.stringify(created)).not.toContain(KEY);

    const { rows } = await q(
      `select config::text as config from source_configs where id = $1`,
      [created.id]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].config).not.toContain(KEY);
    expect(JSON.parse(rows[0].config).headers.Authorization).toBe(auth);

    // The key lives in the vault, encrypted, tagged to this source.
    const secretId = auth!.slice("vault://".length);
    const secret = await q(
      `select service_id, user_id, encrypted_data from secrets where id = $1`,
      [secretId]
    );
    expect(secret.rows).toHaveLength(1);
    expect(secret.rows[0].service_id).toBe(`source:${created.id}`);
    expect(secret.rows[0].user_id).toBe(ADMIN);
    expect(String(secret.rows[0].encrypted_data)).not.toContain(KEY);
  });

  it("testConnection reaches the API with the key, read from the vault", async () => {
    const created = await caller(ADMIN).create(apiInput("api-b"));
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        seen.push(init.headers as Record<string, string>);
        return new Response(
          JSON.stringify([
            { id: 1, name: "v1.0", html_url: "https://example.test/v1" },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      })
    );

    const result = await caller(ADMIN).testConnection({ id: created.id });

    expect(result).toEqual({ ok: true, sampleCount: 1 });
    expect(seen[0]?.Authorization).toBe(`Bearer ${KEY}`);
    const { rows } = await q(
      `select last_test_status from source_configs where id = $1`,
      [created.id]
    );
    expect(rows[0].last_test_status).toBe("ok");
  });

  it("a keyless JSON API is created with no secret and no mapping", async () => {
    const created = await caller(ADMIN).create({
      providerType: "http-api",
      name: "kev",
      config: { endpoint: "https://www.example.test/kev.json" },
    });
    expect(created.config).toEqual({
      endpoint: "https://www.example.test/kev.json",
    });
  });

  it("a pod with no vault key refuses, naming the fix, and stores nothing", async () => {
    delete process.env.VAULT_SERVER_KEY;
    const before = await q(`select count(*)::int as n from source_configs`);

    await expect(caller(ADMIN).create(apiInput("api-c"))).rejects.toMatchObject(
      { code: "PRECONDITION_FAILED", message: NO_VAULT_KEY_MESSAGE }
    );

    const after = await q(`select count(*)::int as n from source_configs`);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("a member is refused", async () => {
    await expect(
      caller(MEMBER).create(apiInput("api-d"))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
