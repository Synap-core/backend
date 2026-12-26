/**
 * `POST /discord/identity/link`, mode "new", as the Discord bridge calls it, on
 * the real route over PGlite tables: the new account's seat is in the space the
 * admin names.
 */
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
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

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { _clearExternalUserMappingCacheForTests } from "../../../services/external-user-mapping.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { registerDiscordIdentityRoutes } from "./discord-identity.js";

const ADMIN = "admin-of-the-bridge";
const KEY = randomUUID();
const FIRST = randomUUID(); // another space of the admin's
const TEAM = randomUUID(); // the one the bridge names
const ONLY_EDITS = randomUUID(); // the admin is an editor here
const SYSTEM = randomUUID();
const OLDER_SYSTEM = randomUUID(); // marked in its settings alone
const ARCHIVED = randomUUID();
const q = async <T>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

async function link(workspaceId: string, discordUserId = "d-1") {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", ADMIN);
    c.set("apiKeyId", KEY);
    await next();
  });
  registerDiscordIdentityRoutes(hub);
  const res = await hub.request("/discord/identity/link", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      discordUserId,
      mode: "new",
      displayName: "Nadia",
      workspaceId,
    }),
  });
  return {
    status: res.status,
    body: (await res.json()) as { synapUserId?: string; created?: boolean },
  };
}
const seatsOfOthers = () =>
  q<{ workspace_id: string; user_id: string; role: string }>(
    `select workspace_id, user_id, role from workspace_members where user_id <> $1`,
    [ADMIN]
  );
const people = async () =>
  (await q<{ id: string }>(`select id from users`)).length;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);
beforeEach(async () => {
  _clearExternalUserMappingCacheForTests();
  delete process.env.HUB_PROTOCOL_EXTERNAL_USER_WORKSPACE_STRATEGY;
  await h.client!.exec(
    `delete from api_key_external_users; delete from workspace_members; delete from workspaces; delete from users;`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1,'a@example.test','Admin','human')`,
    [ADMIN]
  );
  for (const [id, slug, archived, role, joined] of [
    [FIRST, null, null, "owner", "2026-01-01"],
    [TEAM, null, null, "admin", "2026-05-01"],
    [ONLY_EDITS, null, null, "editor", "2026-05-02"],
    [SYSTEM, "pod-admin", null, "owner", "2026-05-03"],
    [OLDER_SYSTEM, null, null, "owner", "2026-05-04"],
    [ARCHIVED, null, "2026-06-01", "owner", "2026-05-05"],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, archived_at) values ($1,'S',$2,$3,$4)`,
      [id, ADMIN, slug, archived]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, joined_at) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), id, ADMIN, role, joined]
    );
  }
  await q(
    `update workspaces set settings = '{"systemSlug":"pod-admin"}' where id = $1`,
    [OLDER_SYSTEM]
  );
});

describe("a new account made from Discord", () => {
  it("is seated in the space the admin names, and in no other", async () => {
    const made = await link(TEAM);
    expect(made).toMatchObject({ status: 200, body: { created: true } });
    expect(await seatsOfOthers()).toEqual([
      { workspace_id: TEAM, user_id: made.body.synapUserId, role: "editor" },
    ]);
  });

  it("asked again: the same account, no second seat", async () => {
    const made = await link(TEAM);
    _clearExternalUserMappingCacheForTests();
    const again = await link(TEAM);
    expect(again).toMatchObject({
      status: 200,
      body: { synapUserId: made.body.synapUserId, created: false },
    });
    expect(await seatsOfOthers()).toHaveLength(1);
  });

  it("on a pod set to give no seat: an account, no seat", async () => {
    process.env.HUB_PROTOCOL_EXTERNAL_USER_WORKSPACE_STRATEGY = "none";
    expect((await link(TEAM)).status).toBe(200);
    expect(await seatsOfOthers()).toEqual([]);
  });

  it.each([
    ["a system space", SYSTEM, 400],
    ["an older system space", OLDER_SYSTEM, 400],
    ["an archived space", ARCHIVED, 400],
    ["a space the caller edits only", ONLY_EDITS, 403],
  ])("%s: no account is made", async (_what, space, status) => {
    expect((await link(space)).status).toBe(status);
    expect(await people()).toBe(1);
    expect(await seatsOfOthers()).toEqual([]);
  });
});
