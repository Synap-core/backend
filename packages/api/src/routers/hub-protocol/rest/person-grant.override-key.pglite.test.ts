/**
 * TEAM ROLES, step 3 — a key that may name another person (the AI service's, a
 * system key) reads as the person it names: their team roles apply, never the
 * key owner's. A Field worker (a role that reads `engagement` only) is named in
 * `?userId`; the record room of a deal, which the key owner reads, is not in
 * their thread listing. The controls: the same key naming a colleague with no
 * role of their own lists it; a key that may not name others is refused; the
 * key's own scope still applies when it names somebody.
 *
 * Through the REAL Hub auth door (the key lookup stubbed), the REAL naming step
 * (`actingPersonMiddleware`) and the person grant's REAL Hub entry, mounted as
 * `hub-protocol-rest.ts` mounts them, and the REAL threads route, on PGlite.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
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
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import "../../../access/grant-read.js";
// A record's room is read through the floor of its kind: they register here.
import "../../../utils/object-room-floors.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { actingPersonMiddleware } from "../_middleware/acting-person.js";
import { personGrantHubMiddleware } from "../../../access/person-grant.js";
import { registerThreadsRoutes } from "./threads.js";
import {
  getUserAccessibleWorkspaceIds,
  type HubHono,
  type HubVariables,
} from "./_shared.js";
import { channelVisibilityWhere } from "../../../utils/channel-visibility.js";
import { db, channels, entities, userVisibleWhere } from "@synap/database";

const OWNER = randomUUID(); // owns the space and the key
const FW = randomUUID(); // holds the Field worker role in W
const ED = randomUUID(); // the control: the same seat, a system row
const W = randomUUID();
const ENGAGEMENT = randomUUID();
const DEAL = randomUUID();
const FIELD_ROLE = randomUUID();
const ENG = randomUUID();
const DEAL1 = randomUUID();
const ENG_ROOM = randomUUID();
const DEAL_ROOM = randomUUID();
const KEY = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, FW, ED])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Field',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
     values ($1,'pod','Field worker','',$2::text[],true,'editor','{}'::jsonb,'person',false)`,
    [
      FIELD_ROLE,
      [
        "entity.engagement.read",
        "entity.engagement.update",
        "view.read",
        "relation.read",
        "event.read",
        "document.read",
        "facet.read",
        "profile.read",
      ],
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values
       ($1,$4,$5,'owner',null), ($2,$4,$6,'editor',$8), ($3,$4,$7,'editor',null)`,
    [randomUUID(), randomUUID(), randomUUID(), W, OWNER, FW, ED, FIELD_ROLE]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$4,'owner'), ($2,$5,'member'), ($3,$6,'member')`,
    [randomUUID(), randomUUID(), randomUUID(), OWNER, FW, ED]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id, origin) values
       ($1,'engagement','Engagement','kind','system','workspace',true,'{}'::jsonb,null,'user'),
       ($2,'deal','Deal','kind','system','workspace',true,'{}'::jsonb,null,'user')`,
    [ENGAGEMENT, DEAL]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, created_at, updated_at) values
       ($1,$5,$6,$3,'engagement','Site visit','{}'::jsonb,'{}'::jsonb,now(),now()),
       ($2,$5,$6,$4,'deal','Big deal','{}'::jsonb,'{}'::jsonb,now(),now())`,
    [ENG, DEAL1, ENGAGEMENT, DEAL, OWNER, W]
  );
  // One record room per record, as the room of a record is made.
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id) values
       ($1,$3,$4,'group','workspace','active','Site visit','entity',$5),
       ($2,$3,$4,'group','workspace','active','Big deal','entity',$6)`,
    [ENG_ROOM, DEAL_ROOM, OWNER, W, ENG, DEAL1]
  );
  await q(
    `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,null,true)`,
    [KEY, OWNER]
  );
  // A key on a pod always carries its grant (the key door writes one); the
  // pod's own service key holds full access. Without a row a key is deny-all.
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
     values ($1,$2,$3,$3,'{*}'::text[],null,$3)`,
    [randomUUID(), KEY, OWNER]
  );
}, 120_000);

/** The key's type and scope, as the lookup returns them. */
const keyIs = (keyType: string, scope: string[]) =>
  h.getApiKeyStatus.mockImplementation(async () => ({
    status: "valid",
    record: {
      id: KEY,
      userId: OWNER,
      linkedUserId: null,
      parentKeyId: null,
      scope,
      keyType,
      workspaceId: null,
      expiresAt: null,
    },
  }));

beforeEach(() => keyIs("system", ["hub-protocol.read"]));

function app(naming: boolean) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  if (naming) hub.use("/*", actingPersonMiddleware as never);
  hub.use("/*", personGrantHubMiddleware as never);
  registerThreadsRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

const list = (as: string, naming = true) =>
  app(naming).request(`/api/hub/threads?userId=${as}`, {
    headers: { authorization: "Bearer synap_key" },
  });

const listed = async (as: string, naming = true) => {
  const res = await list(as, naming);
  const body = await res.text();
  expect(res.status, body).toBe(200);
  // Named when the list is empty: what the route had to read.
  if (body === "[]")
    expect.soft(body, await whatTheRouteSaw(as)).not.toBe("[]");
  return body;
};

async function whatTheRouteSaw(as: string): Promise<string> {
  const rows = (sql: string) => q(sql).then((r) => JSON.stringify(r.rows));
  return JSON.stringify({
    person: as,
    channels: await rows(
      `select id, user_id, workspace_id, channel_type, context_object_type from channels`
    ),
    seats: await rows(
      `select workspace_id, user_id, role from workspace_members`
    ),
    pod: await rows(`select user_id, pod_role from pod_members`),
    // The three suspects: the spaces the person reaches, the rooms the floor
    // alone gives them, the records their workspace rule gives them.
    workspaceIds: await getUserAccessibleWorkspaceIds(as).catch(String),
    roomsByFloor: (
      await db
        .select({ id: channels.id })
        .from(channels)
        .where(channelVisibilityWhere(as))
        .catch((e: unknown) => [String(e)])
    ).map((r) => (typeof r === "string" ? r : r.id)),
    recordsByWorkspaceRule: (
      await db
        .select({ id: entities.id })
        .from(entities)
        .where(userVisibleWhere(entities.workspaceId, as))
        .catch((e: unknown) => [{ id: String(e) }])
    ).map((r) => r.id),
  });
}

describe("a key that may name another person reads under the person it names", () => {
  it("naming the Field worker lists the engagement's room, never the deal's", async () => {
    const body = await listed(FW);
    expect(body).toContain(ENG_ROOM);
    expect(body).not.toContain(DEAL_ROOM);
  });

  it("naming a colleague with no role of their own changes nothing: both rooms", async () => {
    const body = await listed(ED);
    expect(body).toContain(ENG_ROOM);
    expect(body).toContain(DEAL_ROOM);
  });

  it("the key's own person is read as before: both rooms", async () => {
    const body = await listed(OWNER);
    expect(body).toContain(DEAL_ROOM);
  });

  it("without the naming step the key would list the deal's room (what it stops)", async () => {
    expect(await listed(FW, false)).toContain(DEAL_ROOM);
  });

  it("a key that may not name others is refused, nothing listed", async () => {
    keyIs("user_pat", ["hub-protocol.read"]);
    const res = await list(FW);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(DEAL_ROOM);
  });

  it("the key's own scope still applies when it names somebody", async () => {
    keyIs("system", ["hub-protocol.write"]);
    const res = await list(FW);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(ENG_ROOM);
  });

  it("a request naming two people in two places is refused before any handler reads", async () => {
    const res = await app(true).request(`/api/hub/threads?userId=${FW}`, {
      method: "POST",
      headers: {
        authorization: "Bearer synap_key",
        "content-type": "application/json",
      },
      body: JSON.stringify({ userId: ED }),
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("names one person");
  });

  it("a body is read whatever its content type says: no type, two names, refused", async () => {
    const res = await app(true).request(`/api/hub/threads?userId=${FW}`, {
      method: "POST",
      headers: { authorization: "Bearer synap_key" },
      body: JSON.stringify({ userId: ED }),
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("names one person");
  });
});
