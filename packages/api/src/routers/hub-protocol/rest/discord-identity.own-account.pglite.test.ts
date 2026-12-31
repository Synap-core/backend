/**
 * `POST /discord/identity/link`, mode "existing", on the real route over PGlite
 * tables: an outside account is linked by its own person.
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
import {
  _clearExternalUserMappingCacheForTests,
  linkExternalUserToExisting,
  OWN_ACCOUNT_ONLY,
} from "../../../services/external-user-mapping.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { registerDiscordIdentityRoutes } from "./discord-identity.js";

const ADMIN = randomUUID();
const MEMBER = randomUUID(); // another admin of the same space
const OUTSIDER = randomUUID(); // a person with no seat there
const KEY = randomUUID();
const TEAM = randomUUID();
const q = async <T>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

async function link(
  targetUserId: string,
  as: Partial<HubVariables> = { userId: ADMIN }
) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("apiKeyId", KEY);
    for (const [name, value] of Object.entries(as)) {
      c.set(name as keyof HubVariables, value as never);
    }
    await next();
  });
  registerDiscordIdentityRoutes(hub);
  const res = await hub.request("/discord/identity/link", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      discordUserId: "d-1",
      mode: "existing",
      targetUserId,
      workspaceId: TEAM,
    }),
  });
  return { status: res.status, body: (await res.json()) as unknown };
}
const links = () =>
  q<{ synap_user_id: string }>(
    `select synap_user_id from api_key_external_users`
  );
const refused = { status: 403, body: { error: OWN_ACCOUNT_ONLY } };

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);
beforeEach(async () => {
  _clearExternalUserMappingCacheForTests();
  await h.client!.exec(
    `delete from api_key_external_users; delete from workspace_members; delete from workspaces; delete from users;`
  );
  for (const [id, email] of [
    [ADMIN, "a@example.test"],
    [MEMBER, "m@example.test"],
    [OUTSIDER, "o@example.test"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'P','human')`,
      [id, email]
    );
  }
  await q(`insert into workspaces (id, name, owner_id) values ($1,'S',$2)`, [
    TEAM,
    ADMIN,
  ]);
  for (const [userId, role] of [
    [ADMIN, "owner"],
    [MEMBER, "admin"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), TEAM, userId, role]
    );
  }
});

describe("linking an outside account to an existing person", () => {
  it("a person links their own account", async () => {
    expect(await link(ADMIN)).toMatchObject({
      status: 200,
      body: { linked: true, synapUserId: ADMIN, created: false },
    });
    expect(await links()).toEqual([{ synap_user_id: ADMIN }]);
  });

  it.each([
    ["another member", MEMBER],
    ["a person who is no member", OUTSIDER],
    ["an unknown id", randomUUID()],
  ])("%s: the same refusal, and no link", async (_what, target) => {
    expect(await link(target)).toEqual(refused);
    expect(await links()).toEqual([]);
  });

  it.each<[string, Partial<HubVariables>]>([
    [
      "made for an outside user",
      { userId: MEMBER, externalUserId: "someone-outside" },
    ],
    ["from the AI service", { userId: MEMBER, keyType: "is_internal" }],
  ])("a request %s links no one", async (_what, as) => {
    expect(await link(MEMBER, as)).toEqual(refused);
    expect(await links()).toEqual([]);
  });

  it("the service refuses another person on its own", async () => {
    await expect(
      linkExternalUserToExisting(KEY, "d-1", ADMIN, MEMBER)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await links()).toEqual([]);
  });
});
