/**
 * The pod's own kinds, asked through the REAL hub door `GET /discover` (auth
 * middleware, the hub's `profiles.listProfiles` wrapper, the real
 * `profiles.list`), on PGlite. The pod's service key acts as the `system`
 * principal, which has no account row: it is given the pod's kinds. An account
 * that holds no seat is given none, and so is a user's key that only sends the
 * id `system`. Stubbed: the key lookup and the guest check.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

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

import { holdsNoSeat, podAudienceOf } from "../../../access/pod-access.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import "../../../access/grant-read.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerDiscoverRoutes } from "./discover.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID();
const NO_SEAT = randomUUID();
const WS = randomUUID();
const NOTE = randomUUID();

/** What each bearer is, as the stored key says it. */
const KEYS = {
  /** The pod's own service key: acts as the `system` principal, no account row. */
  service: { id: randomUUID(), userId: "system", keyType: "is_internal" },
  /** A user key of an account that holds no seat. */
  noSeat: { id: randomUUID(), userId: NO_SEAT, keyType: "hub_inbound" },
  /** A user key that only SENDS the id `system`. */
  sentSystem: { id: randomUUID(), userId: "system", keyType: "hub_inbound" },
  /** The same service key, acting for an account that holds no seat. */
  serviceForNoSeat: {
    id: randomUUID(),
    userId: "system",
    keyType: "is_internal",
  },
};
type KeyName = keyof typeof KEYS;

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, email] of [
    [OWNER, "owner@example.test"],
    [NO_SEAT, "noseat@example.test"],
  ])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      email,
    ]);
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Studio',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, OWNER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, origin)
     values ($1,'note','Note','kind','system','workspace',true,'{}'::jsonb,'core')`,
    [NOTE]
  );
  for (const k of Object.values(KEYS)) {
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,null,true)`,
      [k.id, k.userId]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values ($1,$2,$3,$3,'{*}'::text[],null,$3)`,
      [randomUUID(), k.id, k.userId]
    );
  }
}, 120_000);

beforeEach(() => {
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const key = KEYS[bearer.replace(/^synap_/, "") as KeyName];
    return {
      status: "valid",
      record: {
        id: key.id,
        userId: key.userId,
        linkedUserId: null,
        parentKeyId: null,
        scope: ["hub-protocol.read"],
        keyType: key.keyType,
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});

function discover(
  key: KeyName,
  headers: Record<string, string> = {},
  // The person asked for: the key's own, unless it names another.
  userId: string = KEYS[key].userId
) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerDiscoverRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root.request(
    `/api/hub/discover?profileSlugs=note&userId=${encodeURIComponent(userId)}`,
    {
      headers: { authorization: `Bearer synap_${key}`, ...headers },
    }
  );
}

async function kinds(res: Response): Promise<string[]> {
  const body = await res.text();
  expect(res.status, body).toBe(200);
  const parsed = JSON.parse(body) as { profiles: Array<{ slug: string }> };
  return parsed.profiles.map((p) => p.slug);
}

it("the pod's service key is given the pod's kinds", async () => {
  const got = await kinds(await discover("service"));
  // What the audience probe says of the sentinel "system", named when empty.
  const probe = JSON.stringify({
    holdsNoSeat: await holdsNoSeat({
      userId: "system",
      apiKeyId: "k",
      keyType: "is_internal",
    }),
    podAudience: await podAudienceOf("system"),
  });
  expect(got, probe).toEqual(["note"]);
});

it("an account with no seat is given none", async () => {
  expect(await kinds(await discover("noSeat"))).toEqual([]);
});

it("a user's key that only sends the id 'system' is given none", async () => {
  expect(await kinds(await discover("sentSystem"))).toEqual([]);
});

it("the service key acting for an account with no seat is given none", async () => {
  expect(
    await kinds(
      await discover(
        "serviceForNoSeat",
        { "x-delegated-operator-id": NO_SEAT },
        NO_SEAT
      )
    )
  ).toEqual([]);
});
