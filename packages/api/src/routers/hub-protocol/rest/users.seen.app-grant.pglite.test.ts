/**
 * Hub `GET|PUT /users/me/seen` (Today plan B3): the person's ONE "last seen"
 * marker (`user_preferences.home_last_seen_at`, the stamp pod admin's Home
 * reads), read and set by an app on the person's connection so "what moved
 * since you left" follows the person across devices.
 *
 * Driven through the REAL hub auth door (W1 fence + `appPersonWriteAllowed` +
 * `runWithGrant`), the REAL routes and the REAL shared write
 * (`services/preferences/home-seen.ts`, also called by tRPC
 * `preferences.markHomeSeen`) on PGlite; each key's grant is a real `grants`
 * row. Stubbed: the key lookup and the guest check.
 *
 * Rows rule out:
 *  - the fence refusing an app that holds `preference.read` (GET), or admitting
 *    one that does not;
 *  - a PUT without `preference.update` changing the marker (403, unchanged);
 *  - the marker moving BACKWARDS (an older `at`, or a device that is late);
 *  - a time in the future (beyond clock skew) being stored;
 *  - the Hub write and the tRPC Home write being two markers;
 *  - an agent key marking the person as having looked (`PERSON_ONLY`);
 *  - a person setting or reading another person's marker.
 *
 * NEGATIVE CONTROLS (see the PR): fence entry removed, never-backwards guard
 * (`GREATEST`) removed.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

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

import "../../../access/grant-read.js";
import { db as pgDb } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { preferencesRouter } from "../../preferences.js";
import { registerUsersRoutes } from "./users.js";

import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID();
const OTHER = randomUUID();
const AGENT = randomUUID(); // an agent of OWNER
const WS_A = randomUUID();

interface Key {
  id: string;
  keyType: string;
  principal: string;
  person: string | null;
  permissions: string[];
  workspaceIds: string[] | null;
}
const KEYS = {
  /** An app signed in as the person, may read the marker only. */
  appRead: {
    id: randomUUID(),
    keyType: "app_person",
    principal: OWNER,
    person: null,
    permissions: ["preference.read"],
    workspaceIds: [WS_A],
  },
  /** An app that may set it. */
  appSet: {
    id: randomUUID(),
    keyType: "app_person",
    principal: OWNER,
    person: null,
    permissions: ["preference.read", "preference.update"],
    workspaceIds: [WS_A],
  },
  /** An app granted other things, no preference. */
  appOther: {
    id: randomUUID(),
    keyType: "app_person",
    principal: OWNER,
    person: null,
    permissions: ["entity.*.read", "session.read"],
    workspaceIds: [WS_A],
  },
  /** The person's own unbounded key. */
  owner: {
    id: randomUUID(),
    keyType: "hub_inbound",
    principal: OWNER,
    person: null,
    permissions: ["*"],
    workspaceIds: null,
  },
  /** Another person's own key. */
  other: {
    id: randomUUID(),
    keyType: "hub_inbound",
    principal: OTHER,
    person: null,
    permissions: ["*"],
    workspaceIds: null,
  },
  /** An agent of the person, full access. */
  agent: {
    id: randomUUID(),
    keyType: "hub_inbound",
    principal: AGENT,
    person: OWNER,
    permissions: ["*"],
    workspaceIds: null,
  },
} satisfies Record<string, Key>;
type KeyName = keyof typeof KEYS;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const stored = async (user: string) =>
  (
    await q<{ at: Date | null }>(
      `select home_last_seen_at as at from user_preferences where user_id = $1`,
      [user]
    )
  ).rows[0]?.at?.toISOString() ?? null;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1,'Me','owner@example.test','human'), ($2,'Other','other@example.test','human')`,
    [OWNER, OTHER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@example.test','agent',$2)`,
    [AGENT, OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Space A',$2,'{}'::jsonb)`,
    [WS_A, OWNER]
  );
  for (const k of Object.values(KEYS)) {
    await q(
      `insert into api_keys (id, user_id, linked_user_id, is_active) values ($1,$2,$3,true)`,
      [k.id, k.principal, k.person]
    );
    await q(
      `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
       values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
      [
        randomUUID(),
        k.id,
        k.principal,
        k.person ?? k.principal,
        `{${k.permissions.join(",")}}`,
        k.workspaceIds ? `{${k.workspaceIds.join(",")}}` : null,
      ]
    );
  }
}, 120_000);

beforeEach(async () => {
  await q(`delete from user_preferences`);
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const key: Key = KEYS[bearer.replace(/^synap_/, "") as KeyName];
    return {
      status: "valid",
      record: {
        id: key.id,
        userId: key.principal,
        linkedUserId: key.person,
        parentKeyId: null,
        scope: ["hub-protocol.read", "hub-protocol.write"],
        keyType: key.keyType,
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerUsersRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}
type Wire = { status: number; body: Record<string, any> };
async function get(key: KeyName): Promise<Wire> {
  const res = await app().request("/api/hub/users/me/seen", {
    headers: { authorization: `Bearer synap_${key}` },
  });
  return { status: res.status, body: await res.json() };
}
async function put(key: KeyName, body?: unknown): Promise<Wire> {
  const res = await app().request("/api/hub/users/me/seen", {
    method: "PUT",
    headers: {
      authorization: `Bearer synap_${key}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const trpc = (userId: string) =>
  preferencesRouter.createCaller({
    db: pgDb,
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe("GET /users/me/seen", () => {
  it("never stamped reads null", async () => {
    const r = await get("owner");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ seenAt: null });
  });

  it("an app holding preference.read reads the marker the Home write stamped", async () => {
    const { homeLastSeenAt } = await trpc(OWNER).markHomeSeen();
    const r = await get("appRead");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.seenAt).toBe(homeLastSeenAt);
  });

  it("an app without preference.read is refused by the fence", async () => {
    await trpc(OWNER).markHomeSeen();
    const r = await get("appOther");
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.seenAt).toBeUndefined();
  });

  it("is per person: another person's key never reads this marker", async () => {
    await trpc(OWNER).markHomeSeen();
    expect((await get("other")).body).toEqual({ seenAt: null });
  });

  it("an agent key may read it", async () => {
    const { homeLastSeenAt } = await trpc(OWNER).markHomeSeen();
    expect((await get("agent")).body.seenAt).toBe(homeLastSeenAt);
  });
});

describe("PUT /users/me/seen", () => {
  it("an app holding preference.update sets it; the Home read sees the same stamp", async () => {
    const at = ago(60_000);
    const r = await put("appSet", { at });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.seenAt).toBe(at);
    // `lifecycle.home` reads this very column (readHomeLastSeen).
    expect(await stored(OWNER)).toBe(at);
    expect((await get("appRead")).body.seenAt).toBe(at);
  });

  it("defaults to now", async () => {
    const before = Date.now();
    const r = await put("appSet");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(Date.parse(r.body.seenAt)).toBeGreaterThanOrEqual(before);
    expect(await stored(OWNER)).toBe(r.body.seenAt);
  });

  it("without preference.update: 403, nothing changed", async () => {
    for (const key of ["appRead", "appOther"] as const) {
      const r = await put(key, { at: ago(1000) });
      expect(r.status, JSON.stringify(r.body)).toBe(403);
    }
    expect(await stored(OWNER)).toBeNull();
  });

  it("never moves backwards: an older `at` keeps the later marker and returns it", async () => {
    const later = ago(1000);
    await put("appSet", { at: later });
    const r = await put("appSet", { at: ago(3_600_000) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.seenAt).toBe(later);
    expect(await stored(OWNER)).toBe(later);
  });

  it("moves forward: a later `at` replaces the marker", async () => {
    await put("appSet", { at: ago(3_600_000) });
    const later = ago(1000);
    expect((await put("appSet", { at: later })).body.seenAt).toBe(later);
    expect(await stored(OWNER)).toBe(later);
  });

  it("the Home write never moves it backwards either (one write)", async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    await put("owner", { at: future }); // within skew: kept
    const { homeLastSeenAt } = await trpc(OWNER).markHomeSeen();
    expect(homeLastSeenAt).toBe(future);
  });

  it("refuses a time in the future beyond clock skew; stores nothing", async () => {
    const r = await put("appSet", {
      at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(400);
    expect(r.body.code).toBe("AT_IN_FUTURE");
    expect(await stored(OWNER)).toBeNull();
  });

  it("refuses a body that is not an ISO time", async () => {
    expect((await put("appSet", { at: "yesterday" })).status).toBe(400);
    expect(await stored(OWNER)).toBeNull();
  });

  it("an agent key cannot mark the person as having looked (PERSON_ONLY)", async () => {
    const r = await put("agent", { at: ago(1000) });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.code).toBe("PERSON_ONLY");
    expect(await stored(OWNER)).toBeNull();
  });

  it("a person sets only their own marker: a `userId` in the body is ignored", async () => {
    const at = ago(1000);
    const r = await put("other", { at, userId: OWNER });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await stored(OTHER)).toBe(at);
    expect(await stored(OWNER)).toBeNull();
  });
});
