/**
 * Only a live key is rotated, by each of the three ways to replace one: the
 * screens' (`apiKeys.rotate`, which an approved request replays), the key
 * service's and the CLI's (`POST /keys/rotate-cli`). Real on PGlite: the three
 * doors, the key rows and their grants. Stubbed: the governance gate, the audit
 * log, the delivery of facts, and the CLI key's sign-in.
 *
 * NOT covered: two rotations at the same moment. PGlite has one connection, so
 * they never overlap here; the real database answers it
 * (`api-key-repository.same-moment.postgres.test.ts`).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  gate: vi.fn(async (): Promise<unknown> => ({ granted: true })),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    EventRepository: class {
      async append() {
        return undefined;
      }
    },
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: () => h.gate(),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { db, GrantRepository, KEY_ENDED } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { apiKeysRouter } from "../routers/api-keys.js";
import { registerKeysRoutes } from "../routers/hub-protocol/rest/keys.js";
import { apiKeyService } from "./api-keys.js";

const PERSON = randomUUID();
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const caller = () =>
  apiKeysRouter.createCaller({
    db,
    authenticated: true,
    userId: PERSON,
  } as never);

/** Each way to replace a key: the new key's id, or a throw with the words said. */
const WAYS: Array<[string, (keyId: string) => Promise<string>]> = [
  ["the screens", async (keyId) => (await caller().rotate({ keyId })).id],
  [
    "the key service",
    async (keyId) => (await apiKeyService.rotateApiKey(keyId, PERSON)).newKeyId,
  ],
  [
    "the CLI",
    async (keyId) => {
      const app = new OpenAPIHono();
      app.use("/*", async (c, next) => {
        c.set("apiKeyId" as never, keyId as never);
        c.set("userId" as never, PERSON as never);
        return next();
      });
      registerKeysRoutes(app as never);
      const res = await app.request("/keys/rotate-cli", { method: "POST" });
      const body = (await res.json()) as { keyId: string; error?: string };
      if (res.status !== 200) {
        expect(res.status).toBe(400);
        throw new Error(body.error);
      }
      return body.keyId;
    },
  ],
];

async function addKey(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into api_keys (id, user_id, key_name, key_prefix, key_hash, key_type, scope, is_active, usage_count, created_at)
     values ($1, $2, 'Laptop', 'synap_user_', $3, 'hub_inbound', '{hub-protocol.read,hub-protocol.write}', true, 0, now())`,
    [id, PERSON, `hash-${id}`]
  );
  await new GrantRepository(db as never).attach({
    apiKeyId: id,
    principalUserId: PERSON,
    onBehalfOf: PERSON,
    permissions: ["entity.note.read"],
    expiresAt: null,
    createdBy: PERSON,
  });
  return id;
}
const keys = () =>
  q<{
    id: string;
    is_active: boolean;
    rotated_from_id: string | null;
    expires_at: Date | null;
    scope: string[];
  }>(
    `select id, is_active, rotated_from_id, expires_at, scope from api_keys order by created_at`
  );
const live = async () =>
  (await keys()).filter(
    (k) => k.is_active && (!k.expires_at || k.expires_at > new Date())
  );
const permissionsOf = async (keyId: string) =>
  (await new GrantRepository(db as never).resolveForKey(keyId))?.scopes.flatMap(
    (s) => s.permissions
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1, 'p@x.test', 'human')`,
    [PERSON]
  );
}, 120_000);
beforeEach(async () => {
  h.gate.mockReset();
  h.gate.mockResolvedValue({ granted: true });
  await h.client!.exec(`delete from grants; delete from api_keys;`);
});

describe.each(WAYS)("replacing a key from %s", (_way, rotate) => {
  it.each([
    ["revoked", "is_active = false, revoked_at = now()"],
    ["switched off", "is_active = false"],
    ["expired an hour ago", "expires_at = now() - interval '1 hour'"],
    ["expired long ago", "expires_at = now() - interval '40 days'"],
  ])(
    "one that was %s is refused, in words, and nothing moves",
    async (_state, how) => {
      const old = await addKey();
      await q(`update api_keys set ${how} where id = $1`, [old]);
      const before = await keys();

      await expect(rotate(old)).rejects.toThrow(KEY_ENDED);

      expect(await keys()).toEqual(before);
      expect(await permissionsOf(old)).toEqual(["entity.note.read"]);
    }
  );

  it("a live one is: same access, same lifetime, and the old one ends", async () => {
    const old = await addKey();
    const soon = new Date(Date.now() + 3_600_000);
    await q(`update api_keys set expires_at = $2 where id = $1`, [old, soon]);

    const next = await rotate(old);

    const now = await live();
    expect(now.map((k) => k.id)).toEqual([next]);
    expect(now[0]!.rotated_from_id).toBe(old);
    expect(now[0]!.scope).toEqual(
      expect.arrayContaining(["hub-protocol.read", "hub-protocol.write"])
    );
    expect(
      Math.abs(now[0]!.expires_at!.getTime() - soon.getTime())
    ).toBeLessThan(60_000);
    expect(await permissionsOf(next)).toEqual(["entity.note.read"]);
    expect(await permissionsOf(old)).toEqual([]);
  });

  it("twice at once gives one new key", async () => {
    const old = await addKey();
    const both = await Promise.allSettled([rotate(old), rotate(old)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = both.find((r) => r.status === "rejected");
    expect(String((refused as PromiseRejectedResult).reason)).toContain(
      KEY_ENDED
    );
    const now = await live();
    expect(now).toHaveLength(1);
    expect(await permissionsOf(now[0]!.id)).toEqual(["entity.note.read"]);
  });
});

it("a request approved later asks again: a key that ended meanwhile is refused", async () => {
  const old = await addKey();
  h.gate.mockResolvedValueOnce({ proposalId: "p-1" });
  expect(await caller().rotate({ keyId: old })).toMatchObject({
    status: "proposed",
  });
  await q(
    `update api_keys set is_active = false, revoked_at = now() where id = $1`,
    [old]
  );
  // The approval replays this same procedure (executor `apiKey/update`).
  await expect(caller().rotate({ keyId: old })).rejects.toMatchObject({
    code: "BAD_REQUEST",
    message: KEY_ENDED,
  });
  expect(await live()).toEqual([]);
});
