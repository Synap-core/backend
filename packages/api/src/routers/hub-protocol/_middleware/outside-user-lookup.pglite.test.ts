/**
 * A request made for an outside user, at the two doors that act as them: the
 * Hub's `X-External-User-Id` header and the Discord agent turn. The real
 * middleware, the real lookup and the real route run over PGlite tables; a
 * failed lookup is a table that is not there.
 */
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  landed: [] as unknown[],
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
const KEY = "00000000-0000-4000-8000-00000000c0de";
const OWNER = "the-key-owner";
vi.mock("../../../services/api-keys.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiKeyService: {
    getApiKeyStatus: async () => ({
      status: "valid",
      record: {
        id: KEY,
        userId: OWNER,
        linkedUserId: null,
        parentKeyId: null,
        scope: ["hub-protocol.read", "hub-protocol.write"],
        keyType: "hub_inbound",
        workspaceId: null,
        expiresAt: null,
      },
    }),
    recordKeyUse: () => undefined,
    checkRateLimit: () => true,
  },
}));
// The turn is followed up to its first write, which stops it here.
vi.mock("../../../services/connectors/land-inbound-message.js", async (o) => ({
  ...(await o<Record<string, unknown>>()),
  landInboundMessage: async (sent: unknown) => {
    h.landed.push(sent);
    throw new Error("the turn went on");
  },
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { _clearExternalUserMappingCacheForTests } from "../../../services/external-user-mapping.js";
import { registerDiscordRoutes } from "../rest/discord.js";
import type { HubHono, HubVariables } from "../rest/_shared.js";
import { hubAuthMiddleware } from "./auth.js";

const q = async <T>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;
const REFUSED = {
  status: 503,
  body: {
    error: "outside_user_unavailable",
    message: expect.stringContaining("try again"),
  },
};
let ranAs: string[] = [];

async function call(outsideUser?: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/api/hub/*", hubAuthMiddleware as never);
  app.get("/api/hub/probe", (c) => {
    ranAs.push(c.get("userId"));
    return c.json({ userId: c.get("userId") });
  });
  const res = await app.request("/api/hub/probe", {
    headers: {
      authorization: "Bearer synap_test",
      ...(outsideUser !== undefined
        ? { "x-external-user-id": outsideUser }
        : {}),
    },
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, string>,
  };
}
async function turn(discordUserId: string) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", OWNER);
    c.set("apiKeyId", KEY);
    await next();
  });
  registerDiscordRoutes(hub);
  const res = await hub.request("/discord/agent-turn", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      discordChannelId: "c-1",
      discordUserId,
      discordUsername: "Nadia",
      text: "hello",
      messageId: "m-1",
    }),
  });
  return { status: res.status, body: (await res.json()) as unknown };
}

const lookupFails = () =>
  h.client!.exec(`alter table api_key_external_users rename to not_there`);
const lookupWorks = () =>
  h.client!.exec(
    `alter table if exists not_there rename to api_key_external_users`
  );
const accounts = async () =>
  (await q<{ id: string }>(`select id from users`)).map((r) => r.id);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The one-row rule the real table has.
  await h.client!.exec(
    `create unique index one_mapping on api_key_external_users (parent_api_key_id, external_user_id)`
  );
}, 120_000);
beforeEach(async () => {
  ranAs = [];
  h.landed = [];
  _clearExternalUserMappingCacheForTests();
  await h.client!.exec(
    `delete from api_key_external_users; delete from grants; delete from users;`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1,'o@example.test','Owner','human')`,
    [OWNER]
  );
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, created_by) values ($1,$2,$3,$3,'{*}',$3)`,
    [randomUUID(), KEY, OWNER]
  );
});
afterEach(async () => {
  await lookupWorks();
});

describe("a call with X-External-User-Id", () => {
  it("when the lookup fails: 'try again', and nothing runs", async () => {
    await lookupFails();
    expect(await call("ada")).toEqual(REFUSED);
    expect(ranAs).toEqual([]);
    expect(await accounts()).toEqual([OWNER]);
  });

  it("tried again once it works: it runs as that user", async () => {
    await lookupFails();
    await call("ada");
    await lookupWorks();
    const { status, body } = await call("ada");
    expect(status).toBe(200);
    expect(body.userId).not.toBe(OWNER);
  });

  it("a user not seen before gets an account, and keeps it", async () => {
    const first = await call("ada");
    _clearExternalUserMappingCacheForTests();
    const second = await call("ada");
    expect(first.status).toBe(200);
    expect(first.body.userId).not.toBe(OWNER);
    expect(second.body.userId).toBe(first.body.userId);
    expect(await accounts()).toHaveLength(2);
  });

  it("two first calls of one user at once: both run as the same account", async () => {
    const both = await Promise.all([call("ada"), call("ada")]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both[0]!.body.userId).toBe(both[1]!.body.userId);
    expect(ranAs).not.toContain(OWNER);
    expect(await accounts()).toHaveLength(2);
  });

  it.each(["", "   "])(
    "with no id in it (%j): 400, and nothing runs",
    async (id) => {
      expect(await call(id)).toMatchObject({
        status: 400,
        body: { error: "outside_user_blank" },
      });
      expect(ranAs).toEqual([]);
      expect(await accounts()).toEqual([OWNER]);
    }
  );

  it("without the header nothing is looked up: the key's owner, as before", async () => {
    await lookupFails();
    expect(await call()).toEqual({ status: 200, body: { userId: OWNER } });
  });
});

describe("a Discord turn", () => {
  it("when the lookup fails: 'try again', and the message is not taken in", async () => {
    await lookupFails();
    expect(await turn("d-1")).toEqual(REFUSED);
    expect(h.landed).toEqual([]);
  });

  it("from somebody not linked: goes on, as before", async () => {
    expect(await turn("d-1")).not.toEqual(REFUSED);
    expect(h.landed).toHaveLength(1);
  });
});
