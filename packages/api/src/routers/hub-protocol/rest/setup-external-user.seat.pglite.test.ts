/**
 * The seat of an app's user made through a key, on the real doors over PGlite
 * tables: `POST /setup/external-user` and the `X-External-User-Id` header. The
 * seat is in the space the key is made for, and the answer names it.
 */
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  key: {} as Record<string, unknown>,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: async () => false,
}));
vi.mock("../../../services/api-keys.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiKeyService: {
    validateApiKey: async () => h.key,
    getApiKeyStatus: async () => ({ status: "valid", record: h.key }),
    recordKeyUse: () => undefined,
    checkRateLimit: () => true,
  },
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { _clearExternalUserMappingCacheForTests } from "../../../services/external-user-mapping.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { registerSetupRoutes } from "./setup.js";

const HOLDER = "the-key-holder";
const AI = "the-ai-of-the-holder";
const KEY = randomUUID();
const OTHER = randomUUID(); // another space of the holder's
const TEAM = randomUUID();
const EDITS = randomUUID(); // the holder is an editor here
const SYSTEM = randomUUID();
const ARCHIVED = randomUUID();
const q = async <T>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

type Answer = {
  synapUserId: string;
  created: boolean;
  spaces?: Array<{ id: string; name: string }>;
  note?: string;
};
const keyFor = (workspaceId: string | null, userId = HOLDER) => {
  h.key = {
    id: KEY,
    userId,
    linkedUserId: userId === AI ? HOLDER : null,
    parentKeyId: null,
    isActive: true,
    scope: ["hub-protocol.read", "hub-protocol.write"],
    keyType: userId === AI ? "hub_inbound" : "service",
    workspaceId,
    expiresAt: null,
  };
};
async function make(externalUserId = "ada") {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", HOLDER);
    await next();
  });
  registerSetupRoutes(hub);
  const res = await hub.request("/setup/external-user", {
    method: "POST",
    headers: {
      authorization: "Bearer synap_test",
      "content-type": "application/json",
    },
    body: JSON.stringify({ externalUserId, name: "Ada" }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as Answer;
}
const seats = () =>
  q<{ workspace_id: string; user_id: string; role: string }>(
    `select workspace_id, user_id, role from workspace_members where user_id <> $1`,
    [HOLDER]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);
beforeEach(async () => {
  _clearExternalUserMappingCacheForTests();
  delete process.env.HUB_PROTOCOL_EXTERNAL_USER_WORKSPACE_STRATEGY;
  await h.client!.exec(
    `delete from api_key_external_users; delete from grants; delete from workspace_members; delete from workspaces; delete from users;`
  );
  await q(
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1,'h@example.test','Holder','human',null), ($2,'ai@example.test','AI','agent',$1)`,
    [HOLDER, AI]
  );
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, created_by) values ($1,$2,$3,$3,'{*}',$3)`,
    [randomUUID(), KEY, HOLDER]
  );
  for (const [id, name, slug, archived, role, joined] of [
    [OTHER, "Other", null, null, "owner", "2026-01-01"],
    [TEAM, "Team", null, null, "admin", "2026-05-01"],
    [EDITS, "Edits", null, null, "editor", "2026-05-02"],
    [SYSTEM, "Pod Admin", "pod-admin", null, "owner", "2026-05-03"],
    [ARCHIVED, "Old", null, "2026-06-01", "owner", "2026-05-04"],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, archived_at) values ($1,$2,$3,$4,$5)`,
      [id, name, HOLDER, slug, archived]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), id, HOLDER, role, joined]
    );
  }
});

describe("an app's user made through a key", () => {
  it("of a key made for a space: a seat there and nowhere else, and the answer names it", async () => {
    keyFor(TEAM);
    const made = await make();
    expect(made).toMatchObject({
      created: true,
      spaces: [{ id: TEAM, name: "Team" }],
    });
    expect(made.note).toBeUndefined();
    expect(await seats()).toEqual([
      { workspace_id: TEAM, user_id: made.synapUserId, role: "editor" },
    ]);
    const again = await make();
    expect(again).toMatchObject({
      synapUserId: made.synapUserId,
      created: false,
      spaces: [{ id: TEAM, name: "Team" }],
    });
    expect(await seats()).toHaveLength(1);
  });

  it.each([
    ["made for no space", null],
    ["made for a space its holder does not manage", EDITS],
    ["made for a system space", SYSTEM],
    ["made for an archived space", ARCHIVED],
  ])(
    "of a key %s: an account, no seat, and what to do",
    async (_what, space) => {
      keyFor(space);
      const made = await make();
      expect(made).toMatchObject({ created: true, spaces: [] });
      expect(made.note).toContain("invite the person to a space");
      expect(await seats()).toEqual([]);
    }
  );

  it("of an AI's key: no seat, as before", async () => {
    keyFor(TEAM, AI);
    expect(await make()).toMatchObject({ created: true, spaces: [] });
    expect(await seats()).toEqual([]);
  });

  it("on a pod set to `all`: every space of the key's holder, but no system or archived one", async () => {
    process.env.HUB_PROTOCOL_EXTERNAL_USER_WORKSPACE_STRATEGY = "all";
    keyFor(null);
    const working = [OTHER, TEAM, EDITS].sort();
    expect((await make()).spaces?.map((s) => s.id).sort()).toEqual(working);
    expect((await seats()).map((s) => s.workspace_id).sort()).toEqual(working);
  });

  it("on a pod set to `none`: no seat", async () => {
    process.env.HUB_PROTOCOL_EXTERNAL_USER_WORKSPACE_STRATEGY = "none";
    keyFor(TEAM);
    expect(await make()).toMatchObject({ spaces: [] });
    expect(await seats()).toEqual([]);
  });

  it("a user made before keeps the seat they have, and a key of no space says nothing of it", async () => {
    keyFor(TEAM);
    const made = await make();
    _clearExternalUserMappingCacheForTests();
    keyFor(null);
    const again = await make();
    expect(again).toMatchObject({ synapUserId: made.synapUserId });
    expect(again.spaces).toBeUndefined();
    expect(again.note).toBeUndefined();
    expect(await seats()).toHaveLength(1);
  });

  it.each([
    [TEAM, [TEAM]],
    [null, []],
  ])(
    "named in the header, through a key made for %s: the same rule",
    async (space, expected) => {
      keyFor(space);
      const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
      app.use("/api/hub/*", hubAuthMiddleware as never);
      app.get("/api/hub/probe", (c) => c.json({ userId: c.get("userId") }));
      const res = await app.request("/api/hub/probe", {
        headers: {
          authorization: "Bearer synap_test",
          "x-external-user-id": "ada",
        },
      });
      expect(res.status).toBe(200);
      expect((await seats()).map((s) => s.workspace_id)).toEqual(expected);
    }
  );
});
