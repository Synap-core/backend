/**
 * TEAM ROLES, step 3 — a pod app acting for a person reads no more than the
 * person's role (design: pod document 0c7c93e2). A Field worker (a team role
 * that reads `engagement` only) uses a pod app whose token may read EVERY
 * kind in the space: through the app, they still list no deal and open no
 * deal. The control: a colleague with the same seat and no role of their own
 * (a system row), through the same app grant, lists and opens the deal.
 *
 * Through the REAL Hub auth door (the key lookup stubbed, its grant rows
 * real), the person grant's REAL Hub entry (`personGrantHubMiddleware`,
 * mounted after auth as `hub-protocol-rest.ts` mounts it; the tripwire
 * `person-grant-read-coverage` pins that order) and the REAL entity routes,
 * on PGlite.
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
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { personGrantHubMiddleware } from "../../../access/person-grant.js";
import { registerEntitiesRoutes } from "./entities.js";
import { registerWorkspacesRoutes } from "./workspaces.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID();
const FW = randomUUID(); // holds the Field worker role in W
const ED = randomUUID(); // the control: the same seat, a system row
const W = randomUUID();
const ENGAGEMENT = randomUUID();
const DEAL = randomUUID();
const FIELD_ROLE = randomUUID();
const ENG = randomUUID();
const DEAL1 = randomUUID();
const SECRET = "Big deal secret";

/** The app's token, one per person: every kind in W. */
const APP_KEYS: Record<string, string> = {
  [FW]: randomUUID(),
  [ED]: randomUUID(),
};
const tokenOf = (u: string) => (u === FW ? "fw" : "ed");
const personOfToken = (t: string) => (t === "fw" ? FW : ED);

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
       ($2,$5,$6,$4,'deal',$7,'{}'::jsonb,'{}'::jsonb,now(),now())`,
    [ENG, DEAL1, ENGAGEMENT, DEAL, OWNER, W, SECRET]
  );
  for (const [person, keyId] of Object.entries(APP_KEYS)) {
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,null,true)`,
      [keyId, person]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by, client_id)
       values ($1,$2,$3,$3,$4::text[],$5::uuid[],$3,'menteo-like-app')`,
      [randomUUID(), keyId, person, "{entity.*.read}", `{${W}}`]
    );
  }
}, 120_000);

beforeEach(() => {
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const person = personOfToken(bearer.replace(/^synap_/, ""));
    return {
      status: "valid",
      record: {
        id: APP_KEYS[person],
        userId: person,
        linkedUserId: null,
        parentKeyId: null,
        scope: ["hub-protocol.read"],
        keyType: "app_person",
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});

function app(withPersonGrant: boolean) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  if (withPersonGrant) hub.use("/*", personGrantHubMiddleware as never);
  registerEntitiesRoutes(hub);
  registerWorkspacesRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

const get = (u: string, path: string, withPersonGrant = true) =>
  app(withPersonGrant).request(`/api/hub${path}`, {
    headers: { authorization: `Bearer synap_${tokenOf(u)}` },
  });

const listIds = async (u: string, withPersonGrant = true) => {
  const res = await get(
    u,
    `/entities?limit=100&workspaceId=${W}`,
    withPersonGrant
  );
  const body = await res.text();
  expect(res.status, body).toBe(200);
  return body;
};

describe("a pod app acting for a person reads no more than the person's role", () => {
  it("the control lists the deal through the app", async () => {
    const body = await listIds(ED);
    expect(body).toContain(DEAL1);
    expect(body).toContain(ENG);
  });

  it("the Field worker lists engagements, never the deal, through the same app grant", async () => {
    const body = await listIds(FW);
    expect(body).toContain(ENG);
    expect(body).not.toContain(DEAL1);
    expect(body).not.toContain(SECRET);
  });

  it("the Field worker cannot open the deal through the app; the control can", async () => {
    expect((await get(ED, `/entities/${DEAL1}`)).status).toBe(200);
    const res = await get(FW, `/entities/${DEAL1}`);
    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toContain(SECRET);
  });

  it("without the Hub entry, the app WOULD list the deal (what the entry stops)", async () => {
    expect(await listIds(FW, false)).toContain(DEAL1);
  });

  it("the space's digest is not a door a scoped app opens: nothing of the deal comes back, for the Field worker or the control (the counts that follow a role are asked in counts-follow-the-role.pglite.test)", async () => {
    // The fence lets a scoped key through only the doors a grant bounds; the
    // digest is not classified as one, so the app is refused whoever it acts for.
    for (const person of [FW, ED]) {
      const res = await get(person, `/workspaces/${W}/digest`);
      const body = await res.text();
      expect(res.status, body).toBe(403);
      expect(body).toContain("does not support scoped keys");
      expect(body).not.toContain(SECRET);
    }
  });
});
