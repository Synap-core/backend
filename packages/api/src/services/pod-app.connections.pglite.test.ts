/**
 * The connections manager and the pod admin's policy for pod apps (spec 17,
 * wave PB4) — end to end on PGlite.
 *
 * The chain is the REAL one, as in oauth-refresh.pglite.test.ts: consent
 * (`decideOAuthAuthorization` → `connectOAuthApp`) → the code → `POST /token`
 * over HTTP → refresh; the person's doors are the REAL `apps` router
 * (`narrow`, `setWriteMode`, `revoke`, `list`), the admin's its `admin*`
 * procedures; webhooks go through the REAL `POST /webhooks` handler and the
 * generic governance door through the REAL `PATCH /agent-users/:id/governance`,
 * behind a stand-in for the hub auth door that resolves the bearer the way
 * the real one does (`apiKeyService.validateApiKey`, then `resolveKeyIdentity`:
 * its holder, key type and grant). Since 12 Nov 2026 a pod app's token is the
 * PERSON's (`app_person`): no agent, and only its grant names the app.
 *
 * Pinned (spec 17 PB4):
 *   N  narrow shrinks the live key now (refused at once, the person's token
 *      too) and the next refresh (narrower grant, scope); it can only take
 *      access away; an agent's credential cannot narrow;
 *   V  revoke kills keys + refresh families + waiting codes;
 *   P  the unverified switch refuses at /authorize, consent context and the
 *      Allow click; a Synap app still connects; on again, it connects;
 *   A  the admin-only doors refuse a member and an agent's credential;
 *      the admin view groups members per app; "revoke for everyone";
 *   W  a pod app's webhook survives the hourly rotation (and the GC), goes to
 *      the app's own site only, and dies on revoke;
 *   M  "apply automatically" starts off, is the owner's switch, an agent
 *      cannot flip it (the app's door nor the generic governance door), and
 *      revoke resets it;
 *   E  apps approved for the whole pod (decision 15a58e96): `approved_only`
 *      refuses an unapproved pod app AND an unapproved self-registered (DCR)
 *      client; an approved app connects a member with NO screen and no proof
 *      (presence enforced), within that member's own spaces; a changed
 *      document or `prompt=consent` brings the screen back; a member reads
 *      `podApproved`, never `adminPodApps`; a managed pod defaults to
 *      `approved_only`.
 *
 * Seams replaced, and why: the event store (`EventRepository`) and `auditLog`
 * write through the postgres-js client this harness has not — both are
 * recorders. `createPendingProposal` inserts on the transaction it is given.
 * `isPodAdmin` reads a set (the pod-admin workspace is not what is tested).
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { createHash, randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  admins: new Set<string>(),
  owners: new Set<string>(),
  events: [] as Array<{ type: string; userId?: string }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  class RecordingEventRepository {
    constructor(_sql?: unknown) {}
    async append(event: unknown) {
      h.events.push(event as { type: string });
      return event;
    }
  }
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    EventRepository: RecordingEventRepository,
  };
});

vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
  isPodOwner: async (userId: string) => h.owners.has(userId),
}));

vi.mock("../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  return {
    ...actual,
    createPendingProposal: async (
      input: Record<string, unknown>,
      tx?: unknown
    ) => {
      const [row] = await ((tx ?? h.db) as any)
        .insert(schema.proposals)
        .values({
          targetType: input.targetType,
          targetId: input.targetId,
          proposalType: input.proposalType,
          workspaceId: input.workspaceId ?? null,
          status: "pending",
          data: input.data,
          agentUserId: input.agentUserId ?? null,
          createdBy: input.createdBy,
          revisionHistory: [],
          comments: [],
        })
        .returning();
      return row;
    },
  };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import { AppRepository, runWithGrant } from "@synap/database";
import * as schema from "@synap/database/schema";
import type { AppDecidesGroup } from "@synap-core/types/app-decides";
import { readAgentGovernance } from "@synap/database/agent-governance";
import { liveApiKeyIds } from "@synap/jobs/workers/webhook-worker.js";
import { computeS256Challenge } from "../routers/oauth/protocol.js";
import { oauthApp } from "../routers/oauth/routes.js";
import {
  decideOAuthAuthorization,
  getOAuthConsentContext,
  podConsentDecision,
  resolveAuthorizeRequest,
  resolveClientAndRedirect,
} from "../routers/oauth/consent.js";
import { appsRouter } from "../routers/apps.js";
import { router } from "../trpc.js";
import { registerWebhooksRoutes } from "../routers/hub-protocol/rest/webhooks.js";
import { registerAgentUsersRoutes } from "../routers/hub-protocol/rest/agent-users.js";
import { registerAppsRoutes } from "../routers/hub-protocol/rest/apps.js";
import type {
  HubHono,
  HubVariables,
} from "../routers/hub-protocol/rest/_shared.js";
import { apiKeyService } from "./api-keys.js";
import { mintAppOAuthAccessKey, podAppViews } from "./app-connect.js";
import {
  podAppsStatusForManager,
  renewPodAppForManager,
} from "./pod-app-renewal.js";
import {
  readPodAppPolicy,
  setPodAppManagerMayRenew,
  trustPodApp,
  untrustPodApp,
} from "./pod-app-policy.js";
import { invalidatePresenceMode } from "./presence/mode.js";
import {
  PRESENCE_REQUIRED,
  podAppApprovalId,
  podAppDecidesId,
  podAppTrustId,
} from "@synap-core/types/presence";
import {
  appSignInReach,
  describePodAppActsAs,
  podAppTrusted,
  podAppTrustNow,
} from "../routers/oauth/app-client.js";
import { readAppDecidesChange, setAppDecidesFor } from "./pod-app-approval.js";
import { resolveKeyIdentity } from "../access/key-identity.js";
import { oauthKeyInstanceId } from "../routers/oauth/config.js";

const ISSUER = "https://pod.test.synap.live";
const STUDIO = "https://studio.example.com/.well-known/synap-client.json";
const STUDIO_CB = "https://studio.example.com/api/synap/callback";
const NOTES = "https://notes.example.com/.well-known/synap-client.json";
const NOTES_CB = "https://notes.example.com/cb";
const SYNAP_APP =
  "https://content-studio.synap.live/.well-known/synap-client.json";
const SYNAP_CB = "https://content-studio.synap.live/api/synap/callback";

const OWNER = "human-owner";
const MEMBER = "human-member";
const ADMIN = "human-admin";
const SOME_AGENT = "agent-of-owner";
const BRAND = randomUUID();
const SHARED = randomUUID();

const VERIFIER = "v".repeat(64);
const CHALLENGE = computeS256Challenge(VERIFIER);
const READ = "entity.post.read";
const CREATE = "entity.post.create";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

beforeAll(async () => {
  process.env.PUBLIC_URL = ISSUER;
  process.env.POD_ADMIN_URL = "https://pod-admin.test.synap.live";
  delete process.env.POD_ADMIN_DOMAIN;
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  for (const [id, email, name] of [
    [OWNER, "owner@x", "Ada"],
    [MEMBER, "member@x", "Bo"],
    [ADMIN, "admin@x", "Cy"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, $3, 'human')`,
      [id, email, name]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type, created_via)
     values ($1, 'agent@x', 'agent', $2, 'claude-code', 'cli')`,
    [SOME_AGENT, OWNER]
  );
  for (const [id, name, owner] of [
    [BRAND, "Brand", OWNER],
    [SHARED, "Shared", OWNER],
  ]) {
    await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
      id,
      name,
      owner,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), id, owner]
    );
  }
  // MEMBER reads Brand too: their own connection of the same app.
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
    [randomUUID(), BRAND, MEMBER]
  );
  for (const [clientId, callback] of [
    [STUDIO, STUDIO_CB],
    [NOTES, NOTES_CB],
    [SYNAP_APP, SYNAP_CB],
  ]) {
    await q(
      `insert into oauth_clients (client_id, client_kind, client_name, redirect_uris, scopes,
         requested_permissions, requested_templates, metadata_fetched_at, metadata_expires_at, metadata_sha256, created_at)
       values ($1, 'cimd', 'Content Studio', $2, '{}', $3, '{}', now(), now() + interval '1 hour', $4, now())`,
      // A real cached document always carries its hash (client-metadata.ts):
      // an app that is not a Synap app acts as the person only while its
      // document is the one consented to (12 Nov 2026, `consentedDocumentHolds`).
      [
        clientId,
        [callback],
        [READ, CREATE],
        createHash("sha256").update(`${clientId}#1`).digest("hex"),
      ]
    );
  }
  // The foreign keys the GC and the webhook binding rely on (0305, 0335);
  // the harness DDL above declares none.
  await q(
    `alter table grants add foreign key (api_key_id) references api_keys(id) on delete cascade`
  );
  await q(
    `alter table webhook_subscriptions add foreign key (api_key_id) references api_keys(id) on delete cascade`
  );
  await h.client!.exec(`
    alter table webhook_subscriptions alter column id set default gen_random_uuid();
    alter table webhook_subscriptions alter column created_at set default now();
    alter table webhook_subscriptions alter column active set default true;
  `);
  h.admins.add(ADMIN);
}, 120_000);

beforeEach(async () => {
  // Every test starts with the pod's default policy (unverified apps allowed).
  await q(`delete from pod_settings`);
  // Not a proof-of-presence suite: this pod CHOSE `report` (a pod with no
  // setting enforces, services/presence/mode.ts), so its sensitive approvals
  // apply without a proof and are recorded. presence.pglite.test.ts owns the gate.
  await h.client!.exec(
    `insert into pod_settings (settings) values ('{"presence":{"mode":"report","changedBy":"test","changedAt":"2026-11-05T00:00:00.000Z"}}'::jsonb)`
  );
  // The mode is cached for 5 s (presence/mode.ts): a test that wrote it
  // (`enforcePresence`) must not leak its mode into the next one.
  invalidatePresenceMode();
});

const ctxOf = (userId: string, agentUserId?: string) =>
  ({
    authenticated: true,
    userId,
    session: { id: "s" },
    ...(agentUserId ? { agentUserId } : {}),
  }) as never;
// Mounted under its root key, so each procedure runs with its full path
// (`apps.setWriteMode`): the step-up middleware reads the path to ask the
// proof-of-presence gate, whose pass the service requires.
const caller = (userId: string, agentUserId?: string) =>
  router({ apps: appsRouter }).createCaller(ctxOf(userId, agentUserId)).apps;

type Pair = { permission: string; workspaceId: string };

function authorizeParams(clientId: string, redirectUri: string) {
  return {
    clientId,
    redirectUri,
    responseType: "code",
    scope: `${READ} ${CREATE}`,
    codeChallenge: CHALLENGE,
    codeChallengeMethod: "S256",
    state: "st",
  };
}

async function consent(
  approved: Pair[],
  opts: { clientId?: string; redirectUri?: string; userId?: string } = {}
): Promise<string> {
  const userId = opts.userId ?? OWNER;
  const { redirectTo } = await decideOAuthAuthorization(
    {
      ...authorizeParams(
        opts.clientId ?? STUDIO,
        opts.redirectUri ?? STUDIO_CB
      ),
      approve: true,
      approved,
    },
    userId,
    ctxOf(userId)
  );
  return new URL(redirectTo).searchParams.get("code")!;
}

async function tokenRequest(
  params: Record<string, string>
): Promise<{ status: number; body: any }> {
  const res = await oauthApp.request("/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: await res.json() };
}

const exchange = (code: string, clientId = STUDIO, redirectUri = STUDIO_CB) =>
  tokenRequest({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_verifier: VERIFIER,
  });

async function connect(
  approved: Pair[],
  opts: { clientId?: string; redirectUri?: string; userId?: string } = {}
): Promise<{ access: string; refresh: string }> {
  const code = await consent(approved, opts);
  const { status, body } = await exchange(
    code,
    opts.clientId ?? STUDIO,
    opts.redirectUri ?? STUDIO_CB
  );
  expect(status).toBe(200);
  return { access: body.access_token, refresh: body.refresh_token };
}

const refresh = (refreshToken: string, clientId = STUDIO) =>
  tokenRequest({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });

const valid = async (token: string) =>
  (await apiKeyService.validateApiKey(token)) !== null;

const keyIdOf = async (token: string) =>
  (await apiKeyService.validateApiKey(token))!.id;

const connection = async (clientId = STUDIO, owner = OWNER) =>
  (
    await q<{
      id: string;
      public_id: string;
      agent_user_id: string;
      approved_requests: Pair[] | null;
    }>(
      `select id, public_id, agent_user_id, approved_requests from apps
        where owner_user_id = $1 and oauth_client_id = $2`,
      [owner, clientId]
    )
  )[0]!;

const liveGrantSpaces = async (keyId: string) =>
  (
    await q<{ workspace_ids: string[]; permissions: string[] }>(
      `select workspace_ids, permissions from grants
        where api_key_id = $1 and revoked_at is null order by workspace_ids`,
      [keyId]
    )
  ).map((g) => ({ spaces: g.workspace_ids, permissions: g.permissions }));

const memberships = async (userId: string) =>
  (
    await q<{ workspace_id: string; role: string }>(
      `select workspace_id, role from workspace_members where user_id = $1 order by workspace_id`,
      [userId]
    )
  ).map((m) => `${m.workspace_id}:${m.role}`);

/**
 * The hub auth door, as far as these routes read it: the bearer → its key →
 * `resolveKeyIdentity` (who it acts as, the acting agent if any, the grant the
 * request runs under), its type and scopes, as `hubAuthMiddleware` sets them.
 */
function hubApp(register: (app: HubHono) => void): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    const bearer = c.req.header("authorization")?.replace(/^Bearer /, "");
    const rec = bearer ? await apiKeyService.validateApiKey(bearer) : null;
    if (!rec) return c.json({ error: "Unauthenticated" }, 401);
    const identity = await resolveKeyIdentity(rec).catch(() => null);
    if (!identity) return c.json({ error: "Unauthenticated" }, 401);
    c.set("userId", identity.effectiveUserId);
    if (identity.agentUserId) c.set("agentUserId", identity.agentUserId);
    c.set("apiKeyId", rec.id);
    c.set("keyType", rec.keyType);
    c.set("scopes", rec.scope ?? []);
    await runWithGrant(identity.grant, () => next());
    return undefined;
  });
  register(app);
  return app;
}

/** A signed-in person at the Hub door (`X-Session-Token`): no key, no agent. */
function sessionApp(register: (app: HubHono) => void, userId: string): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  register(app);
  return app;
}

const createWebhook = (token: string, url: string) =>
  hubApp(registerWebhooksRoutes).request("/webhooks", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ url, eventTypes: ["entity.created"] }),
  });

describe("N — narrow without a new consent", () => {
  it("narrowing a space away stops the live token now; the next refresh is the narrower key", async () => {
    const { access, refresh: rt } = await connect([
      { permission: READ, workspaceId: BRAND },
      { permission: CREATE, workspaceId: BRAND },
      { permission: READ, workspaceId: SHARED },
    ]);
    const app = await connection();
    // The token is the person's (12 Nov 2026): connecting makes no agent, so
    // no agent joins a space; the person's own role decides each write.
    expect(app.agent_user_id).toBeNull();
    const own = await memberships(OWNER);

    const narrowed = await caller(OWNER).narrow({
      publicId: app.public_id,
      approved: [{ permission: READ, workspaceId: BRAND }],
    });
    expect(narrowed.approved_requests).toEqual([
      { permission: READ, workspaceId: BRAND, scope: "space" },
    ]);
    // The live key shrinks NOW: the token the app holds is refused.
    expect(await valid(access)).toBe(false);
    // Narrowing the app never touches the person's own memberships.
    expect(await memberships(OWNER)).toEqual(own);

    // The next refresh mints from the narrowed approval.
    const r = await refresh(rt);
    expect(r.status).toBe(200);
    expect(r.body.synap_grant).toEqual([
      {
        permission: READ,
        workspaceId: BRAND,
        workspaceName: "Brand",
        scope: "space",
        projectId: null,
        place: { kind: "spaces", ids: [BRAND] },
      },
    ]);
    const keyId = await keyIdOf(r.body.access_token);
    expect(await liveGrantSpaces(keyId)).toEqual([
      { spaces: [BRAND], permissions: [READ] },
    ]);
    const [key] = await q<{ scope: string[] }>(
      `select scope from api_keys where id = $1`,
      [keyId]
    );
    expect(key!.scope).toEqual(["hub-protocol.read"]);
  });

  it("can only take access away: a pair not approved is refused, nothing changes", async () => {
    const app = await connection();
    await expect(
      caller(OWNER).narrow({
        publicId: app.public_id,
        approved: [
          { permission: READ, workspaceId: BRAND },
          { permission: CREATE, workspaceId: BRAND },
        ],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await connection()).approved_requests).toEqual([
      { permission: READ, workspaceId: BRAND, scope: "space" },
    ]);
  });

  it("an agent's credential cannot narrow (nor anyone but the owner)", async () => {
    const { access } = await connect([
      { permission: READ, workspaceId: BRAND },
      { permission: READ, workspaceId: SHARED },
    ]);
    const app = await connection();
    await expect(
      caller(OWNER, SOME_AGENT).narrow({
        publicId: app.public_id,
        approved: [{ permission: READ, workspaceId: BRAND }],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(MEMBER).narrow({
        publicId: app.public_id,
        approved: [{ permission: READ, workspaceId: BRAND }],
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await connection()).approved_requests).toHaveLength(2);
    expect(await valid(access)).toBe(true);
  });

  it("the Hub door (the browser's settings): the person narrows; the app's own token cannot", async () => {
    const { access } = await connect([
      { permission: READ, workspaceId: BRAND },
      { permission: READ, workspaceId: SHARED },
    ]);
    const app = await connection();
    const narrow = (hub: HubHono, headers: Record<string, string> = {}) =>
      hub.request(`/apps/${app.public_id}/narrow`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({
          approved: [{ permission: READ, workspaceId: BRAND }],
        }),
      });
    const byApp = await narrow(hubApp(registerAppsRoutes), {
      authorization: `Bearer ${access}`,
    });
    expect(byApp.status).toBe(403);
    expect((await connection()).approved_requests).toHaveLength(2);

    const byPerson = await narrow(sessionApp(registerAppsRoutes, OWNER));
    expect(byPerson.status).toBe(200);
    expect(((await byPerson.json()) as any).app.approved_requests).toEqual([
      { permission: READ, workspaceId: BRAND, scope: "space" },
    ]);
    expect(await valid(access)).toBe(false);

    const listed = await sessionApp(registerAppsRoutes, OWNER).request(
      "/pod-apps"
    );
    const row = ((await listed.json()) as any).apps.find(
      (a: any) => a.public_id === app.public_id
    );
    expect(row.pod_app).toMatchObject({
      client_id: STUDIO,
      domain: "studio.example.com",
      verified: false,
      approved: [
        { permission: READ, workspaceId: BRAND, workspaceName: "Brand" },
      ],
    });
  });
});

describe("V — revoke kills keys, refresh families and waiting codes", () => {
  it("after the person revokes: the token is refused, a refresh is invalid_grant, a waiting code mints nothing", async () => {
    const opts = { clientId: NOTES, redirectUri: NOTES_CB };
    const { access, refresh: rt } = await connect(
      [{ permission: READ, workspaceId: BRAND }],
      opts
    );
    // A second consent leaves a code waiting (never exchanged yet).
    const waiting = await consent(
      [{ permission: READ, workspaceId: BRAND }],
      opts
    );
    const app = await connection(NOTES);
    await caller(OWNER).revoke({ publicId: app.public_id });

    expect(await valid(access)).toBe(false);
    const r = await refresh(rt, NOTES);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_grant");
    const live = await q<{ id: string }>(
      `select id from oauth_refresh_tokens where app_id = $1 and revoked_at is null`,
      [app.id]
    );
    expect(live).toEqual([]);
    // The waiting code is burned at the row (I6), not only refused later by
    // the revoked app: /token's own app check must not be the only guard.
    const unburned = await q<{ code_hash: string }>(
      `select code_hash from oauth_authorization_codes where app_id = $1 and consumed_at is null`,
      [app.id]
    );
    expect(unburned).toEqual([]);
    const code = await exchange(waiting, NOTES, NOTES_CB);
    expect(code.status).toBe(400);
    expect(code.body.access_token).toBeUndefined();
    // The connection's key slot holds no live key: the person's token (every
    // pod app since 12 Nov 2026) is gone, and no agent was ever made.
    const liveKeys = await q<{ id: string }>(
      `select id from api_keys where instance_id = $1 and is_active = true`,
      [oauthKeyInstanceId(NOTES, OWNER)]
    );
    expect(liveKeys).toEqual([]);
    expect(app.agent_user_id).toBeNull();
  });
});

describe("P — the pod admin's switch for unverified apps (F4)", () => {
  const authorize = (clientId: string, redirectUri: string) =>
    oauthApp.request(
      `/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: READ,
        state: "st",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
      }).toString()}`
    );

  it("off: /authorize, the consent context and the Allow click refuse an unverified app; a Synap app connects", async () => {
    const policy = await caller(ADMIN).adminSetPolicy({
      allowUnverified: false,
    });
    expect(policy).toMatchObject({ allowUnverified: false, changedBy: ADMIN });

    const res = await authorize(STUDIO, STUDIO_CB);
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).toMatch(/turned off apps that are not Synap apps/);
    await expect(
      getOAuthConsentContext(authorizeParams(STUDIO, STUDIO_CB), OWNER)
    ).rejects.toThrow(/turned off apps that are not Synap apps/);
    const codesBefore = await q(
      `select code_hash from oauth_authorization_codes`
    );
    await expect(
      consent([{ permission: READ, workspaceId: BRAND }])
    ).rejects.toThrow(/turned off apps that are not Synap apps/);
    expect(
      await q(`select code_hash from oauth_authorization_codes`)
    ).toHaveLength(codesBefore.length);

    const synap = await authorize(SYNAP_APP, SYNAP_CB);
    expect(synap.status).toBe(302);
  });

  it("on again (or never set): the same app reaches the consent screen", async () => {
    expect((await caller(ADMIN).adminPolicy()).allowUnverified).toBe(true);
    const res = await authorize(STUDIO, STUDIO_CB);
    expect(res.status).toBe(302);
  });
});

describe("A — the admin-only doors", () => {
  it("refuse a member and an agent's credential acting for the admin", async () => {
    for (const c of [caller(MEMBER), caller(ADMIN, SOME_AGENT)]) {
      await expect(c.adminPolicy()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        c.adminSetPolicy({ allowUnverified: false })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(c.adminPodApps()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        c.adminRevokeClient({ clientId: STUDIO })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await caller(ADMIN).adminPolicy()).allowUnverified).toBe(true);
  });

  it("the admin sees each app once with its members, and can end it for everyone", async () => {
    await connect([{ permission: READ, workspaceId: BRAND }]);
    const member = await connect([{ permission: READ, workspaceId: BRAND }], {
      userId: MEMBER,
    });
    const groups = await caller(ADMIN).adminPodApps();
    const studio = groups.find((g) => g.client_id === STUDIO)!;
    expect(studio).toMatchObject({
      domain: "studio.example.com",
      verified: false,
      live: 2,
    });
    expect(
      studio.members
        .filter((m) => !m.revoked_at)
        .map((m) => m.owner?.id)
        .sort()
    ).toEqual([MEMBER, OWNER].sort());

    const { revoked } = await caller(ADMIN).adminRevokeClient({
      clientId: STUDIO,
    });
    expect(revoked).toBe(2);
    expect(await valid(member.access)).toBe(false);
    const after = (await caller(ADMIN).adminPodApps()).find(
      (g) => g.client_id === STUDIO
    )!;
    expect(after.live).toBe(0);
  });
});

describe("W — a pod app's webhook follows its connection", () => {
  it("only to its own site; survives every rotation and the GC; dies on revoke", async () => {
    const { access, refresh: rt } = await connect([
      { permission: READ, workspaceId: BRAND },
      { permission: CREATE, workspaceId: BRAND },
    ]);
    const elsewhere = await createWebhook(access, "https://evil.example/hook");
    expect(elsewhere.status).toBe(403);

    const created = await createWebhook(
      access,
      "https://studio.example.com/api/synap/webhook"
    );
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const row = async () =>
      (
        await q<{ api_key_id: string }>(
          `select api_key_id from webhook_subscriptions where id = $1`,
          [id]
        )
      )[0];
    expect((await row())!.api_key_id).toBe(await keyIdOf(access));

    // Four rotations: past the GC's two kept dead keys.
    let token = rt;
    let current = access;
    for (let i = 0; i < 4; i++) {
      const r = await refresh(token);
      expect(r.status).toBe(200);
      token = r.body.refresh_token;
      current = r.body.access_token;
    }
    const kept = await row();
    expect(kept).toBeDefined();
    const currentKey = await keyIdOf(current);
    expect(kept!.api_key_id).toBe(currentKey);
    expect(await liveApiKeyIds([kept!.api_key_id])).toEqual(
      new Set([currentKey])
    );

    const app = await connection();
    await caller(OWNER).revoke({ publicId: app.public_id });
    expect(await row()).toBeUndefined();
  });
});

describe("B — one person signed in to an app from two browsers (0592)", () => {
  const TWO: Pair[] = [
    { permission: READ, workspaceId: BRAND },
    { permission: READ, workspaceId: SHARED },
    { permission: CREATE, workspaceId: BRAND },
  ];
  // Signed in nowhere before each: the file shares the connection.
  beforeEach(async () => {
    await q(`delete from oauth_refresh_tokens`);
    await q(`delete from api_keys`);
  });

  it("narrowing the app reaches both browsers' keys, now and at their next refresh", async () => {
    const a = await connect(TWO);
    const b = await connect(TWO);
    const app = await connection();
    await caller(OWNER).narrow({
      publicId: app.public_id,
      approved: [{ permission: READ, workspaceId: BRAND }],
    });
    for (const browser of [a, b]) {
      expect(await valid(browser.access)).toBe(false);
      const next = await refresh(browser.refresh);
      expect(next.status).toBe(200);
      expect(
        await liveGrantSpaces(await keyIdOf(next.body.access_token))
      ).toEqual([{ spaces: [BRAND], permissions: [READ] }]);
    }
  });

  it("removing the app ends both, and connecting it again brings neither back", async () => {
    const a = await connect(TWO);
    const b = await connect(TWO);
    await caller(OWNER).revoke({ publicId: (await connection()).public_id });
    for (const browser of [a, b]) {
      expect(await valid(browser.access)).toBe(false);
      expect((await refresh(browser.refresh)).body.error).toBe("invalid_grant");
    }
    const again = await connect(TWO);
    expect(await valid(again.access)).toBe(true);
    for (const browser of [a, b]) {
      expect(await valid(browser.access)).toBe(false);
      expect((await refresh(browser.refresh)).body.error).toBe("invalid_grant");
    }
  });

  it("a key minted while the app is being removed, and a webhook moved onto it, do not come back when it is connected again", async () => {
    const a = await connect(TWO);
    const created = await createWebhook(
      a.access,
      "https://studio.example.com/api/synap/webhook"
    );
    const { id: hookId } = (await created.json()) as { id: string };
    const app = await connection();
    const slot = oauthKeyInstanceId(STUDIO, OWNER);
    const mint = async () => {
      const minted = await mintAppOAuthAccessKey({
        appId: app.id,
        ownerUserId: OWNER,
        oauthClientId: STUDIO,
        instanceId: slot,
        familyId: randomUUID(),
        isNew: true,
      });
      return minted;
    };
    // The two moments an exchange can mint in, inside the removal's own steps.
    // 1. Right after the keys whose webhooks go were read: the mint moves the
    //    webhook onto a key that read does not name.
    const keyIdsFor = AppRepository.prototype.keyIdsFor;
    let movedTo: string | null = null;
    const reads = vi
      .spyOn(AppRepository.prototype, "keyIdsFor")
      .mockImplementationOnce(async function (this: AppRepository, publicId) {
        const ids = await keyIdsFor.call(this, publicId);
        movedTo = (await mint()).keyId;
        const [hook] = await q<{ api_key_id: string }>(
          `select api_key_id from webhook_subscriptions where id = $1`,
          [hookId]
        );
        expect(hook!.api_key_id).toBe(movedTo);
        expect(ids).not.toContain(movedTo);
        return ids;
      });
    // 2. After the keys were revoked, before the app itself is.
    const revoke = AppRepository.prototype.revoke;
    let late: string | null = null;
    const ends = vi
      .spyOn(AppRepository.prototype, "revoke")
      .mockImplementationOnce(async function (this: AppRepository, appId) {
        late = (await mint()).accessToken;
        expect(await valid(late)).toBe(true);
        return revoke.call(this, appId);
      });
    try {
      await caller(OWNER).revoke({ publicId: app.public_id });
    } finally {
      reads.mockRestore();
      ends.mockRestore();
    }
    expect(movedTo).not.toBeNull();
    expect(late).not.toBeNull();

    const again = await connect(TWO);
    expect(await valid(late!)).toBe(false);
    expect(
      await q(
        `select id from api_keys where instance_id = $1 and is_active = true`,
        [slot]
      )
    ).toEqual([{ id: await keyIdOf(again.access) }]);
    expect(
      await q(`select id from webhook_subscriptions where id = $1`, [hookId])
    ).toEqual([]);
  });

  it("the app's webhook survives the sign-out of the browser holding it, and any browser manages it", async () => {
    const a = await connect(TWO);
    const b = await connect(TWO);
    const created = await createWebhook(
      a.access,
      "https://studio.example.com/api/synap/webhook"
    );
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const holder = async () =>
      (
        await q<{ api_key_id: string }>(
          `select api_key_id from webhook_subscriptions where id = $1`,
          [id]
        )
      )[0]?.api_key_id;
    expect(await holder()).toBe(await keyIdOf(a.access));

    const hub = hubApp(registerWebhooksRoutes);
    const listed = await hub.request("/webhooks", {
      headers: { authorization: `Bearer ${b.access}` },
    });
    expect(
      ((await listed.json()) as Array<{ id: string }>).map((w) => w.id)
    ).toContain(id);
    // Another member's connection of the same app never sees it.
    const member = await connect([{ permission: READ, workspaceId: BRAND }], {
      userId: MEMBER,
    });
    const theirs = await hub.request("/webhooks", {
      headers: { authorization: `Bearer ${member.access}` },
    });
    expect(await theirs.json()).toEqual([]);

    // A signs out: the subscription is B's live key's at once.
    const app = await connection();
    const signIns = await caller(OWNER).signIns({ publicId: app.public_id });
    const [familyOfA] = await q<{ oauth_family_id: string }>(
      `select oauth_family_id from api_keys where id = $1`,
      [await keyIdOf(a.access)]
    );
    expect(signIns.map((s) => s.id)).toContain(familyOfA!.oauth_family_id);
    await caller(OWNER).signOutBrowser({
      publicId: app.public_id,
      signInId: familyOfA!.oauth_family_id,
    });
    expect(await valid(a.access)).toBe(false);
    expect((await refresh(a.refresh)).body.error).toBe("invalid_grant");
    const keyOfB = await keyIdOf(b.access);
    expect(await holder()).toBe(keyOfB);
    expect(await liveApiKeyIds([keyOfB])).toEqual(new Set([keyOfB]));
    expect(await caller(OWNER).signIns({ publicId: app.public_id })).toEqual([
      expect.objectContaining({ signedInAt: expect.any(Date) }),
    ]);
  });

  it("browser B deletes the webhook browser A made; another member's and another app's answer 404 and stay", async () => {
    const a = await connect(TWO);
    const b = await connect(TWO);
    const created = await createWebhook(
      a.access,
      "https://studio.example.com/api/synap/webhook"
    );
    const { id } = (await created.json()) as { id: string };
    const [held] = await q<{ api_key_id: string }>(
      `select api_key_id from webhook_subscriptions where id = $1`,
      [id]
    );
    expect(held!.api_key_id).toBe(await keyIdOf(a.access)); // not B's own

    // A subscription held by another member's key of the SAME app, and one by
    // the same person's key of ANOTHER app.
    const member = await connect([{ permission: READ, workspaceId: BRAND }], {
      userId: MEMBER,
    });
    const notes = await connect([{ permission: READ, workspaceId: BRAND }], {
      clientId: NOTES,
      redirectUri: NOTES_CB,
    });
    const foreign = [
      [MEMBER, await keyIdOf(member.access)],
      [OWNER, await keyIdOf(notes.access)],
    ].map(([userId, keyId]) => ({ userId, keyId, hook: randomUUID() }));
    for (const f of foreign) {
      await q(
        `insert into webhook_subscriptions (id, user_id, api_key_id, name, url, event_types, secret, active, direction)
         values ($1, $2, $3, 'other', 'https://studio.example.com/other', '{entity.created}', 's', true, 'outbound')`,
        [f.hook, f.userId, f.keyId]
      );
    }
    const remove = (hook: string) =>
      hubApp(registerWebhooksRoutes).request(`/webhooks/${hook}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${b.access}` },
      });
    const stands = async (hook: string) =>
      (await q(`select id from webhook_subscriptions where id = $1`, [hook]))
        .length === 1;

    for (const f of foreign) {
      expect((await remove(f.hook)).status).toBe(404);
      expect(await stands(f.hook)).toBe(true);
    }
    expect((await remove(id)).status).toBe(200);
    expect(await stands(id)).toBe(false);
  });

  it("sign out everywhere ends every browser and keeps what the app was allowed", async () => {
    const a = await connect(TWO);
    const b = await connect(TWO);
    // A sign-in approved but not redeemed yet.
    const waiting = await consent(TWO);
    const app = await connection();
    await caller(OWNER).signOutEverywhere({ publicId: app.public_id });
    for (const browser of [a, b]) {
      expect(await valid(browser.access)).toBe(false);
      expect((await refresh(browser.refresh)).body.error).toBe("invalid_grant");
    }
    expect((await exchange(waiting)).body.error).toBe("invalid_grant");
    expect(await caller(OWNER).signIns({ publicId: app.public_id })).toEqual(
      []
    );
    const kept = await connection();
    expect(kept.approved_requests).toEqual(app.approved_requests);
    expect(kept.approved_requests!.length).toBeGreaterThan(0);
  });

  it("sign out everywhere while a sign-in is between its code and its first refresh token ends that one too", async () => {
    await connect(TWO);
    const app = await connection();
    const code = await consent(TWO);
    // The exchange has claimed the code (`repo.get` is the mint's first read)
    // and made neither key nor family yet: the sign-out runs whole, then the
    // exchange goes on.
    const get = AppRepository.prototype.get;
    let signedOut = false;
    const spy = vi
      .spyOn(AppRepository.prototype, "get")
      .mockImplementationOnce(async function (this: AppRepository, id) {
        const [row] = await q<{ consumed_at: string | null }>(
          `select consumed_at from oauth_authorization_codes where app_id = $1 and consumed_at is not null order by created_at desc limit 1`,
          [app.id]
        );
        expect(row).toBeDefined(); // claimed: the window under test
        await caller(OWNER).signOutEverywhere({ publicId: app.public_id });
        signedOut = true;
        return get.call(this, id);
      });
    try {
      const late = await exchange(code);
      expect(signedOut).toBe(true);
      expect(late.status).toBe(400);
      expect(late.body.error).toBe("invalid_grant");
      expect(late.body).not.toHaveProperty("refresh_token");
    } finally {
      spy.mockRestore();
    }
    expect(await caller(OWNER).signIns({ publicId: app.public_id })).toEqual(
      []
    );
    // Nor the key it minted on the way.
    expect(
      await q(
        `select id from api_keys where instance_id = $1 and is_active = true`,
        [oauthKeyInstanceId(STUDIO, OWNER)]
      )
    ).toEqual([]);
    // Signing in again, approved after, works.
    expect(await valid((await connect(TWO)).access)).toBe(true);
  });

  it("the doors are the owner's own: another member, an agent, and another app's sign-in are refused", async () => {
    const mine = await connect(TWO);
    const notes = await connect([{ permission: READ, workspaceId: BRAND }], {
      clientId: NOTES,
      redirectUri: NOTES_CB,
    });
    const app = await connection();
    const publicId = app.public_id;
    const [mySignIn] = await caller(OWNER).signIns({ publicId });
    const signInId = mySignIn!.id;
    await expect(caller(MEMBER).signIns({ publicId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      caller(MEMBER).signOutBrowser({ publicId, signInId })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(OWNER, SOME_AGENT).signOutBrowser({ publicId, signInId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller(OWNER, SOME_AGENT).signOutEverywhere({ publicId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // A sign-in of another app of the same person, named on this one.
    const [other] = await caller(OWNER).signIns({
      publicId: (await connection(NOTES)).public_id,
    });
    await expect(
      caller(OWNER).signOutBrowser({ publicId, signInId: other!.id })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await valid(mine.access)).toBe(true);
    expect(await valid(notes.access)).toBe(true);
  });
});

describe("M — 'apply automatically' is the owner's, after connecting", () => {
  it("starts off; an agent cannot flip it at the app's door nor the generic one; the owner can; revoke resets it", async () => {
    const { access } = await connect([
      { permission: READ, workspaceId: BRAND },
      { permission: CREATE, workspaceId: BRAND },
    ]);
    let app = await connection();
    const posture = async () =>
      (await readAgentGovernance({
        db: h.db as never,
        agentUserId: app.agent_user_id,
      }))!.posture;

    // Never set at consent. The token is the person's (12 Nov 2026), so
    // connecting makes no agent: the page reads "ask first", where every
    // connection starts (`appWriteMode(null)`).
    expect(app.agent_user_id).toBeNull();
    const [listed] = (await caller(OWNER).list()).filter(
      (a) => a.public_id === app.public_id
    );
    expect(listed!.pod_app).toMatchObject({
      domain: "studio.example.com",
      verified: false,
      write_mode: { applyAutomatically: false, writeMode: "ask-first" },
    });

    // An agent acting for the owner, at the app's door: refused, and it
    // makes nothing on the way.
    await expect(
      caller(OWNER, SOME_AGENT).setWriteMode({
        publicId: app.public_id,
        applyAutomatically: true,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await connection()).agent_user_id).toBeNull();

    // The owner's own choice is what makes the app's agent, the holder of the
    // switch: choosing "ask first" keeps it off.
    const kept = await caller(OWNER).setWriteMode({
      publicId: app.public_id,
      applyAutomatically: false,
    });
    expect(kept.applyAutomatically).toBe(false);
    app = await connection();
    expect(app.agent_user_id).toBeTruthy();
    expect(await posture()).toBe("ask-first");
    // …and at the generic agent-governance door, which its creator check
    // would otherwise pass as the owner (posture null = follow the pod default).
    const generic = new OpenAPIHono<{ Variables: HubVariables }>() as HubHono;
    generic.use("*", async (c, next) => {
      c.set("userId", OWNER);
      c.set("agentUserId", SOME_AGENT);
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await next();
    });
    registerAgentUsersRoutes(generic);
    const patched = await generic.request(
      `/agent-users/${app.agent_user_id}/governance`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ posture: null }),
      }
    );
    expect(patched.status).toBe(403);
    expect(await posture()).toBe("ask-first");
    // A scoped key the owner holds — a "Sign in with Synap" token is one — is
    // the owner within a grant only: it cannot flip the app's AI there either.
    const scopedDoor = new OpenAPIHono<{
      Variables: HubVariables;
    }>() as HubHono;
    scopedDoor.use("*", async (c, next) => {
      c.set("userId", OWNER);
      c.set("keyType", "app_person");
      c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
      await runWithGrant(
        {
          scopes: [{ permissions: [READ, CREATE], workspaceIds: [BRAND] }],
          clientId: null,
        },
        () => next()
      );
    });
    registerAgentUsersRoutes(scopedDoor);
    const scopedPatch = await scopedDoor.request(
      `/agent-users/${app.agent_user_id}/governance`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ posture: null }),
      }
    );
    expect(scopedPatch.status).toBe(403);
    expect(((await scopedPatch.json()) as { error: string }).error).toMatch(
      /scoped key/
    );
    expect(await posture()).toBe("ask-first");
    // The app's own token cannot either.
    const own = await hubApp(registerAppsRoutes).request(
      `/apps/${app.public_id}/write-mode`,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${access}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ applyAutomatically: true }),
      }
    );
    expect(own.status).toBe(403);
    expect(await posture()).toBe("ask-first");

    // The owner, signed in as themselves.
    const on = await caller(OWNER).setWriteMode({
      publicId: app.public_id,
      applyAutomatically: true,
    });
    expect(on.applyAutomatically).toBe(true);
    expect(await posture()).toBeNull();

    // Revoke ends the choice: a reconnect starts at ask-first again.
    await caller(OWNER).revoke({ publicId: app.public_id });
    expect(await posture()).toBe("ask-first");
  });
});

describe("S7 — the pod app lists cost a fixed number of queries", () => {
  /** Every pod app row, and podAppViews over them with its query count. */
  async function views() {
    const rows = (
      await new AppRepository(h.db as never).listAll({ includeRevoked: true })
    ).filter((r) => r.app.mode === "oauth" && r.app.oauthClientId);
    const spy = vi.spyOn(
      h.client as unknown as { query: (...a: unknown[]) => unknown },
      "query"
    );
    try {
      const out = await podAppViews(rows, new Map());
      return { rows, out, queries: spy.mock.calls.length };
    } finally {
      spy.mockRestore();
    }
  }
  const newestConsent = async (appId: string) =>
    (
      await q<{ at: Date }>(
        `select max(created_at) as at from proposals
          where target_type = 'app' and proposal_type = 'connect'
            and status = 'approved' and target_id = $1`,
        [appId]
      )
    )[0]!.at;

  it("one pod app or three: the same queries; write mode and connected_at stay each row's own", async () => {
    await connect([{ permission: READ, workspaceId: BRAND }]);
    // Connecting makes no agent since 12 Nov 2026, and the write postures are
    // read only when some row has one (`readAgentWritePostures([])` reads
    // nothing): the owner's "ask first" gives this row its agent, so both
    // counts below include that read and compare like with like.
    const studio = (await caller(OWNER).list()).find(
      (a) => a.pod_app?.client_id === STUDIO
    )!;
    await caller(OWNER).setWriteMode({
      publicId: studio.public_id,
      applyAutomatically: false,
    });
    const one = await views();
    expect(one.rows.length).toBeGreaterThan(0);

    // MEMBER has no connection of these two yet (one row per person and
    // app): two new rows.
    await connect([{ permission: READ, workspaceId: BRAND }], {
      clientId: NOTES,
      redirectUri: NOTES_CB,
      userId: MEMBER,
    });
    await connect([{ permission: READ, workspaceId: BRAND }], {
      clientId: SYNAP_APP,
      redirectUri: SYNAP_CB,
      userId: MEMBER,
    });
    // A second consent of the same app: connected_at is the newest one.
    await connect([{ permission: READ, workspaceId: BRAND }]);
    const notes = (await caller(MEMBER).list()).find(
      (a) => a.pod_app?.client_id === NOTES
    )!;
    await caller(MEMBER).setWriteMode({
      publicId: notes.public_id,
      applyAutomatically: true,
    });

    const three = await views();
    expect(three.rows.length).toBeGreaterThanOrEqual(one.rows.length + 2);
    expect(three.queries).toBe(one.queries);

    for (const row of three.rows) {
      const view = three.out.get(row.app.publicId)!;
      expect(view.write_mode.applyAutomatically).toBe(
        row.app.publicId === notes.public_id && !row.app.revokedAt
      );
      const newest = await newestConsent(row.app.id);
      expect(view.connected_at?.getTime() ?? null).toBe(
        newest ? new Date(newest).getTime() : null
      );
    }
  });
});

describe("E — apps approved for the whole pod (decision 15a58e96)", () => {
  const TEAM = "https://team.example.com/.well-known/synap-client.json";
  const TEAM_CB = "https://team.example.com/api/synap/callback";
  const TEAM_SHA = createHash("sha256").update(`${TEAM}#1`).digest("hex");
  const DCR = "dcr_e_claude";
  const DCR_CB = "https://claude.ai/api/mcp/auth_callback";

  beforeAll(async () => {
    // Read "in the future": inside the re-read floor for the whole describe,
    // so the consent screen and the approval read this cached copy (no fetch).
    await q(
      `insert into oauth_clients (client_id, client_kind, client_name, redirect_uris, scopes,
         requested_permissions, requested_templates, metadata_fetched_at, metadata_expires_at, metadata_sha256, created_at)
       values ($1, 'cimd', 'Team App', $2, '{}', $3, '{}', now() + interval '1 hour', now() + interval '2 hours', $4, now())`,
      [TEAM, [TEAM_CB], [READ, CREATE], TEAM_SHA]
    );
    await q(
      `insert into oauth_clients (client_id, client_kind, client_name, redirect_uris, scopes, created_at)
       values ($1, 'dcr', 'Claude', $2, $3, now())`,
      [DCR, [DCR_CB], ["mcp.read", "mcp.write"]]
    );
  });

  const authorizeAt = (
    clientId: string,
    redirectUri: string,
    prompt?: string
  ) =>
    oauthApp.request(
      `/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: READ,
        state: "st",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        ...(prompt ? { prompt } : {}),
      }).toString()}`
    );

  /**
   * The pod's default: presence ENFORCED (no `presence` setting). The mode is
   * cached for 5 s (presence/mode.ts), and a call earlier in the test read
   * `report`: drop the cache, or the floor under test reads the old mode.
   */
  const enforcePresence = async () => {
    await q(`update pod_settings set settings = settings - 'presence'`);
    invalidatePresenceMode();
  };

  const teamParams = (extra: Record<string, string> = {}) => ({
    ...authorizeParams(TEAM, TEAM_CB),
    ...extra,
  });

  it("approved_only refuses an unapproved pod app and an unapproved DCR client; approving each lets it in", async () => {
    // synap_only keeps a self-registered client (claude.ai), as the F4 switch did.
    await caller(ADMIN).adminSetPolicy({ mode: "synap_only" });
    await expect(
      resolveClientAndRedirect({ clientId: DCR, redirectUri: DCR_CB })
    ).resolves.toMatchObject({ redirectUri: DCR_CB });

    const policy = await caller(ADMIN).adminSetPolicy({
      mode: "approved_only",
    });
    expect(policy).toMatchObject({ mode: "approved_only", changedBy: ADMIN });

    const refused = await authorizeAt(TEAM, TEAM_CB);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toMatch(/allows only the apps they approved/);
    await expect(getOAuthConsentContext(teamParams(), MEMBER)).rejects.toThrow(
      /allows only the apps they approved/
    );
    await expect(
      resolveClientAndRedirect({ clientId: DCR, redirectUri: DCR_CB })
    ).rejects.toThrow(/allows only the apps they approved/);
    // A Synap app is never held by the mode.
    expect((await authorizeAt(SYNAP_APP, SYNAP_CB)).status).toBe(302);

    await caller(ADMIN).adminApprovePodApp({ clientId: TEAM });
    expect((await authorizeAt(TEAM, TEAM_CB)).status).toBe(302);
    // The DCR client is approved by the host it redirects to.
    await caller(ADMIN).adminApprovePodApp({ redirectHost: "claude.ai" });
    await expect(
      resolveClientAndRedirect({ clientId: DCR, redirectUri: DCR_CB })
    ).resolves.toMatchObject({ redirectUri: DCR_CB });
  });

  it("approving an app for the whole pod asks the admin's own proof of presence", async () => {
    await enforcePresence();
    // No proof: refused by the gate, naming THIS approval, before anything
    // is stored, whatever names the app.
    for (const approval of [
      { clientId: TEAM },
      { redirectHost: "claude.ai" },
      { clientId: TEAM, permissions: [READ] },
    ]) {
      const err = await caller(ADMIN)
        .adminApprovePodApp(approval)
        .then(
          () => null,
          (e: unknown) => e
        );
      expect(err).toMatchObject({ code: "FORBIDDEN" });
      const cause = (
        err as { cause?: { reasonCode?: string; proposalId?: string } }
      ).cause;
      expect(cause?.reasonCode).toBe(PRESENCE_REQUIRED);
      expect(cause?.proposalId).toBe(
        `pod_app_approval:${await podAppApprovalId(approval)}`
      );
    }
    expect((await caller(ADMIN).adminPolicy()).approved).toEqual([]);
    // The member's consent then still asks the member: nothing was approved.
    const context = await getOAuthConsentContext(teamParams(), MEMBER);
    expect(context.podConsent).toEqual({
      decision: "consent",
      reason: "not_approved",
    });
  });

  it("an app's own picture is sent only once it is approved, never with the screen", async () => {
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    const setLogo = (value: string | null) =>
      h.client!.query(
        `update oauth_clients set logo = $2 where client_id = $1`,
        [TEAM, value]
      );
    await setLogo(icon);
    try {
      const before = await getOAuthConsentContext(teamParams(), MEMBER);
      expect(before.podConsent?.decision).toBe("consent");
      expect(JSON.stringify(before)).not.toContain(icon);
      await caller(ADMIN).adminApprovePodApp({ clientId: TEAM });
      const after = await getOAuthConsentContext(teamParams(), MEMBER);
      expect(after.podConsent).toEqual({
        decision: "silent",
        reason: null,
        source: "pod",
        icon,
      });
    } finally {
      await setLogo(null);
    }
  });

  it("an approved app connects a member with no screen and no proof, only in that member's own spaces", async () => {
    await caller(ADMIN).adminApprovePodApp({ clientId: TEAM });
    await enforcePresence();
    // The floor still holds for an app decided on the screen: no proof, refused.
    await expect(
      decideOAuthAuthorization(
        {
          ...authorizeParams(NOTES, NOTES_CB),
          approve: true,
          approved: [{ permission: READ, workspaceId: BRAND }],
        },
        MEMBER,
        ctxOf(MEMBER)
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const context = await getOAuthConsentContext(teamParams(), MEMBER);
    expect(context.podConsent).toEqual({
      decision: "silent",
      reason: null,
      source: "pod",
    });
    const { redirectTo } = await decideOAuthAuthorization(
      { ...teamParams(), approve: true, podApproved: true },
      MEMBER,
      ctxOf(MEMBER)
    );
    const code = new URL(redirectTo).searchParams.get("code")!;
    const { status, body } = await exchange(code, TEAM, TEAM_CB);
    expect(status).toBe(200);
    // MEMBER reads Brand only (a viewer: no write anywhere): the token holds
    // the read in Brand, nothing in Shared (OWNER's), and no write.
    const grants = await liveGrantSpaces(await keyIdOf(body.access_token));
    expect(grants).toEqual([{ spaces: [BRAND], permissions: [READ] }]);
    // Space-scoped (the wire's explicit scope, c3be55f40e), never pod-wide:
    // pod-wide reads stay the owner's.
    expect((await connection(TEAM, MEMBER)).approved_requests).toEqual([
      { permission: READ, workspaceId: BRAND, scope: "space" },
    ]);
  });

  it("podConsentDecision is the one server-side answer: silent, consent with its reason, or not allowed", async () => {
    const team = await resolveAuthorizeRequest(teamParams());
    const fresh = { userId: MEMBER, signInTooOld: false };
    // No approval yet: the member decides on the screen.
    expect(await podConsentDecision(team, fresh, {})).toMatchObject({
      decision: "consent",
      reason: "not_approved",
    });
    await caller(ADMIN).adminApprovePodApp({ clientId: TEAM });
    // Approved: silent, giving only the member's own spaces.
    expect(await podConsentDecision(team, fresh, {})).toMatchObject({
      decision: "silent",
      pairs: [{ permission: READ, workspaceId: BRAND }],
    });
    // A request that needs a fresh sign-in is never silent.
    expect(
      await podConsentDecision(team, { userId: MEMBER, signInTooOld: true }, {})
    ).toMatchObject({ decision: "consent", reason: "sign_in_again" });
    // The mode is asked again here: a request resolved before approved_only
    // came in is refused by the function alone.
    const notes = await resolveAuthorizeRequest(
      authorizeParams(NOTES, NOTES_CB)
    );
    await caller(ADMIN).adminSetPolicy({ mode: "approved_only" });
    const refused = await podConsentDecision(notes, fresh, {});
    expect(refused.decision).toBe("not_allowed");
    expect(
      refused.decision === "not_allowed" ? refused.refusal.message : ""
    ).toMatch(/allows only the apps they approved/);
    expect(await podConsentDecision(team, fresh, {})).toMatchObject({
      decision: "silent",
    });
  });

  it('"Update access" in an approved app shows the screen: /authorize hands prompt=consent on', async () => {
    await caller(ADMIN).adminApprovePodApp({ clientId: TEAM });
    const team = await resolveAuthorizeRequest(teamParams());
    const fresh = { userId: MEMBER, signInTooOld: false };
    // What the consent screen reads back from its own address, then sends.
    const screenPrompt = async (prompt?: string) => {
      const res = await authorizeAt(TEAM, TEAM_CB, prompt);
      expect(res.status).toBe(302);
      return new URL(res.headers.get("location")!).searchParams.get("prompt");
    };
    expect(await screenPrompt("consent")).toBe("consent");
    expect(
      await podConsentDecision(team, fresh, {
        prompt: await screenPrompt("consent"),
      })
    ).toMatchObject({ decision: "consent", reason: "prompt_consent" });
    // An ordinary sign-in stays silent, and an unknown value is not passed on.
    expect(await screenPrompt()).toBeNull();
    expect(await screenPrompt("select_account")).toBeNull();
    expect(
      await podConsentDecision(team, fresh, { prompt: await screenPrompt() })
    ).toMatchObject({ decision: "silent" });
  });

  it("a changed document lapses the approval: the screen shows, the admin sees it flagged", async () => {
    await caller(ADMIN).adminApprovePodApp({ clientId: TEAM });
    await q(
      `update oauth_clients set metadata_sha256 = 'changed' where client_id = $1`,
      [TEAM]
    );
    try {
      const context = await getOAuthConsentContext(teamParams(), MEMBER);
      expect(context.podConsent).toEqual({
        decision: "consent",
        reason: "lapsed",
      });
      await expect(
        decideOAuthAuthorization(
          { ...teamParams(), approve: true, podApproved: true },
          MEMBER,
          ctxOf(MEMBER)
        )
      ).rejects.toThrow(/approval for this pod changed/);
      const admin = await caller(ADMIN).adminPolicy();
      expect(admin.approved.find((a) => a.clientId === TEAM)).toMatchObject({
        lapsed: true,
      });
    } finally {
      await q(
        `update oauth_clients set metadata_sha256 = $2 where client_id = $1`,
        [TEAM, TEAM_SHA]
      );
    }
  });

  it("prompt=consent shows the screen of an approved app", async () => {
    await caller(ADMIN).adminApprovePodApp({ clientId: TEAM });
    const asked = await getOAuthConsentContext(
      teamParams({ prompt: "consent" }),
      MEMBER
    );
    expect(asked.podConsent).toEqual({
      decision: "consent",
      reason: "prompt_consent",
    });
    await expect(
      decideOAuthAuthorization(
        {
          ...teamParams({ prompt: "consent" }),
          approve: true,
          podApproved: true,
        },
        MEMBER,
        ctxOf(MEMBER)
      )
    ).rejects.toThrow(/approval for this pod changed/);
  });

  it("a member reads the apps the company uses, never anyone's connections", async () => {
    await caller(ADMIN).adminApprovePodApp({ clientId: TEAM });
    const apps = await caller(MEMBER).podApproved();
    expect(apps).toEqual([
      {
        clientId: TEAM,
        name: "Team App",
        domain: "team.example.com",
        href: "https://team.example.com",
        verified: false,
        permissions: [READ, CREATE],
      },
    ]);
    await expect(caller(MEMBER).adminPodApps()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    for (const c of [caller(MEMBER), caller(ADMIN, SOME_AGENT)]) {
      await expect(
        c.adminApprovePodApp({ clientId: NOTES })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("a managed pod with no stored mode is approved_only; a self-serve pod is all", async () => {
    expect(await caller(ADMIN).adminPolicy()).toMatchObject({
      mode: "all",
      modeIsDefault: true,
      managed: false,
    });
    await q(`update pod_settings set settings = settings || $1::jsonb`, [
      JSON.stringify({
        managedBy: {
          userId: ADMIN,
          since: "2026-12-15T00:00:00.000Z",
          ownerUserId: OWNER,
          inviteId: null,
        },
      }),
    ]);
    expect(await caller(ADMIN).adminPolicy()).toMatchObject({
      mode: "approved_only",
      modeIsDefault: true,
      managed: true,
    });
    expect((await authorizeAt(TEAM, TEAM_CB)).status).toBe(400);
  });

  describe("a managed pod's manager renews an app already approved", () => {
    const NEXT_SHA = createHash("sha256").update(`${TEAM}#2`).digest("hex");
    const GONE = "https://gone.invalid/.well-known/synap-client.json";

    const setPod = (patch: unknown) =>
      q(`update pod_settings set settings = settings || $1::jsonb`, [
        JSON.stringify(patch),
      ]);
    const manage = () =>
      setPod({
        managedBy: {
          userId: ADMIN,
          since: "2026-12-15T00:00:00.000Z",
          ownerUserId: OWNER,
          inviteId: null,
        },
      });
    const serve = (sha: string) =>
      q(`update oauth_clients set metadata_sha256 = $2 where client_id = $1`, [
        TEAM,
        sha,
      ]);
    /** Approved (read only) by MEMBER, then the app changed its document. */
    const approvedThenChanged = async () => {
      h.admins.add(MEMBER);
      await caller(MEMBER).adminApprovePodApp({
        clientId: TEAM,
        permissions: [READ],
      });
      h.admins.delete(MEMBER);
      await serve(NEXT_SHA);
    };
    const renew = (documentSha256 = NEXT_SHA, clientId = TEAM) =>
      renewPodAppForManager({ clientId, documentSha256 });
    const approval = async () =>
      (await caller(ADMIN).adminPolicy()).approved.find(
        (a) => a.clientId === TEAM
      );

    afterEach(async () => {
      h.owners.clear();
      h.admins.add(ADMIN);
      await serve(TEAM_SHA);
    });

    it("renews it on the document named, approved by the manager", async () => {
      await manage();
      await approvedThenChanged();
      expect(await renew()).toEqual({
        ok: true,
        managerUserId: ADMIN,
        fromSha256: TEAM_SHA,
      });
      expect(await approval()).toMatchObject({
        approvedBy: ADMIN,
        documentSha256: NEXT_SHA,
        template: { permissions: [READ, CREATE] },
        lapsed: false,
      });
    });

    it("refuses with a stable code, and changes nothing", async () => {
      await approvedThenChanged();
      expect(await renew()).toEqual({ ok: false, code: "pod_not_managed" });
      await manage();
      h.admins.delete(ADMIN);
      expect(await renew()).toEqual({ ok: false, code: "manager_not_admin" });
      h.admins.add(ADMIN);
      expect(await renew(TEAM_SHA)).toEqual({
        ok: false,
        code: "document_changed",
      });
      expect(await renew(NEXT_SHA, NOTES)).toEqual({
        ok: false,
        code: "app_not_approved",
      });
      expect(await approval()).toMatchObject({
        approvedBy: MEMBER,
        documentSha256: TEAM_SHA,
        template: { permissions: [READ] },
      });
      // An unchanged document keeps the admin's narrower approval.
      await serve(TEAM_SHA);
      expect(await renew(TEAM_SHA)).toEqual({
        ok: false,
        code: "nothing_to_renew",
      });
    });

    it("the owner alone turns it off, and a later approval keeps it off", async () => {
      await manage();
      await approvedThenChanged();
      await expect(
        caller(ADMIN).setManagerMayRenew({ allowed: false })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect((await caller(ADMIN).adminPolicy()).managedRenewal).toBeNull();
      h.owners.add(ADMIN);
      const off = await caller(ADMIN).setManagerMayRenew({ allowed: false });
      expect(off.managedRenewal).toEqual({ managerName: "Cy", allowed: false });
      await caller(ADMIN).adminApprovePodApp({ redirectHost: "claude.ai" });
      expect(await renew()).toEqual({ ok: false, code: "renewal_turned_off" });
    });

    it("lists the approvals named by client id with what each app serves now", async () => {
      await manage();
      await approvedThenChanged();
      await caller(ADMIN).adminApprovePodApp({ redirectHost: "claude.ai" });
      const policy = await caller(ADMIN).adminPolicy();
      await setPod({
        podApps: {
          mode: "approved_only",
          changedBy: ADMIN,
          changedAt: "2026-12-31T00:00:00.000Z",
          approved: [
            ...policy.approved,
            {
              clientId: GONE,
              redirectHost: null,
              name: "Gone",
              template: { permissions: [READ] },
              documentSha256: TEAM_SHA,
              approvedBy: ADMIN,
              approvedAt: "2026-12-31T00:00:00.000Z",
            },
          ],
        },
      });
      expect(await podAppsStatusForManager()).toEqual({
        managed: true,
        managerMayRenew: true,
        apps: [
          {
            clientId: TEAM,
            name: "Team App",
            approvedSha256: TEAM_SHA,
            currentSha256: NEXT_SHA,
            lapsed: true,
            permissionsApproved: [READ],
            permissionsNow: [READ, CREATE],
          },
          {
            clientId: GONE,
            name: "Gone",
            approvedSha256: TEAM_SHA,
            currentSha256: null,
            lapsed: null,
            permissionsApproved: [READ],
            permissionsNow: null,
          },
        ],
      });
    });
  });
});

describe("T — a trusted app acts as the person; only a person's tap approves (20 Dec 2026)", () => {
  const TRUSTED = "https://trusted.example.com/.well-known/synap-client.json";
  const TRUSTED_CB = "https://trusted.example.com/api/synap/callback";
  const TRUSTED_SHA = createHash("sha256").update(`${TRUSTED}#1`).digest("hex");
  const APPROVE = "proposal.approve";

  beforeAll(async () => {
    await q(
      `insert into oauth_clients (client_id, client_kind, client_name, redirect_uris, scopes,
         requested_permissions, requested_templates, metadata_fetched_at, metadata_expires_at, metadata_sha256, created_at)
       values ($1, 'cimd', 'Trusted App', $2, '{}', $3, '{}', now() + interval '1 hour', now() + interval '2 hours', $4, now())`,
      [TRUSTED, [TRUSTED_CB], [READ, CREATE], TRUSTED_SHA]
    );
  });

  // beforeEach leaves the pod on `report`: drop that, so the default enforces.
  const enforce = async () => {
    await q(`update pod_settings set settings = settings - 'presence'`);
    invalidatePresenceMode();
  };

  it("trust names the exact client id and lapses when the app's document changes", async () => {
    const policy = await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    expect(policy.trusted).toEqual([
      expect.objectContaining({
        clientId: TRUSTED,
        documentSha256: TRUSTED_SHA,
        trustedBy: ADMIN,
        lapsed: false,
      }),
    ]);
    expect(await podAppTrusted(TRUSTED)).toBe(true);
    // The exact client id, never a prefix, a sibling or a host.
    expect(await podAppTrusted(`${TRUSTED}x`)).toBe(false);
    expect(await podAppTrusted("trusted.example.com")).toBe(false);
    // A mode change rewrites the policy blob: trust is carried over.
    await caller(ADMIN).adminSetPolicy({ mode: "all" });
    expect(await podAppTrusted(TRUSTED)).toBe(true);

    await q(
      `update oauth_clients set metadata_sha256 = 'changed' where client_id = $1`,
      [TRUSTED]
    );
    try {
      expect(await podAppTrusted(TRUSTED)).toBe(false);
      const admin = await caller(ADMIN).adminPolicy();
      expect(admin.trusted[0]).toMatchObject({
        clientId: TRUSTED,
        lapsed: true,
      });
    } finally {
      await q(
        `update oauth_clients set metadata_sha256 = $2 where client_id = $1`,
        [TRUSTED, TRUSTED_SHA]
      );
    }
    // Back to the same document: it holds again (it was paused, not erased).
    expect(await podAppTrusted(TRUSTED)).toBe(true);
  });

  it("two changes made at once both hold, whichever comes first", async () => {
    const other = `${TRUSTED}?other`;
    const trustOther = () =>
      trustPodApp({
        trust: { clientId: other, documentSha256: "o", trustedBy: ADMIN },
      });
    const end = () => untrustPodApp({ clientId: TRUSTED, changedBy: ADMIN });
    for (const order of [
      [end, trustOther],
      [trustOther, end],
    ]) {
      await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
      await untrustPodApp({ clientId: other, changedBy: ADMIN });
      await Promise.all(order.map((change) => change()));
      const { trusted } = await readPodAppPolicy();
      expect(trusted.map((t) => t.clientId)).toEqual([other]);
    }
  });

  it("each change writes only what it is about", async () => {
    await caller(ADMIN).adminSetPolicy({ mode: "approved_only" });
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    await caller(ADMIN).adminApprovePodApp({ clientId: TRUSTED });
    await setPodAppManagerMayRenew({ allowed: false, changedBy: ADMIN });
    const before = await readPodAppPolicy();
    expect(before).toMatchObject({
      mode: "approved_only",
      managerMayRenew: false,
      approved: [{ clientId: TRUSTED }],
      trusted: [{ clientId: TRUSTED }],
    });
    await caller(ADMIN).adminRevokePodApproval({ clientId: TRUSTED });
    expect(await readPodAppPolicy()).toMatchObject({
      mode: "approved_only",
      managerMayRenew: false,
      approved: [],
      trusted: before.trusted,
    });
    await caller(ADMIN).adminSetPolicy({ mode: "all" });
    expect(await readPodAppPolicy()).toMatchObject({
      mode: "all",
      managerMayRenew: false,
      trusted: before.trusted,
    });
  });

  it("untrust clears it at once, and says so as an event", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    const policy = await caller(ADMIN).adminUntrustApp({ clientId: TRUSTED });
    expect(policy.trusted).toEqual([]);
    expect(await podAppTrusted(TRUSTED)).toBe(false);
    await expect(
      caller(ADMIN).adminUntrustApp({ clientId: TRUSTED })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const types = h.events.map((e) => e.type);
    expect(types).toContain("pod_app.trusted");
    expect(types).toContain("pod_app.untrusted");
  });

  it("an agent's key, a plain member and a call with no presence are each refused", async () => {
    for (const c of [caller(ADMIN, SOME_AGENT), caller(MEMBER)]) {
      await expect(
        c.adminTrustApp({ clientId: TRUSTED })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    for (const c of [caller(ADMIN, SOME_AGENT), caller(MEMBER)]) {
      await expect(
        c.adminUntrustApp({ clientId: TRUSTED })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    // Nothing the refused calls did: still trusted.
    expect(await podAppTrusted(TRUSTED)).toBe(true);
    await caller(ADMIN).adminUntrustApp({ clientId: TRUSTED });

    // No proof of presence: refused by the gate, naming THIS app's trust.
    await enforce();
    const err = await caller(ADMIN)
      .adminTrustApp({ clientId: TRUSTED })
      .then(
        () => null,
        (e: unknown) => e
      );
    expect(err).toMatchObject({ code: "FORBIDDEN" });
    const cause = (
      err as { cause?: { reasonCode?: string; proposalId?: string } }
    ).cause;
    expect(cause?.reasonCode).toBe(PRESENCE_REQUIRED);
    expect(cause?.proposalId).toBe(
      `pod_app_trust:${await podAppTrustId(TRUSTED)}`
    );
    expect(await podAppTrusted(TRUSTED)).toBe(false);
    expect((await caller(ADMIN).adminPolicy()).trusted).toEqual([]);
  });

  const ALL: AppDecidesGroup[] = ["changes", "followups", "imports"];
  const decidesNow = async () =>
    (await podAppTrustNow(TRUSTED))?.decides ?? null;
  /** The choice a person looking at the page now is shown. */
  const held = async () => (await decidesNow()) ?? [];
  const changeDocument = (sha: string) =>
    q(`update oauth_clients set metadata_sha256 = $2 where client_id = $1`, [
      TRUSTED,
      sha,
    ]);

  it("what is approved inside it: every group, then what the admin chose", async () => {
    const trusted = await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    expect(trusted.trusted[0]!.decides).toEqual(ALL);
    const closed = await caller(ADMIN).adminSetAppDecides({
      clientId: TRUSTED,
      from: await held(),
      decides: ["imports", "changes", "imports"],
    });
    expect(closed.trusted[0]!.decides).toEqual(["changes", "imports"]);
    expect(closed.trusted[0]!.lapsed).toBe(false);
    expect(await decidesNow()).toEqual(["changes", "imports"]);
    await caller(ADMIN).adminSetAppDecides({
      clientId: TRUSTED,
      from: await held(),
      decides: [],
    });
    expect(await decidesNow()).toEqual([]);
    expect(await podAppTrusted(TRUSTED)).toBe(true);
    // Another change of the policy carries the choice over.
    await caller(ADMIN).adminSetPolicy({ mode: "all" });
    expect(await decidesNow()).toEqual([]);
    await caller(ADMIN).adminSetAppDecides({
      clientId: TRUSTED,
      from: await held(),
      decides: ["followups"],
    });
    expect((await caller(ADMIN).adminPolicy()).trusted[0]!.decides).toEqual([
      "followups",
    ]);
    expect(
      h.events.find((e) => e.type === "pod_app.decides_changed")
    ).toMatchObject({
      userId: ADMIN,
      subjectType: "pod_app",
      data: { from: ALL, to: ["changes", "imports"] },
    });
    expect(h.events.find((e) => e.type === "pod_app.trusted")).toMatchObject({
      data: { decides: ALL },
    });
  });

  it("opening a group takes a proof for that exact choice, closing one takes none", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    await enforce();
    await caller(ADMIN).adminSetAppDecides({
      clientId: TRUSTED,
      from: await held(),
      decides: ["changes"],
    });
    expect(await decidesNow()).toEqual(["changes"]);
    // One closed and one opened is an opening.
    const err = await caller(ADMIN)
      .adminSetAppDecides({
        clientId: TRUSTED,
        from: ["changes"],
        decides: ["imports"],
      })
      .then(
        () => null,
        (e: unknown) => e
      );
    expect(err).toMatchObject({ code: "FORBIDDEN" });
    const cause = (
      err as { cause?: { reasonCode?: string; proposalId?: string } }
    ).cause;
    expect(cause?.reasonCode).toBe(PRESENCE_REQUIRED);
    expect(cause?.proposalId).toBe(
      `pod_app_decides:${await podAppDecidesId({ clientId: TRUSTED, decides: ["imports"] })}`
    );
    expect(await decidesNow()).toEqual(["changes"]);
  });

  it("approving the app for everyone, or ending that, leaves the choice as it is", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    await caller(ADMIN).adminSetAppDecides({
      clientId: TRUSTED,
      from: await held(),
      decides: ["followups"],
    });
    await caller(ADMIN).adminApprovePodApp({ clientId: TRUSTED });
    expect(await decidesNow()).toEqual(["followups"]);
    await caller(ADMIN).adminRevokePodApproval({ clientId: TRUSTED });
    expect(await decidesNow()).toEqual(["followups"]);
  });

  it("a name that is not a group is never stored", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    await expect(
      caller(ADMIN).adminSetAppDecides({
        clientId: TRUSTED,
        from: await held(),
        decides: ["everything" as never],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await decidesNow()).toEqual(ALL);
  });

  it("a choice made from an older page is refused, and the newer one stays", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    const shown = await held();
    await caller(ADMIN).adminSetAppDecides({
      clientId: TRUSTED,
      from: shown,
      decides: ["changes", "followups"],
    });
    await expect(
      caller(ADMIN).adminSetAppDecides({
        clientId: TRUSTED,
        from: shown,
        decides: ["changes", "imports"],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await decidesNow()).toEqual(["changes", "followups"]);
    // The same between the check and the write.
    const change = await readAppDecidesChange({
      clientId: TRUSTED,
      from: ["changes", "followups"],
      decides: ALL,
    });
    await caller(ADMIN).adminSetAppDecides({
      clientId: TRUSTED,
      from: await held(),
      decides: [],
    });
    await expect(
      setAppDecidesFor({ change, adminUserId: ADMIN })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await decidesNow()).toEqual([]);
  });

  it("only a pod admin, signed in themselves, chooses it", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    for (const c of [caller(ADMIN, SOME_AGENT), caller(MEMBER)]) {
      await expect(
        c.adminSetAppDecides({ clientId: TRUSTED, from: ALL, decides: [] })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await decidesNow()).toEqual(ALL);
  });

  it("not for an app that is not trusted now, and a changed document ends the choice", async () => {
    const choose = async () =>
      caller(ADMIN).adminSetAppDecides({
        clientId: TRUSTED,
        from: await held(),
        decides: [],
      });
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    await caller(ADMIN).adminUntrustApp({ clientId: TRUSTED });
    await expect(choose()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });

    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    await caller(ADMIN).adminSetAppDecides({
      clientId: TRUSTED,
      from: await held(),
      decides: ["followups"],
    });
    try {
      await changeDocument("changed");
      expect(await podAppTrustNow(TRUSTED)).toBeNull();
      expect((await caller(ADMIN).adminPolicy()).trusted[0]).toMatchObject({
        lapsed: true,
        decides: ["followups"],
      });
      await expect(choose()).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
    } finally {
      await changeDocument(TRUSTED_SHA);
    }
    // Trusted again: what the admin had closed stays closed.
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    expect(await decidesNow()).toEqual(["followups"]);
    // Trust ended and given anew: every group.
    await caller(ADMIN).adminUntrustApp({ clientId: TRUSTED });
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    expect(await decidesNow()).toEqual(ALL);
  });

  it("a document that changes while the choice is being made refuses it", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    const change = await readAppDecidesChange({
      clientId: TRUSTED,
      from: ALL,
      decides: [],
    });
    try {
      await changeDocument("changed");
      await expect(
        setAppDecidesFor({ change, adminUserId: ADMIN })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    } finally {
      await changeDocument(TRUSTED_SHA);
    }
    expect(await decidesNow()).toEqual(ALL);
  });

  it("a stored value that is not a choice reads as every group", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    const store = (decides: string) =>
      q(
        `update pod_settings set settings = jsonb_set(settings, '{podApps,trusted,0,decides}', $1::jsonb)`,
        [decides]
      );
    await store(`["other", "changes"]`);
    expect(await decidesNow()).toEqual(["changes"]);
    await store(`"everything"`);
    expect(await decidesNow()).toEqual(ALL);
    // A trust given before the choice existed.
    await q(
      `update pod_settings set settings = settings #- '{podApps,trusted,0,decides}'`
    );
    expect(await decidesNow()).toEqual(ALL);
  });

  it("a Synap app and an app with no description page cannot be trusted", async () => {
    for (const clientId of [SYNAP_APP, "dcr_e_claude"]) {
      await expect(
        caller(ADMIN).adminTrustApp({ clientId })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  it("TRIPWIRE: the token of a trusted app still has no approve or reject", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    expect(await podAppTrusted(TRUSTED)).toBe(true);
    // The one rule (`appSignInReach` rule 3): whatever was ticked, the
    // review verbs are not in the reach of a pod app that is not a Synap app,
    // trusted or not.
    const reach = await appSignInReach(
      {
        ownerUserId: OWNER,
        mode: "oauth",
        oauthClientId: TRUSTED,
        approvedRequests: [
          { permission: READ, workspaceId: BRAND },
          { permission: APPROVE, workspaceId: BRAND },
          { permission: "proposal.reject", workspaceId: BRAND },
          { permission: "*", workspaceId: BRAND },
        ],
      },
      OWNER
    );
    expect(reach).not.toBe("not_for_you");
    const permissions = (reach as { permission: string }[]).map(
      (r) => r.permission
    );
    expect(permissions).toContain(READ);
    expect(permissions).not.toContain(APPROVE);
    expect(permissions).not.toContain("proposal.reject");
    expect(permissions).not.toContain("*");

    // End to end: connect it, and read the token it is handed.
    const code = await consent([{ permission: READ, workspaceId: BRAND }], {
      clientId: TRUSTED,
      redirectUri: TRUSTED_CB,
    });
    const { status, body } = await exchange(code, TRUSTED, TRUSTED_CB);
    expect(status).toBe(200);
    expect(body.synap_app.trusted).toBe(true);
    expect(body.synap_acts_as).toBe("person");
    expect(body.scope).not.toMatch(/approve|reject/);
    const grants = await liveGrantSpaces(await keyIdOf(body.access_token));
    expect(grants.flatMap((g) => g.permissions)).not.toContain(APPROVE);
    expect(grants.flatMap((g) => g.permissions).join(" ")).not.toMatch(
      /approve|reject|\*/
    );
  });

  it("the consent screen says a trusted app acts as you and can never approve", async () => {
    await caller(ADMIN).adminTrustApp({ clientId: TRUSTED });
    const trusted = describePodAppActsAs(TRUSTED, "Trusted App", [READ], true);
    expect(trusted.note).toContain(
      "Trusted App acts as you. What you do in it is saved as you, right away. When it suggests a change for you to look over, you approve it on Synap with a tap; the app itself can never approve."
    );
    // Asked: the app itself can approve everyday changes if the person turns
    // it on; the sentence no longer says "never".
    const asks = describePodAppActsAs(
      TRUSTED,
      "Trusted App",
      [READ, "proposal.approve_ordinary"],
      true
    );
    expect(asks.note).not.toContain("can never approve");
    expect(asks.note).toContain(
      "If you turn it on, you can approve everyday changes with a tap in Trusted App. Sending, deleting, sharing or paying always goes through Synap's own page."
    );
    expect(asks.kind === "person" && asks.facts.asksOrdinaryApproval).toBe(
      true
    );
    const plain = describePodAppActsAs(TRUSTED, "Trusted App", [READ]);
    expect(plain.note).not.toContain("with a tap");
    const context = await getOAuthConsentContext(
      {
        ...authorizeParams(TRUSTED, TRUSTED_CB),
        scope: READ,
      },
      MEMBER
    );
    expect(context.app!.actsAs.note).toContain("with a tap");
    await caller(ADMIN).adminUntrustApp({ clientId: TRUSTED });
    const after = await getOAuthConsentContext(
      { ...authorizeParams(TRUSTED, TRUSTED_CB), scope: READ },
      MEMBER
    );
    expect(after.app!.actsAs.note).not.toContain("with a tap");
  });
});
